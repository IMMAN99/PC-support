import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, HttpException, NotFoundException, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { openFirst } from "../admin/open-first.js";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { writeAudit } from "../audit/audit.js";
import { assertFreshSignIn } from "../auth/fresh.js";
import { config } from "../config.js";
import { CustomerGuard } from "../customers/customer.guard.js";
import { assertCan, Can } from "../policy/can.decorator.js";
import { skipOf } from "../policy/skip.js";
import { Prisma, type CashoutStatus } from "../generated/prisma/client.js";
import { holders, notify } from "../staff-messages/notify.js";
import { prisma } from "../prisma.js";
import { holdCashable, releaseHold } from "./ledger.js";
import { isValidSheba, maskPhone, shebaLast4, shownName } from "./sheba.js";

type AdminReq = Request & { session: { user: { id: string } } };
const DAY_MS = 86_400_000;
const STATUSES: CashoutStatus[] = ["requested", "prepared", "approved", "paid", "rejected", "cancelled"];
const text = (v: unknown, code: string, min = 3, max = 100) => {
  if (typeof v !== "string" || v.trim().length < min || v.trim().length > max) throw new BadRequestException(code);
  return v.trim();
};

/** Ends an open cash-out and gives its credits back, guarded on the status it was read in. */
async function endWithRelease(id: string, from: CashoutStatus[], data: Prisma.CashoutUpdateManyMutationInput) {
  await prisma.$transaction(async (tx) => {
    const won = await tx.cashout.updateMany({ where: { id, status: { in: from } }, data });
    if (won.count !== 1) throw new ConflictException("STATUS_CHANGED");
    await releaseHold(tx, id);
  });
}

/** Customers cash out refunded credit to their own Sheba (design §10 rules 9–13). */
@Controller("customer/cashouts")
@UseGuards(CustomerGuard)
export class CustomerCashoutsController {
  @Post()
  @HttpCode(201)
  async request(@Session() s: UserSession, @Body() b: { credits?: unknown; sheba?: unknown; holderName?: unknown }) {
    assertFreshSignIn(s);
    const userId = s.user.id;
    if (typeof b?.credits !== "number" || !Number.isInteger(b.credits) || b.credits < 1) throw new BadRequestException("INVALID_CREDITS");
    const sheba = typeof b.sheba === "string" ? b.sheba.replace(/\s+/g, "").toUpperCase() : "";
    if (!isValidSheba(sheba)) throw new BadRequestException("INVALID_SHEBA");
    const holderName = text(b.holderName, "HOLDER_NAME_REQUIRED");
    if (await prisma.cashout.count({ where: { userId, createdAt: { gte: new Date(Date.now() - DAY_MS) } } }) >= config.cashoutsPerCustomerPerDay) throw new HttpException("TOO_MANY_CASHOUTS", 429);
    const id = randomUUID();
    try {
      const c = await prisma.$transaction(async (tx) => {
        const { amountToman } = await holdCashable(tx, userId, b.credits as number, id);
        await notify(tx, "cashout_prepare", id, await holders(tx, "cashouts.prepare", { customerId: s.user.id }));
        return tx.cashout.create({ data: { id, userId, credits: b.credits as number, amountToman, sheba, holderName } });
      });
      await writeAudit({ action: "cashout.requested", actorId: userId, target: id, details: { credits: c.credits, amountToman: c.amountToman, shebaLast4: shebaLast4(sheba) } });
      return { id, status: c.status, credits: c.credits, amountToman: c.amountToman };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ConflictException("OPEN_CASHOUT_EXISTS");
      throw e;
    }
  }

  @Post(":id/cancel")
  @HttpCode(200)
  async cancel(@Session() s: UserSession, @Param("id", ParseUUIDPipe) id: string) {
    const c = await prisma.cashout.findUnique({ where: { id } });
    if (!c || c.userId !== s.user.id) throw new NotFoundException("CASHOUT_NOT_FOUND");
    if (c.status !== "requested") throw new ConflictException("STATUS_CHANGED");
    await endWithRelease(id, ["requested"], { status: "cancelled" });
    await writeAudit({ action: "cashout.cancelled", actorId: s.user.id, target: id, details: { shebaLast4: shebaLast4(c.sheba) } });
    return { id, status: "cancelled" };
  }
}

/** Finance side: the full Sheba is shown only here (cashouts.view). */
@Controller("admin/cashouts")
@AdminOnly()
export class AdminCashoutsController {
  @Get()
  @Can("cashouts.view")
  async list(@Query("status") status?: string, @Query("take") take?: string) {
    const rows = await openFirst(STATUSES, ["requested", "prepared", "approved"], { status, take }, (p) => prisma.cashout.findMany({ ...p,
      include: { user: { select: { name: true, phoneNumber: true } } } }));
    return rows.map(({ user, ...c }) => ({ ...c, customerName: shownName(user), customerPhone: maskPhone(user?.phoneNumber) }));
  }

