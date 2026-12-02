import "./ratelimit-env.js";
import "./env.js";
import { randomInt } from "node:crypto";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { createAdmin, customerAgent, makeApp, ORIGIN, PASSWORD, prisma, request, resetAll, withHumanCheck } from "./helpers.js";

describe("rate limiting", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); await resetAll(); await createAdmin("rl@example.test", "RL", PASSWORD);
    await prisma.user.update({ where: { email: "rl@example.test" }, data: { username: "rl_user" } }); });
  after(async () => { await app.close(); });

  it("/api/health is never throttled (monitoring polls it)", async () => {
    const codes = new Set<number>();
    for (let i = 0; i < 130; i++) codes.add((await request(app.getHttpServer()).get("/api/health")).status);
    assert.deepEqual([...codes], [200]);
  });

  it("repeated sign-in attempts are slowed down (429)", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await request(app.getHttpServer()).post("/api/auth/sign-in/email").set("Origin", ORIGIN)
        .send({ email: "rl@example.test", password: "wrong-password-123" });
      codes.push(res.status);
    }
    assert.ok(codes.includes(429), `codes: ${codes}`);
  });

  it("repeated sign-in by username is slowed down (429)", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await request(app.getHttpServer()).post("/api/auth/sign-in/username").set("Origin", ORIGIN)
        .send({ username: "rl_user", password: "wrong-password-123" });
      codes.push(res.status);
    }
    assert.ok(codes.includes(429), `codes: ${codes}`);
  });

  it("technician sign-up allows 5 attempts per minute per address", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await withHumanCheck(request(app.getHttpServer()).post("/api/technicians/sign-up")).set("Origin", ORIGIN).send({})).status);
    assert.deepEqual(codes, [400, 400, 400, 400, 400, 429]);
  });

  it("tracking allows 10 lookups per minute per address", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await withHumanCheck(request(app.getHttpServer()).post("/api/requests/track")).set("Origin", ORIGIN).send({ code: "PC-ZZZZZZ", last4: "1234" })).status);
    assert.deepEqual(codes, [...Array(10).fill(404), 429]);
  });

  it("customer codes: 3 per number per hour", async () => {
    config.customerCodeGapSeconds = 0; // the hourly limit alone; the resend gap has its own test
    // Random number: the per-number count lives in the append-only audit log, which tests never clear.
    const phone = `0919${String(randomInt(10_000_000)).padStart(7, "0")}`;
    const res = [];
    for (let i = 0; i < 4; i++) res.push(await withHumanCheck(request(app.getHttpServer()).post("/api/auth/phone-number/send-otp")).set("Origin", ORIGIN).send({ phoneNumber: phone }));
    assert.deepEqual(res.map((r) => r.status), [200, 200, 200, 429]);
    assert.equal(res[3].body.message, "TOO_MANY_CODES");
    assert.equal(await prisma.devOutbox.count({ where: { recipient: phone, channel: "sms" } }), 3);
  });

  it("customer codes: a signed-in customer is limited per number too", async () => {
    config.customerCodeGapSeconds = 0;
    const { agent } = await customerAgent(app);
    const phone = `0919${String(randomInt(10_000_000)).padStart(7, "0")}`;
    const res = [];
    for (let i = 0; i < 4; i++) res.push(await withHumanCheck(agent.post("/api/auth/phone-number/send-otp")).set("Origin", ORIGIN).send({ phoneNumber: phone }));
    assert.deepEqual(res.map((r) => r.status), [200, 200, 200, 429]);
    assert.equal(res[3].body.message, "TOO_MANY_CODES");
    assert.equal(await prisma.devOutbox.count({ where: { recipient: phone, channel: "sms" } }), 3);
  });
});
