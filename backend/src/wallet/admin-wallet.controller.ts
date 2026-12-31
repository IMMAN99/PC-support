import { BadRequestException as BadRequest, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { openFirst } from "../admin/open-first.js";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { writeAudit } from "../audit/audit.js";
import { shebaLast4 } from "../credits/sheba.js";
import type { PayoutStatus, Prisma } from "../generated/prisma/client.js";
import { assertCan, Can } from "../policy/can.decorator.js";
import { skipOf } from "../policy/skip.js";
import { holders, notify } from "../staff-messages/notify.js";
import { prisma } from "../prisma.js";
import { endPayout, walletView } from "./technician-wallet.controller.js";
import { walletOf, workMoneyOpen } from "./wallet.js";

type AdminReq = Request & { session: { user: { id: string } } };
const STATUSES: PayoutStatus[] = ["requested", "prepared", "approved", "paid", "rejected", "cancelled"];

/** Every technician wallet, owed first (pay design §11). No bank details here. */
@Controller("admin/wallets")
@AdminOnly()
export class AdminWalletsController {
  @Get()
  @Can("wallets.view")
  async list() {
    const ids = (await prisma.techWalletEntry.groupBy({ by: ["technicianId"] })).map((g) => g.technicianId);
    const name = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, role: true } })).map((u) => [u.id, u]));
    const rows = await Promise.all(ids.map(async (id) => {
      const w = await walletOf(prisma, id);
      return { technicianId: id, name: name.get(id)?.name ?? null, available: w.available, waiting: w.waiting, owed: Math.max(0, -w.available),
        former: name.get(id)?.role === "customer" && await workMoneyOpen(prisma, id) }; // left the office; the portal offers help at the desk
    }));
    return rows.sort((a, b) => b.owed - a.owed || b.available - a.available);
  }

  @Get(":technicianId")
  @Can("wallets.view")
  async one(@Param("technicianId") technicianId: string) {
    const u = await prisma.user.findUnique({ where: { id: technicianId }, select: { name: true } });
    return { technicianId, name: u?.name ?? null, ...await walletView(technicianId) };
  }
}

/** Technician withdrawals: billing prepares, finance approves (MD above limits.payout_toman), billing marks paid (rule 10). */
@Controller("admin/payouts")
@AdminOnly()
export class AdminPayoutsController {
  @Get()
  @Can("payouts.view")
  async list(@Query("status") status?: string, @Query("take") take?: string) {
    const rows = await openFirst(STATUSES, ["requested", "prepared", "approved"], { status, take }, (p) => prisma.techPayout.findMany(p));
    const ids = rows.map((r) => r.technicianId);
    const name = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    // the people who release the money see when the technician's work was stopped
    const stage = new Map((await prisma.technicianApplication.findMany({ where: { userId: { in: ids } }, select: { userId: true, status: true } })).map((a) => [a.userId, a.status]));
    return rows.map((r) => ({ ...r, technicianName: name.get(r.technicianId) ?? null, technicianStatus: stage.get(r.technicianId) ?? null }));
  }

  @Post(":id/prepare")
  @Can("payouts.prepare")
  @HttpCode(200)
  async prepare(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    const p = await this.load(id, "requested"), me = req.session.user.id;
    await assertCan(req.session.user.id, "payouts.prepare", { technicianId: p.technicianId, status: p.status }, skipOf(req), id);
    await this.step(id, "requested", { status: "prepared", preparedBy: me },
      async (tx) => notify(tx, "payout_approve", id, await holders(tx, "payouts.approve", { preparedBy: me, amountToman: p.amountToman, technicianId: p.technicianId }), { by: me }));
    await writeAudit({ action: "payout.prepared", actorId: req.session.user.id, target: id, details: { amountToman: p.amountToman, shebaLast4: shebaLast4(p.sheba) } });
    return { id, status: "prepared" };
  }

