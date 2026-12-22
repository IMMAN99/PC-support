import "./env.js";
import { randomInt } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { createAdmin, makeApp, signUpTechnician, ORIGIN, PASSWORD, prisma, request, resetUsers, TEST_IP, withHumanCheck } from "./helpers.js";

describe("human check on better-auth routes (send-otp, password reset, staff step-up, SMS reserve)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(resetUsers);

  const post = (path: string) => request(app.getHttpServer()).post(`/api/auth${path}`).set("Origin", ORIGIN);
  const mobile = () => `0919${String(randomInt(10_000_000)).padStart(7, "0")}`;

  it("send_otp_needs_check", async () => {
    const phone = mobile();
    const bare = await post("/phone-number/send-otp").send({ phoneNumber: phone });
    assert.equal(bare.status, 400);
    assert.equal(bare.body.code, "HUMAN_CHECK_FAILED");
    const bad = await post("/phone-number/send-otp").set("x-human-check", "junk").send({ phoneNumber: phone });
    assert.equal(bad.status, 400);
    assert.equal((await withHumanCheck(post("/phone-number/send-otp")).send({ phoneNumber: phone })).status, 200);
  });

  it("password_reset_needs_check; email-otp reset paths stay blocked (403) with or without a header", async () => {
    const body = { email: "nobody@example.test", redirectTo: `${ORIGIN}/reset` };
    const bare = await post("/request-password-reset").send(body);
    assert.equal(bare.status, 400);
    assert.equal(bare.body.code, "HUMAN_CHECK_FAILED");
    assert.equal((await withHumanCheck(post("/request-password-reset")).send(body)).status, 200);
    for (const path of ["/email-otp/send-verification-otp", "/email-otp/request-password-reset", "/forget-password/email-otp"]) {
      assert.equal((await post(path).send({ email: "t@example.test", type: "forget-password" })).status, 403, path);
      assert.equal((await withHumanCheck(post(path)).send({ email: "t@example.test", type: "forget-password" })).status, 403, path);
    }
  });

  it("send_verification_email_needs_check_only_when_signed_out", async () => {
    const email = "verify-mail@example.test";
    const agent = await signUpTechnician(app, email);
    await prisma.user.update({ where: { email }, data: { emailVerified: false } }); // a session from before the emailed link was required
    const body = { email, callbackURL: `${ORIGIN}/verify` };
    const mails = () => prisma.devOutbox.count({ where: { recipient: email, channel: "email" } });
    const before = await mails();
    const bare = await post("/send-verification-email").send(body);
    assert.equal(bare.status, 400);
    assert.equal(bare.body.code, "HUMAN_CHECK_FAILED");
    assert.equal(await mails(), before, "no mail without the check");
    assert.equal((await withHumanCheck(post("/send-verification-email")).send(body)).status, 200);
    assert.equal((await agent.post("/api/auth/send-verification-email").set("Origin", ORIGIN).send(body)).status, 200, "the signed-in technician needs no header");
    for (let i = 0; i < 60 && await mails() < before + 2; i++) await new Promise((r) => setTimeout(r, 50)); // mails go out after the reply
    assert.equal(await mails(), before + 2);
  });

  it("staff_signin_no_check_before_3_failures", async () => {
    await createAdmin("nocheck@example.test", "A", PASSWORD);
    const res = await post("/sign-in/email").send({ email: "nocheck@example.test", password: PASSWORD });
    assert.equal(res.status, 200);
  });

  it("staff_signin_requires_check_after_3_failures", async () => {
    await createAdmin("step@example.test", "A", PASSWORD);
    const login = (password: string) => post("/sign-in/email").send({ email: "step@example.test", password });
    for (let i = 0; i < 3; i++) assert.equal((await login("wrong-password-123")).status, 401);
    const bare = await login(PASSWORD);
    assert.equal(bare.status, 400);
    assert.equal(bare.body.code, "HUMAN_CHECK_REQUIRED");
    const bad = await post("/sign-in/email").set("x-human-check", "junk").send({ email: "step@example.test", password: PASSWORD });
    assert.equal(bad.body.code, "HUMAN_CHECK_FAILED");
    assert.equal((await withHumanCheck(post("/sign-in/email")).send({ email: "step@example.test", password: "wrong-password-123" })).status, 401);
    assert.equal((await withHumanCheck(post("/sign-in/email")).send({ email: "step@example.test", password: PASSWORD })).status, 200);
    assert.equal((await login(PASSWORD)).status, 200); // a success resets the count
  });

  it("sms_reserve_new_numbers_stop_at_350", async () => {
    const used = await prisma.auditLog.count({ where: { action: "customer.code_sent", createdAt: { gte: new Date(Date.now() - 86_400_000) } } });
    const known = mobile();
    await prisma.user.create({ data: { id: known, name: "c", email: `${known}@customer.invalid`, phoneNumber: known, role: "customer" } });
    const { customerCodesPerDayGlobal: cap, customerCodesReservedForCustomers: reserve, authRateLimit: limited } = config;
    config.customerCodesPerDayGlobal = used + 10; config.customerCodesReservedForCustomers = 4; config.authRateLimit = true;
    const realError = console.error; console.error = () => {};
    try {
      const send = async (p: string) => (await withHumanCheck(post("/phone-number/send-otp")).send({ phoneNumber: p })).status;
      const statuses: number[] = [];
      for (let i = 0; i < 8; i++) statuses.push(await send(mobile()));
      assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 429, 429]); // 10 - 4 = 6 codes for new numbers
      assert.equal(await send(known), 200); // a customer still gets a code from the reserve
    } finally { config.customerCodesPerDayGlobal = cap; config.customerCodesReservedForCustomers = reserve; config.authRateLimit = limited; console.error = realError; }
  });

  it("sms_new_numbers_per_address_per_day", async () => {
    const fromIp = await prisma.auditLog.count({ where: { action: "customer.code_sent", ip: TEST_IP, createdAt: { gte: new Date(Date.now() - 86_400_000) }, details: { path: ["newNumber"], equals: true } } });
    const known = mobile();
    await prisma.user.create({ data: { id: known, name: "c", email: `${known}@customer.invalid`, phoneNumber: known, role: "customer" } });
    const { customerCodesNewPerIpPerDay: perIp, authRateLimit: limited } = config;
    config.customerCodesNewPerIpPerDay = fromIp + 2; config.authRateLimit = true;
    try {
      const send = async (p: string) => (await withHumanCheck(post("/phone-number/send-otp")).send({ phoneNumber: p })).status;
      assert.deepEqual([await send(mobile()), await send(mobile()), await send(mobile())], [200, 200, 429]);
      assert.equal(await send(known), 200); // an existing customer is not held by the per-address limit
    } finally { config.customerCodesNewPerIpPerDay = perIp; config.authRateLimit = limited; }
  });
});
