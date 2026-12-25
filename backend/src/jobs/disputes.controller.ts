import { Body, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { openFirst } from "../admin/open-first.js";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { writeAudit } from "../audit/audit.js";
import { addLot, lockUser, refundQuote, releaseQuote } from "../credits/ledger.js";
import { CREDIT_TOMAN } from "../credits/pricing.js";
import type { DisputeStatus } from "../generated/prisma/client.js";
import { Can } from "../policy/can.decorator.js";
import { decide } from "../policy/engine.js";
import { loadEnv, loadPerson } from "../policy/load.js";
import { RULES } from "../policy/rules.js";
import { prisma } from "../prisma.js";
import { addWalletLine, lockWallet } from "../wallet/wallet.js";
import { reverseEarning } from "../wallet/earnings.js";
import { badRequest, chargeQuote, conflict } from "./jobs.js";

type AdminReq = Request & { session: { user: { id: string } } };
const MONTH_MS = 30 * 86_400_000;
const STATUSES: DisputeStatus[] = ["open", "approved", "rejected"];
const note = (v: unknown) => { const t = typeof v === "string" ? v.trim() : ""; if (t.length < 3 || t.length > 500) throw badRequest("NOTE_REQUIRED"); return t; };

async function names(ids: (string | null)[]) {
  const users = await prisma.user.findMany({ where: { id: { in: ids.filter((x): x is string => !!x) } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

/** Disputes are decided by finance (design §6.3); charged quotes are the job records (§6.2 step 6). */
@Controller("admin")
@AdminOnly()
export class AdminJobsController {
  @Get("disputes")
  @Can("disputes.view")
  async disputes(@Query("status") status?: string, @Query("take") take?: string) {
    const rows = await openFirst(STATUSES, ["open"], { status, take }, (p) => prisma.dispute.findMany({ ...p,
      include: { quote: { include: { request: { select: { code: true } } } } } }));
    const who = await names(rows.map((d) => d.quote.technicianId));
    return rows.map((d) => ({ id: d.id, status: d.status, reason: d.reason, note: d.note, createdAt: d.createdAt, decidedAt: d.decidedAt,
      quoteId: d.quoteId, kind: d.quote.kind, credits: d.quote.credits, payMethod: d.quote.payMethod, tomanValue: d.quote.tomanValue,
      quoteStatus: d.quote.status, requestCode: d.quote.request.code, technicianName: d.quote.technicianId ? who.get(d.quote.technicianId) ?? null : null }));
  }

  @Post("disputes/:id/approve")
  @Can("disputes.view")
  @HttpCode(200)
  async approve(@Param("id", ParseUUIDPipe) id: string, @Body() b: { note?: unknown }, @Req() req: AdminReq) {
    return this.decide(id, "approved", note(b?.note), req.session.user.id);
  }

  @Post("disputes/:id/reject")
  @Can("disputes.view")
  @HttpCode(200)
  async reject(@Param("id", ParseUUIDPipe) id: string, @Body() b: { note?: unknown }, @Req() req: AdminReq) {
    return this.decide(id, "rejected", note(b?.note), req.session.user.id);
  }

  private async decide(id: string, to: "approved" | "rejected", text: string, me: string) {
    const d = await prisma.dispute.findUnique({ where: { id }, include: { quote: true } });
    if (!d) throw new NotFoundException("DISPUTE_NOT_FOUND");
    const quoteId = d.quoteId;
    const [person, env] = await Promise.all([loadPerson(me), loadEnv()]);
    await prisma.$transaction(async (tx) => {
      if (d.quote.customerId) await lockUser(tx, d.quote.customerId); // one decision per customer at a time, so the 30-day sum is always current
      await tx.$queryRaw`SELECT id FROM quote WHERE id = ${quoteId} FOR UPDATE`;
      const q = await tx.quote.findUniqueOrThrow({ where: { id: quoteId } }); // read again under the lock: it may have changed since
      const recent = await tx.quote.aggregate({ where: { customerId: q.customerId, payMethod: "direct", refundedAt: { gte: new Date(Date.now() - MONTH_MS) } }, _sum: { credits: true } });
      const can = decide(RULES, { person, env, action: "disputes.decide", record: { customerId: q.customerId, technicianId: q.technicianId, approve: to === "approved", payMethod: q.payMethod,
        credits: q.credits, recentCredits: recent._sum.credits ?? 0 } });
      if (!can.allowed) throw new ForbiddenException(`POLICY_DENIED:${can.rule ?? can.reason}`);
      const won = await tx.dispute.updateMany({ where: { id, status: "open" }, data: { status: to, decidedBy: me, note: text, decidedAt: new Date() } });
      if (won.count !== 1) throw conflict("STATUS_CHANGED");
      if (to === "rejected") { if (q.status === "done") await chargeQuote(tx, q.id, "dispute"); return; }
      if (q.status === "done") {   // not charged yet: give the hold back
        await tx.quote.update({ where: { id: q.id }, data: { status: "not_fixed" } });
        await releaseQuote(tx, q.id);
      } else if (q.payMethod === "direct") {   // the customer paid the technician: refund as credit, the technician owes all of it
        if (q.customerId) await addLot(tx, { userId: q.customerId, source: "refund", credits: q.credits, tomanPerCredit: CREDIT_TOMAN, actorId: me, reason: "adjustment", quoteId: q.id });
        if (q.technicianId) {
          await lockWallet(tx, q.technicianId);
          const owed = -((await tx.techWalletEntry.aggregate({ where: { quoteId: q.id }, _sum: { change: true } }))._sum.change ?? 0);
          const rest = (q.tomanValue ?? 0) - owed;
          if (rest > 0) await addWalletLine(tx, { technicianId: q.technicianId, quoteId: q.id, change: -rest, reason: "dispute_refund", actorId: me });
        }
        await tx.quote.update({ where: { id: q.id }, data: { refundedAt: new Date() } });
      } else {
        await refundQuote(tx, q.id, me);
        await reverseEarning(tx, q.id, me);
        await tx.quote.update({ where: { id: q.id }, data: { refundedAt: new Date() } });
      }
    });
    await writeAudit({ action: `dispute.${to}`, actorId: me, target: id, details: { quoteId, note: text } });
    return { id, status: to };
  }

  @Get("jobs")
  @Can("jobs.view")
  async jobs(@Query("technicianId") technicianId?: string, @Query("from") from?: string, @Query("to") to?: string) {
    const date = (v?: string) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v) : undefined);
    const rows = await prisma.quote.findMany({ where: { status: "charged", ...(technicianId ? { technicianId } : {}),
      chargedAt: { ...(date(from) ? { gte: date(from) } : {}), ...(date(to) ? { lte: date(to) } : {}) } },
      orderBy: { chargedAt: "desc" }, take: 200, include: { request: { select: { code: true } } } });
    const who = await names(rows.map((q) => q.technicianId));
    const earned = new Map((await prisma.techWalletEntry.findMany({ where: { quoteId: { in: rows.map((q) => q.id) }, reason: "job_earning" } })).map((e) => [e.quoteId, e.change]));
    return rows.map((q) => ({ earningToman: earned.get(q.id) ?? null, id: q.id, requestCode: q.request.code, kind: q.kind, technicianId: q.technicianId, technicianName: q.technicianId ? who.get(q.technicianId) ?? null : null,
      credits: q.credits, tomanValue: q.tomanValue, offPercent: q.offPercent, payMethod: q.payMethod, chargedAt: q.chargedAt, chargedBy: q.chargedBy, refundedAt: q.refundedAt }));
  }
}
