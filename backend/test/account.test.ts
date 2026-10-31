import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, type Agent, customerAgent, lastOutbox, makeApp, nextMobile, ORIGIN, PASSWORD, prisma, request, resetAll,
  signIn, signUpTechnician, verifyContact } from "./helpers.js";

const NEW_EMAIL = "new@test.example";
const NEW_PASSWORD = "another-long-password-42";

describe("account: email, mobile, password", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(async () => { await resetAll(); });

  const post = (agent: Agent, path: string, body: object) => agent.post(`/api/auth${path}`).set("Origin", ORIGIN).send(body);
  /** Technician with verified email and mobile. */
  async function technician(email = "t1@example.test") {
    const agent = await signUpTechnician(app, email);
    const mobile = await verifyContact(agent, email);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    return { agent, email, mobile, user };
  }
  async function requestCode(agent: Agent, newEmail = NEW_EMAIL) {
    const res = await post(agent, "/email-otp/request-email-change", { newEmail });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return (await lastOutbox(newEmail, "email")).body.match(/\d{6}/)![0];
  }

  it("email: code to the new address; wrong code refused; right code changes it and tells the old address", async () => {
    const t = await technician();
    const code = await requestCode(t.agent);
    const msg = await lastOutbox(NEW_EMAIL, "email");
    assert.equal(msg.subject, "کد تغییر ایمیل پشتیبان پی‌سی");

    const wrong = await post(t.agent, "/email-otp/change-email", { newEmail: NEW_EMAIL, otp: code === "000000" ? "111111" : "000000" });
    assert.equal(wrong.status, 400);
    assert.equal((await t.agent.get("/api/me")).body.email, t.email);

    const ok = await post(t.agent, "/email-otp/change-email", { newEmail: NEW_EMAIL, otp: code });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await t.agent.get("/api/me")).body.email, NEW_EMAIL);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: t.user.id } })).emailVerified, true);

    const notice = await lastOutbox(t.email, "email");
    assert.equal(notice.subject, "ایمیل حسابت عوض شد");
    assert.doesNotMatch(notice.body, /\d{6}/);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "account.email_changed", actorId: t.user.id } });
    assert.deepEqual(audit.details, { from: t.email, to: NEW_EMAIL });
    assert.doesNotMatch(JSON.stringify(audit.details), new RegExp(code));
  });

  it("email: an expired code is refused", async () => {
    const t = await technician();
    const code = await requestCode(t.agent);
    await prisma.verification.updateMany({ where: { identifier: { startsWith: "change-email-" } }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await post(t.agent, "/email-otp/change-email", { newEmail: NEW_EMAIL, otp: code })).status, 400);
    assert.equal((await t.agent.get("/api/me")).body.email, t.email);
  });

  it("email: 5 tries per code — the right code still works after 4 wrong ones, not after 5", async () => {
    const t = await technician();
    const wrongCode = (c: string) => (c === "000000" ? "111111" : "000000");
    let code = await requestCode(t.agent);
    for (let i = 0; i < 4; i++) assert.equal((await post(t.agent, "/email-otp/change-email", { newEmail: NEW_EMAIL, otp: wrongCode(code) })).status, 400);
    assert.equal((await post(t.agent, "/email-otp/change-email", { newEmail: NEW_EMAIL, otp: code })).status, 200);

    const t2 = await technician("t2@example.test");
    code = await requestCode(t2.agent, "other@test.example");
    for (let i = 0; i < 5; i++) assert.equal((await post(t2.agent, "/email-otp/change-email", { newEmail: "other@test.example", otp: wrongCode(code) })).status, 400);
    const sixth = await post(t2.agent, "/email-otp/change-email", { newEmail: "other@test.example", otp: code });
    assert.equal(sixth.status, 403);
    assert.equal(sixth.body.code, "TOO_MANY_ATTEMPTS");
    assert.equal((await t2.agent.get("/api/me")).body.email, "t2@example.test");
  });

  it("email: a taken address gets the same reply and no message", async () => {
    const t = await technician();
    await signUpTechnician(app, "taken@example.test");
    const before = await prisma.devOutbox.count({ where: { recipient: "taken@example.test" } });
    const res = await post(t.agent, "/email-otp/request-email-change", { newEmail: "taken@example.test" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { success: true });
    assert.equal(await prisma.devOutbox.count({ where: { recipient: "taken@example.test" } }), before);
  });

  it("email: customer placeholder addresses are refused; customers cannot change their email", async () => {
    const t = await technician();
    for (const newEmail of ["09120000000@customer.invalid", "X@Customer.Invalid"]) {
      const res = await post(t.agent, "/email-otp/request-email-change", { newEmail });
      assert.equal(res.status, 400, newEmail);
      assert.equal(res.body.message, "INVALID_EMAIL");
    }
    const bad = await post(t.agent, "/email-otp/change-email", { newEmail: "09120000000@customer.invalid", otp: "123456" });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.message, "INVALID_EMAIL");

    const { agent } = await customerAgent(app);
    for (const path of ["/email-otp/request-email-change", "/email-otp/change-email"]) {
      const res = await post(agent, path, { newEmail: NEW_EMAIL, otp: "123456" });
      assert.equal(res.status, 403, path);
      assert.equal(res.body.message, "CUSTOMER_EMAIL_FIXED");
    }
    assert.equal(await prisma.devOutbox.count({ where: { recipient: NEW_EMAIL } }), 0);
  });

  it("email-otp sign-in, verification and password endpoints are blocked", async () => {
    const anon = request.agent(app.getHttpServer());
    for (const path of ["/email-otp/send-verification-otp", "/email-otp/verify-email", "/email-otp/check-verification-otp",
      "/email-otp/request-password-reset", "/email-otp/reset-password", "/sign-in/email-otp", "/forget-password/email-otp"]) {
      const res = await post(anon, path, { email: "t1@example.test", type: "sign-in", otp: "123456", password: PASSWORD });
      assert.equal(res.status, 403, path);
    }
  });

  it("account changes need a session", async () => {
    const anon = request.agent(app.getHttpServer());
    for (const [path, body] of [["/email-otp/request-email-change", { newEmail: NEW_EMAIL }], ["/email-otp/change-email", { newEmail: NEW_EMAIL, otp: "123456" }],
      ["/change-password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }]] as const) {
      assert.equal((await post(anon, path, body)).status, 401, path);
    }
  });

  it("admin/update-user is blocked, even for an admin with TOTP", async () => {
    const { agent } = await adminWithTotp(app);
    await signUpTechnician(app, "t1@example.test");
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "t1@example.test" } });
    const res = await post(agent, "/admin/update-user", { userId: user.id, data: { name: "x" } });
    assert.equal(res.status, 403);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).name, user.name);
  });

  it("mobile: a code to the new number changes it; a number another account owns answers like a wrong code", async () => {
    const t = await technician();
    const next = nextMobile();
    assert.equal((await post(t.agent, "/phone-number/send-otp", { phoneNumber: next })).status, 200);
    const code = (await lastOutbox(next, "sms")).body;
    const ok = await post(t.agent, "/phone-number/verify", { phoneNumber: next, code, updatePhoneNumber: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await t.agent.get("/api/me")).body.phoneNumber, next);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "account.mobile_changed", actorId: t.user.id, details: { path: ["to"], equals: next } } });
    assert.deepEqual(audit.details, { from: t.mobile, to: next });

    // The customer gets a real code for their own number (send-otp is their sign-in); it must still not move the number.
    const c = await customerAgent(app);
    // No code asked for: a taken number answers exactly like a free one.
    const noCode = async (phoneNumber: string) => (await post(t.agent, "/phone-number/verify", { phoneNumber, code: "123456", updatePhoneNumber: true })).body;
    assert.deepEqual(await noCode(c.phone), await noCode(nextMobile()));
    assert.equal((await post(t.agent, "/phone-number/send-otp", { phoneNumber: c.phone })).status, 200);
    const customerCode = (await lastOutbox(c.phone, "sms")).body;
    const taken = await post(t.agent, "/phone-number/verify", { phoneNumber: c.phone, code: customerCode, updatePhoneNumber: true });
    assert.equal(taken.status, 400);
    assert.equal(taken.body.code, "INVALID_OTP");
    assert.equal((await t.agent.get("/api/me")).body.phoneNumber, next);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).phoneNumber, c.phone);
  });

  it("password: wrong current password refused; a change signs out every other session, whatever the body says", async () => {
    const t = await technician();
    const wrong = await post(t.agent, "/change-password", { currentPassword: "not-the-password-1", newPassword: NEW_PASSWORD });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.code, "INVALID_PASSWORD");

    const other = (await signIn(app, t.email)).agent;
    assert.equal((await other.get("/api/me")).status, 200);
    const ok = await post(t.agent, "/change-password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await other.get("/api/me")).status, 401);
    assert.equal((await t.agent.get("/api/me")).status, 200);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "account.password_changed", actorId: t.user.id } });
    assert.doesNotMatch(JSON.stringify(audit.details ?? null), /password-42|staple/);

    const other2 = (await signIn(app, t.email, NEW_PASSWORD)).agent;
    const again = await post(t.agent, "/change-password", { currentPassword: NEW_PASSWORD, newPassword: PASSWORD, revokeOtherSessions: false });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal((await other2.get("/api/me")).status, 401);
  });
});
