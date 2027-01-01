import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { auth as betterAuth } from "../src/auth/auth.js";
import { config } from "../src/config.js";
import { customerEmail } from "../src/auth/codes.js";
import { setOwner } from "../src/cli/owner.js";
import { onceKey } from "../src/jobs/jobs.js";
import { adminWithTotp, type Agent, approvedTechnician, customerAgent, lastOutbox, loginPost, makeApp, nextMobile, ORIGIN, PASSWORD, prisma, prove, proveSms, request, resetAll, signIn, submittedTechnician, totp, withHumanCheck } from "./helpers.js";
import { claimedRequest, jobCast, post as job } from "./job-helpers.js";

const NEW = "another-long-password-42", MAIL = "sara@example.test";
describe("«ورود و امنیت»: password, second step, email and number (login step 2b)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(resetAll);

  const post = (a: Agent, path: string, body: object = {}) => a.post(path).set("Origin", ORIGIN).send(body);
  const auth = (a: Agent, path: string, body: object) => withHumanCheck(a.post(`/api/auth${path}`)).set("Origin", ORIGIN).send(body);
  const age = (userId: string, minutes: number) => prisma.session.updateMany({ where: { userId }, data: { createdAt: new Date(Date.now() - minutes * 60_000) } });
  const user = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });
  const mailCode = async (to: string) => (await lastOutbox(to, "email")).body.match(/\d{6}/)![0];
  const setMail = async (a: Agent, to: string) => { await auth(a, "/email-otp/request-email-change", { newEmail: to }); return auth(a, "/email-otp/change-email", { newEmail: to, otp: await mailCode(to) }); };
  const setNumber = async (a: Agent, to: string) => { await auth(a, "/phone-number/send-otp", { phoneNumber: to }); return auth(a, "/phone-number/verify", { phoneNumber: to, code: (await lastOutbox(to, "sms")).body, updatePhoneNumber: true }); };
  const fresh = async (phone: string) => { const agent = request.agent(app.getHttpServer()); await loginPost(agent, "start", { name: phone }, false); return agent; };
  const app2 = async (a: Agent, password: string) => {
    const en = await auth(a, "/two-factor/enable", { password });
    assert.equal(en.status, 200, JSON.stringify(en.body));
    const secret = new URL(en.body.totpURI).searchParams.get("secret")!;
    assert.equal((await auth(a, "/two-factor/verify-totp", { code: totp(secret) })).status, 200);
    return secret;
  };

  it("a customer sets a first password, once; then signs in with it and hears about it", async () => {
    const c = await customerAgent(app), other = await customerAgent(app, c.phone);
    assert.equal((await c.agent.get("/api/me")).body.hasPassword, false);
    assert.deepEqual([(await post(c.agent, "/api/account/password", { password: "short" })).body.message, (await post(c.agent, "/api/account/password", {})).status], ["PASSWORD_LENGTH", 400]);
    assert.equal((await post(c.agent, "/api/account/password", { password: NEW })).status, 204);
    assert.equal((await c.agent.get("/api/me")).body.hasPassword, true);
    assert.equal((await other.agent.get("/api/me")).status, 401, "other devices are signed out");
    assert.match((await lastOutbox(c.phone, "sms", /./)).subject, /Password changed/);
    assert.equal((await post(c.agent, "/api/account/password", { password: "one-more-password-1" })).body.message, "PASSWORD_EXISTS");
    const s = await fresh(c.phone);
    assert.deepEqual((await prove(s, "password", NEW)).body, { done: true });
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "account.password_changed", actorId: c.userId } });
    assert.ok(!JSON.stringify(row).includes(NEW));
  });

  it("two first passwords at the same moment: one wins", async () => {
    const c = await customerAgent(app);
    const r = await Promise.all([1, 2].map((i) => post(c.agent, "/api/account/password", { password: `${NEW}-${i}` })));
    assert.deepEqual(r.map((x) => x.status).sort(), [204, 409]);
    assert.equal(await prisma.account.count({ where: { userId: c.userId, providerId: "credential" } }), 1);
  });

  it("the SMS second step: a password first; then both are asked, also by username; off again", async () => {
    const c = await customerAgent(app), step = (on: unknown, password: unknown = NEW) => post(c.agent, "/api/account/sms-step", { on, password });
    assert.equal((await step(true)).body.message, "PASSWORD_FIRST");
    assert.equal((await step("yes")).status, 400);
    await post(c.agent, "/api/account/password", { password: NEW });
    for (const wrong of [null, "not-the-password"]) assert.equal((await step(true, wrong)).body.message, "INVALID_PASSWORD", "a forgotten password would lock them out");
    const bySms = await customerAgent(app, c.phone);
    assert.equal((await post(bySms.agent, "/api/account/sms-step", { on: true, password: NEW })).status, 204);
    assert.equal((await bySms.agent.get("/api/customer/requests")).status, 200, "the password was just checked, so this sign-in has both");
    assert.equal((await step(false)).status, 204);
    assert.equal((await step(true)).status, 204);
    assert.equal((await c.agent.get("/api/me")).body.smsStep, true);
    const s = await fresh(c.phone);
    assert.deepEqual((await proveSms(s, c.phone)).body, { done: false, ways: ["password"] });
    assert.deepEqual((await prove(s, "password", NEW)).body, { done: true });
    assert.equal((await step(false)).status, 204);
    assert.deepEqual((await proveSms(await fresh(c.phone), c.phone)).body, { done: true });
    assert.equal(await prisma.auditLog.count({ where: { action: { in: ["account.sms_step_on", "account.sms_step_off"] }, actorId: c.userId } }), 4);
  });

  it("a customer with the app and SMS picks either; switching the app off keeps SMS on", async () => {
    const c = await customerAgent(app);
    assert.notEqual((await auth(c.agent, "/two-factor/enable", { password: NEW })).status, 200, "no app without a password");
    await post(c.agent, "/api/account/password", { password: NEW });
    const secret = await app2(c.agent, NEW);
    assert.equal((await post(c.agent, "/api/account/sms-step", { on: true, password: NEW })).status, 204);
    assert.equal((await c.agent.get("/api/customer/requests")).status, 200, "nobody is thrown out while setting up");
    const ways = async () => (await prove(await fresh(c.phone), "password", NEW)).body.ways;
    assert.deepEqual(await ways(), ["app", "backup", "sms"]);
    const s = await fresh(c.phone);
    await prove(s, "password", NEW);
    assert.deepEqual((await prove(s, "app", totp(secret, 1))).body, { done: true });
    assert.equal((await auth(c.agent, "/two-factor/disable", { password: NEW })).status, 200);
    assert.deepEqual(await ways(), ["sms"]);
  });

  it("wrong passwords here count in the lock", async () => {
    const c = await customerAgent(app);
    await post(c.agent, "/api/account/password", { password: NEW });
    for (let i = 0; i < config.accountLockFailures; i++) assert.equal((await post(c.agent, "/api/account/sms-step", { on: true, password: "wrong-password-1" })).status, 400);
    assert.deepEqual((await post(c.agent, "/api/account/sms-step", { on: true, password: NEW })).body.message, "ACCOUNT_LOCKED");
  });

  it("an applicant's SMS code never turns into the password: approved, that sign-in is over and the next one still opens no work", async () => {
    const { agent: admin } = await adminWithTotp(app, "sec-adm2@example.test"), t = await submittedTechnician(app, "sec-app@example.test");
    const phone = (await user(t.userId)).phoneNumber!, sms = (await customerAgent(app, phone)).agent;
    for (const password of [undefined, "wrong-password-123"]) assert.equal((await post(sms, "/api/account/sms-step", { on: true, password })).body.message, "INVALID_PASSWORD");
    for (const move of ["open", "approve"]) assert.ok((await post(admin, `/api/admin/applications/${t.applicationId}/${move}`)).status < 300);
    for (const path of ["/api/me", "/api/queue"]) assert.equal((await sms.get(path)).status, 401);
    const later = (await customerAgent(app, phone)).agent;   // on the website again
    assert.equal((await later.get("/api/me")).body.more, true);
    assert.equal((await later.get("/api/queue")).status, 403);
  });

  it("a new email asks for the password when this sign-in had an SMS code alone", async () => {
    const c = await customerAgent(app);
    assert.equal((await setMail(c.agent, MAIL)).status, 200, "no password on the account: nothing to ask for");
    await post(c.agent, "/api/account/password", { password: NEW });
    assert.equal((await setMail(c.agent, "second@example.test")).status, 200, "the password was set in this sign-in");
    const sms = (await customerAgent(app, c.phone)).agent, ask = "/email-otp/request-email-change", newEmail = "third@example.test";
    assert.deepEqual([(await auth(sms, ask, { newEmail })).body.code, (await auth(sms, ask, { newEmail, password: "wrong-password-123" })).body.code], ["PASSWORD_FOR_EMAIL", "INVALID_PASSWORD"]);
    assert.equal(await prisma.devOutbox.count({ where: { recipient: newEmail } }), 0);
    assert.equal((await auth(sms, ask, { newEmail, password: NEW })).status, 200);
    const otp = await mailCode(newEmail);
    assert.equal((await auth(sms, "/email-otp/change-email", { newEmail, otp })).body.code, "PASSWORD_FOR_EMAIL");
    assert.equal((await user(c.userId)).email, "second@example.test");
    assert.equal((await auth(sms, "/email-otp/change-email", { newEmail, otp, password: NEW })).status, 200);
    assert.equal((await user(c.userId)).email, newEmail);
    // wrong passwords here count like those at sign-in
    let last = 0;
    for (let i = 0; i < 12 && last !== 429; i++) last = (await auth(sms, ask, { newEmail: "x@example.test", password: "wrong-password-123" })).status;
    assert.equal(last, 429);
  });

  it("SMS becomes the only second step only after a code arrived in this sign-in", async () => {
    // a customer signed in with the password alone
    const c = await customerAgent(app);
    await post(c.agent, "/api/account/password", { password: NEW });
    const s = await fresh(c.phone);
    await prove(s, "password", NEW);
    assert.equal((await post(s, "/api/account/sms-step", { on: true, password: NEW })).body.message, "SMS_FIRST");
    // the same customer with the app and SMS on, signed in with the app
    const secret = await app2(c.agent, NEW);
    assert.equal((await post(c.agent, "/api/account/sms-step", { on: true, password: NEW })).status, 204);
    const byApp = await fresh(c.phone);
    await prove(byApp, "password", NEW); await prove(byApp, "app", totp(secret, 1));
    assert.equal((await auth(byApp, "/two-factor/disable", { password: NEW })).body.message, "SMS_FIRST");
    const bySms = await fresh(c.phone);
    await prove(bySms, "password", NEW);
    await proveSms(bySms, c.phone);
    assert.equal((await auth(bySms, "/two-factor/disable", { password: NEW })).status, 200);
    assert.equal((await bySms.get("/api/me")).body.more, false, "and nobody is thrown out");
  });

  it("workers: no SMS switch; the app stays while it is the last way", async () => {
    const { agent } = await adminWithTotp(app, "sec-admin@example.test"), id = (await prisma.user.findUniqueOrThrow({ where: { email: "sec-admin@example.test" } })).id;
    const t = await approvedTechnician(app, agent, "sec-tech@example.test"), off = () => auth(agent, "/two-factor/disable", { password: PASSWORD });
    for (const on of [true, false]) assert.equal((await post(t.agent, "/api/account/sms-step", { on })).body.message, "WORKER_NEEDS_STEP");
    await prisma.user.update({ where: { id }, data: { emailVerified: false } });
    assert.deepEqual([(await off()).status, (await off()).body.message], [403, "LAST_WAY"]);
    await prisma.user.update({ where: { id }, data: { emailVerified: true, phoneNumberVerified: false } });
    assert.equal((await off()).body.message, "WORKER_NEEDS_STEP");
    await prisma.user.update({ where: { id }, data: { phoneNumberVerified: true } });
    await setOwner("sec-admin@example.test", true);
    assert.equal((await off()).body.message, "OWNER_NEEDS_APP");
    assert.equal((await post(agent, "/api/account/sms-step", { on: true })).body.message, "OWNER_APP_ONLY");
    await setOwner("sec-admin@example.test", false);
    await prisma.session.updateMany({ where: { userId: id }, data: { proofs: "password,app" } });
    assert.equal((await off()).body.message, "SMS_FIRST");
    await prisma.session.updateMany({ where: { userId: id }, data: { proofs: "password,app,sms" } });
    assert.equal((await off()).status, 200);
    assert.equal((await agent.get("/api/me")).body.more, false);
  });

  it("everything here needs a sign-in from the last 10 minutes, customers too", async () => {
    const c = await customerAgent(app);
    await post(c.agent, "/api/account/password", { password: NEW });
    await setMail(c.agent, MAIL);
    await age(c.userId, 11);
    const tries = [
      () => post(c.agent, "/api/account/password", { password: NEW }), () => post(c.agent, "/api/account/sms-step", { on: true }), () => c.agent.delete("/api/account/email").set("Origin", ORIGIN),
      () => auth(c.agent, "/change-password", { currentPassword: NEW, newPassword: PASSWORD }), () => auth(c.agent, "/two-factor/enable", { password: NEW }), () => auth(c.agent, "/two-factor/disable", { password: NEW }),
      () => auth(c.agent, "/two-factor/generate-backup-codes", { password: NEW }), () => auth(c.agent, "/update-user", { username: "sara_k" }),
      () => auth(c.agent, "/email-otp/request-email-change", { newEmail: "x@example.test" }), () => auth(c.agent, "/email-otp/change-email", { newEmail: "x@example.test", otp: "123456" }),
      () => auth(c.agent, "/phone-number/verify", { phoneNumber: nextMobile(), code: "123456", updatePhoneNumber: true }),
    ];
    for (const [i, t] of tries.entries()) { const r = await t(); assert.deepEqual([r.status, r.body.message], [403, "FRESH_SIGN_IN_REQUIRED"], `try ${i}`); }
    assert.equal((await c.agent.get("/api/customer/requests")).status, 200, "using the panel doesn't");
  });

  it("a customer's email: saved after its code only, usable to sign in, changed, removed", async () => {
    const c = await customerAgent(app);
    assert.equal((await c.agent.post("/api/auth/email-otp/request-email-change").set("Origin", ORIGIN).send({ newEmail: MAIL })).body.code, "HUMAN_CHECK_FAILED");
    await auth(c.agent, "/email-otp/request-email-change", { newEmail: MAIL });
    const code = await mailCode(MAIL);
    assert.equal((await auth(c.agent, "/email-otp/change-email", { newEmail: MAIL, otp: code === "000000" ? "111111" : "000000" })).status, 400);
    assert.equal((await user(c.userId)).email, customerEmail(c.phone));
    assert.equal((await auth(c.agent, "/email-otp/change-email", { newEmail: MAIL, otp: code })).status, 200);
    assert.deepEqual([(await user(c.userId)).email, (await user(c.userId)).emailVerified], [MAIL, true]);
    assert.equal(await prisma.devOutbox.count({ where: { recipient: customerEmail(c.phone) } }), 0, "no mail to the placeholder");
    await post(c.agent, "/api/account/password", { password: NEW });
    assert.deepEqual((await signIn(app, MAIL, NEW)).body, { done: true });
    assert.equal((await setMail(c.agent, "second@example.test")).status, 200);
    assert.equal((await lastOutbox(MAIL, "email")).subject, "ایمیل حسابت عوض شد");
    assert.equal((await c.agent.delete("/api/account/email").set("Origin", ORIGIN)).status, 204);
    assert.deepEqual([(await user(c.userId)).email, (await user(c.userId)).emailVerified], [customerEmail(c.phone), false]);
    assert.equal((await lastOutbox("second@example.test", "email")).subject, "ایمیل حسابت حذف شد");
    assert.equal((await c.agent.delete("/api/account/email").set("Origin", ORIGIN)).status, 409, "nothing left to remove");
  });

  it("email codes: ten a day for one account; a taken address answers the same", async () => {
    const c = await customerAgent(app), d = await customerAgent(app);
    await setMail(d.agent, MAIL);
    const taken = await auth(c.agent, "/email-otp/request-email-change", { newEmail: MAIL });
    assert.deepEqual([taken.status, taken.body], [200, { success: true }]);
    for (let i = 1; i < 10; i++) assert.equal((await auth(c.agent, "/email-otp/request-email-change", { newEmail: `m${i}@example.test` })).status, 200);
    const over = await auth(c.agent, "/email-otp/request-email-change", { newEmail: "m11@example.test" });
    assert.deepEqual([over.status, over.body.message], [429, "TOO_MANY_CODES"]);
  });

  it("a worker's email can be changed, not removed", async () => {
    const { agent } = await adminWithTotp(app, "sec-w@example.test");
    const r = await agent.delete("/api/account/email").set("Origin", ORIGIN);
    assert.deepEqual([r.status, r.body.message], [403, "WORK_EMAIL_STAYS"]);
    const t = await submittedTechnician(app, "sec-applicant@example.test");
    assert.equal((await t.agent.delete("/api/account/email").set("Origin", ORIGIN)).status, 403);
  });

  for (const named of [true, false]) it(`a customer ${named ? "with" : "without"} a name changes the number: the account, the open request and the messages follow; the old number is free again`, async () => {
    const cast = await jobCast(app, "sec"), { c, request: r } = await claimedRequest(app, cast.t1).then((x: any) => ({ c: x.customer, request: x.request })), to = nextMobile(), from = c.phone;
    await prisma.user.update({ where: { id: c.userId }, data: { name: named ? "سارا محمدی" : from } });
    const res = await setNumber(c.agent, to);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const u = await user(c.userId);
    assert.deepEqual([u.phoneNumber, u.email, u.name], [to, customerEmail(to), named ? "سارا محمدی" : to], "without a name yet, the number stands in for it");
    assert.equal((await c.agent.get("/api/customer/me")).body.phone, to);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).customerPhone, to);
    assert.match((await lastOutbox(from, "sms", /./)).subject, /Number changed/);
    assert.ok(!(await lastOutbox(from, "sms", /./)).body.includes(to), "the old number doesn't learn the new one");
    const next = await customerAgent(app, from);
    assert.notEqual(next.userId, c.userId);
    assert.deepEqual((await next.agent.get("/api/customer/requests")).body, []);
  });

  it("with a real email the email stays, and it is told", async () => {
    const c = await customerAgent(app);
    await setMail(c.agent, MAIL);
    await prisma.devOutbox.deleteMany();
    const to = nextMobile(), lost = await customerAgent(app, c.phone);
    assert.equal((await setNumber(c.agent, to)).status, 200);
    assert.deepEqual([(await lost.agent.get("/api/me")).status, (await c.agent.get("/api/me")).status], [401, 200], "the lost phone is signed out, this device isn't");
    assert.equal((await user(c.userId)).email, MAIL);
    const mail = await lastOutbox(MAIL, "email");
    assert.equal(mail.subject, "شمارهٔ حسابت عوض شد");
    assert.ok(!mail.body.includes(to));
  });

  it("a number change and a price being accepted don't block each other", async () => {
    const x: any = await claimedRequest(app, (await jobCast(app, "lock")).t1), c = x.customer, to = nextMobile();
    const q = await prisma.quote.create({ data: { requestId: x.request.id, kind: "job", customerId: c.userId, status: "accepted", listCredits: 30, credits: 30, phone: onceKey(c.phone) } });
    await auth(c.agent, "/phone-number/send-otp", { phoneNumber: to });
    const code = (await lastOutbox(to, "sms")).body;
    let change!: Promise<request.Response>;
    // the order everywhere else: price rows, then the request row
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM quote WHERE id = ${q.id} FOR UPDATE`;
      change = Promise.resolve(auth(c.agent, "/phone-number/verify", { phoneNumber: to, code, updatePhoneNumber: true }).then((r) => r));
      await new Promise((r) => setTimeout(r, 1200));
      await tx.serviceRequest.update({ where: { id: x.request.id }, data: { updatedAt: new Date() } });
    });
    assert.equal((await change).status, 200);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: x.request.id } })).customerPhone, to);
  });

  it("the same email again, and one taken in the meantime, say so", async () => {
    const c = await customerAgent(app), d = await customerAgent(app);
    await setMail(c.agent, MAIL);
    assert.equal((await auth(c.agent, "/email-otp/request-email-change", { newEmail: ` ${MAIL.toUpperCase()}`.trim() })).body.code, "EMAIL_SAME");
    await auth(c.agent, "/email-otp/request-email-change", { newEmail: "both@example.test" });
    const code = await mailCode("both@example.test");
    await prisma.user.update({ where: { id: d.userId }, data: { email: "both@example.test", emailVerified: true } });
    assert.equal((await auth(c.agent, "/email-otp/change-email", { newEmail: "both@example.test", otp: code })).body.code, "EMAIL_IN_USE");
  });

  it("a taken number: refused with the right code, nothing moves", async () => {
    const a = await customerAgent(app), b = await customerAgent(app), r = await setNumber(a.agent, b.phone);
    assert.deepEqual([r.status, r.body.code], [400, "MOBILE_TAKEN"]);
    assert.deepEqual([(await user(a.userId)).phoneNumber, (await user(a.userId)).email], [a.phone, customerEmail(a.phone)]);
  });

  it("the free check and the first-job discount stay used after a number change, for a worker's number too", async () => {
    await prisma.quote.deleteMany(); await prisma.freeCheck.deleteMany(); // requests outlive the accounts of earlier tests
    const cast = await jobCast(app, "once"), x: any = await claimedRequest(app, cast.t1), c = x.customer, to = nextMobile();
    assert.equal((await job(cast.t1.agent, `/api/requests/${x.request.id}/free-check`, { deviceId: "aa-11" })).status, 201);
    await prisma.quote.create({ data: { requestId: x.request.id, kind: "job", technicianId: cast.t1.userId, customerId: c.userId, status: "charged", offPercent: 50, listCredits: 30, credits: 15, phone: onceKey(c.phone) } as never });
    assert.equal((await setNumber(c.agent, to)).status, 200);
    assert.equal(await prisma.freeCheck.count({ where: { phone: onceKey(to) } }), 1);
    assert.equal(await prisma.quote.count({ where: { phone: onceKey(to) } }), 1);
    const y: any = await claimedRequest(app, cast.t2, { customer: { ...c, phone: to } });
    assert.equal((await job(cast.t2.agent, `/api/requests/${y.request.id}/free-check`, { deviceId: "bb-22" })).body.message, "FREE_CHECK_USED");
    assert.equal((await c.agent.get(`/api/customer/requests/${y.request.code}`)).body.money.welcome.left, 0);
    // a worker is a customer too
    const w = await user(cast.t1.userId), wTo = nextMobile();
    await prisma.quote.updateMany({ data: { phone: onceKey(w.phoneNumber!) } });
    assert.equal((await setNumber(cast.t1.agent, wTo)).status, 200);
    assert.equal(await prisma.quote.count({ where: { phone: onceKey(wTo) } }), 1);
  });

  it("two people swap numbers through a third one", async () => {
    const a = await customerAgent(app), b = await customerAgent(app), spare = nextMobile();
    for (const [who, to] of [[a, spare], [b, a.phone], [a, b.phone]] as const) assert.equal((await setNumber(who.agent, to)).status, 200);
    assert.deepEqual([(await user(a.userId)).phoneNumber, (await user(b.userId)).phoneNumber], [b.phone, a.phone]);
    assert.deepEqual([(await user(a.userId)).email, (await user(b.userId)).email], [customerEmail(b.phone), customerEmail(a.phone)]);
    assert.equal((await customerAgent(app, a.phone)).userId, b.userId);
  });

  it("two numbers can't be made new again by going back and forth", async () => {
    const x: any = await claimedRequest(app, (await jobCast(app, "loop")).t1), a = x.customer, spare = nextMobile();
    const used = (phone: string) => prisma.quote.count({ where: { phone: onceKey(phone) } });
    const use = (customerId: string, phone: string, requestId: string) => prisma.quote.create({ data: { requestId, kind: "job", customerId, status: "charged", offPercent: 50, listCredits: 30, credits: 15, phone: onceKey(phone) } });
    await use(a.userId, a.phone, x.request.id);
    assert.equal((await setNumber(a.agent, spare)).status, 200);
    assert.deepEqual([await used(a.phone), await used(spare)], [0, 1]);
    await prisma.user.delete({ where: { id: a.userId } });
    const b = await customerAgent(app, a.phone);
    await use(b.userId, a.phone, x.request.id);
    assert.equal((await setNumber(b.agent, spare)).status, 200);
    assert.deepEqual([await used(a.phone), await used(spare)], [1, 1], "the second time the old number stays used");
  });

  it("a reset link mailed to an address stops working when the address leaves the account", async () => {
    const c = await customerAgent(app);
    await setMail(c.agent, MAIL);
    const link = async (to: string) => {
      await betterAuth.api.requestPasswordReset({ body: { email: to, redirectTo: `${ORIGIN}/reset` } }); // only our server asks for one (people.controller.ts)
      return (await lastOutbox(to, "email", /reset-password\//)).body.match(/reset-password\/([^?\s/]+)/)![1];
    };
    const use = async (token: string) => (await auth(request.agent(app.getHttpServer()), "/reset-password", { newPassword: NEW, token })).status;
    const first = await link(MAIL);
    assert.equal((await setMail(c.agent, "second@example.test")).status, 200);
    assert.equal(await use(first), 400);
    const second = await link("second@example.test");
    assert.equal((await c.agent.delete("/api/account/email").set("Origin", ORIGIN)).status, 204);
    assert.equal(await use(second), 400);
    assert.equal(await prisma.account.count({ where: { userId: c.userId } }), 0);
  });

  it("nothing is ever mailed to a customer's placeholder", async () => {
    const c = await customerAgent(app);
    const lost = request.agent(app.getHttpServer());
    for (const name of [customerEmail(c.phone), c.phone]) { await auth(lost, "/reset/start", { name }); assert.equal((await auth(lost, "/reset/send", { way: "email" })).status, 200); }
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await prisma.devOutbox.count({ where: { recipient: customerEmail(c.phone) } }), 0);
  });

  it("a failed message about a change doesn't undo or hide the change", async () => {
    const saved = config.sms, c = await customerAgent(app);
    config.sms = { provider: "smsir", apiKey: "k", template: "1", param: "Code", base: "http://127.0.0.1:1" }; config.smsPasswordChangedTemplate = "2";
    try { assert.equal((await post(c.agent, "/api/account/password", { password: NEW })).status, 204); } finally { config.sms = saved; config.smsPasswordChangedTemplate = ""; }
    assert.equal((await c.agent.get("/api/me")).body.hasPassword, true);
  });
});