  @Post(":id/prepare")
  @Can("cashouts.prepare")
  @HttpCode(200)
  async prepare(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    const c = await this.load(id, "requested"), me = req.session.user.id;
    await assertCan(me, "cashouts.prepare", { customerId: c.userId }, skipOf(req), id);
    await this.step(id, "requested", { status: "prepared", preparedBy: me },
      async (tx) => notify(tx, "cashout_approve", id, await holders(tx, "cashouts.approve", { customerId: c.userId, preparedBy: me, amountToman: c.amountToman }), { by: me }));
    await writeAudit({ action: "cashout.prepared", actorId: req.session.user.id, target: id, details: { shebaLast4: shebaLast4(c.sheba) } });
    return { id, status: "prepared" };
  }

  @Post(":id/approve")
  @Can("cashouts.approve")
  @HttpCode(200)
  async approve(@Param("id", ParseUUIDPipe) id: string, @Req() req: AdminReq) {
    const c = await this.load(id, "prepared"), me = req.session.user.id;
    await assertCan(me, "cashouts.approve", { customerId: c.userId, preparedBy: c.preparedBy, amountToman: c.amountToman }, skipOf(req), id);
    await this.step(id, "prepared", { status: "approved", approvedBy: me },
      async (tx) => notify(tx, "cashout_pay", id, await holders(tx, "cashouts.mark_paid", { customerId: c.userId, approvedBy: me }), { by: me }));
    await writeAudit({ action: "cashout.approved", actorId: req.session.user.id, target: id, details: { amountToman: c.amountToman, shebaLast4: shebaLast4(c.sheba) } });
    return { id, status: "approved" };
  }

  @Post(":id/paid")
  @Can("cashouts.mark_paid")
  @HttpCode(200)
  async paid(@Param("id", ParseUUIDPipe) id: string, @Body() b: { bankRef?: unknown }, @Req() req: AdminReq) {
    const bankRef = text(b?.bankRef, "BANK_REF_REQUIRED", 3, 100);
    const c = await this.load(id, "approved");
    await assertCan(req.session.user.id, "cashouts.mark_paid", { customerId: c.userId, approvedBy: c.approvedBy }, skipOf(req), id);
    await this.step(id, "approved", { status: "paid", paidBy: req.session.user.id, bankRef }); // the hold entries are the final debit
    await writeAudit({ action: "cashout.paid", actorId: req.session.user.id, target: id, details: { amountToman: c.amountToman, shebaLast4: shebaLast4(c.sheba) } });
    return { id, status: "paid" };
  }

  /** Billing (preparer) or the finance manager (approver) may reject an open cash-out; the credits go back. */
  @Post(":id/reject")
  @Can("cashouts.view")
  @HttpCode(200)
  async reject(@Param("id", ParseUUIDPipe) id: string, @Body() b: { reason?: unknown }, @Req() req: AdminReq) {
    const reason = text(b?.reason, "REASON_REQUIRED", 3, 500);
    const me = req.session.user.id;
    const c = await prisma.cashout.findUnique({ where: { id } });
    if (!c) throw new NotFoundException("CASHOUT_NOT_FOUND");
    // the preparer may pull back only what is not yet approved; an approved one needs an approver
    let asApprover = false;
    const customerId = c.userId;
    try { await assertCan(me, "cashouts.prepare", { customerId, status: c.status }); }
    catch (e) { try { await assertCan(me, "cashouts.approve", { customerId }, skipOf(req), id); asApprover = true; } catch (e2) { throw customerId === me ? e2 : e; } }
    await endWithRelease(id, asApprover ? ["requested", "prepared", "approved"] : ["requested", "prepared"], { status: "rejected", rejectReason: reason });
    await writeAudit({ action: "cashout.rejected", actorId: me, target: id, details: { reason, shebaLast4: shebaLast4(c.sheba) } });
    return { id, status: "rejected" };
  }

  private async load(id: string, status: CashoutStatus) {
    const c = await prisma.cashout.findUnique({ where: { id } });
    if (!c) throw new NotFoundException("CASHOUT_NOT_FOUND");
    if (c.status !== status) throw new ConflictException("STATUS_CHANGED");
    return c;
  }
  private async step(id: string, from: CashoutStatus, data: Prisma.CashoutUpdateManyMutationInput, tell?: (tx: Prisma.TransactionClient) => Promise<void>) {
    await prisma.$transaction(async (tx) => {
      const won = await tx.cashout.updateMany({ where: { id, status: from }, data });
      if (won.count !== 1) throw new ConflictException("STATUS_CHANGED");
      await tell?.(tx);
    });
  }
}
