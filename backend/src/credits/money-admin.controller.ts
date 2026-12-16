import { Controller, Get, NotFoundException, Param, Query } from "@nestjs/common";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { Can } from "../policy/can.decorator.js";
import type { PaymentStatus } from "../generated/prisma/client.js";
import { prisma } from "../prisma.js";
import { balanceOf } from "./ledger.js";
import { maskPhone } from "./sheba.js";

const PAY_STATUSES: PaymentStatus[] = ["created", "pending", "paid", "failed", "cancelled", "expired"];

/** Read-only money views for finance, billing and support. No Sheba here: that is cashouts.view only. */
@Controller("admin")
@AdminOnly()
export class MoneyAdminController {
  @Get("payments")
  @Can("payments.view")
  async payments(@Query("status") status?: string) {
    const rows = await prisma.payment.findMany({ where: PAY_STATUSES.includes(status as PaymentStatus) ? { status: status as PaymentStatus } : {},
      orderBy: { createdAt: "desc" }, take: 200, include: { user: { select: { name: true, phoneNumber: true } } } });
    return rows.map(({ user, authority: _a, ...p }) => ({ ...p, customerName: user?.name ?? null, customerPhone: maskPhone(user?.phoneNumber) }));
  }

  @Get("credits")
  @Can("balances.view")
  async search(@Query("q") q?: string) {
    const term = (q ?? "").trim();
    if (term.length < 3) return [];
    const users = await prisma.user.findMany({ where: { role: "customer", OR: [{ name: { contains: term, mode: "insensitive" } }, { phoneNumber: { contains: term } }] },
      take: 20, select: { id: true, name: true, phoneNumber: true } });
    return Promise.all(users.map(async (u) => ({ id: u.id, name: u.name, phone: maskPhone(u.phoneNumber), ...(await balanceOf(u.id)) })));
  }

  @Get("credits/:userId")
  @Can("balances.view")
  async customer(@Param("userId") userId: string) { // Better Auth user ids are not UUIDs
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, phoneNumber: true, role: true } });
    if (!u || u.role !== "customer") throw new NotFoundException("CUSTOMER_NOT_FOUND");
    const lots = await prisma.creditLot.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
    const sums = await prisma.ledgerEntry.groupBy({ by: ["lotId"], where: { lotId: { in: lots.map((l) => l.id) } }, _sum: { change: true } });
    const left = new Map(sums.map((s) => [s.lotId, s._sum.change ?? 0]));
    const [balance, ledger, adjustments, cashouts] = await Promise.all([
      balanceOf(userId),
      prisma.ledgerEntry.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 100, select: { createdAt: true, change: true, reason: true, note: true, lotId: true } }),
      prisma.creditAdjustment.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 50 }),
      prisma.cashout.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, credits: true, amountToman: true, status: true, createdAt: true } }),
    ]);
    return { id: u.id, name: u.name, phone: maskPhone(u.phoneNumber), ...balance,
      lots: lots.map((l) => ({ id: l.id, source: l.source, credits: l.credits, remaining: left.get(l.id) ?? 0, tomanPerCredit: l.tomanPerCredit, expiresAt: l.expiresAt, createdAt: l.createdAt })),
      ledger, adjustments, cashouts };
  }
}
