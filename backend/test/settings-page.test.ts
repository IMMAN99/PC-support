import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, type Agent, makeApp, ORIGIN, prisma, resetAll } from "./helpers.js";
import { staff } from "./money-helpers.js";
import { SETTING_KEYS } from "../src/policy/load.js";

const OWN_PAGE = ["stage", "credits.toman", "office.closed_days"];

describe("the settings page", () => {
  let app: INestApplication, md: Agent, partner: Agent, mdId: string, partnerId: string, support: Awaited<ReturnType<typeof staff>>;
  const put = (a: Agent, key: string, body: object) => a.put(`/api/admin/settings/${key}`).set("Origin", ORIGIN).send(body);
  const said = (r: { status: number; body: { message?: string } }) => [r.status, r.body.message];
  const lines = async (a = md) => (await a.get("/api/admin/settings/details")).body as Record<string, Record<string, unknown>>;
  const idOf = async (email: string) => (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
  const bells = () => prisma.staffMessage.findMany({ where: { kind: "setting_changed" } });

  before(async () => {
    app = await makeApp(); await resetAll();
    md = (await adminWithTotp(app, "set-a@example.test")).agent; partner = (await adminWithTotp(app, "set-b@example.test")).agent;
    mdId = await idOf("set-a@example.test"); partnerId = await idOf("set-b@example.test");
    support = await staff(app, "set-s@example.test", ["support"]);
  });
  beforeEach(async () => { await prisma.setting.deleteMany(); await prisma.staffMessage.deleteMany(); });
  after(async () => { await prisma.setting.deleteMany(); await app.close(); });

  it("lists every setting but those with a page of their own: value, normal value, range, and who changed it last", async () => {
    const all = await lines();
    assert.deepEqual(Object.keys(all).sort(), Object.keys(SETTING_KEYS).filter((k) => !OWN_PAGE.includes(k)).sort());
    assert.deepEqual(all["pay.share_percent"], { value: 70, normal: 70, min: 0, max: 100, by: null, at: null });
    assert.deepEqual(all["urgent.deadline_minutes"], { value: 15, normal: 15, min: 1, max: 1440, by: null, at: null });
    assert.equal((await put(md, "pay.share_percent", { value: 65, was: 70, reason: "قرارداد تازه" })).status, 204);
    const { at, ...now } = (await lines())["pay.share_percent"];
    assert.deepEqual(now, { value: 65, normal: 70, min: 0, max: 100, by: "Test Admin" });
    assert.ok(Math.abs(Date.now() - Date.parse(at as string)) < 60_000);
    assert.equal((await support.agent.get("/api/admin/settings/details")).status, 403);
  });

  it("every setting of the page needs a reason of 3 to 500 letters, recorded with the old and the new value; the other admins hear of it", async () => {
    for (const key of Object.keys(await lines())) assert.deepEqual(said(await put(md, key, { value: SETTING_KEYS[key as "stage"].default, was: SETTING_KEYS[key as "stage"].default })), [400, "REASON_REQUIRED"], key);
    for (const reason of ["  ", "ab", "x".repeat(501), 5]) assert.deepEqual(said(await put(md, "jobs.visit_fee_credits", { value: 40, was: 50, reason })), [400, "REASON_REQUIRED"]);
    assert.equal(await prisma.setting.count(), 0);
    assert.equal((await put(md, "jobs.visit_fee_credits", { value: 40, was: 50, reason: " تابستان " })).status, 204);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "setting.changed", target: "jobs.visit_fee_credits" }, orderBy: { createdAt: "desc" } });
    assert.deepEqual([log.actorId, log.details], [mdId, { key: "jobs.visit_fee_credits", from: 50, to: 40, reason: "تابستان" }]);
    assert.deepEqual((await bells()).map((m) => [m.userId, m.target, m.sms]), [[partnerId, "jobs.visit_fee_credits", false]]); // not the one who did it, nor staff who can't open the page
    const bell = (await partner.get("/api/messages")).body.items[0];
    assert.deepEqual([bell.kind, bell.link], ["setting_changed", "/dashboard/office/settings#jobs.visit_fee_credits"]);
    assert.equal((await put(support.agent, "jobs.visit_fee_credits", { value: 1, was: 40, reason: "امتحان" })).status, 403);
  });

  it("two admins at once: the second one is told that it changed, and nothing is written over", async () => {
    const both = await Promise.all([put(md, "limits.refund_credits", { value: 60, was: 45, reason: "اولی" }), put(partner, "limits.refund_credits", { value: 90, was: 45, reason: "دومی" })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [204, 409]);
    assert.equal(both.find((r) => r.status === 409)!.body.message, "SETTING_CHANGED");
    assert.deepEqual(said(await put(md, "limits.refund_credits", { value: 10, reason: "بدون مقدار قبلی" })), [409, "SETTING_CHANGED"]);
    assert.equal((await put(md, "cashout.sources", { value: ["purchase", "refund"], was: ["refund"], reason: "خرید هم" })).status, 204);
    assert.deepEqual(said(await put(md, "cashout.sources", { value: ["refund"], was: ["refund"], reason: "برگشت" })), [409, "SETTING_CHANGED"]);
  });

  it("the same value again changes nothing; shares that add up to more than everything are refused", async () => {
    assert.equal((await put(md, "pay.share_percent", { value: 70, was: 70, reason: "همان" })).status, 204);
    assert.deepEqual([await prisma.setting.count(), (await bells()).length], [0, 0]);
    assert.deepEqual(said(await put(md, "pay.share_percent", { value: 93, was: 70, reason: "زیاد" })), [400, "PAY_OVER_100"]); // 93 + 3 + 5
    assert.equal((await put(md, "pay.share_percent", { value: 92, was: 70, reason: "تا آخر" })).status, 204);
    assert.deepEqual(said(await put(md, "pay.night_bonus_percent", { value: 6, was: 5, reason: "زیاد" })), [400, "PAY_OVER_100"]);
  });
});
