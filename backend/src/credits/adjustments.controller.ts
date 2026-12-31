import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { writeAudit } from "../audit/audit.js";
import { assertCan, Can } from "../policy/can.decorator.js";
import { loadEnv, loadPerson, readSettings } from "../policy/load.js";
import { settle, skipOf } from "../policy/skip.js";
import { holders, notify } from "../staff-messages/notify.js";
import type { Prisma } from "../generated/prisma/client.js";
import { prisma } from "../prisma.js";
import { addLot, lockUser, takeBack, takeGift } from "./ledger.js";

type AdminReq = Request & { session: { user: { id: string } } };
const MONTH_MS = 30 * 86_400_000;
const reasonOf = (v: unknown) => { if (typeof v !== "string" || v.trim().length < 3) throw new BadRequestException("REASON_REQUIRED"); return v.trim().slice(0, 500); };

/** What this customer was given in the last 30 days; the limit counts the sum. */
const approvedLately = async (tx: Prisma.TransactionClient, userId: string | null, kind: "refund" | "goodwill") =>
  (await tx.creditAdjustment.aggregate({ where: { userId, kind, status: "approved", decidedAt: { gte: new Date(Date.now() - MONTH_MS) } }, _sum: { credits: true } }))._sum.credits ?? 0;

/** Billing prepares, the finance manager approves (MD above the limits); never the same person (design §10 rules 6–8). */
@Controller("admin/adjustments")
@AdminOnly()
export class AdjustmentsController {
  @Get()
  @Can("balances.view")
  async list(@Query("status") status?: string) {
    const where = status === "prepared" || status === "approved" || status === "rejected" ? { status: status as "prepared" | "approved" | "rejected" } : {};
    const [rows, s] = await Promise.all([prisma.creditAdjustment.findMany({ where, orderBy: { createdAt: "desc" }, take: 200 }), readSettings()]);
    // the company pays the technician's share on gift credit (wallet/earnings.ts), at most with both bonuses
    const percent = (s["pay.share_percent"] as number) + (s["pay.senior_bonus_percent"] as number) + (s["pay.night_bonus_percent"] as number);
    return rows.map((a) => ({ ...a, maxCostToman: a.kind === "goodwill" ? Math.floor(a.credits * (s["credits.toman"] as number) * percent / 100) : null }));
  }

  @Post()
  @Can("adjustments.prepare")
  @HttpCode(201)
  async prepare(@Body() b: { userId?: unknown; kind?: unknown; credits?: unknown; reason?: unknown; sourceLotId?: unknown }, @Req() req: AdminReq) {
    if (b?.kind !== "goodwill" && b?.kind !== "refund") throw new BadRequestException("INVALID_KIND");
    if (typeof b.credits !== "number" || !Number.isInteger(b.credits) || b.credits < 1 || b.credits > 3000) throw new BadRequestException("INVALID_CREDITS");
    const reason = reasonOf(b.reason);
    const customer = typeof b.userId === "string" ? await prisma.user.findUnique({ where: { id: b.userId }, select: { id: true } }) : null;
    if (!customer) throw new NotFoundException("CUSTOMER_NOT_FOUND");
    await assertCan(req.session.user.id, "adjustments.prepare", { customerId: customer.id }, skipOf(req), customer.id);
    let tomanPerCredit = 0, sourceLotId: string | null = null;
    if (b.kind === "refund") {
      // a refund always names the purchase it gives back, and copies its price: cashable credit never exceeds money paid
      if (typeof b.sourceLotId !== "string") throw new BadRequestException("SOURCE_LOT_REQUIRED");
      const lot = await prisma.creditLot.findFirst({ where: { id: b.sourceLotId, userId: customer.id, source: "purchase" } });
      if (!lot) throw new NotFoundException("SOURCE_LOT_NOT_FOUND");
      const used = await prisma.creditAdjustment.aggregate({ where: { sourceLotId: lot.id, kind: "refund", status: { in: ["prepared", "approved"] } }, _sum: { credits: true } });
      if ((used._sum.credits ?? 0) + b.credits > lot.credits) throw new ConflictException("REFUND_EXCEEDS_LOT");
      tomanPerCredit = lot.tomanPerCredit;
      sourceLotId = lot.id;
    }
    const kind = b.kind, credits = b.credits, preparedBy = req.session.user.id;
    const a = await prisma.$transaction(async (tx) => {
      const a = await tx.creditAdjustment.create({ data: { userId: customer.id, kind, credits, reason, sourceLotId, tomanPerCredit, preparedBy } });
      await notify(tx, "adjustment_approve", a.id, await holders(tx, "adjustments.approve", { customerId: customer.id, preparedBy, kind, credits, recentCredits: await approvedLately(tx, customer.id, kind) }), { by: preparedBy });
      return a;
    });
    await writeAudit({ action: "credits.adjustment_prepared", actorId: req.session.user.id, target: a.id, details: { kind: a.kind, credits: a.credits, userId: customer.id } });
    return a;
  }

