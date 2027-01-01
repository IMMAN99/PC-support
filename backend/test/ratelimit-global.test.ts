import "./ratelimit-env.js";
import "./env.js";
import { randomInt } from "node:crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { createRequest, customerAgent, makeApp, ORIGIN, prisma, request, withHumanCheck } from "./helpers.js";

// Own file: the cap counts every customer send of the last 24 hours, so no other test may send meanwhile (the runner runs one file at a time).
describe("customer SMS global daily cap (audit F-01)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });

  const sendCode = (phone: string) => withHumanCheck(request(app.getHttpServer()).post("/api/auth/phone-number/send-otp")).set("Origin", ORIGIN).send({ phoneNumber: phone });

  it("a global daily cap refuses with TOO_MANY_CODES, logs one audit row per day and console.error (audit F-01)", async () => {
    const used = await prisma.auditLog.count({ where: { action: "customer.code_sent", createdAt: { gte: new Date(Date.now() - 86_400_000) } } });
    const saved = config.customerCodesPerDayGlobal, errors: unknown[][] = [], realError = console.error;
    // The log is append-only, so a row from an earlier run today may exist: the alert then already fired.
    const alreadyAlerted = await prisma.auditLog.count({ where: { action: "sms.daily_cap_reached", createdAt: { gte: new Date(Date.now() - 86_400_000) } } });
    config.customerCodesPerDayGlobal = used + 1;
    console.error = (...a: unknown[]) => { errors.push(a); };
    try {
      const phones = [1, 2, 3].map(() => `0919${String(randomInt(10_000_000)).padStart(7, "0")}`);
      assert.equal((await sendCode(phones[0])).status, 200); // the last one under the cap
      const over = [await sendCode(phones[1]), await sendCode(phones[2])];
      assert.deepEqual(over.map((r) => r.status), [429, 429]);
      assert.equal(over[0].body.message, "TOO_MANY_CODES");
      assert.equal(await prisma.auditLog.count({ where: { action: "sms.daily_cap_reached", createdAt: { gte: new Date(Date.now() - 86_400_000) } } }), 1); // two refusals, one row
      if (!alreadyAlerted) assert.equal(errors.length, 1);
    } finally { config.customerCodesPerDayGlobal = saved; console.error = realError; }
  });
});

describe("map lookups are limited per address (each one is a paid call)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  it("the 31st address lookup within a minute is refused", async () => {
    const got: number[] = [];
    for (let i = 0; i < 31; i++) got.push((await request(app.getHttpServer()).get("/api/map/address?lat=35.7&lng=51.4")).status);
    assert.deepEqual([got.slice(0, 30).every((s) => s === 200), got[30]], [true, 429]);
  });
});

describe("the open page of a request has a wide limit of its own", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  it("many customers behind one address: more than the general limit of 120 a minute", async () => {
    const c = await customerAgent(app), r = await createRequest(app, {}, c), got = new Set<number>();
    assert.equal((await c.agent.get(`/api/customer/requests/${r.code}`)).headers["x-ratelimit-limit"], "1200");
    for (let i = 0; i < 125; i++) got.add((await c.agent.get(`/api/customer/requests/${r.code}`)).status);
    assert.deepEqual([...got], [200]);
  });
});
