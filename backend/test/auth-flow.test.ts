import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, createAdmin, makeApp, ORIGIN, prisma, request, resetUsers, signIn, totp } from "./helpers.js";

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
});
