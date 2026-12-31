import { BadRequestException, Body, ConflictException, ForbiddenException, Controller, Get, HttpCode, HttpException, NotFoundException, Param, Post, Query, Res, ServiceUnavailableException, UseGuards } from "@nestjs/common";
import { AllowAnonymous, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Response } from "express";
import { config } from "../config.js";
import { readSettings } from "../policy/load.js";
import { prisma } from "../prisma.js";
import { balanceOf, lockUser } from "../credits/ledger.js";
import { assertShown, creditToman, planPrice, PLANS, priceFor, type PlanKey } from "../credits/pricing.js";
import { assertFree, runningCode, takeCode } from "../codes/codes.js";
import { onceKey } from "../jobs/jobs.js";
import { upgradeQueued } from "../plans/plans.js";
import { shebaLast4 } from "../credits/sheba.js";
import { CustomerGuard } from "../customers/customer.guard.js";
import { gateway, type FakeGateway } from "./gateway.js";
import { settlePayment } from "./settle.js";

const DAY_MS = 86_400_000;

/** Buying credits (design: claude/Poshtiban_PC_Credits_Payments_Design.md §10 rules 1–5). */
@Controller("customer")
@UseGuards(CustomerGuard)
export class CustomerPaymentsController {
  @Post("payments")
  @HttpCode(201)
  async start(@Session() s: UserSession, @Body() b: { credits?: unknown; plan?: unknown; amountToman?: unknown; code?: unknown; giftCredits?: unknown }) {
    const userId = s.user.id;
    const isPlan = b?.plan !== undefined;
    if (isPlan === (b?.credits !== undefined)) throw new BadRequestException("CREDITS_OUT_OF_RANGE"); // exactly one of the two
    if (isPlan && !(typeof b.plan === "string" && Object.hasOwn(PLANS, b.plan))) throw new BadRequestException("UNKNOWN_PLAN");
    if (!isPlan && typeof b.credits !== "number") throw new BadRequestException("CREDITS_OUT_OF_RANGE");
    const plan = isPlan ? b.plan as PlanKey : null;
    const credits = plan ? PLANS[plan].credits : b.credits as number;
    const toman = await creditToman();
    const { amountToman, offPercent } = plan ? { amountToman: planPrice(plan, toman), offPercent: PLANS[plan].off } : priceFor(credits, toman);
    assertShown(b.amountToman, amountToman);
    const phone = (await prisma.user.findUnique({ where: { id: userId }, select: { phoneNumber: true } }))?.phoneNumber;
    if (plan && b.code !== undefined) throw new BadRequestException("CODE_NOT_FOR_PLANS");
    if (!phone) throw new ForbiddenException("PHONE_NEEDED"); // same rule as sending a request: credits they couldn't use otherwise
    const code = b.code === undefined ? null : await runningCode(b.code, userId), phoneKey = code ? onceKey(phone) : null;
    // checks and create under the customer lock, so a double click can't make two plan payments
    const p = await prisma.$transaction(async (tx) => {
      await lockUser(tx, userId);
      if (plan) {
        // only a fresh one blocks: an abandoned payment must not lock renewal until the daily sweep; a late settle still queues correctly
        if (await tx.payment.count({ where: { userId, status: { in: ["created", "pending"] }, plan: { not: null }, createdAt: { gt: new Date(Date.now() - 30 * 60_000) } } })) throw new ConflictException("PLAN_PAYMENT_PENDING");
        if (plan === "office" && await upgradeQueued(tx, userId)) throw new ConflictException("PLAN_QUEUED");
      }
      if (await tx.payment.count({ where: { userId, status: "pending" } }) >= config.paymentsPendingPerCustomer) throw new HttpException("TOO_MANY_PENDING", 429);
      if (await tx.payment.count({ where: { userId, createdAt: { gte: new Date(Date.now() - DAY_MS) } } }) >= config.paymentsPerCustomerPerDay) throw new HttpException("TOO_MANY_PAYMENTS", 429);
      const giftCredits = code ? await takeCode(tx, code, phoneKey!, credits, b.giftCredits) : 0;
      return tx.payment.create({ data: { userId, credits, amountToman, offPercent, plan, gateway: config.paymentGateway, giftCodeId: code?.id, giftCredits, phoneKey } });
    });
    try {
      const { authority, redirectUrl } = await gateway().request({ amountToman, description: plan ? `خرید طرح ${plan === "home" ? "خانگی" : "دفتر"} پشتیبان پی‌سی` : `خرید ${credits} اعتبار پشتیبان پی‌سی`,
        callbackUrl: `${config.baseUrl}/api/payments/callback`, mobile: phone });
      await prisma.payment.update({ where: { id: p.id }, data: { authority, status: "pending" } });
      return { paymentId: p.id, redirectUrl };
    } catch {
      await prisma.payment.update({ where: { id: p.id }, data: { status: "failed" } });
      throw new ServiceUnavailableException("GATEWAY_UNAVAILABLE");
    }
  }

  /** What a code gives, before anything is bought. */
  @Post("codes/check")
  @HttpCode(200)
  async check(@Session() s: UserSession, @Body() b: { code?: unknown }) {
    const c = await runningCode(b?.code, s.user.id), phone = (await prisma.user.findUnique({ where: { id: s.user.id }, select: { phoneNumber: true } }))?.phoneNumber;
    if (!phone) throw new ForbiddenException("PHONE_NEEDED");
    await assertFree(prisma, c, onceKey(phone));
    return { code: c.code, percent: c.percent, maxGift: c.maxGift, minCredits: Math.max(c.minCredits, Math.ceil(100 / c.percent)) };
  }

