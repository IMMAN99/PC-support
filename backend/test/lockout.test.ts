import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { lockKey } from "../src/auth/lockout.js";
import { adminWithTotp, createAdmin, makeApp, ORIGIN, PASSWORD, prisma, request, resetUsers, signIn, totp, withHumanCheck } from "./helpers.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli", "unlock-account.js");
const MIN = 60_000;

describe("account lockout: per address, account-wide, reset, unlock (review)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(resetUsers);

  const login = (email: string, password: string) => withHumanCheck(request(app.getHttpServer()).post("/api/auth/sign-in/email")).set("Origin", ORIGIN).send({ email, password });
  const wrong = (email: string, n: number) => Promise.all(Array.from({ length: n }, () => login(email, "wrong-password-123")));
  const rows = (action: string, target: string, count: number, ago: number, ip: string | ((i: number) => string)) => prisma.auditLog.createMany({
    data: Array.from({ length: count }, (_, i) => ({ action, target, ip: typeof ip === "string" ? ip : ip(i), createdAt: new Date(Date.now() - ago * MIN) })) });
  const alerts = async (run: () => Promise<void>) => {
    const real = console.error, seen: string[] = [];
    console.error = (...a: unknown[]) => { seen.push(a.map(String).join(" ")); };
    try { await run(); } finally { console.error = real; }
    return seen.filter((m) => m.startsWith("ALERT: account locked"));
  };

  it("20 parallel wrong sign-ins, then the right password is refused with 429; the alert has no personal data", async () => {
    await createAdmin("par@example.test", "Par", PASSWORD);
    const seen = await alerts(async () => {
      const res = await wrong("par@example.test", 20);
      assert.ok(res.every((r) => r.status === 401), res.map((r) => r.status).join());
    });
    assert.ok(seen.length >= 1);
    assert.ok(seen.every((m) => !/example|@|\d{6,}/.test(m)), seen.join("|"));
    const locked = await login("par@example.test", PASSWORD);
    assert.equal(locked.status, 429);
    assert.equal(locked.body.message, "ACCOUNT_LOCKED");
  });

  it("another address can still sign in until the account-wide limit of 50 is reached", async () => {
    const id = await createAdmin("wide@example.test", "Wide", PASSWORD);
    const key = lockKey("login", id);
    await rows("auth.sign_in_failed", key, 10, 1, "203.0.113.9"); // 10 wrong tries from another address ...
    await rows("auth.account_locked", key, 1, 1, "203.0.113.9"); // ... which locked that address only
    assert.equal((await login("wide@example.test", PASSWORD)).status, 200);
    // The sign-in reset the count. 48 new wrong tries from rotating addresses (none above 10): two more reach 50 in all.
    await rows("auth.sign_in_failed", key, 48, 0, (i) => `198.51.100.${i + 1}`);
    assert.equal((await login("wide@example.test", "wrong-password-123")).status, 401);
    assert.equal((await login("wide@example.test", "wrong-password-123")).status, 401);
    assert.equal((await login("wide@example.test", PASSWORD)).status, 429);
  });

  it("a success resets the count; failures before it are ignored", async () => {
    await createAdmin("ok@example.test", "Ok", PASSWORD);
    const email = "ok@example.test";
    for (let i = 0; i < 9; i++) assert.equal((await login(email, "wrong-password-123")).status, 401);
    assert.equal((await login(email, PASSWORD)).status, 200);
    for (let i = 0; i < 9; i++) assert.equal((await login(email, "wrong-password-123")).status, 401, `after reset ${i + 1}`);
    assert.equal((await login(email, PASSWORD)).status, 200);
  });

  it("the lock ends after the window; 10 more wrong tries lock again", async () => {
    const id = await createAdmin("exp@example.test", "Exp", PASSWORD);
    const key = lockKey("login", id);
    // Rows older than the window do not count.
    await rows("auth.sign_in_failed", key, 10, config.accountLockMinutes + 1, "127.0.0.1");
    await rows("auth.account_locked", key, 1, config.accountLockMinutes + 1, "127.0.0.1");
    await rows("auth.account_locked_any_ip", key, 1, config.accountLockMinutes + 1, "127.0.0.1");
    for (let i = 0; i < 10; i++) assert.equal((await login("exp@example.test", "wrong-password-123")).status, 401, `try ${i + 1}`);
    assert.equal((await login("exp@example.test", PASSWORD)).status, 429);
    const saved = config.accountLockMinutes;
    config.accountLockMinutes = 0; // the lock time has passed
    try { for (let i = 0; i < 10; i++) assert.equal((await login("exp@example.test", "wrong-password-123")).status, 401, `again ${i + 1}`); } finally { config.accountLockMinutes = saved; }
    assert.equal((await login("exp@example.test", PASSWORD)).status, 429, "10 more wrong tries lock again");
  });

  it("unlock CLI (by email and by username) writes auth.account_unlocked and ends the lock", async () => {
    const id = await createAdmin("un@example.test", "Un", PASSWORD);
    await prisma.user.update({ where: { id }, data: { username: "un_user" } });
    const run = (who: string) => spawnSync(process.execPath, [cli, who], { env: process.env, encoding: "utf8" });
    for (const who of ["un@example.test", "UN_user"]) {
      await wrong("un@example.test", 10);
      assert.equal((await login("un@example.test", PASSWORD)).status, 429);
      const r = run(who);
      assert.equal(r.status, 0, r.stderr);
      assert.equal((await login("un@example.test", PASSWORD)).status, 200, who);
    }
    assert.ok(await prisma.auditLog.count({ where: { action: "auth.account_unlocked", target: lockKey("login", id) } }) >= 2);
    const none = run("nobody@example.test");
    assert.notEqual(none.status, 0);
  });

  it("second step: 25 wrong codes from all addresses lock it; the unlock ends it", async () => {
    const { secret } = await adminWithTotp(app, "two@example.test");
    const id = (await prisma.user.findUniqueOrThrow({ where: { email: "two@example.test" } })).id;
    const key = lockKey("second", id);
    await rows("auth.second_step_failed", key, 24, 0, (i) => `198.51.100.${i + 1}`);
    const first = await signIn(app, "two@example.test");
    const code = totp(secret) === "000000" ? "111111" : "000000";
    const post = (agent: typeof first.agent, c: string) => agent.post("/api/auth/two-factor/verify-totp").set("Origin", ORIGIN).send({ code: c });
    assert.equal((await post(first.agent, code)).status, 401);
    const fresh = await signIn(app, "two@example.test");
    assert.equal((await post(fresh.agent, totp(secret, 1))).status, 429);
    await rows("auth.account_unlocked", key, 1, 0, "127.0.0.1");
    assert.equal((await post(fresh.agent, totp(secret, 1))).status, 200);
  });
});