  @Post(":id/approve")
  @Can("adjustments.approve")
  @HttpCode(200)
  async approve(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    const a = await this.load(id);
    const me = req.session.user.id;
    const [person, env] = await Promise.all([loadPerson(me), loadEnv()]);
    await prisma.$transaction(async (tx) => {
      if (a.userId) await lockUser(tx, a.userId); // one approval per customer at a time, so the 30-day sum is always current
      await settle(tx, { person, env, action: "adjustments.approve", skip: skipOf(req), target: id, records: [{ customerId: a.userId, preparedBy: a.preparedBy, kind: a.kind, credits: a.credits, recentCredits: await approvedLately(tx, a.userId, a.kind) }] });
      const won = await tx.creditAdjustment.updateMany({ where: { id, status: "prepared" }, data: { status: "approved", approvedBy: me, decidedAt: new Date() } });
      if (won.count !== 1) throw new ConflictException("STATUS_CHANGED");
      if (a.userId && a.kind === "refund" && a.sourceLotId) {
        await takeBack(tx, { userId: a.userId, lotId: a.sourceLotId, credits: a.credits, actorId: me, note: "بازپرداخت به اعتبار" });
        await takeGift(tx, { userId: a.userId, lotId: a.sourceLotId, credits: a.credits, actorId: me });
      }
      if (a.userId) await addLot(tx, { userId: a.userId, source: a.kind, credits: a.credits, tomanPerCredit: a.tomanPerCredit, adjustmentId: id, actorId: me, reason: "adjustment" });
    });
    await writeAudit({ action: "credits.adjustment_approved", actorId: me, target: id, details: { kind: a.kind, credits: a.credits } });
    return { id, status: "approved" };
  }

  @Post(":id/reject")
  @Can("adjustments.approve")
  @HttpCode(200)
  async reject(@Param("id", ParseUUIDPipe) id: string, @Body() b: { reason?: unknown }, @Req() req: AdminReq) {
    const reason = reasonOf(b?.reason);
    await assertCan(req.session.user.id, "adjustments.approve", { customerId: (await this.load(id)).userId }, skipOf(req), id);
    const won = await prisma.creditAdjustment.updateMany({ where: { id, status: "prepared" }, data: { status: "rejected", approvedBy: req.session.user.id, decidedAt: new Date(), rejectReason: reason } });
    if (won.count !== 1) { await this.load(id); throw new ConflictException("STATUS_CHANGED"); }
    await writeAudit({ action: "credits.adjustment_rejected", actorId: req.session.user.id, target: id, details: { reason } });
    return { id, status: "rejected" };
  }

  private async load(id: string) {
    const a = await prisma.creditAdjustment.findUnique({ where: { id } });
    if (!a) throw new NotFoundException("ADJUSTMENT_NOT_FOUND");
    if (a.status !== "prepared") throw new ConflictException("STATUS_CHANGED");
    return a;
  }
}
