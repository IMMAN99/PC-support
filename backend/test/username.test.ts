import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { isValidUsername, normalizeUsername } from "../src/auth/username.js";
import { adminWithTotp, customerAgent, makeApp, ORIGIN, PASSWORD, prisma, request, resetAll, signUpTechnician, withHumanCheck } from "./helpers.js";

describe("username rules", () => {
  it("normalizes Arabic letters, Persian/Arabic digits, ZWNJ, case and spaces", () => {
    assert.equal(normalizeUsername("علي_كريمي"), "علی_کریمی");
    assert.equal(normalizeUsername("Sara.۱۲۳"), "sara.123");
    assert.equal(normalizeUsername("مهر‌نوش"), "مهرنوش");
    assert.equal(normalizeUsername("٤٥"), "45");
    assert.equal(normalizeUsername("  Sara_K "), "sara_k");
  });

  it("accepts 3-30 Persian/Latin letters, digits, _ and .; refuses digits only, spaces, reserved names, symbols", () => {
    assert.equal(isValidUsername("sara_1"), true);
    assert.equal(isValidUsername("سارا.م"), true);
    assert.equal(isValidUsername("ab"), false);
    assert.equal(isValidUsername("a".repeat(30)), true);
    assert.equal(isValidUsername("a".repeat(31)), false);
    assert.equal(isValidUsername("09123456789"), false);
    assert.equal(isValidUsername("sara m"), false);
    assert.equal(isValidUsername("admin"), false);
    assert.equal(isValidUsername("پشتیبان"), false);
    assert.equal(isValidUsername("sara!"), false);
  });
});

