import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, type Agent, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { bucketOf, buckets, periodRange } from "../src/stats/request-stats.js";

// Tehran = UTC+03:30. 2026-12-15 is a Tuesday; the week began Saturday 2026-12-12.
const tehran = (wall: string) => new Date(`${wall}+03:30`);

describe("request statistics: periods and buckets", () => {
  it("1w starts on Saturday 00:00 Tehran and buckets by day", () => {
    const r = periodRange("1w", tehran("2026-12-15T10:00:00"));
    assert.equal(r.from.toISOString(), "2026-12-11T20:30:00.000Z");
    assert.equal(r.unit, "day");
  });
  it("1d starts at 00:00 Tehran today and buckets by hour", () => {
    const r = periodRange("1d", tehran("2026-12-15T10:00:00"));
    assert.equal(r.from.toISOString(), "2026-12-14T20:30:00.000Z");
    assert.equal(r.unit, "hour");
  });
  it("bucket boundary uses Tehran time", () => {
    assert.equal(bucketOf(tehran("2026-12-11T23:50:00"), "week"), "2026-12-05");
    assert.equal(bucketOf(tehran("2026-12-12T00:10:00"), "week"), "2026-12-12");
    assert.equal(bucketOf(tehran("2026-12-15T00:10:00"), "day"), "2026-12-15");
    assert.equal(bucketOf(tehran("2026-12-15T09:59:00"), "hour"), "2026-12-15T09:00");
  });
  it("30d lists every day, empty ones included", () => {
    const now = tehran("2026-12-15T10:00:00");
    const r = periodRange("30d", now);
    const b = buckets(r.from, now, r.unit);
    assert.ok(b.length === 30 || b.length === 31, String(b.length));
    assert.equal(b[b.length - 1], "2026-12-15");
    assert.equal(new Set(b).size, b.length);
  });
  it("6m on the 31st does not overflow into the next month", () => {
    // 2026-12-31 Tehran − 6 months = 2026-06-30 (June has 30 days), not 2026-07-01
    assert.equal(bucketOf(periodRange("6m", tehran("2026-12-31T10:00:00")).from, "day"), "2026-06-30");
    assert.equal(bucketOf(periodRange("12m", tehran("2026-12-31T10:00:00")).from, "day"), "2025-12-31");
  });
  it("12m buckets are month starts", () => {
    const now = tehran("2026-12-15T10:00:00");
    const r = periodRange("12m", now);
    const b = buckets(r.from, now, r.unit);
    assert.equal(r.unit, "month");
    assert.ok(b.every((x) => /^\d{4}-\d{2}-01$/.test(x)));
    assert.equal(b[b.length - 1], "2026-12-01");
  });
});

describe("GET /api/admin/stats", () => {
  let app: INestApplication;
  let growth: Agent, dispatcher: Agent;

  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    growth = (await adminWithTotp(app, "growth@example.test")).agent;
    dispatcher = (await adminWithTotp(app, "dispatch2@example.test")).agent;
    for (const [email, role] of [["growth@example.test", "growth"], ["dispatch2@example.test", "dispatcher"]] as const) {
      const id = (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
      await prisma.staffRoleGrant.deleteMany({ where: { userId: id } });
      await prisma.staffRoleGrant.create({ data: { userId: id, role, grantedBy: "test", reason: "test" } });
    }
    const base = { description: "متن خصوصی", customerName: "نام خصوصی", customerPhone: "09120000001", address: "نشانی خصوصی" };
    await prisma.serviceRequest.createMany({ data: [
      { ...base, code: "ST-1", type: "remote", status: "resolved", category: "شبکه، اینترنت و وای‌فای" },
      { ...base, code: "ST-2", type: "remote", status: "cancelled", category: "شبکه، اینترنت و وای‌فای" },
      { ...base, code: "ST-3", type: "onsite", status: "new", category: "ارتقای SSD، ارتقای رم" },
      { ...base, code: "ST-4", type: "remote", status: "new", category: "ارتقای رم", isSample: true },
    ] });
  });
  after(async () => { await app.close(); });

  it("growth user gets counts, samples left out", async () => {
    const res = await growth.get("/api/admin/stats?period=30d");
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 3);
    assert.deepEqual(res.body.outcome, { resolved: 1, cancelled: 1, open: 1 });
    assert.deepEqual(res.body.byType, { remote: 2, onsite: 1 });
    const top = Object.fromEntries(res.body.topCategories.map((c: { topic: string; count: number }) => [c.topic, c.count]));
    assert.equal(top["ارتقای SSD"], 1);
    assert.equal(top["ارتقای رم"], 1);
    assert.equal(top["شبکه، اینترنت و وای‌فای"], 2);
    assert.equal(res.body.unit, "day");
    assert.equal(res.body.series.reduce((n: number, b: { count: number }) => n + b.count, 0), 3);
  });
  it("no personal data in the answer", async () => {
    const text = JSON.stringify((await growth.get("/api/admin/stats")).body);
    for (const s of ["متن خصوصی", "نام خصوصی", "09120000001", "نشانی خصوصی", "ST-1", "ST-3"]) assert.ok(!text.includes(s), s);
    const ids = await prisma.serviceRequest.findMany({ select: { id: true } });
    for (const { id } of ids) assert.ok(!text.includes(id));
  });
  it("UNKNOWN_PERIOD for a bad period", async () => {
    const res = await growth.get("/api/admin/stats?period=7x");
    assert.equal(res.status, 400);
    assert.equal(res.body.message, "UNKNOWN_PERIOD");
  });
  it("dispatcher is refused", async () => {
    const res = await dispatcher.get("/api/admin/stats");
    assert.equal(res.status, 403);
    assert.match(res.body.message, /^POLICY_DENIED/);
  });
});