  @Get("credits")
  async credits(@Session() s: UserSession) {
    const userId = s.user.id;
    const [balance, settings, history, payments, cashouts] = await Promise.all([
      balanceOf(userId),
      readSettings(),
      prisma.ledgerEntry.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 100, select: { createdAt: true, change: true, reason: true, note: true, quoteId: true, lot: { select: { source: true, adjustmentId: true } } } }),
      prisma.payment.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, credits: true, amountToman: true, status: true, createdAt: true, plan: true, giftCredits: true } }),
      prisma.cashout.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, credits: true, amountToman: true, status: true, createdAt: true, sheba: true } }),
    ]);
    const quotes = await prisma.quote.findMany({ where: { id: { in: history.map((h) => h.quoteId).filter((x): x is string => !!x) } }, select: { id: true, payMethod: true, request: { select: { code: true } } } });
    const code = new Map(quotes.map((q) => [q.id, q.request.code]));
    // job by job, what balance.heldForJobs adds up (ledger.ts balanceOf)
    const holding = await prisma.quote.findMany({ where: { customerId: userId, status: { in: ["accepted", "done"] }, payMethod: "credits", credits: { gt: 0 } }, orderBy: { acceptedAt: "desc" },
      include: { request: { select: { code: true } }, dispute: { select: { status: true } } } });
    const names = new Map((await prisma.priceItem.findMany({ where: { id: { in: holding.map((q) => q.priceItemId).filter((x): x is string => !!x) } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
    const inProcess = holding.map((q) => ({ code: q.request.code, kind: q.kind, title: (q.priceItemId && names.get(q.priceItemId)) || q.reason, credits: q.credits, status: q.status, doneAt: q.doneAt, toldAt: q.toldAt, quantity: q.quantity, disputed: q.dispute?.status === "open" }));
    // credit from a job paid straight to the technician keeps that job's id when it is refunded again (refundQuote): only its first arrival names that job
    const first = await prisma.ledgerEntry.groupBy({ by: ["quoteId"], where: { userId, quoteId: { in: quotes.filter((q) => q.payMethod === "direct").map((q) => q.id) }, reason: "adjustment", change: { gt: 0 } }, _min: { createdAt: true } });
    const arrived = new Map(first.map((f) => [f.quoteId, f._min.createdAt?.getTime()]));
    return { ...balance, creditToman: settings["credits.toman"], confirmHours: settings["jobs.confirm_hours"], inProcess, history: history.map((h) => {
      // credit that arrives as an adjustment without a staff correction behind it is an approved dispute
      const refund = h.reason === "adjustment" && h.change > 0 && !h.lot.adjustmentId;
      return { at: h.createdAt, change: h.change, reason: refund ? "refund" : h.reason, note: h.note, source: h.lot.source, requestCode: (h.quoteId && !(refund && arrived.has(h.quoteId) && arrived.get(h.quoteId) !== h.createdAt.getTime()) && code.get(h.quoteId)) || null };
    }), payments,
      cashouts: cashouts.map(({ sheba, ...c }) => ({ ...c, shebaLast4: shebaLast4(sheba) })) };
  }
}

/** Where Zarinpal sends the customer back. Public: it trusts nothing in the address and always verifies on the server. */
@Controller("payments")
export class PaymentsCallbackController {
  @Get("callback")
  @AllowAnonymous()
  async callback(@Query("Authority") authority: string | undefined, @Res() res: Response) {
    const p = typeof authority === "string" && authority ? await prisma.payment.findUnique({ where: { authority }, select: { id: true } }) : null;
    if (p) await settlePayment(p.id);
    res.redirect(302, `${config.portalUrl}/dashboard/my/credits${p ? `?payment=${p.id}` : ""}`);
  }

  // ---- fake gateway pages: development and tests only (production refuses PAYMENT_GATEWAY=fake) ----
  private fake(): FakeGateway {
    const g = gateway() as Partial<FakeGateway>;
    if (config.paymentGateway !== "fake" || typeof g.pay !== "function") throw new NotFoundException();
    return g as FakeGateway;
  }

  @Get("fake/:authority")
  @AllowAnonymous()
  fakePage(@Param("authority") a: string, @Res() res: Response) {
    this.fake();
    const safe = encodeURIComponent(a);
    res.type("html").send(`<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><title>درگاه آزمایشی</title>
<body style="font-family:sans-serif;padding:2rem"><h1>درگاه پرداخت آزمایشی</h1><p>پولی جابه‌جا نمی‌شود.</p>
<p><a href="/api/payments/fake/${safe}/pay">پرداخت موفق</a> · <a href="/api/payments/fake/${safe}/cancel">لغو</a></p></body></html>`);
  }

  @Get("fake/:authority/:act")
  @AllowAnonymous()
  fakeAct(@Param("authority") a: string, @Param("act") act: string, @Res() res: Response) {
    const g = this.fake();
    if (act === "pay") g.pay(a); else if (act === "cancel") g.cancel(a); else throw new NotFoundException();
    res.redirect(302, `/api/payments/callback?Authority=${encodeURIComponent(a)}&Status=${act === "pay" ? "OK" : "NOK"}`);
  }
}