describe("usernames", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(async () => { await resetAll(); });

  const signUp = (email: string, username?: string) => withHumanCheck(request(app.getHttpServer()).post("/api/technicians/sign-up")).set("Origin", ORIGIN)
    .send({ name: "کارشناس آزمایشی", email, password: PASSWORD, acceptTerms: true, acceptPrivacy: true, ...(username === undefined ? {} : { username }) });
  const byUsername = (username: string, password = PASSWORD) => request(app.getHttpServer()).post("/api/auth/sign-in/username")
    .set("Origin", ORIGIN).send({ username, password });

  it("sign-up stores the normalized username and keeps the typed form for display", async () => {
    assert.equal((await signUp("u1@example.test", "Sara_K")).status, 201);
    await prisma.user.update({ where: { email: "u1@example.test" }, data: { emailVerified: true } }); // the emailed link was opened
    const res = await byUsername("SARA_K");
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.headers["set-cookie"]);
    const agent = request.agent(app.getHttpServer());
    await agent.post("/api/auth/sign-in/username").set("Origin", ORIGIN).send({ username: "sara_k", password: PASSWORD });
    const me = await agent.get("/api/me");
    assert.equal(me.body.username, "sara_k");
    assert.equal(me.body.displayUsername, "Sara_K");
  });

  it("refuses a taken username (case and Arabic letters folded) and a missing one", async () => {
    assert.equal((await signUp("u1@example.test", "Sara_K")).status, 201);
    for (const [email, username] of [["u2@example.test", "sara_k"], ["u3@example.test", "SARA_K"]]) {
      const res = await signUp(email, username);
      assert.equal(res.status, 400, username);
      assert.equal(res.body.message, "USERNAME_IS_ALREADY_TAKEN");
    }
    assert.equal((await signUp("u4@example.test", "علی")).status, 201);
    const arabic = await signUp("u5@example.test", "علي");
    assert.equal(arabic.status, 400);
    assert.equal(arabic.body.message, "USERNAME_IS_ALREADY_TAKEN");
    for (const username of [undefined, "ab", "admin", "09123456789"]) {
      const res = await signUp("u6@example.test", username);
      assert.equal(res.status, 400, String(username));
      assert.equal(res.body.message, "INVALID_USERNAME");
    }
    assert.equal(await prisma.user.count({ where: { email: { in: ["u2@example.test", "u3@example.test", "u5@example.test", "u6@example.test"] } } }), 0);
  });

  it("same 401 for an unknown username, a wrong password and an invalid format", async () => {
    assert.equal((await signUp("u1@example.test", "sara_k")).status, 201);
    for (const [username, password] of [["nobody_here", PASSWORD], ["sara_k", "wrong-password-123"], ["ab", PASSWORD], ["admin", PASSWORD]]) {
      const res = await byUsername(username, password);
      assert.equal(res.status, 401, username);
      assert.equal(res.body.code, "INVALID_USERNAME_OR_PASSWORD", username);
      assert.equal(res.headers["set-cookie"], undefined);
    }
  });

  it("an admin with TOTP signing in by username gets the TOTP step and no session", async () => {
    const { agent: admin } = await adminWithTotp(app);
    assert.equal((await admin.post("/api/auth/update-user").set("Origin", ORIGIN).send({ username: "boss_1" })).status, 200);
    const agent = request.agent(app.getHttpServer());
    const res = await agent.post("/api/auth/sign-in/username").set("Origin", ORIGIN).send({ username: "BOSS_1", password: PASSWORD });
    assert.equal(res.status, 200);
    assert.equal(res.body.twoFactorRedirect, true);
    assert.equal((await agent.get("/api/me")).status, 401);
  });

  it("update-user: name and image are refused; username changes, is audited and the old one is free at once", async () => {
    const agent = await signUpTechnician(app, "u1@example.test");
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "u1@example.test" } });
    for (const body of [{ name: "x" }, { image: "x" }, { name: "x", username: "other_1" }]) {
      const res = await agent.post("/api/auth/update-user").set("Origin", ORIGIN).send(body);
      assert.equal(res.status, 403, JSON.stringify(body));
      assert.equal(res.body.message, "NAME_BY_CHANGE_REQUEST");
    }
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).name, user.name);

    const ok = await agent.post("/api/auth/update-user").set("Origin", ORIGIN).send({ username: "new_name", displayUsername: "New_Name" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const me = (await agent.get("/api/me")).body;
    assert.equal(me.username, "new_name");
    assert.equal(me.displayUsername, "New_Name");
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "account.username_changed", actorId: user.id } });
    assert.deepEqual(audit.details, { from: user.username, to: "new_name" });

    // username only: the display form follows what was typed
    assert.equal((await agent.post("/api/auth/update-user").set("Origin", ORIGIN).send({ username: "Third_Name" })).status, 200);
    assert.equal((await agent.get("/api/me")).body.displayUsername, "Third_Name");
    // a display form that is not the same username is refused
    const mismatch = await agent.post("/api/auth/update-user").set("Origin", ORIGIN).send({ username: "third_name", displayUsername: "Admin" });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.body.message, "INVALID_USERNAME");

    assert.equal((await signUp("u2@example.test", "new_name")).status, 201);
    assert.equal((await signUp("u3@example.test", user.username!)).status, 201);
  });

  it("a customer may set a username but cannot sign in with it (no password)", async () => {
    const { agent } = await customerAgent(app);
    const res = await agent.post("/api/auth/update-user").set("Origin", ORIGIN).send({ username: "cust_1" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const signIn = await byUsername("cust_1");
    assert.equal(signIn.status, 401);
    assert.equal(signIn.body.code, "INVALID_USERNAME_OR_PASSWORD");
  });

  it("is-username-available is refused (S-06); sign-up still folds case and Arabic letters when it says taken", async () => {
    assert.equal((await signUp("u1@example.test", "علی_k")).status, 201);
    const check = await request(app.getHttpServer()).post("/api/auth/is-username-available").set("Origin", ORIGIN).send({ username: "free_one" });
    assert.equal(check.status, 403);
    const again = await signUp("u2@example.test", "علي_K");
    assert.equal(again.status, 400);
    assert.equal(again.body.message, "USERNAME_IS_ALREADY_TAKEN");
  });
});