  @Post(":id/approve")
  @Can("payouts.approve")
  @HttpCode(200)
  async approve(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    const p = await this.load(id, "prepared"), me = req.session.user.id;
    await assertCan(req.session.user.id, "payouts.approve", { preparedBy: p.preparedBy, amountToman: p.amountToman, technicianId: p.technicianId }, skipOf(req), id);
    await this.step(id, "prepared", { status: "approved", approvedBy: me },
      async (tx) => notify(tx, "payout_pay", id, await holders(tx, "payouts.mark_paid", { approvedBy: me, technicianId: p.technicianId }), { by: me }));
    await writeAudit({ action: "payout.approved", actorId: req.session.user.id, target: id, details: { amountToman: p.amountToman, shebaLast4: shebaLast4(p.sheba) } });
    return { id, status: "approved" };
  }

  @Post(":id/paid")
  @Can("payouts.mark_paid")
  @HttpCode(200)
  async paid(@Param("id", ParseUUIDPipe) id: string, @Body() b: { bankRef?: unknown }, @Req() req: AdminReq) {
    const bankRef = typeof b?.bankRef === "string" ? b.bankRef.trim() : "";
    if (bankRef.length < 4 || bankRef.length > 40) throw new BadRequest("BANK_REF_REQUIRED");
    const p = await this.load(id, "approved");
    await assertCan(req.session.user.id, "payouts.mark_paid", { approvedBy: p.approvedBy, technicianId: p.technicianId }, skipOf(req), id);
    await this.step(id, "approved", { status: "paid", paidBy: req.session.user.id, bankRef }); // the hold line is the final debit
    await writeAudit({ action: "payout.paid", actorId: req.session.user.id, target: id, details: { amountToman: p.amountToman, bankRef, shebaLast4: shebaLast4(p.sheba) } });
    return { id, status: "paid" };
  }

  /** Billing (preparer) or finance (approver) may reject an open payout; the money goes back to the wallet. Same shape as cash-outs. */
  @Post(":id/reject")
  @Can("payouts.view")
  @HttpCode(200)
  async reject(@Param("id", ParseUUIDPipe) id: string, @Body() b: { reason?: unknown }, @Req() req: AdminReq) {
    const reason = typeof b?.reason === "string" ? b.reason.trim() : "";
    if (reason.length < 3 || reason.length > 300) throw new BadRequest("REASON_REQUIRED");
    const me = req.session.user.id;
    const p = await prisma.techPayout.findUnique({ where: { id } });
    if (!p) throw new NotFoundException("PAYOUT_NOT_FOUND");
    // the preparer may pull back only what is not yet approved; an approved one needs an approver
    let asApprover = false;
    try { await assertCan(me, "payouts.prepare", { status: p.status, technicianId: p.technicianId }); }
    catch (e) { try { await assertCan(me, "payouts.approve", { technicianId: p.technicianId }); asApprover = true; } catch { throw e; } }
    await endPayout(id, asApprover ? ["requested", "prepared", "approved"] : ["requested", "prepared"], { status: "rejected", rejectReason: reason }, me);
    await writeAudit({ action: "payout.rejected", actorId: me, target: id, details: { reason, amountToman: p.amountToman } });
    return { id, status: "rejected" };
  }

  private async load(id: string, status: PayoutStatus) {
    const p = await prisma.techPayout.findUnique({ where: { id } });
    if (!p) throw new NotFoundException("PAYOUT_NOT_FOUND");
    if (p.status !== status) throw new ConflictException("STATUS_CHANGED");
    return p;
  }
  private async step(id: string, from: PayoutStatus, data: Prisma.TechPayoutUpdateManyMutationInput, tell?: (tx: Prisma.TransactionClient) => Promise<void>) {
    await prisma.$transaction(async (tx) => {
      const won = await tx.techPayout.updateMany({ where: { id, status: from }, data });
      if (won.count !== 1) throw new ConflictException("STATUS_CHANGED");
      await tell?.(tx);
    });
  }
}
