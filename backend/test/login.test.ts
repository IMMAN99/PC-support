import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { symmetricDecrypt } from "better-auth/crypto";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { setOwner } from "../src/cli/owner.js";
import { adminWithTotp, approvedTechnician, createAdmin, customerAgent, lastOutbox, loginPost, makeApp, nextMobile, ORIGIN, PASSWORD, prisma, prove, proveSms, request, resetAll, signIn, signInFull,
  signUpTechnician, submittedTechnician, totp, usernameFor, withHumanCheck, type Agent } from "./helpers.js";

const EMAIL = "lo-admin@example.test";
describe("one login for everybody (auth/login.ts)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(resetAll);

  const fresh = () => request.agent(app.getHttpServer());
  const start = async (name: string) => { const agent = fresh(); const r = await loginPost(agent, "start", { name }, false); return { agent, ...r, status: r.status, body: r.body }; };
  const sessions = (userId: string) => prisma.session.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
  const byEmail = (email: string) => prisma.user.findUniqueOrThrow({ where: { email } });

  it("the first answer depends only on how the name is written, never on whether somebody has it", async () => {
    const c = await customerAgent(app), { secret } = await adminWithTotp(app, EMAIL);
    assert.ok(secret);
    const admin = await byEmail(EMAIL);
    for (const [known, unknown] of [[c.phone, nextMobile()], [admin.phoneNumber!, nextMobile()], [EMAIL, "nobody@example.test"], ["some_name", "no_name"]]) {
      const [a, b] = [await start(known), await start(unknown)];
      assert.deepEqual([a.status, a.body], [b.status, b.body]);
      assert.deepEqual(a.body, { done: false, ways: known.startsWith("09") ? ["sms", "password"] : ["password"] });
      const [p, q] = [await prove(a.agent, "password", "wrong-password-123"), await prove(b.agent, "password", "wrong-password-123")];
      assert.deepEqual([p.status, p.body], [q.status, q.body]);
      assert.equal(p.status, 401);
    }
    assert.equal((await start("  ")).status, 400);
  });

  it("a customer signs in with the SMS code; a new number becomes a customer", async () => {
    const phone = nextMobile(), s = await start(phone);
    assert.equal((await loginPost(s.agent, "send", {}, false)).body.code, "HUMAN_CHECK_FAILED");
    const done = await proveSms(s.agent, phone);
    assert.deepEqual([done.status, done.body], [200, { done: true }]);
    const me = await s.agent.get("/api/me");
    assert.deepEqual([me.body.role, me.body.more, me.body.setup], ["customer", false, false]);
    const u = await prisma.user.findUniqueOrThrow({ where: { phoneNumber: phone } });
    assert.equal((await sessions(u.id))[0].proofs, "sms");
    const again = await start(phone);
    assert.equal((await proveSms(again.agent, phone)).status, 200);
    assert.equal(await prisma.user.count({ where: { phoneNumber: phone } }), 1);
  });

  it("a code works once, five tries, and only in the browser that asked for it", async () => {
    const phone = nextMobile(), a = await start(phone), b = await start(phone);
    await loginPost(a.agent, "send", {});
    const code = (await lastOutbox(phone, "sms")).body, wrong = code === "000000" ? "111111" : "000000";
    assert.equal((await prove(b.agent, "sms", code)).status, 401, "another browser");
    for (let i = 0; i < 5; i++) assert.equal((await prove(a.agent, "sms", wrong)).status, 401);
    assert.equal((await prove(a.agent, "sms", code)).status, 401, "the tries are used up");
    await prisma.devOutbox.deleteMany();
    await loginPost(a.agent, "send", {});
    const next = (await lastOutbox(phone, "sms")).body;
    assert.ok(!(await prisma.verification.findMany()).some((v) => v.value.includes(next)), "never stored readable");
    assert.equal((await prove(a.agent, "sms", next)).status, 200);
    assert.equal((await prove(a.agent, "sms", next)).status, 401, "the sign-in is over");
  });

  it("twenty wrong codes for a stranger's number don't lock the number", async () => {
    const phone = nextMobile();
    for (let i = 0; i < 4; i++) { const s = await start(phone); for (let j = 0; j < 5; j++) assert.equal((await prove(s.agent, "sms", "123456")).status, 401); }
    assert.equal((await proveSms((await start(phone)).agent, phone)).status, 200);
  });

  it("staff: the password alone opens nothing; then the app or the SMS code", async () => {
    const { secret } = await adminWithTotp(app, EMAIL);
    const admin = await byEmail(EMAIL);
    for (const [way, value] of [["app", () => totp(secret, 1)], ["sms", null]] as const) {
      const s = await signIn(app, EMAIL), p = admin.phoneNumber!;
      assert.deepEqual(s.body, { done: false, ways: ["app", "backup", "sms"], phone: `${p.slice(0, 4)}***${p.slice(-4)}` });
      assert.equal((await s.agent.get("/api/me")).status, 401);
      const r = value ? await prove(s.agent, way, value()) : await proveSms(s.agent, p);
      assert.deepEqual([r.status, r.body], [200, { done: true }], way);
      assert.equal((await s.agent.get("/api/admin/technicians")).status, 200);
      assert.equal((await sessions(admin.id))[0].proofs, `password,${way}`);
    }
  });

  it("staff by mobile: the SMS code first still needs the password", async () => {
    await adminWithTotp(app, EMAIL);
    const phone = (await byEmail(EMAIL)).phoneNumber!, s = await start(phone);
    const r = await proveSms(s.agent, phone);
    assert.deepEqual([r.body.done, r.body.ways], [false, ["password"]]);
    assert.equal((await s.agent.get("/api/me")).status, 401);
    assert.equal((await prove(s.agent, "app", "123456")).status, 400, "a way that wasn't offered");
    assert.deepEqual((await prove(s.agent, "password", PASSWORD)).body, { done: true });
    assert.equal((await s.agent.get("/api/admin/technicians")).status, 200);
  });

  it("an app code works once: not for a second sign-in", async () => {
    const { secret } = await adminWithTotp(app, EMAIL), code = totp(secret, 1);
    assert.equal((await prove((await signIn(app, EMAIL)).agent, "app", code)).status, 200);
    assert.equal((await prove((await signIn(app, EMAIL)).agent, "app", code)).status, 401);
    const row = await prisma.twoFactor.findFirstOrThrow();
    assert.ok(await symmetricDecrypt({ key: config.authSecret, data: row.secret }), "the secret is stored encrypted");
  });

  it("an owner: the app or a backup code, never the SMS code; and can't switch the app off", async () => {
    const { agent, secret } = await adminWithTotp(app, EMAIL);
    await setOwner(EMAIL, true);
    const s = await signIn(app, EMAIL);
    assert.deepEqual(s.body.ways, ["app", "backup"]);
    assert.equal((await loginPost(s.agent, "send", {})).status, 400);
    assert.equal((await prove(s.agent, "app", totp(secret, 1))).status, 200);
    const off = await s.agent.post("/api/auth/two-factor/disable").set("Origin", ORIGIN).send({ password: PASSWORD });
    assert.deepEqual([off.status, off.body.message], [403, "OWNER_NEEDS_APP"]);
    assert.ok(agent);
  });

  it("a worker without a second way: the password opens only the setup", async () => {
    await createAdmin(EMAIL, "New", PASSWORD);
    const s = await signIn(app, EMAIL), post = (path: string, body: object) => s.agent.post(`/api/auth${path}`).set("Origin", ORIGIN).send(body);
    assert.deepEqual(s.body, { done: true });
    const me = await s.agent.get("/api/me");
    assert.deepEqual([me.status, me.body.more, me.body.setup], [200, true, true]);
    const no = await s.agent.get("/api/admin/technicians");
    assert.deepEqual([no.status, no.body.message], [403, "MORE_PROOF"]);
    for (const [path, body] of [["/change-password", { currentPassword: PASSWORD, newPassword: "another-long-password-1" }], ["/update-user", { username: "thief" }], ["/email-otp/request-email-change", { newEmail: "t@example.test" }]] as const)
      assert.deepEqual([(await post(path, body)).status, (await post(path, body)).body.message], [403, "MORE_PROOF"], path);
    const phone = nextMobile();
    await withHumanCheck(s.agent.post("/api/auth/phone-number/send-otp")).set("Origin", ORIGIN).send({ phoneNumber: phone });
    assert.equal((await post("/phone-number/verify", { phoneNumber: phone, code: (await lastOutbox(phone, "sms")).body, updatePhoneNumber: true })).status, 200);
    assert.equal((await s.agent.get("/api/admin/technicians")).status, 200, "confirming the number was the second proof");
  });

  it("setting up the app is the second proof too", async () => {
    await createAdmin(EMAIL, "New", PASSWORD);
    const { agent } = await signIn(app, EMAIL);
    const en = await agent.post("/api/auth/two-factor/enable").set("Origin", ORIGIN).send({ password: PASSWORD });
    assert.equal((await agent.get("/api/admin/technicians")).status, 403);
    assert.equal((await agent.post("/api/auth/two-factor/verify-totp").set("Origin", ORIGIN).send({ code: totp(new URL(en.body.totpURI).searchParams.get("secret")!) })).status, 200);
    assert.equal((await agent.get("/api/admin/technicians")).status, 200);
  });

  /** Signed in on the public website with the SMS code alone. */
  const onWebsite = (phone: string) => customerAgent(app, phone);

  it("a worker's SMS code on the website: a request, tracking and the credit check, nothing else", async () => {
    await adminWithTotp(app, EMAIL);
    const phone = (await byEmail(EMAIL)).phoneNumber!, { agent, userId } = await onWebsite(phone);
    assert.equal(userId, (await byEmail(EMAIL)).id);
    assert.equal((await sessions(userId))[0].proofs, "sms");
    const me = await agent.get("/api/me");
    assert.deepEqual([me.status, me.body.more, me.body.setup], [200, true, false]);
    assert.equal((await agent.get("/api/customer/credit-check")).status, 200);
    for (const path of ["/api/customer/requests", "/api/customer/plan", "/api/admin/technicians", "/api/messages"]) {
      const r = await agent.get(path);
      assert.deepEqual([r.status, r.body.message], [403, "MORE_PROOF"], path);
    }
    const mail = await agent.post("/api/auth/email-otp/request-email-change").set("Origin", ORIGIN).send({ newEmail: "thief@example.test" });
    assert.deepEqual([mail.status, mail.body.message], [403, "MORE_PROOF"]);
    // it isn't a sign-in to work, so it leaves the "available" switch alone
    await prisma.technicianPresence.create({ data: { userId, available: true, lastSeenAt: new Date() } });
    await onWebsite(phone);
    assert.equal((await prisma.technicianPresence.findUniqueOrThrow({ where: { userId } })).available, true);
    // goes on where the SMS code left it, and the website's own sign-in stays
    const more = await loginPost(agent, "start", {}, false);
    assert.deepEqual([more.body.done, more.body.ways], [false, ["password"]]);
    assert.deepEqual((await prove(agent, "password", PASSWORD)).body, { done: true });
    assert.equal((await agent.get("/api/admin/technicians")).status, 200);
    assert.equal((await sessions(userId))[0].proofs, "sms,password");
    assert.ok((await sessions(userId)).some((s) => s.proofs === "sms"));
  });

  it("a customer with the SMS second step needs both proofs; one without needs one", async () => {
    const c = await customerAgent(app);
    assert.equal((await c.agent.get("/api/customer/requests")).status, 200);
    await prisma.user.update({ where: { id: c.userId }, data: { smsSecondStep: true } });
    assert.equal((await c.agent.get("/api/customer/requests")).body.message, "MORE_PROOF");
  });

  it("technicians: an applicant needs one proof, a worker two", async () => {
    const { agent: admin } = await adminWithTotp(app, EMAIL);
    const mail = "lo-t@example.test", t = await submittedTechnician(app, mail);
    assert.equal((await t.agent.get("/api/applications/me")).status, 200, "the link signed in");
    assert.deepEqual((await signIn(app, usernameFor(mail).toUpperCase())).body, { done: true });
    for (const act of ["open", "approve"]) await admin.post(`/api/admin/applications/${t.applicationId}/${act}`).set("Origin", ORIGIN);
    assert.equal((await t.agent.get("/api/technician/debt")).body.message, "MORE_PROOF", "approval asks the open sign-ins for the second proof");
    const s = await signInFull(app, mail);
    assert.deepEqual(s.body, { done: true });
    assert.notEqual((await s.agent.get("/api/technician/debt")).body.message, "MORE_PROOF");
  });

  it("before the emailed link is opened the right password answers like a wrong one", async () => {
    await signUpTechnician(app, "lo-new@example.test");
    await prisma.user.update({ where: { email: "lo-new@example.test" }, data: { emailVerified: false } });
    const [a, b] = [await signIn(app, "lo-new@example.test"), await signIn(app, "lo-new@example.test", "wrong-password-123")];
    assert.deepEqual([a.status, a.body], [b.status, b.body]);
    assert.equal(a.status, 401);
  });

  it("codes a stranger asked for don't use up a worker's own second step", async () => {
    await adminWithTotp(app, EMAIL);
    const phone = (await byEmail(EMAIL)).phoneNumber!, saved = [config.authRateLimit, config.customerCodeGapSeconds] as const;
    try {
      config.authRateLimit = true; config.customerCodeGapSeconds = 0;
      const stranger = async () => (await loginPost((await start(phone)).agent, "send", {})).status;
      const asked = []; for (let i = 0; i < 6; i++) asked.push(await stranger());
      assert.ok(asked.includes(429), asked.join());
      const s = await signIn(app, EMAIL);
      assert.equal((await proveSms(s.agent, phone)).status, 200);
      const more = []; for (let i = 0; i < 3; i++) more.push((await loginPost((await signIn(app, EMAIL)).agent, "send", {})).status);
      assert.deepEqual(more, [200, 200, 429], "with its own limit of 3 an hour");
    } finally { [config.authRateLimit, config.customerCodeGapSeconds] = saved; }
  });

  it("number, then password: the code already on its way is used, no second SMS", async () => {
    await adminWithTotp(app, EMAIL);
    const phone = (await byEmail(EMAIL)).phoneNumber!, s = await start(phone);
    assert.equal((await loginPost(s.agent, "send", {})).status, 200);
    assert.equal((await prove(s.agent, "password", PASSWORD)).body.done, false);
    assert.equal((await loginPost(s.agent, "send", {})).status, 200);
    assert.equal(await prisma.devOutbox.count({ where: { recipient: phone, channel: "sms" } }), 1);
    assert.deepEqual((await prove(s.agent, "sms", (await lastOutbox(phone, "sms")).body)).body, { done: true });
  });

  it("a code that couldn't be sent doesn't count as on its way", async () => {
    const phone = nextMobile(), s = await start(phone), saved = config.sms;
    config.sms = { provider: "smsir", apiKey: "k", template: "1", param: "Code", base: "http://127.0.0.1:1" };
    try { assert.equal((await loginPost(s.agent, "send", {})).status, 503); } finally { config.sms = saved; }
    assert.equal((await proveSms(s.agent, phone)).status, 200);
  });

  it("an owner whose app was switched off on the server: password, SMS, then only the setup of a new app", async () => {
    await adminWithTotp(app, EMAIL); await setOwner(EMAIL, true);
    const o = await byEmail(EMAIL);
    await prisma.user.update({ where: { id: o.id }, data: { twoFactorEnabled: false } }); await prisma.twoFactor.deleteMany({ where: { userId: o.id } });
    const s = await signIn(app, EMAIL);
    assert.deepEqual(s.body.ways, ["sms"]);
    assert.deepEqual((await proveSms(s.agent, o.phoneNumber!)).body, { done: true });
    assert.equal((await s.agent.get("/api/admin/technicians")).body.message, "MORE_PROOF");
    assert.equal((await s.agent.get("/api/me")).body.setup, true);
    const en = await s.agent.post("/api/auth/two-factor/enable").set("Origin", ORIGIN).send({ password: PASSWORD });
    assert.equal((await s.agent.post("/api/auth/two-factor/verify-totp").set("Origin", ORIGIN).send({ code: totp(new URL(en.body.totpURI).searchParams.get("secret")!) })).status, 200);
    assert.equal((await s.agent.get("/api/admin/technicians")).status, 200);
  });

  it("changing the password keeps the proofs; switching the app off asks for the other way", async () => {
    await adminWithTotp(app, EMAIL);
    const { agent } = await signInFull(app, EMAIL), post = (path: string, body: object) => agent.post(`/api/auth${path}`).set("Origin", ORIGIN).send(body);
    assert.equal((await post("/change-password", { currentPassword: PASSWORD, newPassword: "another-long-password-1" })).status, 200);
    assert.equal((await agent.get("/api/admin/technicians")).status, 200);
    assert.equal((await post("/two-factor/disable", { password: "another-long-password-1" })).status, 200);
    assert.equal((await agent.get("/api/admin/technicians")).status, 200, "password and SMS are still enough");
  });

  it("the library's own sign-ins are closed", async () => {
    await adminWithTotp(app, EMAIL);
    const code = "123456";
    for (const [path, body] of [["/sign-in/email", { email: EMAIL, password: PASSWORD }], ["/sign-in/username", { username: "x_y", password: PASSWORD }], ["/two-factor/verify-totp", { code }], ["/two-factor/verify-backup-code", { code }], ["/two-factor/send-otp", {}], ["/two-factor/verify-otp", { code }]] as const) {
      const r = await fresh().post(`/api/auth${path}`).set("Origin", ORIGIN).send(body);
      assert.ok([401, 403].includes(r.status) && !/session_token=[^;]/.test(String(r.headers["set-cookie"])), `${path} ${r.status}`);
    }
  });

  it("a sign-in ends after 10 minutes, and its cookie can't be made up", async () => {
    await createAdmin(EMAIL, "A", PASSWORD);
    const s = await start(EMAIL);
    await prisma.signInTry.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
    const r = await prove(s.agent, "password", PASSWORD);
    assert.deepEqual([r.status, r.body.code], [401, "SIGN_IN_OVER"]);
    assert.equal((await prove(fresh() as Agent, "password", PASSWORD)).status, 401);
    const id = (await prisma.signInTry.findFirst())?.id ?? "x";
    assert.equal((await request(app.getHttpServer()).post("/api/auth/login/prove").set("Origin", ORIGIN).set("Cookie", `better-auth.login_try=${id}`).send({ way: "password", value: PASSWORD })).status, 401);
  });

  it("the same try finished twice at once makes one session", async () => {
    await createAdmin(EMAIL, "A", PASSWORD);
    const { id } = await byEmail(EMAIL), s = await start(EMAIL);
    const cookie = String(([] as string[]).concat(s.headers["set-cookie"] as never)[0]).split(";")[0];
    const both = await Promise.all([1, 2].map(() => withHumanCheck(request(app.getHttpServer()).post("/api/auth/login/prove")).set("Origin", ORIGIN).set("Cookie", cookie).send({ way: "password", value: PASSWORD })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 401]);
    assert.equal((await sessions(id)).length, 1);
  });

  it("strange input is refused, not an error", async () => {
    const s = await start(EMAIL);
    for (const body of [{}, { way: "password" }, { way: "password", value: 5 }, { way: "constructor", value: "x" }, { way: "password", value: "x".repeat(300) }])
      assert.equal((await loginPost(s.agent, "prove", body)).status, 400, JSON.stringify(body));
    assert.equal((await loginPost(fresh(), "start", { name: { a: 1 } }, false)).status, 400);
    assert.equal((await loginPost(fresh(), "start", {}, false)).status, 401);
  });
});
