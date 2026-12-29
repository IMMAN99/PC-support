import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { adminWithTotp, approvedTechnician, type Agent, customerAgent, lastOutbox, makeApp, nextMobile, ORIGIN, PASSWORD, prisma, request, resetAll,
  signInFull, signUpTechnician, submittedTechnician, verifyContact, withHumanCheck } from "./helpers.js";

const NEW_EMAIL = "new@test.example";
const NEW_PASSWORD = "another-long-password-42";

describe("account: email, mobile, password", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(async () => { await resetAll(); });

  const post = (agent: Agent, path: string, body: object) => withHumanCheck(agent.post(`/api/auth${path}`)).set("Origin", ORIGIN).send(body);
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
    assert.deepEqual(audit.details, { from: "t***@example.test", to: "n***@test.example" }); // masked by the audit_log trigger
    assert.doesNotMatch(JSON.stringify(audit.details), new RegExp(code));
  });

  it("email: a failing notice to the old address does not turn the finished change into an error", async () => {
    const t = await technician();
    const code = await requestCode(t.agent);
    const errors: string[] = [], orig = console.error;
    console.error = (...a: unknown[]) => { errors.push(a.join(" ")); };
    config.smtpUrl = "smtp://127.0.0.1:1"; // closed port: only the notice (sent after the change) goes through SMTP
    try {
      const ok = await post(t.agent, "/email-otp/change-email", { newEmail: NEW_EMAIL, otp: code });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
    } finally { config.smtpUrl = ""; console.error = orig; }
    assert.equal((await t.agent.get("/api/me")).body.email, NEW_EMAIL);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "account.email_changed", actorId: t.user.id } }));
    assert.ok(errors.some((e) => e.includes("email change notice failed")), errors.join("|"));
    assert.ok(!errors.some((e) => e.includes(t.email) || e.includes(code)));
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

  it("staff: changing username, email or mobile needs a sign-in from the last 10 minutes (audit F-02)", async () => {
    const t = await technician();
    const age = (minutes: number) => prisma.session.updateMany({ where: { userId: t.user.id }, data: { createdAt: new Date(Date.now() - minutes * 60_000) } });
    const next = nextMobile();
    const attempts = async () => [
      await post(t.agent, "/update-user", { username: "fresh_name_1" }),
      await post(t.agent, "/email-otp/request-email-change", { newEmail: NEW_EMAIL }),
      await post(t.agent, "/email-otp/change-email", { newEmail: NEW_EMAIL, otp: "123456" }),
      await post(t.agent, "/phone-number/verify", { phoneNumber: next, code: "123456", updatePhoneNumber: true }),
    ];
    await age(11);
    for (const res of await attempts()) {
      assert.equal(res.status, 403, JSON.stringify(res.body));
      assert.equal(res.body.message, "FRESH_SIGN_IN_REQUIRED");
    }
    assert.equal(await prisma.devOutbox.count({ where: { recipient: NEW_EMAIL } }), 0);
    await age(9);
    assert.equal((await post(t.agent, "/update-user", { username: "fresh_name_1" })).status, 200);
    assert.equal((await post(t.agent, "/email-otp/request-email-change", { newEmail: NEW_EMAIL })).status, 200);
  });

  it("staff: the first mobile check needs no fresh sign-in; changing a verified number does", async () => {
    const email = "first@example.test";
    const agent = await signUpTechnician(app, email);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const link = new URL((await lastOutbox(email, "email")).body.match(/https?:\/\/\S+/)![0]);
    assert.ok((await agent.get(link.pathname + link.search)).status < 400);
    await prisma.session.updateMany({ where: { userId: user.id }, data: { createdAt: new Date(Date.now() - 11 * 60_000) } });
    const mobile = nextMobile();
    assert.equal((await post(agent, "/phone-number/send-otp", { phoneNumber: mobile })).status, 200);
    const code = (await lastOutbox(mobile, "sms")).body;
    const first = await post(agent, "/phone-number/verify", { phoneNumber: mobile, code, updatePhoneNumber: true });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const change = await post(agent, "/phone-number/verify", { phoneNumber: nextMobile(), code: "123456", updatePhoneNumber: true });
    assert.equal(change.status, 403);
    assert.equal(change.body.message, "FRESH_SIGN_IN_REQUIRED");
  });

  it("password reset ends every existing session (a stolen cookie stops working)", async () => {
    const t = await technician();
    const thief = (await signInFull(app, t.email)).agent;
    assert.equal((await thief.get("/api/me")).status, 200);
    const req = await post(request.agent(app.getHttpServer()), "/request-password-reset", { email: t.email, redirectTo: `${ORIGIN}/reset` });
    assert.equal(req.status, 200, JSON.stringify(req.body));
    const token = (await lastOutbox(t.email, "email", /reset-password\//)).body.match(/reset-password\/([^?\s/]+)/)![1];
    const done = await post(request.agent(app.getHttpServer()), "/reset-password", { newPassword: NEW_PASSWORD, token });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal((await thief.get("/api/me")).status, 401);
    assert.equal((await t.agent.get("/api/me")).status, 401);
    assert.equal((await signInFull(app, t.email, NEW_PASSWORD)).status, 200);
  });

  it("password reset request: an unknown email gets the same status and body as a known one, and no message (audit F-26)", async () => {
    const t = await technician();
    const ask = (email: string) => post(request.agent(app.getHttpServer()), "/request-password-reset", { email, redirectTo: `${ORIGIN}/reset` });
    const known = await ask(t.email);
    const unknown = await ask("nobody-here@example.test");
    assert.equal(known.status, 200, JSON.stringify(known.body));
    assert.deepEqual({ status: unknown.status, body: unknown.body }, { status: known.status, body: known.body });
    await lastOutbox(t.email, "email", /reset-password\//); // sent in the background, after the answer
    assert.equal(await prisma.devOutbox.count({ where: { recipient: "nobody-here@example.test" } }), 0);
    assert.equal(await prisma.devOutbox.count({ where: { recipient: t.email, subject: "بازیابی رمز عبور پشتیبان پی‌سی" } }), 1);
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
    const mask = (m: string) => `${m.slice(0, 4)}***${m.slice(-4)}`; // the audit_log trigger stores mobiles masked
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "account.mobile_changed", actorId: t.user.id, details: { path: ["to"], equals: mask(next) } } });
    assert.deepEqual(audit.details, { from: mask(t.mobile), to: mask(next) });

    // The customer gets a real code for their own number (send-otp is their sign-in); it must still not move the number.
    const c = await customerAgent(app);
    // No code asked for: a taken number answers exactly like a free one.
    const noCode = async (phoneNumber: string) => (await post(t.agent, "/phone-number/verify", { phoneNumber, code: "123456", updatePhoneNumber: true })).body;
    assert.deepEqual(await noCode(c.phone), await noCode(nextMobile()));
    assert.equal((await post(t.agent, "/phone-number/send-otp", { phoneNumber: c.phone })).status, 200);
    const customerCode = (await lastOutbox(c.phone, "sms")).body;
    const taken = await post(t.agent, "/phone-number/verify", { phoneNumber: c.phone, code: customerCode, updatePhoneNumber: true });
    // The right code (only the phone's holder has it) gets a clear answer and an audit row; the number does not move.
    assert.equal(taken.status, 400);
    assert.equal(taken.body.code, "MOBILE_TAKEN");
    assert.equal((await t.agent.get("/api/me")).body.phoneNumber, next);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: c.userId } })).phoneNumber, c.phone);
    const conflict = await prisma.auditLog.findFirstOrThrow({ where: { action: "account.mobile_conflict", actorId: t.user.id } });
    assert.deepEqual(conflict.details, { phoneNumber: mask(c.phone), ownerId: c.userId });
    assert.equal(await prisma.auditLog.count({ where: { action: "account.mobile_changed", actorId: t.user.id, details: { path: ["to"], equals: mask(c.phone) } } }), 0);

    // A wrong code for a taken number is still the plain wrong-code answer.
    assert.equal((await post(t.agent, "/phone-number/send-otp", { phoneNumber: c.phone })).status, 200);
    const wrong = await post(t.agent, "/phone-number/verify", { phoneNumber: c.phone, code: "000000", updatePhoneNumber: true });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.code, "INVALID_OTP");
    assert.equal(await prisma.auditLog.count({ where: { action: "account.mobile_conflict", actorId: t.user.id } }), 1);
  });

  it("password: wrong current password refused; a change signs out every other session, whatever the body says", async () => {
    const t = await technician();
    const wrong = await post(t.agent, "/change-password", { currentPassword: "not-the-password-1", newPassword: NEW_PASSWORD });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.code, "INVALID_PASSWORD");

    const other = (await signInFull(app, t.email)).agent;
    assert.equal((await other.get("/api/me")).status, 200);
    const ok = await post(t.agent, "/change-password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await other.get("/api/me")).status, 401);
    assert.equal((await t.agent.get("/api/me")).status, 200);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "account.password_changed", actorId: t.user.id } });
    assert.doesNotMatch(JSON.stringify(audit.details ?? null), /password-42|staple/);

    const other2 = (await signInFull(app, t.email, NEW_PASSWORD)).agent;
    const again = await post(t.agent, "/change-password", { currentPassword: NEW_PASSWORD, newPassword: PASSWORD, revokeOtherSessions: false });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal((await other2.get("/api/me")).status, 401);
  });
});

