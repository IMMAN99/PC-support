import { activeMonth } from "../plans/plans.js";
import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { Prisma } from "../generated/prisma/client.js";
import { writeAudit } from "../audit/audit.js";
import { readSettings } from "../policy/load.js";
import { prisma } from "../prisma.js";
import { requestActor } from "../requests/queue.controller.js";
import { ACTIVE } from "../requests/rules.js";
import { move } from "../requests/moves.js";
import { releaseQuote } from "../credits/ledger.js";
import { addWalletLine, lockWallet } from "../wallet/wallet.js";
import { assigneeRequest, badRequest, chargeVisit, companyShare, conflict, normDevice, onceKey, QUOTE_OPEN_STATUSES, quoteView, welcomeOff } from "./jobs.js";

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** The assigned technician's money steps on a request (design §6.2). */
@Controller("requests")
export class TechnicianJobsController {
  private async mine(id: string, s: UserSession) {
    return assigneeRequest(id, await requestActor(s.user as never, id, "requests.view_all"));
  }

  @Post(":id/free-check")
  @HttpCode(201)
  async freeCheck(@Param("id", ParseUUIDPipe) id: string, @Body() b: { deviceId?: unknown }, @Session() s: UserSession) {
    const r = await this.mine(id, s);
    if (r.type !== "remote") throw conflict("NOT_REMOTE");
    if (!ACTIVE.includes(r.status)) throw conflict("REQUEST_NOT_ACTIVE");
    const deviceId = normDevice(b?.deviceId);
    if (!deviceId) throw badRequest("INVALID_DEVICE");
    const phone = r.customer?.phoneNumber ?? r.customerPhone;
    if (!phone) throw conflict("FREE_CHECK_USED");
    try {
      const m = r.customerId ? await activeMonth(prisma, r.customerId) : null;
      const byPlan = !!m?.devices.includes(deviceId); // a registered computer of this customer's plan: no once-per-phone/device limit
      const fc = await prisma.freeCheck.create({ data: { requestId: id, technicianId: s.user.id, phone: onceKey(phone), deviceId: onceKey(deviceId), byPlan } });
      await writeAudit({ action: "job.free_check", actorId: s.user.id, target: id, details: { byPlan } });
      return { startedAt: fc.startedAt, minutes: (await readSettings())["jobs.free_check_minutes"], byPlan };
    } catch (e) {
      if (isUnique(e)) throw conflict("FREE_CHECK_USED");
      throw e;
    }
  }

  @Post(":id/quote")
  @HttpCode(201)
  async quote(@Param("id", ParseUUIDPipe) id: string, @Body() b: { priceItemId?: unknown; credits?: unknown; reason?: unknown }, @Session() s: UserSession) {
    const r = await this.mine(id, s);
    if (!(QUOTE_OPEN_STATUSES as readonly string[]).includes(r.status)) throw conflict("REQUEST_NOT_ACTIVE");
    let fixed: number | null = null, priceItemId: string | null = null, reason: string | null = null;
    if (typeof b?.priceItemId === "string") {
      const p = await prisma.priceItem.findFirst({ where: { id: b.priceItemId, active: true } });
      if (!p) throw badRequest("INVALID_QUOTE");
      const home = (r.appointmentKind ?? (r.visitChoice === "visit" ? "onsite" : "office")) === "onsite";
      if (r.type === "remote" ? p.place !== "any" : home && p.place === "office") throw badRequest("PRICE_KIND");
      if (p.credits !== null && b.credits !== undefined) throw badRequest("INVALID_QUOTE"); // it got a fixed price while the form was open: the technician sees it first
      fixed = p.credits; priceItemId = p.id;
    }
    if (fixed === null) { // no service, or one without a fixed price: the technician writes the amount and why
      const t = typeof b?.reason === "string" ? b.reason.trim() : "";
      if (!Number.isInteger(b?.credits) || (b.credits as number) < 1 || (b.credits as number) > 3000 || t.length < 3 || t.length > 300) throw badRequest("INVALID_QUOTE");
      fixed = b!.credits as number; reason = t;
    }
    const listCredits = fixed;
    const number = r.customer?.phoneNumber ?? r.customerPhone;
    const phone = number ? onceKey(number) : null;
    const deviceId = (await prisma.freeCheck.findUnique({ where: { requestId: id } }))?.deviceId ?? null;
    const q = await prisma.$transaction(async (tx) => {
      if (await tx.quote.count({ where: { requestId: id, kind: "job", status: { in: ["accepted", "done"] } } })) throw conflict("QUOTE_ACCEPTED");
      await tx.quote.updateMany({ where: { requestId: id, kind: "job", status: "sent" }, data: { status: "cancelled" } });
      const offPercent = await welcomeOff(tx, phone, deviceId, r.customerId);
      const created = await tx.quote.create({ data: { requestId: id, kind: "job", technicianId: s.user.id, customerId: r.customerId, phone, deviceId,
        priceItemId, reason, listCredits, offPercent, credits: Math.ceil(listCredits * (100 - offPercent) / 100), status: "sent" } });
      if (r.type === "onsite") await chargeVisit(tx, id, "visit"); // sending an on-site price means the technician came
      return created;
    }).catch((e) => { if (isUnique(e)) throw conflict("QUOTE_CHANGED"); throw e; });
    await writeAudit({ action: "job.quoted", actorId: s.user.id, target: id, details: { quoteId: q.id, listCredits, credits: q.credits, offPercent: q.offPercent } });
    return quoteView(q, null);
  }

