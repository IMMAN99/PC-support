import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put, UseGuards } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { writeAudit } from "../audit/audit.js";
import { assertFreshSignIn } from "../auth/fresh.js";
import { isValidSheba, shebaLast4 } from "../credits/sheba.js";
import { Prisma } from "../generated/prisma/client.js";
import { sendEmail } from "../messaging/messaging.js";
import { readSettings } from "../policy/load.js";
import { holders, notify } from "../staff-messages/notify.js";
import { prisma } from "../prisma.js";
import { TechWalletGuard } from "../technicians/tech-work.js";
import { giftToman } from "./earnings.js";
import { addWalletLine, lockWallet, owedBehind, walletOf } from "./wallet.js";

const DAY_MS = 86_400_000;
const OPEN = ["requested", "prepared", "approved"] as const;

/** A technician's wallet with its lines, newest first (pay design §11). */
export async function walletView(technicianId: string, now = new Date()) {
  const s = await readSettings();
  const w = await walletOf(prisma, technicianId, now);
  const rows = await prisma.techWalletEntry.findMany({ where: { technicianId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200 });
  const quoteIds = rows.map((r) => r.quoteId).filter((x): x is string => !!x);
  const quotes = await prisma.quote.findMany({ where: { id: { in: quoteIds } }, select: { id: true, tomanValue: true, request: { select: { code: true } }, dispute: { select: { status: true } } } });
  const q = new Map(quotes.map((x) => [x.id, x]));
  const gift = await giftToman(prisma, quoteIds, technicianId);
  const behind = new Set((await owedBehind(prisma, technicianId, now)).map((r) => r.quoteId));
  const reversed = new Set(rows.filter((r) => r.reason === "earning_reversal").map((r) => r.quoteId));
  return {
    available: w.available, waiting: w.waiting, owed: Math.max(0, -w.available),
    debtLimitToman: s["pay.debt_limit_toman"] as number, minWithdrawalToman: s["pay.min_withdrawal_toman"] as number,
    disputeHours: s["jobs.dispute_hours"] as number, shebaWaitDays: s["pay.sheba_wait_days"] as number,
    lines: rows.map((r) => {
      const quote = r.quoteId ? q.get(r.quoteId) : undefined;
      const live = r.reason === "job_earning" && !reversed.has(r.quoteId);
      const timed = live && (!!r.availableAt && r.availableAt > now || quote?.dispute?.status === "open");
      const owed = live && behind.has(r.quoteId ?? "");
      // the share is floor(value × percent / 100) with a whole percent, so from 100 Toman up exactly one percent fits
      const value = (quote?.tomanValue ?? 0) + (gift.get(r.quoteId ?? "") ?? 0);
      const percent = r.reason === "job_earning" && value >= 100 ? Math.ceil(r.change * 100 / value) : null;
      return { id: r.id, at: r.createdAt, change: r.change, reason: r.reason, requestCode: quote?.request.code ?? null, availableAt: r.availableAt, waiting: timed || owed, ...(owed && !timed ? { waitingFor: "repayment" as const } : {}), percent };
    }),
  };
}

/** Who left takes out the whole rest, however little: nothing more comes to reach the minimum with. */
const minimumFor = async (user: { id: string; role?: string | null }, min: number) => (user.role === "customer" ? Math.max(1, Math.min(min, (await walletOf(prisma, user.id)).available)) : min);

@Controller("technician/wallet")
@UseGuards(TechWalletGuard)
export class TechnicianWalletController {
  @Get()
  async mine(@Session() s: UserSession) {
    const u = await prisma.user.findUniqueOrThrow({ where: { id: s.user.id }, select: { payoutSheba: true, payoutShebaHolder: true, payoutShebaChangedAt: true } });
    const view = await walletView(s.user.id);
    const p = await prisma.techPayout.findFirst({ where: { technicianId: s.user.id, status: { in: [...OPEN] } } });
    return {
      ...view, minWithdrawalToman: await minimumFor(s.user as never, view.minWithdrawalToman),
      sheba: u.payoutSheba ? { last4: shebaLast4(u.payoutSheba), holder: u.payoutShebaHolder, changedAt: u.payoutShebaChangedAt } : null,
      payout: p ? { id: p.id, amountToman: p.amountToman, status: p.status, createdAt: p.createdAt } : null,
    };
  }

  /** Only the technician sets their own bank account; a change locks withdrawals for pay.sheba_wait_days. */
  @Put("sheba")
  @HttpCode(200)
  async sheba(@Session() s: UserSession, @Body() b: { sheba?: unknown; holder?: unknown }) {
    assertFreshSignIn(s);
    const sheba = typeof b?.sheba === "string" ? b.sheba.replace(/\s+/g, "").toUpperCase() : "";
    if (!isValidSheba(sheba)) throw new BadRequestException("INVALID_SHEBA");
    const holder = typeof b?.holder === "string" ? b.holder.trim() : "";
    if (holder.length < 3 || holder.length > 80) throw new BadRequestException("INVALID_HOLDER");
    await prisma.user.update({ where: { id: s.user.id }, data: { payoutSheba: sheba, payoutShebaHolder: holder, payoutShebaChangedAt: new Date() } });
    await writeAudit({ action: "wallet.sheba_changed", actorId: s.user.id, target: s.user.id, details: { last4: shebaLast4(sheba) } });
    // Not awaited, and the change is already audited: a failed notice must not make the answer an error.
    sendEmail(s.user.email, "حساب بانکی کیف پولت عوض شد", "حساب بانکی کیف پول تو در پشتیبان پی‌سی عوض شد. اگر این کار را خودت نکردی، همین حالا رمز عبورت را عوض کن و به ما خبر بده.")
      .catch(() => console.error("bank account change notice failed"));
    return { last4: shebaLast4(sheba), holder };
  }

  @Post("withdrawals")
  @HttpCode(201)
  async withdraw(@Session() s: UserSession, @Body() b: { amountToman?: unknown }) {
    const me = s.user.id;
    const amount = b?.amountToman;
    const set = await readSettings();
    if (!Number.isInteger(amount) || (amount as number) < await minimumFor(s.user as never, set["pay.min_withdrawal_toman"] as number) || (amount as number) > 2_000_000_000) throw new BadRequestException("BELOW_MINIMUM");
    try {
      const p = await prisma.$transaction(async (tx) => {
        await lockWallet(tx, me);
        const u = await tx.user.findUniqueOrThrow({ where: { id: me }, select: { payoutSheba: true, payoutShebaHolder: true, payoutShebaChangedAt: true } });
        if (!u.payoutSheba || !u.payoutShebaHolder) throw new ConflictException("NO_SHEBA");
        if (!u.payoutShebaChangedAt || u.payoutShebaChangedAt.getTime() > Date.now() - (set["pay.sheba_wait_days"] as number) * DAY_MS) throw new ConflictException("SHEBA_TOO_NEW");
        if (await tx.techPayout.count({ where: { technicianId: me, status: { in: [...OPEN] } } })) throw new ConflictException("PAYOUT_OPEN");
        if ((amount as number) > (await walletOf(tx, me)).available) throw new ConflictException("NOT_ENOUGH_BALANCE");
        const row = await tx.techPayout.create({ data: { technicianId: me, amountToman: amount as number, sheba: u.payoutSheba, shebaHolder: u.payoutShebaHolder } });
        await addWalletLine(tx, { technicianId: me, change: -(amount as number), reason: "payout_hold", payoutId: row.id });
        await notify(tx, "payout_prepare", row.id, await holders(tx, "payouts.prepare", { technicianId: me, status: "requested" }), { by: me });
        return row;
      });
      await writeAudit({ action: "payout.requested", actorId: me, target: p.id, details: { amountToman: p.amountToman, shebaLast4: shebaLast4(p.sheba) } });
      return { id: p.id, status: p.status, amountToman: p.amountToman };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new ConflictException("PAYOUT_OPEN");
      throw e;
    }
  }

  @Post("withdrawals/:id/cancel")
  @HttpCode(200)
  async cancel(@Session() s: UserSession, @Param("id", ParseUUIDPipe) id: string) {
    const p = await prisma.techPayout.findUnique({ where: { id } });
    if (!p || p.technicianId !== s.user.id) throw new NotFoundException("PAYOUT_NOT_FOUND");
    await endPayout(id, ["requested"], { status: "cancelled" });
    await writeAudit({ action: "payout.cancelled", actorId: s.user.id, target: id, details: { amountToman: p.amountToman } });
    return { id, status: "cancelled" };
  }
}

/** Ends an open payout without paying it: guarded status change, then the hold goes back to the wallet. */
export async function endPayout(id: string, from: ("requested" | "prepared" | "approved")[], data: Prisma.TechPayoutUpdateManyMutationInput, actorId?: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const p = await tx.techPayout.findUniqueOrThrow({ where: { id } });
    await lockWallet(tx, p.technicianId);
    const won = await tx.techPayout.updateMany({ where: { id, status: { in: from } }, data });
    if (won.count !== 1) throw new ConflictException("STATUS_CHANGED");
    await addWalletLine(tx, { technicianId: p.technicianId, change: p.amountToman, reason: "payout_release", payoutId: id, actorId });
  });
}
