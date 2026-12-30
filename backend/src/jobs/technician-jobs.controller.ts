import { activeMonth } from "../plans/plans.js";
import { Body, ConflictException, Controller, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { Prisma, type Quote } from "../generated/prisma/client.js";
import { writeAudit } from "../audit/audit.js";
import { readSettings } from "../policy/load.js";
import { prisma } from "../prisma.js";
import { requestActor } from "../requests/queue.controller.js";
import { ACTIVE } from "../requests/rules.js";
import { move } from "../requests/moves.js";
import { releaseQuote } from "../credits/ledger.js";
import { addWalletLine, lockWallet } from "../wallet/wallet.js";
import { acceptLines, assigneeRequest, badRequest, chargeVisit, companyShare, conflict, MAX_COUNT, MAX_SERVICES, normDevice, onceKey, QUOTE_OPEN_STATUSES, quoteView, type Tx, welcomeKeys, fitsPlace, isHome } from "./jobs.js";
import { tellDone } from "./tell-done.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** 3 to 300 characters, or null. */
const reasonOf = (v: unknown) => { const t = typeof v === "string" ? v.trim() : ""; return t.length >= 3 && t.length <= 300 ? t : null; };

/** The assigned technician's money steps on a request (design §6.2). */
@Controller("requests")
@OpenInside()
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

  /** The amount and the reason a technician writes for work without a fixed price. */
  private written(b: { credits?: unknown; reason?: unknown } | undefined) {
    const reason = reasonOf(b?.reason);
    if (!Number.isInteger(b?.credits) || (b!.credits as number) < 1 || (b!.credits as number) > 3000 || !reason) throw badRequest("INVALID_QUOTE");
    return { credits: b!.credits as number, reason };
  }

  /** Remote requests take only what can be done remotely; an office-only service needs the office. */
  private fits(r: { type: string; appointmentKind: string | null; visitChoice: string | null }, place: string) {
    if (!fitsPlace(r.type, isHome(r), place)) throw badRequest("PRICE_KIND");
  }

  /** The request row, locked: still open, still this technician's and still at the same place. After the price rows, as everywhere. */
  private async lockMine(tx: Tx, was: { id: string; appointmentKind: string | null; visitChoice: string | null }, me: string) {
    const [r] = await tx.$queryRaw<{ status: string; assigneeId: string | null; appointmentKind: string | null; visitChoice: string | null }[]>`SELECT status, "assigneeId", "appointmentKind", "visitChoice" FROM service_request WHERE id = ${was.id} FOR UPDATE`;
    if (!r || !(QUOTE_OPEN_STATUSES as readonly string[]).includes(r.status) || r.assigneeId !== me || isHome(r) !== isHome(was)) throw conflict("REQUEST_CHANGED");
  }

  private async line(requestId: string, id: string) {
    const q = await prisma.quote.findFirst({ where: { id, requestId, kind: "job" } });
    if (!q) throw new NotFoundException("QUOTE_NOT_FOUND");
    return q;
  }

  /** Adds one service to the request and sends its price to the customer; the others stay. */
  @Post(":id/quote")
  @HttpCode(201)
  async quote(@Param("id", ParseUUIDPipe) id: string, @Body() b: { priceItemId?: unknown; count?: unknown; credits?: unknown; reason?: unknown }, @Session() s: UserSession) {
    const r = await this.mine(id, s);
    this.open(r);
    const quantity = b?.count === undefined ? 1 : b.count;
    if (!Number.isInteger(quantity) || (quantity as number) < 1 || (quantity as number) > MAX_COUNT) throw badRequest("INVALID_QUOTE");
    let fixed: number | null = null, priceItemId: string | null = null, reason = reasonOf(b?.reason);
    if (typeof b?.priceItemId === "string") {
      const p = await prisma.priceItem.findFirst({ where: { id: b.priceItemId, active: true } });
      if (!p) throw badRequest("INVALID_QUOTE");
      this.fits(r, p.place);
      if (p.credits !== null && b.credits !== undefined) throw badRequest("INVALID_QUOTE"); // it got a fixed price while the form was open: the technician sees it first
      fixed = p.credits === null ? null : p.credits * (quantity as number); priceItemId = p.id;
      if (fixed !== null && fixed > 3000) throw badRequest("INVALID_QUOTE");
    }
    if (fixed === null) ({ credits: fixed, reason } = this.written(b));
    const listCredits = fixed;
    const q = await prisma.$transaction(async (tx) => {
      if (r.type === "onsite") await chargeVisit(tx, id, "visit"); // sending an on-site price means the technician came
      await this.lockMine(tx, r, s.user.id);
      if (await tx.quote.count({ where: { requestId: id, kind: "job", status: { in: ["asked", "sent", "accepted"] } } }) >= MAX_SERVICES) throw conflict("TOO_MANY_SERVICES");
      // the customer chose services themselves: one more needs a word on why
      if (!reason && await tx.quote.count({ where: { requestId: id, kind: "job", byCustomer: true } })) throw badRequest("REASON_REQUIRED");
      return tx.quote.create({ data: { requestId: id, kind: "job", technicianId: s.user.id, customerId: r.customerId, ...await welcomeKeys(tx, id),
        priceItemId, reason, quantity: quantity as number, listCredits, credits: listCredits, status: "sent" } });
    }).catch((e) => { if (isUnique(e)) throw conflict("SERVICE_ALREADY_OPEN"); throw e; });
    await writeAudit({ action: "job.quoted", actorId: s.user.id, target: id, details: { quoteId: q.id, listCredits, quantity: q.quantity } });
    return quoteView(q, null);
  }

  /** Takes on a service the customer asked for. One they already said yes to is held now; with too few credits it waits for them. */
  @Post(":id/quotes/:qid/send")
  @HttpCode(200)
  async send(@Param("id", ParseUUIDPipe) id: string, @Param("qid", ParseUUIDPipe) qid: string, @Body() b: { credits?: unknown; reason?: unknown }, @Session() s: UserSession) {
    const r = await this.mine(id, s);
    this.open(r);
    const q = await this.line(id, qid);
    if (q.priceItemId) this.fits(r, (await prisma.priceItem.findUniqueOrThrow({ where: { id: q.priceItemId } })).place);
    if (q.listCredits > 0 && b?.credits !== undefined) throw badRequest("INVALID_QUOTE");
    const w = q.listCredits > 0 ? null : this.written(b);
    const run = (accept: boolean) => prisma.$transaction(async (tx) => {
      const won = await tx.quote.updateMany({ where: { id: qid, status: "asked" }, data: { status: "sent", technicianId: s.user.id, ...(w ? { listCredits: w.credits, credits: w.credits, reason: w.reason } : {}) } });
      if (won.count !== 1) throw conflict("QUOTE_CHANGED");
      await this.lockMine(tx, r, s.user.id);
      if (accept) await acceptLines(tx, { id, customerId: r.customerId! }, [await tx.quote.findUniqueOrThrow({ where: { id: qid } })], "credits", q.credits);
      return accept ? "accepted" : "sent";
    });
    const agreed = q.agreed && !w && !!r.customerId;
    let status: string, short = false;
    try { status = await run(agreed); }
    catch (e) { // not enough credits, or a discount that is gone: the customer sees the price and decides
      if (!agreed || !(e instanceof ConflictException) || !/^(NOT_ENOUGH_CREDITS|TOTAL_CHANGED)/.test(e.message)) throw e;
      short = e.message === "NOT_ENOUGH_CREDITS"; status = await run(false);
    }
    await writeAudit({ action: "job.quoted", actorId: s.user.id, target: id, details: { quoteId: qid, status } });
    return { id: qid, status, short };
  }

  /** Withdraws a service nobody accepted yet. */
  @Post(":id/quotes/:qid/remove")
  @HttpCode(200)
  async remove(@Param("id", ParseUUIDPipe) id: string, @Param("qid", ParseUUIDPipe) qid: string, @Session() s: UserSession) {
    await this.mine(id, s);
    await this.line(id, qid);
    if ((await prisma.quote.updateMany({ where: { id: qid, status: { in: ["asked", "sent"] } }, data: { status: "cancelled" } })).count !== 1) throw conflict("QUOTE_CHANGED");
    await writeAudit({ action: "job.removed", actorId: s.user.id, target: id, details: { quoteId: qid } });
    return { id: qid, status: "cancelled" };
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

  /** Ends one accepted service. The request stays open; one that was only assigned is in progress from now on. */
  private async end(id: string, qid: string, s: UserSession, how: (tx: Tx, q: Quote) => Promise<void>) {
    const actor = await requestActor(s.user as never, id, "requests.view_all");
    const r = await assigneeRequest(id, actor), q = await this.line(id, qid);
    if (q.status !== "accepted") throw conflict("QUOTE_CHANGED");
    if (r.status === "assigned") await move(id, "in_progress", actor, {}, (tx) => how(tx, q));
    else await prisma.$transaction((tx) => how(tx, q));
    await tellDone(id);
    return q;
  }

  /** Done. Paid with credits: waits for the customer's confirm. Paid directly: charged now. */
  @Post(":id/quotes/:qid/done")
  @HttpCode(200)
  async done(@Param("id", ParseUUIDPipe) id: string, @Param("qid", ParseUUIDPipe) qid: string, @Session() s: UserSession) {
    const now = new Date();
    const q = await this.end(id, qid, s, async (tx, q) => {
      const direct = q.payMethod === "direct";
      const won = await tx.quote.updateMany({ where: { id: q.id, status: "accepted" },
        data: direct ? { status: "charged", doneAt: now, toldAt: now, chargedAt: now, chargedBy: "direct" } : { status: "done", doneAt: now } });
      if (won.count !== 1) throw conflict("QUOTE_CHANGED");
      if (direct && q.technicianId && q.tomanValue) {
        await lockWallet(tx, q.technicianId);
        const share = await companyShare(tx, q.tomanValue);
        if (share > 0) { // a share of 0% (or one that rounds to 0) leaves no line
          await addWalletLine(tx, { technicianId: q.technicianId, quoteId: q.id, change: -share, reason: "direct_job_share" });
          await tx.auditLog.create({ data: { action: "wallet.direct_share", actorId: q.technicianId, target: q.technicianId, details: { quoteId: q.id, change: -share } } });
        }
      }
    });
    await writeAudit({ action: "job.done", actorId: s.user.id, target: id, details: { quoteId: qid } });
    return { id: qid, status: q.payMethod === "direct" ? "charged" : "done" };
  }

  /** Not done: nothing is taken. */
  @Post(":id/quotes/:qid/not-done")
  @HttpCode(200)
  async notDone(@Param("id", ParseUUIDPipe) id: string, @Param("qid", ParseUUIDPipe) qid: string, @Session() s: UserSession) {
    await this.end(id, qid, s, async (tx, q) => {
      if ((await tx.quote.updateMany({ where: { id: q.id, status: "accepted" }, data: { status: "not_fixed" } })).count !== 1) throw conflict("QUOTE_CHANGED");
      if (q.payMethod === "credits") await releaseQuote(tx, q.id);
    });
    await writeAudit({ action: "job.not_fixed", actorId: s.user.id, target: id, details: { quoteId: qid } });
    return { id: qid, status: "not_fixed" };
  }
}
