import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { unlockByName } from "../src/cli/unlock-account.js";
import { setOwner } from "../src/cli/owner.js";
import { recoverByName } from "../src/cli/recover-account.js";
import { adminWithTotp, type Agent, approvedTechnician, createAdmin, customerAgent, lastOutbox, loginPost, makeApp, nextMobile, oldApplicant, ORIGIN, PASSWORD, prisma, prove, proveSms, request, resetAll, signIn, signInFull, totp, withHumanCheck } from "./helpers.js";

const NEW = "another-long-password-42", MAIL = "sara@example.test";

describe("forgotten password by a code (login step 2c)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(resetAll);

  const anon = () => request.agent(app.getHttpServer());
  const post = (a: Agent, path: string, body: object = {}) => a.post(path).set("Origin", ORIGIN).send(body);
  const reset = (a: Agent, step: string, body: object = {}, check = true) => { const r = a.post(`/api/auth/reset/${step}`).set("Origin", ORIGIN); return (check ? withHumanCheck(r) : r).send(body); };
  const start = async (name: string, a = anon()) => { assert.deepEqual((await reset(a, "start", { name })).body, { ways: ["sms", "email", "app"] }); return a; };
  const user = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });
  const code = async (a: Agent, way: "sms" | "email", to: string) => {
    await prisma.devOutbox.deleteMany({ where: { recipient: to } });
    assert.deepEqual((await reset(a, "send", { way })).body, { sent: true });
    return (await lastOutbox(to, way)).body.match(/\d{6}/)![0];
  };
  /** Name, one proof by SMS or email, the new password. */
  const by = async (way: "sms" | "email", name: string, to: string, password = NEW) => {
    const a = await start(name), value = await code(a, way, to), ok = await reset(a, "prove", { way, value });
    assert.deepEqual([ok.status, ok.body], [200, { done: true }], JSON.stringify(ok.body));
    assert.equal((await reset(a, "finish", { password })).status, 200);
    return a;
  };
  const quiet = () => new Promise((r) => setTimeout(r, 250));
  const customer = async (mail?: string) => {
    const c = await customerAgent(app);
    if (mail) await prisma.user.update({ where: { id: c.userId }, data: { email: mail, emailVerified: true } });
    return c;
  };
  const worker = async (mail = "res-t@example.test") => { const { agent: admin } = await adminWithTotp(app, `adm-${mail}`); const t = await approvedTechnician(app, admin, mail); return { ...t, admin, mail, phone: (await user(t.userId)).phoneNumber! }; };
  const withApp = async (a: Agent, password = PASSWORD) => {
    const en = await post(a, "/api/auth/two-factor/enable", { password }), secret = new URL(en.body.totpURI).searchParams.get("secret")!;
    assert.equal((await post(a, "/api/auth/two-factor/verify-totp", { code: totp(secret) })).status, 200);
    return secret;
  };

  it("a customer: by SMS or email, also a first password; every device is signed out and told", async () => {
    const c = await customer(MAIL);
    const a = await by("sms", c.phone, c.phone);
    assert.equal((await c.agent.get("/api/me")).status, 401, "every device is signed out");
    assert.match((await lastOutbox(MAIL, "email", /عوض شد/)).body, /۰۲۱/);
    assert.equal(await prisma.devOutbox.count({ where: { recipient: c.phone, subject: "Password changed" } }), 1);
    assert.equal((await reset(a, "finish", { password: PASSWORD })).status, 401, "one proof, one new password");
    assert.deepEqual((await signIn(app, c.phone, NEW)).body, { done: true });
    await by("email", MAIL, MAIL, PASSWORD);
    assert.equal((await signIn(app, MAIL, NEW)).status, 401);
    assert.deepEqual((await signIn(app, MAIL)).body, { done: true });
    const rows = await prisma.auditLog.findMany({ where: { action: "account.password_reset", target: c.userId }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(rows.map((r) => r.details), [{ way: "sms" }, { way: "email" }]);
  });

  it("a worker after an SMS reset: the first sign-in refuses SMS, an email code opens it, then everything is normal", async () => {
    const t = await worker();
    await by("sms", t.phone, t.phone);
    // started with the SMS code: it counts zero times, not once
    const s = anon(); await loginPost(s, "start", { name: t.phone }, false);
    const first = await proveSms(s, t.phone);
    assert.deepEqual(first.body.ways, ["password"]);
    const second = await prove(s, "password", NEW);
    assert.deepEqual([second.body.done, second.body.ways, second.body.reset], [false, ["email"], "sms"]);
    assert.equal((await loginPost(s, "send", { way: "sms" })).status, 400);
    assert.equal((await loginPost(s, "send", { way: "email" })).status, 200);
    assert.deepEqual((await prove(s, "email", (await lastOutbox(t.mail, "email", /کد/)).body.match(/\d{6}/)![0])).body, { done: true });
    assert.equal((await s.get("/api/queue")).status, 200, "this sign-in stays a full one");
    assert.equal((await user(t.userId)).lastResetWay, null);
    const again = await signInFull(app, t.mail, NEW);
    assert.deepEqual(again.body, { done: true });
    assert.equal((await again.agent.get("/api/queue")).status, 200);
    const plain = await signIn(app, t.mail, NEW);
    assert.deepEqual(plain.body.ways, ["sms"], "without a reset an email code is never offered");
  });

  it("a worker by email or by the app: the next sign-in needs another way", async () => {
    const t = await worker();
    await by("email", t.mail, t.mail);
    const s = await signIn(app, t.mail, NEW);
    assert.deepEqual(s.body.ways, ["sms"]);
    assert.deepEqual((await proveSms(s.agent, t.phone)).body, { done: true });
    const secret = await withApp(s.agent, NEW), a = await start(t.mail), value = totp(secret, 1);
    assert.deepEqual((await reset(a, "prove", { way: "app", value })).body, { done: true });
    assert.equal((await reset(await start(t.mail), "prove", { way: "app", value })).body.code, "WRONG_CODE", "an app code works once");
    assert.equal((await reset(a, "finish", { password: PASSWORD })).status, 200);
    const n = await signIn(app, t.mail);
    assert.deepEqual([n.body.ways, n.body.reset], [["sms", "email"], "app"]);
  });

  it("a customer with the app on can't get around it with two SMS codes", async () => {
    const c = await customer(MAIL);
    await post(c.agent, "/api/account/password", { password: PASSWORD });
    await withApp(c.agent);
    await by("sms", c.phone, c.phone);
    const s = anon(); await loginPost(s, "start", { name: c.phone }, false); await proveSms(s, c.phone);
    const r = await prove(s, "password", NEW);
    assert.equal(r.body.done, false);
    assert.deepEqual(r.body.ways, ["app", "backup", "email"]);
  });

  it("a way that would leave nothing for the next sign-in is refused before anything changes", async () => {
    const t = await worker();
    await prisma.user.update({ where: { id: t.userId }, data: { email: `${t.phone}@customer.invalid` } });
    const a = await start(t.phone), value = await code(a, "sms", t.phone), r = await reset(a, "prove", { way: "sms", value });
    assert.deepEqual([r.status, r.body.code], [403, "NO_SECOND_WAY"]);
    assert.equal((await reset(a, "finish", { password: NEW })).status, 401);
    assert.deepEqual((await signInFull(app, t.phone)).body, { done: true });
    assert.equal((await t.agent.get("/api/me")).status, 200);
  });

  it("an owner needs the app and the email; SMS is never sent and never counts", async () => {
    const { secret } = await adminWithTotp(app, "own@example.test"), o = await prisma.user.findUniqueOrThrow({ where: { email: "own@example.test" } });
    await setOwner("own@example.test", true);
    await prisma.devOutbox.deleteMany();
    const s = await start("own@example.test");
    assert.deepEqual((await reset(s, "send", { way: "sms" })).body, { sent: true });
    await quiet(); assert.equal(await prisma.devOutbox.count(), 0);
    for (const order of [["email", "app"], ["app", "email"]] as const) {
      const a = await start("own@example.test"), give = async (way: "email" | "app") => reset(a, "prove", { way, value: way === "app" ? totp(secret, order[0] === "email" ? 0 : 1) : await code(a, "email", "own@example.test") });
      await prisma.user.update({ where: { id: o.id }, data: { ownerSkipCode: null } }); // the sign-in above may have used this 30 seconds' code
      assert.deepEqual((await give(order[0])).body, { done: false, ways: [order[1]] });
      assert.equal((await reset(a, "finish", { password: NEW })).status, 401, "one proof isn't enough");
      assert.deepEqual((await give(order[1])).body, { done: true });
      assert.equal((await reset(a, "finish", { password: NEW })).status, 200);
      await prisma.verification.deleteMany();
    }
    assert.deepEqual((await signIn(app, "own@example.test", NEW)).body.ways, ["app", "backup"]);
  });

  it("known and unknown names get the same answers; nothing goes to an unknown one", async () => {
    const t = await worker(), free = nextMobile();
    await prisma.devOutbox.deleteMany();
    const talk = async (name: string) => {
      const a = anon(), out: unknown[] = [];
      for (const [step, body] of [["start", { name }], ["send", { way: "sms" }], ["send", { way: "email" }], ["prove", { way: "sms", value: "000000" }], ["prove", { way: "email", value: "000000" }],
        ["prove", { way: "app", value: "000000" }], ["prove", { way: "person", value: "00000000" }], ["finish", { password: NEW }]] as const) { const r = await reset(a, step, body); out.push([step, r.status, r.body]); }
      return out;
    };
    const run = Date.now().toString(36), stranger = `nobody-${run}@example.test`; // the log of wrong tries outlives a run
    await customer(MAIL);
    const nobody = await talk(`nobody_${run}`);
    assert.deepEqual(await talk((await user(t.userId)).username!), nobody);
    assert.deepEqual(await talk(MAIL), nobody);
    assert.deepEqual(await talk(stranger), nobody);
    assert.deepEqual(await talk(free), nobody);
    await quiet();
    assert.equal(await prisma.devOutbox.count({ where: { recipient: { in: [free, stranger] } } }), 0);
    assert.equal(await prisma.user.count({ where: { phoneNumber: free } }), 0, "a reset makes no account");
    assert.equal(await prisma.auditLog.count({ where: { action: "account.password_reset", target: t.userId } }), 0);
  });

  it("a stranger's step needs the solved check; wrong names, ways and passwords are refused", async () => {
    const c = await customer(), a = await start(c.phone);
    assert.equal((await reset(a, "send", { way: "sms" }, false)).body.code, "HUMAN_CHECK_FAILED");
    assert.equal((await reset(anon(), "send", { way: "sms" })).body.code, "RESET_OVER");
    assert.equal((await reset(a, "start", { name: " " })).body.code, "NAME_REQUIRED");
    for (const [step, body] of [["send", { way: "app" }], ["send", {}], ["prove", { way: "password", value: "x" }], ["prove", { way: "backup", value: "x" }], ["prove", { way: "sms" }]] as const)
      assert.equal((await reset(a, step, body)).body.code, "WAY_NOT_OFFERED", JSON.stringify(body));
    const value = await code(a, "sms", c.phone);
    assert.equal((await reset(await start(c.phone), "prove", { way: "sms", value })).body.code, "WRONG_CODE", "a code belongs to the browser that asked");
    await reset(a, "prove", { way: "sms", value });
    for (const password of ["short", "x".repeat(129), 5, undefined]) assert.equal((await reset(a, "finish", { password })).body.code, "PASSWORD_LENGTH");
    assert.equal((await reset(a, "finish", { password: NEW })).status, 200, "a bad password doesn't end the reset");
  });

  it("wrong codes lock the reset, not the sign-in; a reset doesn't open a locked sign-in", async () => {
    const t = await worker(), a = await start(t.mail);
    let last = 0;
    for (let i = 0; i < 12 && last !== 429; i++) last = (await reset(a, "prove", { way: "app", value: "000000" })).status;
    assert.equal(last, 429);
    assert.deepEqual((await signInFull(app, t.mail)).body, { done: true });
    const c = await customer(MAIL);
    await post(c.agent, "/api/account/password", { password: PASSWORD });
    for (let i = 0; i < 12; i++) await signIn(app, MAIL, "wrong-password-123");
    await by("email", MAIL, MAIL);
    assert.equal((await signIn(app, MAIL, NEW)).body.code, "ACCOUNT_LOCKED");
  });

  it("a second reset, a sign-in on its way, a new number and a new email end what was proven before", async () => {
    const c = await customer(MAIL);
    const one = await start(c.phone); await reset(one, "prove", { way: "sms", value: await code(one, "sms", c.phone) });
    await by("email", MAIL, MAIL);
    assert.equal((await reset(one, "finish", { password: "a-third-long-password" })).body.code, "RESET_OVER");
    assert.deepEqual((await signIn(app, MAIL, NEW)).body, { done: true });
    for (const change of ["number", "email"]) {
      await prisma.verification.deleteMany();
      const { agent: me } = await signIn(app, change === "number" ? c.phone : MAIL, NEW), a = await start(MAIL);
      await reset(a, "prove", { way: "email", value: await code(a, "email", MAIL) });
      if (change === "number") {
        const to = nextMobile();
        await withHumanCheck(me.post("/api/auth/phone-number/send-otp")).set("Origin", ORIGIN).send({ phoneNumber: to });
        assert.equal((await post(me, "/api/auth/phone-number/verify", { phoneNumber: to, code: (await lastOutbox(to, "sms")).body, updatePhoneNumber: true })).status, 200);
      } else assert.equal((await me.delete("/api/account/email").set("Origin", ORIGIN)).status, 204);
      assert.equal((await reset(a, "finish", { password: PASSWORD })).body.code, "RESET_OVER", change);
    }
  });

  it("the old emailed link can't be asked for any more; the one for new staff still works, and the code after it ran out", async () => {
    await createAdmin("known@example.test", "Known Person", PASSWORD);
    const old = await withHumanCheck(anon().post("/api/auth/request-password-reset")).set("Origin", ORIGIN).send({ email: "known@example.test", redirectTo: `${ORIGIN}/reset` });
    assert.equal(old.status, 403);
    const { agent: admin } = await adminWithTotp(app, "adm-link@example.test");
    await post(admin, "/api/admin/admins", { email: "new-staff@example.test", name: "همکار تازه" });
    const token = (await lastOutbox("new-staff@example.test", "email", /reset-password/)).body.match(/reset-password\/([^?\s]+)/)![1];
    await by("email", "new-staff@example.test", "new-staff@example.test");
    assert.equal((await anon().post("/api/auth/reset-password").set("Origin", ORIGIN).send({ token, newPassword: PASSWORD })).status, 400, "the link ended with the reset");
    const s = await signIn(app, "new-staff@example.test", NEW);
    assert.equal(s.status, 200);
    assert.equal((await s.agent.get("/api/me")).body.setup, true, "the password opens the setup of a second way");
  });

  it("an unconfirmed account of the former sign-up: the code confirms the email", async () => {
    await oldApplicant(app, "old-code@example.test");
    await prisma.user.update({ where: { email: "old-code@example.test" }, data: { emailVerified: false } });
    await by("email", "old-code@example.test", "old-code@example.test");
    assert.equal((await signIn(app, "old-code@example.test", NEW)).status, 200);
  });

  describe("in person, when nothing is left", () => {
    const recover = (a: Agent, id: string, body: object = { reason: "گوشی‌اش را گم کرده" }) => post(a, `/api/admin/people/${id}/recover`, body);

    it("an admin gives a worker a code: once, 15 minutes, for this person only; a newer one ends it", async () => {
      const t = await worker(), other = await approvedTechnician(app, t.admin, "res-o@example.test");
      const first = await recover(t.admin, t.userId);
      assert.equal(first.status, 201, JSON.stringify(first.body)); assert.match(first.body.code, /^\d{8}$/);
      assert.doesNotMatch(JSON.stringify(await prisma.accountRecovery.findMany()), new RegExp(first.body.code));
      const { code: value } = (await recover(t.admin, t.userId)).body, a = await start(t.mail);
      assert.equal((await reset(a, "prove", { way: "person", value: first.body.code })).body.code, "WRONG_CODE");
      assert.equal((await reset(await start("res-o@example.test"), "prove", { way: "person", value })).body.code, "WRONG_CODE");
      assert.deepEqual((await reset(a, "prove", { way: "person", value })).body, { done: true });
      assert.equal((await reset(await start(t.mail), "prove", { way: "person", value })).body.code, "WRONG_CODE", "once");
      assert.equal((await reset(a, "finish", { password: NEW })).status, 200);
      assert.deepEqual((await signInFull(app, t.mail, NEW)).body, { done: true }, "then the SMS code is the second step");
      const late = (await recover(t.admin, other.userId)).body.code;
      await prisma.accountRecovery.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
      assert.equal((await reset(await start("res-o@example.test"), "prove", { way: "person", value: late })).body.code, "WRONG_CODE");
      const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "account.recovery_code", target: t.userId } });
      assert.deepEqual([log.details, !!log.actorId], [{ reason: "گوشی‌اش را گم کرده" }, true]);
    });

    it("who may give it: not oneself, not an owner's, an admin's only by an owner, not a customer's, not without a reason", async () => {
      const t = await worker(), c = await customer(), idOf = async (email: string) => (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
      await createAdmin("adm-2@example.test", "Second Admin", PASSWORD);
      const { agent: owner } = await adminWithTotp(app, "own-2@example.test"); await setOwner("own-2@example.test", true);
      const { agent: owner2 } = await adminWithTotp(app, "own-3@example.test"); await setOwner("own-3@example.test", true);
      const says = async (a: Agent, id: string) => { const r = await recover(a, id); return r.status === 201 ? 201 : r.body.message; };
      assert.equal(await says(t.admin, await idOf(`adm-${t.mail}`)), "POLICY_DENIED:no-self-recovery");
      assert.equal(await says(t.admin, await idOf("adm-2@example.test")), "POLICY_DENIED:admin-by-owner-only");
      assert.equal(await says(owner, await idOf("adm-2@example.test")), 201);
      assert.equal(await says(owner2, await idOf("own-2@example.test")), "POLICY_DENIED:owner-by-command-only");
      assert.equal(await says(owner, await idOf("own-2@example.test")), "POLICY_DENIED:no-self-recovery");
      assert.equal(await says(t.admin, c.userId), "NOT_A_WORKER");
      assert.equal((await recover(t.admin, "nobody")).status, 404);
      for (const reason of [undefined, " a ", "x".repeat(501)]) assert.equal((await recover(t.admin, t.userId, { reason })).status, 400);
      assert.equal((await recover(t.agent, t.userId)).status, 403);
    });

    const ask = (a: Agent, id: string, phone: unknown, reason: unknown = "شماره‌اش گم شده") => post(a, `/api/admin/people/${id}/number`, { phone, reason });
    const confirm = (a: Agent, id: string, phone: string, code: string, reason: unknown = "شماره‌اش گم شده") => post(a, `/api/admin/people/${id}/number/confirm`, { phone, code, reason });
    const texted = async (to: string) => (await lastOutbox(to, "sms")).body;

    it("a worker without the old phone gets a new number: its code confirms it, old sign-ins end, the old number is told", async () => {
      const t = await worker(), to = nextMobile(), reason = "شماره‌اش گم شده";
      assert.equal((await ask(t.admin, t.userId, to)).status, 204);
      assert.equal((await user(t.userId)).phoneNumber, t.phone, "not before its code");
      const code = await texted(to);
      assert.equal((await confirm(t.admin, t.userId, nextMobile(), code)).body.message, "WRONG_CODE", "a code belongs to its number");
      assert.equal((await confirm(t.admin, t.userId, to, "000000")).body.message, "WRONG_CODE");
      assert.equal((await confirm(t.admin, t.userId, to, code)).status, 204);
      assert.deepEqual([(await user(t.userId)).phoneNumber, (await user(t.userId)).phoneNumberVerified], [to, true]);
      assert.equal((await t.agent.get("/api/me")).status, 401);
      await lastOutbox(t.phone, "sms", /./); await quiet();
      assert.equal(await prisma.devOutbox.count({ where: { recipient: t.phone, subject: "Number changed" } }), 1);
      assert.equal((await confirm(t.admin, t.userId, to, code)).status, 400, "once");
      assert.deepEqual((await signInFull(app, t.mail)).body, { done: true });
      const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "account.mobile_changed_in_person", target: t.userId } });
      assert.equal((log.details as any).reason, reason); assert.ok(log.actorId && log.actorId !== t.userId);
      assert.doesNotMatch(JSON.stringify(log.details), new RegExp(`${to}|${t.phone}`));
    });

    it("the new number and a code for the password work together, in either order", async () => {
      const t = await worker(), to = nextMobile(), value = (await recover(t.admin, t.userId)).body.code;
      await ask(t.admin, t.userId, to); assert.equal((await confirm(t.admin, t.userId, to, await texted(to))).status, 204);
      const a = await start(to);
      assert.deepEqual((await reset(a, "prove", { way: "person", value })).body, { done: true });
      assert.equal((await reset(a, "finish", { password: NEW })).status, 200);
      assert.deepEqual((await signInFull(app, t.mail, NEW)).body, { done: true });
    });

    it("a new number is refused: taken, the same, not a number, without a reason, too many wrong codes, another admin's code", async () => {
      const t = await worker(), c = await customer(), to = nextMobile();
      assert.equal((await ask(t.admin, t.userId, t.phone)).body.message, "MOBILE_SAME");
      for (const phone of ["123", undefined, "+989121234567"]) assert.equal((await ask(t.admin, t.userId, phone)).body.message, "FIELD_INVALID:phone");
      assert.equal((await ask(t.admin, t.userId, to, " ")).body.message, "REASON_REQUIRED");
      await ask(t.admin, t.userId, c.phone);
      const taken = await confirm(t.admin, t.userId, c.phone, await texted(c.phone));
      assert.deepEqual([taken.status, taken.body.message], [409, "MOBILE_TAKEN"]);
      assert.equal((await user(t.userId)).phoneNumber, t.phone);
      await ask(t.admin, t.userId, to); const code = await texted(to);
      const { agent: owner } = await adminWithTotp(app, "own-n@example.test"); await setOwner("own-n@example.test", true);
      assert.equal((await confirm(owner, t.userId, to, code)).body.message, "WRONG_CODE");
      for (let i = 0; i < 5; i++) await confirm(t.admin, t.userId, to, "000000");
      assert.equal((await confirm(t.admin, t.userId, to, code)).body.message, "WRONG_CODE");
    });

    it("staff without a number: old sign-ins end too, and the email is told", async () => {
      const { agent: admin } = await adminWithTotp(app, "adm-nn@example.test"), to = nextMobile();
      await post(admin, "/api/admin/admins", { email: "no-number@example.test", name: "همکار بی‌شماره" });
      const id = (await prisma.user.findUniqueOrThrow({ where: { email: "no-number@example.test" } })).id;
      await by("email", "no-number@example.test", "no-number@example.test");
      const { agent } = await signIn(app, "no-number@example.test", NEW);
      assert.equal((await agent.get("/api/me")).status, 200);
      await ask(admin, id, to); assert.equal((await confirm(admin, id, to, await texted(to))).status, 204);
      assert.equal((await agent.get("/api/me")).status, 401);
      await lastOutbox("no-number@example.test", "email", /شمارهٔ حسابت/);
    });

    it("after an SMS reset on the old number, the new number signs in", async () => {
      const t = await worker(), to = nextMobile();
      await by("sms", t.phone, t.phone);
      await ask(t.admin, t.userId, to); assert.equal((await confirm(t.admin, t.userId, to, await texted(to))).status, 204);
      assert.deepEqual((await signInFull(app, t.mail, NEW)).body, { done: true });
    });

    it("two changes at once are recorded one after the other, and each replaced number is told", async () => {
      const t = await worker(), { agent: owner } = await adminWithTotp(app, "own-two@example.test"), x = nextMobile(), y = nextMobile();
      await ask(t.admin, t.userId, x); await ask(owner, t.userId, y);
      const [cx, cy] = [await texted(x), await texted(y)];
      assert.deepEqual((await Promise.all([confirm(t.admin, t.userId, x, cx), confirm(owner, t.userId, y, cy)])).map((r) => r.status), [204, 204]);
      const now = (await user(t.userId)).phoneNumber!, between = now === x ? y : x;
      await quiet();
      for (const old of [t.phone, between]) assert.equal(await prisma.devOutbox.count({ where: { recipient: old, subject: "Number changed" } }), 1, old === t.phone ? "first" : "between");
    });

    it("needs the admin's sign-in from the last 10 minutes, and leaves a trace of each question and each taken number", async () => {
      const t = await worker(), c = await customer(), to = nextMobile(), admin = await prisma.user.findUniqueOrThrow({ where: { email: `adm-${t.mail}` } });
      await ask(t.admin, t.userId, c.phone); await confirm(t.admin, t.userId, c.phone, await texted(c.phone));
      const rows = async (action: string) => prisma.auditLog.count({ where: { action, actorId: admin.id, target: t.userId } });
      assert.deepEqual([await rows("account.desk_code_asked"), await rows("account.mobile_conflict")], [1, 1]);
      await prisma.session.updateMany({ where: { userId: admin.id }, data: { createdAt: new Date(Date.now() - 11 * 60_000) } });
      for (const r of [await ask(t.admin, t.userId, to), await recover(t.admin, t.userId)]) assert.deepEqual([r.status, r.body.message], [403, "FRESH_SIGN_IN_REQUIRED"]);
    });

    it("who may change a number is who may give the code, at both steps", async () => {
      const t = await worker(), c = await customer(), idOf = async (email: string) => (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
      await createAdmin("adm-n@example.test", "Second Admin", PASSWORD); await adminWithTotp(app, "own-m@example.test"); await setOwner("own-m@example.test", true);
      for (const [id, why] of [[await idOf(`adm-${t.mail}`), "POLICY_DENIED:no-self-recovery"], [await idOf("adm-n@example.test"), "POLICY_DENIED:admin-by-owner-only"], [await idOf("own-m@example.test"), "POLICY_DENIED:owner-by-command-only"], [c.userId, "NOT_A_WORKER"]]) {
        assert.equal((await ask(t.admin, id, nextMobile())).body.message, why);
        assert.equal((await confirm(t.admin, id, nextMobile(), "123456")).body.message, why);
      }
      assert.equal((await ask(t.agent, t.userId, nextMobile())).status, 403);
    });

    it("the server command gives one to anybody, an owner too", async () => {
      const { secret } = await adminWithTotp(app, "own-cli@example.test"); await setOwner("own-cli@example.test", true);
      const value = await recoverByName("OWN-CLI@example.test"), a = await start("own-cli@example.test");
      assert.deepEqual((await reset(a, "prove", { way: "person", value })).body, { done: true });
      assert.equal((await reset(a, "finish", { password: NEW })).status, 200);
      const s = await signIn(app, "own-cli@example.test", NEW);
      assert.deepEqual(s.body.ways, ["app", "backup"]);
      assert.deepEqual((await prove(s.agent, "app", totp(secret, 1))).body, { done: true });
      await assert.rejects(recoverByName("nobody-here"));
    });
  });

  it("a customer's placeholder address is no name: it answers like nobody's, here and at sign-in", async () => {
    const c = await customer(), hidden = `${c.phone}@customer.invalid`;
    for (let i = 0; i < 6; i++) await reset(await start(c.phone), "prove", { way: "app", value: "000000" });
    assert.equal((await reset(await start(c.phone), "prove", { way: "app", value: "000000" })).status, 429);
    assert.equal((await reset(await start(hidden), "prove", { way: "app", value: "000000" })).body.code, "WRONG_CODE");
    await post(c.agent, "/api/account/password", { password: PASSWORD });
    assert.equal((await signIn(app, hidden)).status, 401);
  });

  it("the limits of a written number don't wait for the provider: known and unknown are counted before the answer", async () => {
    const saved = [config.authRateLimit, config.sms] as const, slow = createServer((_q, r) => { setTimeout(() => r.end(JSON.stringify({ status: 1 })), 800); });
    await new Promise<void>((r) => slow.listen(0, "127.0.0.1", r));
    const c = await customer(), free = nextMobile();
    try {
      config.authRateLimit = true; config.sms = { provider: "smsir", apiKey: "k", template: "1", param: "Code", base: `http://127.0.0.1:${(slow.address() as AddressInfo).port}` };
      for (const phone of [c.phone, free]) {
        const a = await start(phone), b = await start(phone);
        assert.deepEqual([(await reset(a, "send", { way: "sms" })).status, (await reset(b, "send", { way: "sms" })).status], [200, 429], phone === free ? "unknown" : "known");
      }
    } finally { [config.authRateLimit, config.sms] = saved; await new Promise((r) => setTimeout(r, 900)); slow.close(); }
  });

  it("strangers can't use up the email codes somebody needs to sign in after a reset", async () => {
    const t = await worker();
    await by("sms", t.phone, t.phone);
    await prisma.auditLog.createMany({ data: Array.from({ length: 60 }, () => ({ action: "account.email_code_sent", target: t.userId, ip: "203.0.113.9" })) });
    const s = await signIn(app, t.mail, NEW);
    assert.equal((await loginPost(s.agent, "send", { way: "email" })).status, 200);
  });

  it("email codes of a reset: 10 a day from one address, others still get theirs up to 30", async () => {
    const c = await customer(MAIL), add = (n: number, ip: string) => prisma.auditLog.createMany({ data: Array.from({ length: n }, () => ({ action: "account.email_code_sent", target: c.userId, ip })) });
    const mails = async () => { await prisma.verification.deleteMany(); await prisma.devOutbox.deleteMany(); await reset(await start(MAIL), "send", { way: "email" }); await quiet(); return prisma.devOutbox.count({ where: { recipient: MAIL } }); };
    await add(15, "203.0.113.9"); assert.equal(await mails(), 1);
    await add(9, "127.0.0.1"); assert.equal(await mails(), 0);
    const d = await customer("other@example.test"); await prisma.auditLog.createMany({ data: Array.from({ length: 30 }, (_, i) => ({ action: "account.email_code_sent", target: d.userId, ip: `203.0.113.${i}` })) });
    await reset(await start("other@example.test"), "send", { way: "email" }); await quiet();
    assert.equal(await prisma.devOutbox.count({ where: { recipient: "other@example.test" } }), 0);
  });

  it("another way within the same minute really sends, and its code works", async () => {
    const c = await customer(MAIL), a = await start(MAIL);
    await code(a, "sms", c.phone);
    const value = await code(a, "email", MAIL);
    assert.deepEqual((await reset(a, "prove", { way: "email", value })).body, { done: true });
  });

  it("a sign-in with the old password that is on its way while the reset happens doesn't open the account", async () => {
    const c = await customer(MAIL);
    await post(c.agent, "/api/account/password", { password: PASSWORD });
    const a = await start(c.phone); await reset(a, "prove", { way: "sms", value: await code(a, "sms", c.phone) });
    const slow = anon(); await loginPost(slow, "start", { name: MAIL }, false);
    // the reset lands after the old password was found right, before the session exists
    const real = prisma.signInTry.deleteMany; let once = true;
    (prisma.signInTry as any).deleteMany = async (q: any) => { const r = await real.call(prisma.signInTry, q); if (once && q.where?.id && q.where?.proofs === "") { once = false; assert.equal((await reset(a, "finish", { password: NEW })).status, 200); } return r; };
    try { const r = await prove(slow, "password", PASSWORD); assert.deepEqual([r.status, r.body.code], [401, "SIGN_IN_OVER"]); } finally { (prisma.signInTry as any).deleteMany = real; }
    assert.equal(once, false);
    assert.equal(await prisma.session.count({ where: { userId: c.userId } }), 0);
  });

  it("a code of its own keeps its own tries; unlocking ends every lock of a reset", async () => {
    const t = await worker(), a = await start(t.mail), value = (await post(t.admin, `/api/admin/people/${t.userId}/recover`, { reason: "حضوری" })).body.code;
    for (let i = 0; i < 6; i++) await reset(a, "prove", { way: "app", value: "000000" });
    for (let i = 0; i < 6; i++) assert.equal((await reset(a, "prove", { way: "sms", value: "000000" })).body.code, "WRONG_CODE");
    assert.equal((await reset(await start(t.mail), "prove", { way: "person", value })).status, 200, "strangers' app codes don't lock the one given in person");
    const again = (await post(t.admin, `/api/admin/people/${t.userId}/recover`, { reason: "حضوری" })).body.code, b = await start(t.mail);
    for (let i = 0; i < 6; i++) await reset(b, "prove", { way: "person", value: "00000000" });
    assert.equal((await reset(b, "prove", { way: "person", value: again })).status, 429);
    await unlockByName(t.mail);
    assert.equal((await reset(b, "prove", { way: "person", value: again })).status, 200);
  });

  it("a customer without the app gets no leftover rule when they switch it on later", async () => {
    const c = await customer();
    await by("sms", c.phone, c.phone);
    assert.equal((await user(c.userId)).lastResetWay, null);
    const { agent } = await customerAgent(app, c.phone); await withApp(agent, NEW);
    assert.equal((await agent.get("/api/me")).body.more, false);
  });

  it("a changed password ends the code given in person, and the server command knows a number", async () => {
    const t = await worker(), value = (await post(t.admin, `/api/admin/people/${t.userId}/recover`, { reason: "حضوری" })).body.code;
    assert.equal((await post(t.agent, "/api/auth/change-password", { currentPassword: PASSWORD, newPassword: NEW })).status, 200);
    assert.equal((await reset(await start(t.mail), "prove", { way: "person", value })).status, 401);
    assert.match(await recoverByName(t.phone), /^\d{8}$/);
  });

  it("deleting the account ends a half-finished reset", async () => {
    const c = await customer(), a = await start(c.phone);
    await reset(a, "prove", { way: "sms", value: await code(a, "sms", c.phone) });
    assert.equal((await c.agent.delete("/api/customer/me").set("Origin", ORIGIN)).status, 204);
    assert.equal((await reset(a, "finish", { password: NEW })).body.code, "RESET_OVER");
  });
});
