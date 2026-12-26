import "./env.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SETTING_KEYS } from "../src/policy/load.js";
import { planPrice, PLANS, priceFor } from "../src/credits/pricing.js";

// The site shows prices; the server charges them. Read the site's PRICING so the two can't drift.
const site = readFileSync(resolve(process.cwd(), "../assets/js/site/app.js"), "utf8"); // tests run from backend/
const num = (re: RegExp) => Number(site.match(re)![1]);
const creditToman = num(/creditToman:\s*(\d+)/);
const min = num(/custom:\s*\{\s*min:\s*(\d+)/), max = num(/custom:\s*\{\s*min:\s*\d+,\s*max:\s*(\d+)/);
const tiers = [...site.match(/volumeDiscount:\s*\[([^\]]*)\]/)![1].matchAll(/from:\s*(\d+),\s*off:\s*(\d+)/g)].map((m) => ({ from: +m[1], off: +m[2] }));
const sitePrice = (c: number) => { const off = tiers.find((t) => c >= t.from)?.off ?? 0; return Math.round(c * creditToman * (100 - off) / 100 / 1000) * 1000; };

const CREDIT_TOMAN = SETTING_KEYS["credits.toman"].default; // the site's built-in number is the setting's default

describe("pricing", () => {
  it("prices match the site", () => {
    assert.equal(creditToman, 7000);
    for (const c of [min, 60, 299, 300, 899, 900, max]) assert.equal(priceFor(c, CREDIT_TOMAN).amountToman, sitePrice(c), String(c));
    assert.deepEqual(priceFor(300, CREDIT_TOMAN), { amountToman: 1_995_000, offPercent: 5 });
    assert.deepEqual(priceFor(900, CREDIT_TOMAN), { amountToman: 5_670_000, offPercent: 10 });
  });
  it("the portal shows the same credit price, from one constant", () => {
    const src = resolve(process.cwd(), "../portal/src");
    const copies = globSync("**/*.{ts,tsx}", { cwd: src }).filter((f) => !f.startsWith("test/"))
      .flatMap((f) => [...readFileSync(resolve(src, f), "utf8").matchAll(/^.*\b7_?000\b.*$/gm)].map((m) => `${f}: ${m[0].trim()}`));
    assert.deepEqual(copies.map((c) => c.split(" //")[0]), [`api.ts: export const CREDIT_TOMAN = ${CREDIT_TOMAN};`]);
  });
  it("plan prices match the site", () => {
    const plans = [...site.match(/plans:\s*\[([\s\S]*?)\]/)![1].matchAll(/credits:\s*(\d+),\s*off:\s*(\d+)/g)].map((m) => ({ credits: +m[1], off: +m[2] }));
    assert.deepEqual(plans, [{ credits: PLANS.home.credits, off: PLANS.home.off }, { credits: PLANS.office.credits, off: PLANS.office.off }]);
    for (const [k, p] of [["home", plans[0]], ["office", plans[1]]] as const)
      assert.equal(planPrice(k, CREDIT_TOMAN), Math.round(p.credits * creditToman * (100 - p.off) / 100 / 1000) * 1000);
    assert.equal(planPrice("home", CREDIT_TOMAN), 1_995_000);
    assert.equal(planPrice("office", CREDIT_TOMAN), 5_670_000);
    assert.deepEqual([PLANS.home.devices, PLANS.office.devices], [2, 10]);
  });
  it("29 and 3001 are out of range", () => {
    assert.throws(() => priceFor(29, CREDIT_TOMAN), /CREDITS_OUT_OF_RANGE/);
    assert.throws(() => priceFor(3001, CREDIT_TOMAN), /CREDITS_OUT_OF_RANGE/);
    assert.throws(() => priceFor(30.5, CREDIT_TOMAN), /CREDITS_OUT_OF_RANGE/);
  });
});
