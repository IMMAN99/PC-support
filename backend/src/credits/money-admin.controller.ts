import { Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Query } from "@nestjs/common";
import { openFirst } from "../admin/open-first.js";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";
import { Can } from "../policy/can.decorator.js";
import type { PaymentStatus } from "../generated/prisma/client.js";
import { prisma } from "../prisma.js";
import { latinDigits } from "../requests/rules.js";
import { balanceOf } from "./ledger.js";
import { maskPhone, shownName } from "./sheba.js";

const PAY_STATUSES: PaymentStatus[] = ["created", "pending", "paid", "failed", "cancelled", "expired"];

/** Read-only money views for finance, billing and support. No Sheba here: that is cashouts.view only. */
@Controller("admin")
@AdminOnly()
export class MoneyAdminController {
  @Get("payments")
  @Can("payments.view")
  async payments(@Query("status") status?: string, @Query("take") take?: string) {
    const rows = await openFirst(PAY_STATUSES, ["created", "pending"], { status, take }, (p) => prisma.payment.findMany({ ...p,
      include: { user: { select: { name: true, phoneNumber: true } } } }));
    return rows.map(({ user, authority: _a, ...p }) => ({ ...p, customerName: shownName(user), customerPhone: maskPhone(user?.phoneNumber) }));
  }

  /** By name, or by the whole mobile number: the answer masks the number, so parts of it must not find anyone. In the body, never in the address. */
  @Post("credits/search")
  @OpenInside()
  @Can("balances.view")
  @HttpCode(200)
  async search(@Body() b: { q?: unknown }) {
    const term = typeof b?.q === "string" ? b.q.trim() : "";
    if (term.length < 3) return [];
    const users = await prisma.user.findMany({ where: { OR: [{ phoneNumber: latinDigits(term) }, ...(/\p{L}/u.test(term) ? [{ name: { contains: term, mode: "insensitive" as const } }] : [])] },
      take: 20, select: { id: true, name: true, phoneNumber: true } });
    return Promise.all(users.map(async (u) => ({ id: u.id, name: shownName(u), phone: maskPhone(u.phoneNumber), ...(await balanceOf(u.id)) })));
  }

  @Get("credits/:userId")
  @Can("balances.view")
  async customer(@Param("userId") userId: string) { // Better Auth user ids are not UUIDs
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, phoneNumber: true, isOwner: true, banned: true } });
    if (!u) throw new NotFoundException("CUSTOMER_NOT_FOUND");
    const lots = await prisma.creditLot.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
    const sums = await prisma.ledgerEntry.groupBy({ by: ["lotId"], where: { lotId: { in: lots.map((l) => l.id) } }, _sum: { change: true } });
    const left = new Map(sums.map((s) => [s.lotId, s._sum.change ?? 0]));
    const [balance, ledger, adjustments, cashouts] = await Promise.all([
      balanceOf(userId),
      prisma.ledgerEntry.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 100, select: { createdAt: true, change: true, reason: true, note: true, lotId: true } }),
      prisma.creditAdjustment.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 50 }),
      prisma.cashout.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, credits: true, amountToman: true, status: true, createdAt: true } }),
    ]);
    return { id: u.id, name: shownName(u), phone: maskPhone(u.phoneNumber), isOwner: u.isOwner, banned: !!u.banned, ...balance,
      lots: lots.map((l) => ({ id: l.id, source: l.source, credits: l.credits, remaining: left.get(l.id) ?? 0, tomanPerCredit: l.tomanPerCredit, expiresAt: l.expiresAt, createdAt: l.createdAt })),
      ledger, adjustments, cashouts };
  }
}
