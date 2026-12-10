import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { adminWithTotp, createAdmin, makeApp, ORIGIN, PASSWORD, prisma, request, resetUsers, signIn, totp, withHumanCheck } from "./helpers.js";

describe("admin sign-in with TOTP", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(resetUsers);

  it("CLI admin exists with role admin, verified email, TOTP off; short passwords are refused", async () => {
    await assert.rejects(createAdmin("short@example.test", "x", "short"), /12 characters/);
    const id = await createAdmin("a1@example.test", "Admin", "correct-horse-battery-staple");
    const user = await prisma.user.findUniqueOrThrow({ where: { id } });
    assert.equal(user.role, "admin");
    assert.equal(user.emailVerified, true);
    assert.equal(user.twoFactorEnabled, false);
  });

  it("public sign-up is closed", async () => {
    const res = await request(app.getHttpServer()).post("/api/auth/sign-up/email").set("Origin", ORIGIN)
      .send({ email: "new@example.test", password: "correct-horse-battery-staple", name: "New" });
    assert.notEqual(res.status, 200);
    assert.equal(await prisma.user.count(), 0);
  });

  it("wrong password is rejected", async () => {
    await createAdmin("a2@example.test", "Admin", "correct-horse-battery-staple");
    const { status } = await signIn(app, "a2@example.test", "wrong-password-123");
    assert.equal(status, 401);
  });

  it("after TOTP is on, sign-in needs a valid code; a wrong code is rejected", async () => {
    const { secret } = await adminWithTotp(app, "a3@example.test");
    const first = await signIn(app, "a3@example.test");
    assert.equal(first.status, 200);
    assert.equal(first.body.twoFactorRedirect, true, "password alone must not open a session");
    const meBefore = await first.agent.get("/api/me");
    assert.equal(meBefore.status, 401);

    const bad = await first.agent.post("/api/auth/two-factor/verify-totp").set("Origin", ORIGIN).send({ code: "000000" === totp(secret) ? "111111" : "000000" });
    assert.notEqual(bad.status, 200);

    const good = await first.agent.post("/api/auth/two-factor/verify-totp").set("Origin", ORIGIN).send({ code: totp(secret, 1) });
    assert.equal(good.status, 200, JSON.stringify(good.body));
    const me = await first.agent.get("/api/me");
    assert.equal(me.status, 200);
    assert.equal(me.body.role, "admin");
    assert.equal(me.body.twoFactorEnabled, true);
  });
  it("'trust this device' is ignored: the next sign-in still asks for the code", async () => {
    const { secret } = await adminWithTotp(app, "trust@example.test");
    const first = await signIn(app, "trust@example.test");
    const good = await first.agent.post("/api/auth/two-factor/verify-totp").set("Origin", ORIGIN).send({ code: totp(secret, 1), trustDevice: true });
    assert.equal(good.status, 200, JSON.stringify(good.body));
    const cookies = ([] as string[]).concat(good.headers["set-cookie"] ?? []);
    assert.ok(!cookies.some((c) => /trust_device/i.test(c)), `trust cookie set: ${cookies.join(" | ")}`);
    await first.agent.post("/api/auth/sign-out").set("Origin", ORIGIN).send({});
    const again = await first.agent.post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: "trust@example.test", password: PASSWORD });
    assert.equal(again.body.twoFactorRedirect, true, "the device is not trusted");
  });
  it("10 wrong passwords lock the account for 15 minutes, right password included; others are not affected (audit F-02)", async () => {
    await createAdmin("lock1@example.test", "Lock One", PASSWORD);
    await createAdmin("lock2@example.test", "Lock Two", PASSWORD);
    const body = (email: string, password: string) => withHumanCheck(request(app.getHttpServer()).post("/api/auth/sign-in/email")).set("Origin", ORIGIN).send({ email, password });
    for (let i = 0; i < 10; i++) assert.equal((await body("lock1@example.test", "wrong-password-123")).status, 401, `try ${i + 1}`);
    const locked = await body("lock1@example.test", PASSWORD);
    assert.equal(locked.status, 429);
    assert.equal(locked.body.message, "ACCOUNT_LOCKED");
    assert.equal((await body("lock2@example.test", PASSWORD)).status, 200);
    const ghost = `nobody-${Date.now()}@example.test`; // audit rows outlive a test run
    // An address nobody owns behaves the same, so the lock does not reveal which accounts exist.
    for (let i = 0; i < 10; i++) await body(ghost, "wrong-password-123");
    assert.equal((await body(ghost, "wrong-password-123")).body.message, "ACCOUNT_LOCKED");
    // The lock ends after the lock time.
    const saved = config.accountLockMinutes;
    config.accountLockMinutes = 0;
    try { assert.equal((await body("lock1@example.test", PASSWORD)).status, 200); } finally { config.accountLockMinutes = saved; }
  });
  /** Signs the admin in with the password only; returns the agent waiting for its second step. */
  async function waitingForSecondStep(email: string) {
    const first = await signIn(app, email);
    assert.equal(first.body.twoFactorRedirect, true);
    return first.agent;
  }
  const postAuth = (agent: Awaited<ReturnType<typeof signIn>>["agent"], path: string, body: object) => agent.post(`/api/auth${path}`).set("Origin", ORIGIN).send(body);

  it("a two-step backup code works once (audit F-26)", async () => {
    await createAdmin("bk@example.test", "Backup", PASSWORD);
    const { agent } = await signIn(app, "bk@example.test");
    const en = await postAuth(agent, "/two-factor/enable", { password: PASSWORD });
    const secret = new URL(en.body.totpURI).searchParams.get("secret")!;
    assert.equal((await postAuth(agent, "/two-factor/verify-totp", { code: totp(secret) })).status, 200);
    const codes = en.body.backupCodes as string[];
    assert.ok(codes.length >= 2);

    const second = await waitingForSecondStep("bk@example.test");
    const used = await postAuth(second, "/two-factor/verify-backup-code", { code: codes[0] });
    assert.equal(used.status, 200, JSON.stringify(used.body));
    assert.equal((await second.get("/api/me")).body.role, "admin");

    const again = await waitingForSecondStep("bk@example.test");
    const reuse = await postAuth(again, "/two-factor/verify-backup-code", { code: codes[0] });
    assert.equal(reuse.status, 401, JSON.stringify(reuse.body));
    assert.equal((await again.get("/api/me")).status, 401);
    assert.equal((await postAuth(again, "/two-factor/verify-backup-code", { code: codes[1] })).status, 200); // an unused one still works
  });

  it("5 wrong second-step codes lock the second step for 15 minutes, the right code included (audit F-26)", async () => {
    const { secret } = await adminWithTotp(app, "brute@example.test");
    const agent = await waitingForSecondStep("brute@example.test");
    const right = totp(secret);
    const wrong = right === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) assert.equal((await postAuth(agent, "/two-factor/verify-totp", { code: wrong })).status, 401, `try ${i + 1}`);
    const locked = await postAuth(agent, "/two-factor/verify-totp", { code: right });
    assert.equal(locked.status, 429, JSON.stringify(locked.body));
    assert.equal(locked.body.message, "ACCOUNT_LOCKED");
    assert.equal((await agent.get("/api/me")).status, 401);
    // The lock follows the account, not the cookie: a new sign-in is locked at the second step too.
    const fresh = await waitingForSecondStep("brute@example.test");
    assert.equal((await postAuth(fresh, "/two-factor/verify-backup-code", { code: "whatever-1234" })).status, 429);
    // It ends after the lock time.
    const saved = config.accountLockMinutes;
    config.accountLockMinutes = 0;
    try { assert.equal((await postAuth(fresh, "/two-factor/verify-totp", { code: totp(secret, 1) })).status, 200); } finally { config.accountLockMinutes = saved; }
  });

  it("sign-out ends the session on the server: the old cookie gets 401 (audit F-26)", async () => {
    await createAdmin("so@example.test", "Out", PASSWORD);
    const agent = request.agent(app.getHttpServer());
    const login = await postAuth(agent, "/sign-in/email", { email: "so@example.test", password: PASSWORD });
    const cookie = ([] as string[]).concat(login.headers["set-cookie"] ?? []).map((c) => c.split(";")[0]).join("; ");
    assert.equal((await agent.get("/api/me")).status, 200);
    const sessionsBefore = await prisma.session.count({ where: { user: { email: "so@example.test" } } });
    assert.equal((await postAuth(agent, "/sign-out", {})).status, 200);
    assert.equal(await prisma.session.count({ where: { user: { email: "so@example.test" } } }), sessionsBefore - 1);
    assert.ok(cookie.includes("session_token"), "the test replays the real cookie");
    assert.equal((await request(app.getHttpServer()).get("/api/me").set("Cookie", cookie)).status, 401);
  });

  it("the session cookie is HttpOnly and SameSite=Lax (audit F-26)", async () => {
    await createAdmin("ck@example.test", "Cookie", PASSWORD);
    const res = await request(app.getHttpServer()).post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: "ck@example.test", password: PASSWORD });
    const session = ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => /session_token=/.test(c));
    assert.ok(session);
    assert.match(session!, /HttpOnly/i);
    assert.match(session!, /SameSite=Lax/i);
    assert.doesNotMatch(session!, /;\s*Secure/i, "plain http in tests: not Secure");
  });
});