/** The on-site documents (A-17), straight in the database: an approved technician has no upload step. */
const onsiteDocuments = (userId: string, types: ("criminal_record" | "proof_of_address" | "agreement")[] = ["criminal_record", "proof_of_address", "agreement"]) =>
  prisma.technicianDocument.createMany({ data: types.map((type) => ({ userId, type, storedName: `${userId}-${type}`, originalName: "x.png", mimeType: "image/png", size: 1 })) });

describe("account: work profile after approval", () => {
  let app: INestApplication;
  let admin: Agent;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(async () => { await resetAll(); admin = (await adminWithTotp(app)).agent; });

  const put = (agent: Agent, body: object) => agent.put("/api/technician/profile").set("Origin", ORIGIN).send(body);
  const NEW = { skills: ["printers", "malware"], tools: ["dorsandesk"], onSite: true, serviceArea: "تهران، ونک", preferredHours: "عصرها" };

  it("on-site work can't be switched on without the on-site documents on file", async () => {
    const t = await approvedTechnician(app, admin, "ap0@example.test");
    const res = await put(t.agent, NEW);
    assert.deepEqual([res.status, res.body.message], [409, "DOCUMENTS_REQUIRED"]);
    assert.equal((await prisma.technicianProfile.findUniqueOrThrow({ where: { userId: t.userId } })).onSite, false);
    await onsiteDocuments(t.userId, ["criminal_record", "proof_of_address"]);
    assert.equal((await put(t.agent, NEW)).status, 409); // the agreement is still missing
    await onsiteDocuments(t.userId, ["agreement"]);
    assert.equal((await put(t.agent, NEW)).status, 200);
  });

  it("saves the five fields, GET returns them, audit lists the changed keys, status stays approved", async () => {
    const t = await approvedTechnician(app, admin, "ap1@example.test");
    await onsiteDocuments(t.userId);
    const before = await prisma.technicianProfile.findUniqueOrThrow({ where: { userId: t.userId } });
    const res = await put(t.agent, NEW);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body, NEW);

    const got = await t.agent.get("/api/technician/account");
    assert.equal(got.status, 200);
    assert.deepEqual(got.body, { profile: NEW, changeRequests: [] });

    const after = await prisma.technicianProfile.findUniqueOrThrow({ where: { userId: t.userId } });
    assert.equal(after.yearsExperience, before.yearsExperience); // untouched fields stay
    assert.equal((await prisma.technicianApplication.findUniqueOrThrow({ where: { userId: t.userId } })).status, "approved");
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "technician.profile_updated", actorId: t.userId } });
    assert.deepEqual((audit.details as { fields: string[] }).fields.sort(), ["onSite", "preferredHours", "serviceArea", "skills", "tools"]);

    // saving the same values again changes nothing
    assert.equal((await put(t.agent, NEW)).status, 200);
    const again = await prisma.auditLog.findMany({ where: { action: "technician.profile_updated", actorId: t.userId }, orderBy: { createdAt: "desc" } });
    assert.deepEqual((again[0].details as { fields: string[] }).fields, []);
  });

  it("unknown skill or tool → 400 with its own code", async () => {
    const t = await approvedTechnician(app, admin, "ap2@example.test");
    await onsiteDocuments(t.userId);
    const skill = await put(t.agent, { ...NEW, skills: ["printers", "time_travel"] });
    assert.equal(skill.status, 400);
    assert.equal(skill.body.message, "UNKNOWN_SKILL");
    const tool = await put(t.agent, { ...NEW, tools: ["teamviewer"] });
    assert.equal(tool.status, 400);
    assert.equal(tool.body.message, "UNKNOWN_TOOL");
    assert.deepEqual((await t.agent.get("/api/technician/account")).body.profile.skills, ["windows_boot", "network_wifi"]);
  });

  it("fields only the review covers → 400 FIELD_NOT_EDITABLE, nothing saved", async () => {
    const t = await approvedTechnician(app, admin, "ap3@example.test");
    await onsiteDocuments(t.userId);
    for (const key of ["bio", "workHistory", "languages", "yearsExperience"]) {
      const res = await put(t.agent, { ...NEW, [key]: key === "languages" ? ["en"] : key === "yearsExperience" ? 20 : "x" });
      assert.equal(res.status, 400, key);
      assert.equal(res.body.message, "FIELD_NOT_EDITABLE", key);
    }
    assert.deepEqual((await t.agent.get("/api/technician/account")).body.profile.skills, ["windows_boot", "network_wifi"]);
  });

  it("same limits as the application form", async () => {
    const t = await approvedTechnician(app, admin, "ap4@example.test");
    await onsiteDocuments(t.userId);
    assert.equal((await put(t.agent, { ...NEW, serviceArea: "x".repeat(201) })).body.message, "INVALID_TEXT");
    assert.equal((await put(t.agent, { ...NEW, preferredHours: "x".repeat(201) })).body.message, "INVALID_TEXT");
    assert.equal((await put(t.agent, { ...NEW, skills: [] })).status, 400);
    assert.equal((await put(t.agent, { ...NEW, tools: [] })).status, 400);
    assert.equal((await put(t.agent, { ...NEW, serviceArea: "" })).body.message, "SERVICE_AREA_REQUIRED");
    assert.equal((await put(t.agent, { ...NEW, onSite: "yes" })).status, 400);
  });

  it("not on site: the service area is not stored, whatever the body says", async () => {
    const t = await approvedTechnician(app, admin, "ap6@example.test");
    await onsiteDocuments(t.userId);
    assert.equal((await put(t.agent, NEW)).status, 200);
    const res = await put(t.agent, { ...NEW, onSite: false, serviceArea: "تهران، ونک" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.serviceArea, null);
    assert.equal((await t.agent.get("/api/technician/account")).body.profile.serviceArea, null);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "technician.profile_updated", actorId: t.userId }, orderBy: { createdAt: "desc" } });
    assert.deepEqual((audit.details as { fields: string[] }).fields.sort(), ["onSite", "serviceArea"]);
  });

  it("technicians who are not approved get 403", async () => {
    const t = await submittedTechnician(app, "ap5@example.test");
    assert.equal((await put(t.agent, NEW)).status, 403);
    assert.equal((await t.agent.get("/api/technician/account")).status, 403);
  });
});
