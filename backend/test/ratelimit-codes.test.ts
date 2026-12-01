import "./ratelimit-env.js";
import "./env.js";
import { createHash, randomInt } from "node:crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { createServer } from "node:http";
import { makeApp, ORIGIN, prisma, request } from "./helpers.js";

// Own file: Better Auth's per-IP limit (10 codes per hour) is kept in memory per process.
describe("customer code limits (SEC-02)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });

  const sendCode = (phone: string) => request(app.getHttpServer()).post("/api/auth/phone-number/send-otp").set("Origin", ORIGIN).send({ phoneNumber: phone });
  const phoneKey = (phone: string) => createHash("sha256").update(config.authSecret + phone).digest("hex");

  it("customer codes: 60 seconds between codes for the same number, enforced by the server", async () => {
    config.customerCodeGapSeconds = 60;
    const phone = `0919${String(randomInt(10_000_000)).padStart(7, "0")}`;
    const res = [await sendCode(phone), await sendCode(phone)];
    assert.deepEqual(res.map((r) => r.status), [200, 429]);
    assert.equal(res[1].body.message, "TOO_MANY_CODES");
    assert.equal(await prisma.devOutbox.count({ where: { recipient: phone, channel: "sms" } }), 1);
  });

  it("a failed SMS send writes no quota row (audit C-13)", async () => {
    const phone = `0919${String(randomInt(10_000_000)).padStart(7, "0")}`;
    const saved = config.sms;
    config.sms = { provider: "smsir", apiKey: "k", template: "1", param: "Code", base: "http://127.0.0.1:1" }; // nothing listens: send fails
    try {
      assert.notEqual((await sendCode(phone)).status, 200);
    } finally { config.sms = saved; }
    assert.equal(await prisma.auditLog.count({ where: { action: "customer.code_sent", target: phoneKey(phone) } }), 0);
    assert.equal((await sendCode(phone)).status, 200); // no gap penalty either
    assert.equal(await prisma.auditLog.count({ where: { action: "customer.code_sent", target: phoneKey(phone) } }), 1);
  });

  it("two parallel code requests for one number send only one SMS (audit C-13)", async () => {
    const phone = `0919${String(randomInt(10_000_000)).padStart(7, "0")}`;
    let hits = 0;
    const sms = createServer((_req, res) => { hits++; setTimeout(() => { res.setHeader("content-type", "application/json"); res.end('{"status":1}'); }, 400); });
    await new Promise<void>((r) => sms.listen(0, "127.0.0.1", r));
    const saved = config.sms;
    config.sms = { provider: "smsir", apiKey: "k", template: "1", param: "Code", base: `http://127.0.0.1:${(sms.address() as { port: number }).port}` };
    try {
      const res = await Promise.all([sendCode(phone), sendCode(phone)]);
      assert.deepEqual(res.map((r) => r.status).sort(), [200, 429]);
      assert.equal(hits, 1);
    } finally { config.sms = saved; sms.close(); }
  });

  it("customer codes: 10 per number per rolling 24 hours", async () => {
    config.customerCodeGapSeconds = 60;
    const old = (h: number) => ({ action: "customer.code_sent", target: "", createdAt: new Date(Date.now() - h * 3600_000) });
    const full = `0919${String(randomInt(10_000_000)).padStart(7, "0")}`, almost = `0919${String(randomInt(10_000_000)).padStart(7, "0")}`;
    // Earlier than the hour and the gap, inside 24 h: only the daily limit can refuse.
    await prisma.auditLog.createMany({ data: Array.from({ length: 10 }, () => ({ ...old(5), target: phoneKey(full) })) });
    await prisma.auditLog.createMany({ data: Array.from({ length: 9 }, () => ({ ...old(5), target: phoneKey(almost) })) });
    const over = await sendCode(full);
    assert.equal(over.status, 429);
    assert.equal(over.body.message, "TOO_MANY_CODES");
    assert.equal((await sendCode(almost)).status, 200);
    // Rows older than 24 hours do not count.
    const aged = `0919${String(randomInt(10_000_000)).padStart(7, "0")}`;
    await prisma.auditLog.createMany({ data: Array.from({ length: 10 }, () => ({ ...old(25), target: phoneKey(aged) })) });
    assert.equal((await sendCode(aged)).status, 200);
  });
});
