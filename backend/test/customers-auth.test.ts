import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, type Agent, approvedTechnician, customerAgent, lastOutbox, makeApp, nextMobile, ORIGIN, prisma, request, resetAll,
  signUpTechnician, verifyContact, withHumanCheck } from "./helpers.js";

describe("customer sign-in by SMS code", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); await resetAll(); });
  after(async () => { await app.close(); });

  type Http = Agent | ReturnType<typeof request>;
  const sendOtp = (agent: Http, phoneNumber: string) =>
    withHumanCheck(agent.post("/api/auth/phone-number/send-otp")).set("Origin", ORIGIN).send({ phoneNumber });
  const verify = (agent: Http, body: Record<string, unknown>) =>
    agent.post("/api/auth/phone-number/verify").set("Origin", ORIGIN).send(body);
  const smsCount = (recipient: string) => prisma.devOutbox.count({ where: { recipient, channel: "sms" } });

  it("a new number signs in by code as a customer", async () => {
    const phone = nextMobile();
    const agent = request.agent(app.getHttpServer());
    assert.equal((await sendOtp(agent, phone)).status, 200);
    assert.equal(await smsCount(phone), 1);
    const res = await verify(agent, { phoneNumber: phone, code: (await lastOutbox(phone, "sms")).body });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.match(String(res.headers["set-cookie"]), /session_token/);

    const user = await prisma.user.findUniqueOrThrow({ where: { phoneNumber: phone } });
    assert.equal(user.role, "customer");
    assert.equal(user.email, `${phone}@customer.invalid`);
    assert.equal(user.phoneNumberVerified, true);
    assert.ok(await prisma.customerProfile.findUnique({ where: { userId: user.id } }));
    assert.equal(await prisma.devOutbox.count({ where: { recipient: user.email, channel: "email" } }), 0);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "customer.signed_in", actorId: user.id } }));
    assert.equal((await agent.get("/api/me")).status, 200);
  });

  it("staff numbers never sign in by code", async () => {
    const { agent: admin } = await adminWithTotp(app, "cust-admin@example.test");
    const tech = await approvedTechnician(app, admin, "cust-tech@example.test");
    const senior = await approvedTechnician(app, admin, "cust-senior@example.test", true);
    const adminUser = await prisma.user.findUniqueOrThrow({ where: { email: "cust-admin@example.test" } });

    // What a wrong code looks like for an ordinary new number.
    const fresh = nextMobile();
    const http = request(app.getHttpServer());
    await sendOtp(http, fresh);
    const wrong = (await lastOutbox(fresh, "sms")).body === "000000" ? "111111" : "000000";
    const expected = await verify(http, { phoneNumber: fresh, code: wrong });
    assert.equal(expected.status, 400);

    for (const userId of [tech.userId, senior.userId, adminUser.id]) {
      const phone = nextMobile();
      await prisma.user.update({ where: { id: userId }, data: { phoneNumber: phone, phoneNumberVerified: true } });
      const sessionsBefore = await prisma.session.count({ where: { userId } });

      const send = await sendOtp(http, phone);
      assert.equal(send.status, 200);
      assert.equal(await smsCount(phone), 0, "no SMS goes to a staff number");

      const res = await verify(http, { phoneNumber: phone, code: "000000" });
      assert.deepEqual({ status: res.status, body: res.body }, { status: expected.status, body: expected.body });
      assert.equal(res.headers["set-cookie"], undefined);

      // Even the real (never sent) code is refused the same way.
      const stored = await prisma.verification.findFirstOrThrow({ where: { identifier: `phone-number-otp-${phone}` }, orderBy: { createdAt: "desc" } });
      const real = await verify(http, { phoneNumber: phone, code: stored.value.split(":")[0] });
      assert.deepEqual({ status: real.status, body: real.body }, { status: expected.status, body: expected.body });
      assert.equal(await prisma.session.count({ where: { userId } }), sessionsBefore);
    }
  });

  it("a wrong code signs nobody in", async () => {
    const phone = nextMobile();
    const http = request(app.getHttpServer());
    await sendOtp(http, phone);
    const wrong = (await lastOutbox(phone, "sms")).body === "000000" ? "111111" : "000000";
    const res = await verify(http, { phoneNumber: phone, code: wrong });
    assert.equal(res.status, 400);
    assert.equal(res.headers["set-cookie"], undefined);
    assert.equal(await prisma.user.count({ where: { phoneNumber: phone } }), 0);
  });

  it("customers cannot use staff routes", async () => {
    const { agent } = await customerAgent(app);
    for (const path of ["/api/technician/dashboard", "/api/admin/requests", "/api/queue"]) {
      assert.equal((await agent.get(path)).status, 403, path);
    }
  });

  it("technician mobile check still works and still needs updatePhoneNumber", async () => {
    const agent = await signUpTechnician(app, "cust-mobile@example.test");
    const phone = nextMobile();
    assert.equal((await sendOtp(agent, phone)).status, 200);
    const ok = await verify(agent, { phoneNumber: phone, code: (await lastOutbox(phone, "sms")).body, updatePhoneNumber: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "cust-mobile@example.test" } });
    assert.equal(user.role, "technician");
    assert.equal(user.phoneNumber, phone);
    assert.equal((await verify(agent, { phoneNumber: nextMobile(), code: "123456" })).status, 403);
  });

  it("a signed-in customer cannot change their number", async () => {
    const { agent, userId, phone } = await customerAgent(app);
    const other = nextMobile();
    assert.equal((await sendOtp(agent, other)).status, 200);
    const res = await verify(agent, { phoneNumber: other, code: (await lastOutbox(other, "sms")).body, updatePhoneNumber: true });
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).phoneNumber, phone);
    assert.equal(await prisma.user.count({ where: { phoneNumber: other } }), 0);
  });

  it("a signed-in technician cannot take over a staff number by verify", async () => {
    const agent = await signUpTechnician(app, "cust-taker@example.test");
    const staffPhone = nextMobile();
    await prisma.user.update({ where: { email: "cust-mobile@example.test" }, data: { phoneNumber: staffPhone, phoneNumberVerified: true } });
    const staff = await prisma.user.findUniqueOrThrow({ where: { email: "cust-mobile@example.test" } });
    const sessionsBefore = await prisma.session.count({ where: { userId: staff.id } });
    assert.equal((await sendOtp(agent, staffPhone)).status, 200);
    assert.equal(await smsCount(staffPhone), 0);
    const stored = await prisma.verification.findFirstOrThrow({ where: { identifier: `phone-number-otp-${staffPhone}` }, orderBy: { createdAt: "desc" } });
    const res = await verify(agent, { phoneNumber: staffPhone, code: stored.value.split(":")[0], updatePhoneNumber: true });
    assert.notEqual(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.headers["set-cookie"], undefined);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: staff.id } })).phoneNumber, staffPhone);
    assert.equal(await prisma.session.count({ where: { userId: staff.id } }), sessionsBefore);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { email: "cust-taker@example.test" } })).phoneNumber, null);
  });

  it("the database never holds a readable code", async () => {
    const phone = nextMobile();
    await sendOtp(request(app.getHttpServer()), phone);
    const code = (await lastOutbox(phone, "sms")).body;
    const row = await prisma.verification.findFirstOrThrow({ where: { identifier: `phone-number-otp-${phone}` } });
    assert.ok(!row.value.includes(code));
    assert.equal((await verify(request(app.getHttpServer()), { phoneNumber: phone, code: "000000" })).status, 400);
    assert.equal((await verify(request(app.getHttpServer()), { phoneNumber: phone, code })).status, 200);
  });

  it("checking a code answers a staff number like any other: with no code sent, and after one was asked for", async () => {
    const t = await signUpTechnician(app, "otp-probe@example.test");
    const staffPhone = await verifyContact(t, "otp-probe@example.test"), free = nextMobile();
    const http = () => request(app.getHttpServer());
    const check = async (phoneNumber: string) => { const r = await http().post("/api/auth/phone-number/verify").set("Origin", ORIGIN).send({ phoneNumber, code: "000000" }); return [r.status, r.body.code]; };
    assert.deepEqual(await check(staffPhone), await check(free));
    for (const phoneNumber of [staffPhone, free]) assert.equal((await withHumanCheck(http().post("/api/auth/phone-number/send-otp")).set("Origin", ORIGIN).send({ phoneNumber })).status, 200);
    for (let i = 0; i < 7; i++) assert.deepEqual(await check(staffPhone), await check(free), `try ${i}`);
  });

  it("technician sign-up cannot take a customer placeholder email", async () => {
    const email = `${nextMobile()}@customer.invalid`;
    const res = await withHumanCheck(request(app.getHttpServer()).post("/api/technicians/sign-up")).set("Origin", ORIGIN)
      .send({ name: "کارشناس آزمایشی", email, username: "cust_placeholder", password: "correct-horse-battery-staple", acceptTerms: true, acceptPrivacy: true });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(await prisma.user.count({ where: { email } }), 0);
  });

  it("password phone sign-in stays blocked", async () => {
    const res = await request(app.getHttpServer()).post("/api/auth/sign-in/phone-number").set("Origin", ORIGIN)
      .send({ phoneNumber: nextMobile(), password: "correct-horse-battery-staple" });
    assert.equal(res.status, 403);
  });
  describe("the code itself (audit F-24)", () => {
    const wrongOf = (code: string) => (code === "000000" ? "111111" : "000000");
    const codeFor = async (phone: string) => { assert.equal((await sendOtp(request(app.getHttpServer()), phone)).status, 200); return (await lastOutbox(phone, "sms")).body; };

    it("5 wrong tries spend the code: the right code then fails too", async () => {
      const phone = nextMobile(), code = await codeFor(phone), http = request(app.getHttpServer());
      for (let i = 0; i < 5; i++) assert.equal((await verify(http, { phoneNumber: phone, code: wrongOf(code) })).status, 400, `try ${i + 1}`);
      const late = await verify(http, { phoneNumber: phone, code });
      assert.equal(late.status, 403, JSON.stringify(late.body));
      assert.equal(late.body.code, "TOO_MANY_ATTEMPTS");
      assert.equal(late.headers["set-cookie"], undefined);
      assert.equal(await prisma.user.count({ where: { phoneNumber: phone } }), 0);
    });

    it("4 wrong tries do not lock; the right code still works", async () => {
      const phone = nextMobile(), code = await codeFor(phone), http = request(app.getHttpServer());
      for (let i = 0; i < 4; i++) await verify(http, { phoneNumber: phone, code: wrongOf(code) });
      assert.equal((await verify(http, { phoneNumber: phone, code })).status, 200);
    });

    it("the code expires after 300 seconds", async () => {
      const phone = nextMobile(), code = await codeFor(phone), http = request(app.getHttpServer());
      const row = await prisma.verification.findFirstOrThrow({ where: { identifier: `phone-number-otp-${phone}` }, orderBy: { createdAt: "desc" } });
      assert.ok(Math.abs(row.expiresAt.getTime() - row.createdAt.getTime() - 300_000) < 5_000, "stored expiry is 300 s");
      await prisma.verification.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } }); // the clock passes 300 s
      const res = await verify(http, { phoneNumber: phone, code });
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.equal(res.body.code, "OTP_EXPIRED");
      assert.equal(res.headers["set-cookie"], undefined);
    });

    it("a code works once", async () => {
      const phone = nextMobile(), code = await codeFor(phone);
      assert.equal((await verify(request(app.getHttpServer()), { phoneNumber: phone, code })).status, 200);
      const again = await verify(request(app.getHttpServer()), { phoneNumber: phone, code });
      assert.equal(again.status, 400, JSON.stringify(again.body));
      assert.equal(again.headers["set-cookie"], undefined);
    });

    it("a new code replaces the old one", async () => {
      const phone = nextMobile(), http = request(app.getHttpServer());
      let first = await codeFor(phone), second = await codeFor(phone);
      while (first === second) { second = await codeFor(phone); } // 1 in a million: ask again for a different one
      assert.equal((await verify(http, { phoneNumber: phone, code: first })).status, 400);
      assert.equal((await verify(http, { phoneNumber: phone, code: second })).status, 200);
    });
  });
});
