import { BadRequestException } from "@nestjs/common";

/** Server-side copy of the site's PRICING (assets/js/site/app.js); test/pricing.test.ts fails if the two drift. */
export const CREDIT_TOMAN = 7000;
export const PACKS = [60, 300, 900] as const;
const VOLUME_DISCOUNT = [{ from: 900, off: 10 }, { from: 300, off: 5 }]; // largest first, as on the site
const MIN = 30, MAX = 3000;
const roundToman = (t: number) => Math.round(t / 1000) * 1000;

export function priceFor(credits: number): { amountToman: number; offPercent: number } {
  if (!Number.isInteger(credits) || credits < MIN || credits > MAX) throw new BadRequestException("CREDITS_OUT_OF_RANGE");
  const offPercent = VOLUME_DISCOUNT.find((d) => credits >= d.from)?.off ?? 0;
  return { amountToman: roundToman(credits * CREDIT_TOMAN * (100 - offPercent) / 100), offPercent };
}
