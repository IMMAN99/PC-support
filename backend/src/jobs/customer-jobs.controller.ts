import { Body, ConflictException, Controller, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { writeAudit } from "../audit/audit.js";
import { holdForQuote } from "../credits/ledger.js";
import { assertShown, creditToman } from "../credits/pricing.js";
import { CustomerGuard } from "../customers/customer.guard.js";
import { prisma } from "../prisma.js";
import { badRequest, chargeQuote, conflict, QUOTE_OPEN_STATUSES } from "./jobs.js";
import { readSettings } from "../policy/load.js";
import { Prisma } from "../generated/prisma/client.js";
import { holders, notify } from "../staff-messages/notify.js";

/** The customer's side of a job price (design §6.2 steps 3 and 5, §6.4 direct pay). */
@Controller("customer/requests/:code/quotes/:id")
@UseGuards(CustomerGuard)
export class CustomerJobsController {
  private async mine(code: string, id: string, userId: string) {
    const q = await prisma.quote.findFirst({ where: { id, request: { code, customerId: userId } }, include: { request: { select: { type: true, code: true } } } });
    if (!q) throw new NotFoundException();
    return q;
  }

  @Post("accept")
  @HttpCode(200)
  async accept(@Param("code") code: string, @Param("id", ParseUUIDPipe) id: string, @Body() b: { pay?: unknown; amountToman?: unknown }, @Session() s: UserSession, @Req() req: Request) {
    const pay = b?.pay === undefined ? "credits" : b.pay;
    if (pay !== "credits" && pay !== "direct") throw badRequest("INVALID_PAY");
    const q = await this.mine(code, id, s.user.id);
    if (pay === "direct" && (q.kind !== "job" || q.request.type !== "onsite")) throw badRequest("DIRECT_ONSITE_ONLY");
    await prisma.$transaction(async (tx) => {
      const won = await tx.quote.updateMany({ where: { id, status: "sent" }, data: { status: "accepted", payMethod: pay, acceptedAt: new Date() } });
      if (won.count !== 1) throw conflict("QUOTE_CHANGED");
      // same lock order as a hand-over (quote row, then request row): the request must still be open and with the quoting technician
      const [r] = await tx.$queryRaw<{ status: string; assigneeId: string | null }[]>`SELECT status, "assigneeId" FROM service_request WHERE id = ${q.requestId} FOR UPDATE`;
      if (!r || !(QUOTE_OPEN_STATUSES as readonly string[]).includes(r.status) || r.assigneeId !== q.technicianId) throw conflict("REQUEST_CHANGED");
      if (q.offPercent > 0 && q.phone) {   // the welcome discount goes to the first quote accepted (design §6.5)
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`welcome:${q.phone}`}))`;
        const used = await tx.quote.count({ where: { id: { not: id }, offPercent: { gt: 0 }, status: { in: ["accepted", "done", "charged"] }, refundedAt: null,
          OR: [{ phone: q.phone }, ...(q.deviceId ? [{ deviceId: q.deviceId }] : [])] } });
        if (used) throw conflict("WELCOME_USED");
      }
      const toman = await creditToman(tx);
      if (pay === "direct") assertShown(b.amountToman, q.credits * toman); // they pay this amount by hand
      const tomanValue = pay === "credits" ? (await holdForQuote(tx, s.user.id, q.credits, id)).tomanValue : q.credits * toman;
      await tx.quote.update({ where: { id }, data: { tomanValue, creditToman: toman } });
      if (q.technicianId) await notify(tx, "price_accepted", q.requestId, [q.technicianId], { code: q.request.code });
    }).catch(async (e) => {
      // a price with a discount already used elsewhere is withdrawn, so the technician sends a new one
      if (e instanceof ConflictException && e.message === "WELCOME_USED") await prisma.quote.updateMany({ where: { id, status: "sent" }, data: { status: "cancelled" } });
      throw e;
    });
    await writeAudit({ action: "job.accepted", actorId: s.user.id, target: q.requestId, ip: req.ip ?? null, details: { quoteId: id, credits: q.credits, pay } });
    return { id, status: "accepted" };
  }

  @Post("decline")
  @HttpCode(200)
  async decline(@Param("code") code: string, @Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession, @Req() req: Request) {
    const q = await this.mine(code, id, s.user.id);
    await prisma.$transaction(async (tx) => {
      const won = await tx.quote.updateMany({ where: { id, status: "sent" }, data: { status: "declined" } });
      if (won.count !== 1) throw conflict("QUOTE_CHANGED");
      if (q.technicianId) await notify(tx, "price_refused", q.requestId, [q.technicianId], { code: q.request.code });
    });
    await writeAudit({ action: "job.declined", actorId: s.user.id, target: q.requestId, ip: req.ip ?? null, details: { quoteId: id } });
    return { id, status: "declined" };
  }

  @Post("confirm")
  @HttpCode(200)
  async confirm(@Param("code") code: string, @Param("id", ParseUUIDPipe) id: string, @Session() s: UserSession, @Req() req: Request) {
    const q = await this.mine(code, id, s.user.id);
    const won = await prisma.$transaction(async (tx) => {
      if (await tx.dispute.count({ where: { quoteId: id, status: "open" } })) return false;
      return chargeQuote(tx, id, "customer");
    });
    if (!won) throw conflict("QUOTE_CHANGED");
    await writeAudit({ action: "job.confirmed", actorId: s.user.id, target: q.requestId, ip: req.ip ?? null, details: { quoteId: id } });
    return { id, status: "charged" };
  }

  /** Within jobs.dispute_hours of done (or of the charge, for a visit fee); one per quote (design §6.3). */
  @Post("dispute")
  @HttpCode(201)
  async dispute(@Param("code") code: string, @Param("id", ParseUUIDPipe) id: string, @Body() b: { reason?: unknown }, @Session() s: UserSession, @Req() req: Request) {
    const reason = typeof b?.reason === "string" ? b.reason.trim() : "";
    if (reason.length < 3 || reason.length > 1000) throw badRequest("REASON_REQUIRED");
    const q = await this.mine(code, id, s.user.id);
    // a price paid directly to the technician stays disputable when it ended "not fixed" or cancelled (owner, 2026-12-17)
    const directEnded = q.payMethod === "direct" && (q.status === "not_fixed" || q.status === "cancelled");
    const since = directEnded ? q.updatedAt : q.doneAt ?? q.chargedAt;
    if (q.kind === "urgent_fee") throw conflict("NOT_DISPUTABLE"); // charged only when the promise was kept (urgent design §9 rule 8)
    if (!(q.status === "done" || q.status === "charged" || directEnded) || q.refundedAt || !since) throw conflict("NOT_DISPUTABLE");
    const hours = (await readSettings())["jobs.dispute_hours"] as number;
    // the technician's share becomes withdrawable at availableAt (fixed at charge); a later, longer window must not reopen it
    const earned = await prisma.techWalletEntry.findFirst({ where: { quoteId: id, reason: "job_earning" }, select: { availableAt: true } });
    const closesAt = Math.min(since.getTime() + hours * 3_600_000, earned?.availableAt?.getTime() ?? Infinity);
    if (Date.now() > closesAt) throw conflict("DISPUTE_CLOSED");
    try {
      const d = await prisma.$transaction(async (tx) => {
        const d = await tx.dispute.create({ data: { quoteId: id, customerId: s.user.id, reason } });
        if (q.technicianId) await notify(tx, "disputed", q.requestId, [q.technicianId], { code: q.request.code });
        await notify(tx, "dispute_decide", d.id, await holders(tx, "disputes.decide", { customerId: s.user.id, technicianId: q.technicianId }), { code: q.request.code });
        return d;
      });
      await writeAudit({ action: "job.disputed", actorId: s.user.id, target: q.requestId, ip: req.ip ?? null, details: { quoteId: id, disputeId: d.id } });
      return { id: d.id, status: d.status };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw conflict("DISPUTE_EXISTS");
      throw e;
    }
  }
}
