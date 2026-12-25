import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Param, Post, Req, UseGuards } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { writeAudit } from "../audit/audit.js";
import { assertCan, Can } from "../policy/can.decorator.js";
import { skipOf } from "../policy/skip.js";
import { prisma } from "../prisma.js";
import { latinDigits } from "../requests/rules.js";
import { ApprovedTechnicianGuard } from "../technicians/approved.guard.js";
import { addWalletLine, lockWallet, walletOf } from "../wallet/wallet.js";

type AdminReq = Request & { session: { user: { id: string } } };

/** A technician's wallet lines shown as debt (Toman; + owed, − repaid) with their request codes (design §6.4.1). */
async function debtOf(technicianId: string) {
  const rows = await prisma.techWalletEntry.findMany({ where: { technicianId, reason: { in: ["direct_job_share", "dispute_refund", "repayment"] } }, orderBy: { createdAt: "asc" } });
  const quotes = await prisma.quote.findMany({ where: { id: { in: rows.map((r) => r.quoteId).filter((x): x is string => !!x) } }, include: { request: { select: { code: true } } } });
  const code = new Map(quotes.map((q) => [q.id, q.request.code]));
  return {
    balanceToman: Math.max(0, -(await walletOf(prisma, technicianId)).available),
    lines: rows.map((r) => ({ reason: r.reason, change: -r.change, requestCode: r.quoteId ? code.get(r.quoteId) ?? null : null, bankRef: r.bankRef, createdAt: r.createdAt })),
  };
}

@Controller("technician/debt")
@UseGuards(ApprovedTechnicianGuard)
export class TechnicianDebtController {
  @Get()
  mine(@Session() s: UserSession) { return debtOf(s.user.id); }
}

@Controller("admin/debts")
@AdminOnly()
export class AdminDebtsController {
  @Get()
  @Can("wallets.view")
  async list() {
    const ids = (await prisma.techWalletEntry.groupBy({ by: ["technicianId"] })).map((s) => s.technicianId);
    const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    const name = new Map(users.map((u) => [u.id, u.name]));
    const rows = await Promise.all(ids.map(async (id) => ({ technicianId: id, name: name.get(id) ?? null, balanceToman: Math.max(0, -(await walletOf(prisma, id)).available) })));
    return rows
      .sort((a, b) => Number(b.balanceToman !== 0) - Number(a.balanceToman !== 0) || b.balanceToman - a.balanceToman);
  }

  @Get(":technicianId")
  @Can("wallets.view")
  one(@Param("technicianId") technicianId: string) { return debtOf(technicianId); }

  /** Finance records money a technician paid back (bank reference required); never more than is owed. */
  @Post(":technicianId/repayment")
  @Can("debts.record")
  @HttpCode(201)
  async repayment(@Param("technicianId") technicianId: string, @Body() b: { amountToman?: unknown; bankRef?: unknown; note?: unknown }, @Req() req: AdminReq) {
    await assertCan(req.session.user.id, "debts.record", { technicianId }, skipOf(req), technicianId);
    const amount = b?.amountToman;
    const bankRef = typeof b?.bankRef === "string" ? latinDigits(b.bankRef).replace(/\s+/g, "").toUpperCase() : ""; // one spelling, so the same transfer is recognised
    if (!Number.isInteger(amount) || (amount as number) < 1 || (amount as number) > 1_000_000_000 || bankRef.length < 4 || bankRef.length > 40) throw new BadRequestException("INVALID_REPAYMENT");
    const note = typeof b?.note === "string" ? b.note.trim().slice(0, 500) || null : null;
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`bankref:${bankRef}`}))`;
      if (await tx.techWalletEntry.count({ where: { reason: "repayment", bankRef: { equals: bankRef, mode: "insensitive" } } })) throw new ConflictException("BANK_REF_USED");
      await lockWallet(tx, technicianId);
      const owed = Math.max(0, -(await walletOf(tx, technicianId)).available);
      if ((amount as number) > owed) throw new ConflictException("MORE_THAN_OWED");
      if ((amount as number) < 1000 && amount !== owed) throw new BadRequestException("INVALID_REPAYMENT"); // small sums only to clear the last bit
      await addWalletLine(tx, { technicianId, change: amount as number, reason: "repayment", bankRef, note, actorId: req.session.user.id });
    });
    await writeAudit({ action: "debt.repayment", actorId: req.session.user.id, target: technicianId, details: { amountToman: amount as number, bankRef } });
    return debtOf(technicianId);
  }
}
