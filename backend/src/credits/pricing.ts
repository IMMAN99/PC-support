import { BadRequestException, ConflictException } from "@nestjs/common";
import { readSettings } from "../policy/load.js";
import type { prisma } from "../prisma.js";

/** The Toman price of one credit now (setting credits.toman). What was already bought or accepted keeps its own price. */
export const creditToman = async (db?: Pick<typeof prisma, "setting">) => (await readSettings(db))["credits.toman"] as number;
/** The customer saw another amount than today's (the price changed meanwhile): they see the new one and decide again. */
export const assertShown = (shown: unknown, amountToman: number) => { if (shown !== undefined && shown !== amountToman) throw new ConflictException(`PRICE_CHANGED:${amountToman}`); };

/** Server-side copy of the site's PRICING (assets/js/site/app.js); test/pricing.test.ts fails if the two drift. */
export const PACKS = [60, 300, 900] as const;
const VOLUME_DISCOUNT = [{ from: 900, off: 10 }, { from: 300, off: 5 }]; // largest first, as on the site
export const MAX_VOLUME_OFF = VOLUME_DISCOUNT[0].off;
const MIN = 30, MAX = 3000;
/** Monthly plans (business plan, PR #39; site `plans` in app.js). devices = registered computers per plan. */
export const PLANS = { home: { credits: 300, off: 5, devices: 2 }, office: { credits: 900, off: 10, devices: 10 } } as const;
export type PlanKey = keyof typeof PLANS;
const roundToman = (t: number) => Math.round(t / 1000) * 1000;

export function priceFor(credits: number, toman: number): { amountToman: number; offPercent: number } {
  if (!Number.isInteger(credits) || credits < MIN || credits > MAX) throw new BadRequestException("CREDITS_OUT_OF_RANGE");
  const offPercent = VOLUME_DISCOUNT.find((d) => credits >= d.from)?.off ?? 0;
  return { amountToman: roundToman(credits * toman * (100 - offPercent) / 100), offPercent };
}

/** The price of one credit behind a purchase: the rounding of priceFor is at most 17 Toman a credit, and prices are whole hundreds. */
export const creditPriceOf = (p: { amountToman: number; credits: number; offPercent: number }): number => Math.round(p.amountToman / (p.credits * (100 - p.offPercent))) * 100;

export function planPrice(plan: PlanKey, toman: number): number {
  const p = PLANS[plan];
  return roundToman(p.credits * toman * (100 - p.off) / 100);
}
