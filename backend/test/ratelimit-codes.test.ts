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

  // The address the server records for this test client, learned from one real send.
  const myIp = async () => {
    const probe = `0919${String(randomInt(10_000_000)).padStart(7, "0")}`;
    assert.equal((await sendCode(probe)).status, 200);
    return (await prisma.auditLog.findFirstOrThrow({ where: { action: "customer.code_sent", target: phoneKey(probe) } })).ip;
  };

  it("customer codes: 10 per number per rolling 24 hours", async () => {
    config.customerCodeGapSeconds = 60;
    const ip = await myIp();
    const old = (h: number) => ({ action: "customer.code_sent", target: "", ip, createdAt: new Date(Date.now() - h * 3600_000) });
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
  it("customer codes: the daily limit counts per number and requesting address, so a stranger cannot lock the customer out (audit F-01)", async () => {
    config.customerCodeGapSeconds = 60;
    const mine = await myIp();
    assert.ok(mine, "the send row records the requester address");
    const rows = (ip: string) => Array.from({ length: 10 }, () => ({ action: "customer.code_sent", target: "", ip, createdAt: new Date(Date.now() - 5 * 3600_000) }));
    const victim = `0919${String(randomInt(10_000_000)).padStart(7, "0")}`, abuser = `0919${String(randomInt(10_000_000)).padStart(7, "0")}`;
    await prisma.auditLog.createMany({ data: rows("198.51.100.7").map((r) => ({ ...r, target: phoneKey(victim) })) }); // a stranger's 10 sends
    await prisma.auditLog.createMany({ data: rows(mine!).map((r) => ({ ...r, target: phoneKey(abuser) })) }); // my own 10 sends
    assert.equal((await sendCode(victim)).status, 200);
    assert.equal((await sendCode(abuser)).status, 429);
  });

  it("customer codes: a number gets at most 25 codes per rolling 24 hours from any addresses together", async () => {
    config.customerCodeGapSeconds = 60;
    const rows = (n: number, phone: string) => Array.from({ length: n }, (_, i) => ({ action: "customer.code_sent", target: phoneKey(phone), ip: `198.51.100.${i + 1}`, createdAt: new Date(Date.now() - 5 * 3600_000) }));
    const edge = `0919${String(randomInt(10_000_000)).padStart(7, "0")}`, full = `0919${String(randomInt(10_000_000)).padStart(7, "0")}`;
    await prisma.auditLog.createMany({ data: rows(24, edge) }); // 24 rotating addresses, none above the per-address limit
    await prisma.auditLog.createMany({ data: rows(25, full) });
    assert.equal((await sendCode(edge)).status, 200); // the 25th
    const over = await sendCode(full); // the 26th
    assert.equal(over.status, 429);
    assert.equal(over.body.message, "TOO_MANY_CODES");
  });

  it("customer codes: a global daily cap refuses with TOO_MANY_CODES, logs one audit row per day and console.error (audit F-01)", async () => {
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