  @Post(":id/visit/happened")
  @HttpCode(200)
  async visitHappened(@Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession) {
    this.open(await this.mine(id, s));
    if (!await prisma.$transaction((tx) => chargeVisit(tx, id, "visit"))) throw conflict("NO_VISIT_FEE");
    await writeAudit({ action: "job.visit_happened", actorId: s.user.id, target: id });
    return { status: "charged" };
  }

  /** The customer was not there: the visit fee is kept (design §6.4). */
  @Post(":id/visit/no-show")
  @HttpCode(200)
  async noShow(@Param("id", ParseUUIDPipe) id: string, @Body() b: { reason?: unknown }, @Session() s: UserSession) {
    this.open(await this.mine(id, s));
    const reason = typeof b?.reason === "string" ? b.reason.trim() : "";
    if (reason.length < 3 || reason.length > 500) throw badRequest("REASON_REQUIRED");
    if (!await prisma.$transaction((tx) => chargeVisit(tx, id, "visit"))) throw conflict("NO_VISIT_FEE");
    await writeAudit({ action: "job.no_show", actorId: s.user.id, target: id, details: { reason } });
    return { status: "charged" };
  }

  private open(r: { status: string }) {
    if (!(QUOTE_OPEN_STATUSES as readonly string[]).includes(r.status)) throw conflict("REQUEST_NOT_ACTIVE");
  }

  private async accepted(id: string) {
    const q = await prisma.quote.findFirst({ where: { requestId: id, kind: "job", status: "accepted" } });
    if (!q) throw conflict("NO_ACCEPTED_QUOTE");
    return q;
  }

  /** Done: the request is resolved in the same transaction. Paid with credits → waits for confirm; paid directly → charged now. */
  @Post(":id/quote/done")
  @HttpCode(200)
  async done(@Param("id", ParseUUIDPipe) id: string, @Body() b: { note?: unknown }, @Session() s: UserSession) {
    const actor = await requestActor(s.user as never, id, "requests.view_all");
    await assigneeRequest(id, actor);
    const q = await this.accepted(id);
    const now = new Date();
    await move(id, "resolved", actor, { note: typeof b?.note === "string" ? b.note : undefined }, async (tx) => {
      const direct = q.payMethod === "direct";
      const won = await tx.quote.updateMany({ where: { id: q.id, status: "accepted" },
        data: direct ? { status: "charged", doneAt: now, chargedAt: now, chargedBy: "direct" } : { status: "done", doneAt: now } });
      if (won.count !== 1) throw conflict("QUOTE_CHANGED");
      if (direct && q.technicianId && q.tomanValue) {
        await lockWallet(tx, q.technicianId);
        const share = await companyShare(tx, q.tomanValue);
        if (share > 0) { // a share of 0% (or one that rounds to 0) leaves no line
          await addWalletLine(tx, { technicianId: q.technicianId, quoteId: q.id, change: -share, reason: "direct_job_share" });
          await tx.auditLog.create({ data: { action: "wallet.direct_share", actorId: q.technicianId, target: q.technicianId, details: { quoteId: q.id, change: -share } } });
        }
      }
    }, true); // resolve is allowed only from work in progress, so a request that is only assigned is started in the same transaction
    await writeAudit({ action: "job.done", actorId: s.user.id, target: id, details: { quoteId: q.id } });
    return { id: q.id, status: q.payMethod === "direct" ? "charged" : "done" };
  }

  /** Not fixed: nothing is taken; the request stays open for the technician to close or book a visit. */
  @Post(":id/quote/not-fixed")
  @HttpCode(200)
  async notFixed(@Param("id", ParseUUIDPipe) id: string, @Body() b: { note?: unknown }, @Session() s: UserSession) {
    await this.mine(id, s);
    const q = await this.accepted(id);
    await prisma.$transaction(async (tx) => {
      const won = await tx.quote.updateMany({ where: { id: q.id, status: "accepted" }, data: { status: "not_fixed" } });
      if (won.count !== 1) throw conflict("QUOTE_CHANGED");
      if (q.payMethod === "credits") await releaseQuote(tx, q.id);
    });
    await writeAudit({ action: "job.not_fixed", actorId: s.user.id, target: id, details: { quoteId: q.id, note: typeof b?.note === "string" ? b.note.slice(0, 500) : null } });
    return { id: q.id, status: "not_fixed" };
  }
}
