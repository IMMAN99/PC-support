import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { access, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { eraseApplication } from "../src/applications/account.js";
import { config } from "../src/config.js";
import { eraseStaleApplicants } from "../src/retention/retention.js";
import { adminWithTotp, oldApplicant, fixture, type Agent, approvedTechnician, completeDraft, createAdmin, createRequest, customerAgent, lastOutbox, makeApp, ORIGIN, PASSWORD, prisma, request, resetAll, signIn,
  signInFull, signUpTechnician, submittedTechnician, withHumanCheck } from "./helpers.js";

const START = "/api/applications/me/start", YES = { acceptTerms: true, acceptPrivacy: true };
describe("joining as a technician from a customer account", () => {
  let app: INestApplication, admin: Agent;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(async () => { await resetAll(); admin = (await adminWithTotp(app, "join-admin@example.test")).agent; });

  const post = (a: Agent, path: string, body: object = {}) => a.post(path).set("Origin", ORIGIN).send(body);
  const authPost = (a: Agent, path: string, body: object) => withHumanCheck(a.post(`/api/auth${path}`)).set("Origin", ORIGIN).send(body);
  const user = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });
  const decide = async (id: string, ...moves: string[]) => { for (const m of moves) { const r = await post(admin, `/api/admin/applications/${id}/${m}`, { reason: "دلیل آزمایشی", items: ["profile"], message: "پیام" }); assert.equal(r.status, 200, `${m} ${JSON.stringify(r.body)}`); } };
  const smsOnly = async (id: string) => (await customerAgent(app, (await user(id)).phoneNumber!)).agent;
  const PENDING = ["submitted", "under_review", "info_requested"] as const;

  it("from a first SMS sign-in to a sent form, step by step; the person stays a customer", async () => {
    const c = await customerAgent(app), missing = async () => { const r = await post(c.agent, START, YES); assert.equal(r.body.message, "ACCOUNT_INCOMPLETE"); return r.body.missing; };
    assert.equal((await c.agent.get("/api/me")).body.nameNeeded, true);
    assert.equal((await c.agent.get("/api/applications/me")).status, 404);
    assert.deepEqual(await missing(), ["account:name", "account:username", "account:password", "account:email"]);
    assert.equal((await c.agent.patch("/api/customer/me").set("Origin", ORIGIN).send({ name: "09121112233" })).status, 400, "a number is no name");
    await c.agent.patch("/api/customer/me").set("Origin", ORIGIN).send({ name: "سارا محمدی" });
    assert.equal((await c.agent.get("/api/me")).body.nameNeeded, false);
    assert.equal((await authPost(c.agent, "/update-user", { username: "sara_m" })).status, 200);
    assert.equal((await post(c.agent, "/api/account/password", { password: PASSWORD })).status, 204);
    assert.deepEqual(await missing(), ["account:email"]);
    await authPost(c.agent, "/email-otp/request-email-change", { newEmail: "sara@example.test" });
    assert.equal((await authPost(c.agent, "/email-otp/change-email", { newEmail: "sara@example.test", otp: (await lastOutbox("sara@example.test", "email")).body.match(/\d{6}/)![0] })).status, 200);
    assert.equal((await post(c.agent, START, { acceptTerms: true })).body.message, "POLICIES_NOT_ACCEPTED");
    assert.equal((await post(c.agent, START, YES)).status, 201);
    const mine = (await c.agent.get("/api/applications/me")).body;
    assert.equal(mine.status, "draft");
    assert.deepEqual(mine.declarations.filter((d: { acceptedAt: string | null }) => d.acceptedAt).map((d: { key: string }) => d.key).sort(), ["privacy", "terms"]);
    await completeDraft(c.agent);
    assert.equal((await post(c.agent, "/api/applications/me/submit")).status, 200);
    assert.equal((await user(c.userId)).role, "customer");
    assert.equal((await c.agent.get("/api/me")).body.applicationStatus, "submitted");
    assert.equal((await c.agent.get("/api/customer/requests")).status, 200);
  });

  it("who can't start: a visitor, office staff, a technician, somebody who has an application; two starts make one", async () => {
    assert.equal((await post(request.agent(app.getHttpServer()), START, YES)).status, 401);
    assert.equal((await post(admin, START, YES)).status, 403);
    const t = await approvedTechnician(app, admin, "join-tech@example.test");
    assert.equal((await post(t.agent, START, YES)).body.message, "APPLICATION_EXISTS");
    const a = await signUpTechnician(app, "join-two@example.test"), id = (await a.get("/api/me")).body.id;
    assert.equal((await post(a, START, YES)).status, 409);
    await prisma.technicianApplication.deleteMany({ where: { userId: id } });
    assert.deepEqual((await Promise.all([post(a, START, YES), post(a, START, YES)])).map((r) => r.status).sort(), [201, 409]);
  });

  it("daily ceilings, per address and for everybody", async () => {
    const c = await signUpTechnician(app, "join-cap@example.test"), saved = [config.authRateLimit, config.technicianSignUpsPerIpPerDay, config.technicianSignUpsPerDayGlobal] as const;
    await prisma.technicianApplication.deleteMany();
    try {
      config.authRateLimit = true;
      for (const [ip, all] of [[0, 1e6], [1e6, 0]]) {
        config.technicianSignUpsPerIpPerDay = ip; config.technicianSignUpsPerDayGlobal = all;
        assert.deepEqual([(await post(c, START, YES)).status, await prisma.technicianApplication.count()], [429, 0]);
      }
    } finally { [config.authRateLimit, config.technicianSignUpsPerIpPerDay, config.technicianSignUpsPerDayGlobal] = saved; }
    assert.equal((await post(c, START, YES)).status, 201);
  });

  it("the old sign-up route is gone", async () => {
    assert.equal((await withHumanCheck(request(app.getHttpServer()).post("/api/technicians/sign-up")).set("Origin", ORIGIN).send({})).status, 404);
  });

  it("an SMS code alone doesn't send it: the password is asked, and wrong ones count in the lock", async () => {
    const a = await signUpTechnician(app, "join-sms@example.test"), id = (await a.get("/api/me")).body.id;
    await completeDraft(a);
    const s = await smsOnly(id), send = (body = {}) => post(s, "/api/applications/me/submit", body);
    assert.deepEqual([(await send()).status, (await send()).body.message], [403, "PASSWORD_NEEDED"]);
    for (let i = 0; i < config.accountLockFailures; i++) assert.equal((await send({ password: "wrong-password-1" })).body.message, "INVALID_PASSWORD");
    assert.equal((await send({ password: PASSWORD })).body.message, "ACCOUNT_LOCKED");
    await prisma.auditLog.create({ data: { action: "auth.account_unlocked", target: (await prisma.auditLog.findFirstOrThrow({ where: { action: "auth.sign_in_failed" }, orderBy: { createdAt: "desc" } })).target } });
    assert.equal((await send({ password: PASSWORD })).status, 200);
  });

  it("without the confirmed email it isn't sent; while it waits for an answer, name and email stay", async () => {
    const a = await signUpTechnician(app, "join-lock@example.test"), id = (await a.get("/api/me")).body.id;
    await completeDraft(a);
    let n = 0;
    const rename = () => a.patch("/api/customer/me").set("Origin", ORIGIN).send({ name: `نام دیگر ${++n}` }), dropEmail = () => a.delete("/api/account/email").set("Origin", ORIGIN);
    assert.equal((await dropEmail()).status, 204);
    assert.deepEqual((await post(a, "/api/applications/me/submit")).body.missing, ["account:email"]);
    await prisma.user.update({ where: { id }, data: { email: "join-lock@example.test", emailVerified: true } });
    assert.equal((await a.patch("/api/customer/me").set("Origin", ORIGIN).send({ name: "نام تازه" })).status, 200);
    for (const status of PENDING) {
      await prisma.technicianApplication.update({ where: { userId: id }, data: { status } });
      assert.deepEqual([(await rename()).status, (await rename()).body.message], [409, "NAME_LOCKED"], status);
      assert.equal((await a.patch("/api/customer/me").set("Origin", ORIGIN).send({ name: "نام تازه", address: "تهران" })).status, 200, "the same name and the rest are fine");
      assert.equal((await dropEmail()).status, 403, status);
    }
    await prisma.technicianApplication.update({ where: { userId: id }, data: { status: "rejected" } });
    assert.equal((await rename()).status, 200);
  });

  it("no work page opens for an applicant, in any status before approval", async () => {
    const a = await signUpTechnician(app, "join-nowork@example.test"), id = (await a.get("/api/me")).body.id;
    for (const status of ["draft", ...PENDING, "rejected", "withdrawn"] as const) {
      await prisma.technicianApplication.update({ where: { userId: id }, data: { status } });
      for (const path of ["/api/technician/dashboard", "/api/queue", "/api/technician/wallet"]) assert.equal((await a.get(path)).status, 403, `${status} ${path}`);
    }
  });

  it("approval makes the technician and ends the sign-ins from before; a later SMS-only one opens no work page", async () => {
    const t = await submittedTechnician(app, "join-ok@example.test"), early = await smsOnly(t.userId);
    await decide(t.applicationId, "open", "approve");
    assert.equal((await user(t.userId)).role, "technician");
    for (const before of [early, t.agent]) assert.equal((await before.get("/api/me")).status, 401);
    const sms = await smsOnly(t.userId);
    assert.equal((await sms.get("/api/me")).body.more, true);
    assert.equal((await sms.get("/api/technician/dashboard")).status, 403);
    assert.equal((await (await signInFull(app, "join-ok@example.test")).agent.get("/api/technician/dashboard")).status, 200);
  });

  it("approval is refused when a piece of the account is missing, or when the person became office staff", async () => {
    const t = await submittedTechnician(app, "join-miss@example.test");
    await decide(t.applicationId, "open");
    const approve = async () => { const r = await post(admin, `/api/admin/applications/${t.applicationId}/approve`); return [r.status, r.body.message]; };
    await prisma.user.update({ where: { id: t.userId }, data: { phoneNumberVerified: false } });
    assert.deepEqual(await approve(), [409, "ACCOUNT_INCOMPLETE"]);
    await prisma.user.update({ where: { id: t.userId }, data: { phoneNumberVerified: true, role: "admin" } });
    assert.deepEqual(await approve(), [409, "STAFF_ACCOUNT"]);
    assert.deepEqual([(await user(t.userId)).role, (await prisma.technicianApplication.findUniqueOrThrow({ where: { userId: t.userId } })).status], ["admin", "under_review"]);
  });

  it("refused and cleaned up after 90 days: only the application goes; requests and sign-ins stay", async () => {
    const t = await submittedTechnician(app, "join-no@example.test"), phone = (await user(t.userId)).phoneNumber!;
    const r = await createRequest(app, {}, { agent: t.agent, userId: t.userId, phone });
    const file = (await prisma.technicianDocument.findFirstOrThrow({ where: { userId: t.userId } })).storedName;
    await decide(t.applicationId, "open", "reject");
    assert.equal((await user(t.userId)).role, "customer");
    await prisma.$executeRaw`UPDATE technician_application SET "updatedAt" = now() - interval '91 days' WHERE "userId" = ${t.userId}`;
    await eraseStaleApplicants();
    assert.deepEqual([await prisma.technicianApplication.count({ where: { userId: t.userId } }), await prisma.technicianDocument.count({ where: { userId: t.userId } }), await prisma.technicianProfile.count({ where: { userId: t.userId } })], [0, 0, 0]);
    await assert.rejects(access(join(config.storageDir, file)));
    assert.deepEqual((await t.agent.get("/api/customer/requests")).body.map((x: { code: string }) => x.code), [r.code]);
    assert.equal((await user(t.userId)).email, "join-no@example.test");
  });

  it("deleting the account deletes the application and its files", async () => {
    const t = await submittedTechnician(app, "join-del@example.test");
    const file = (await prisma.technicianDocument.findFirstOrThrow({ where: { userId: t.userId } })).storedName;
    assert.equal((await t.agent.delete("/api/customer/me").set("Origin", ORIGIN)).status, 204);
    assert.deepEqual([await prisma.user.count({ where: { id: t.userId } }), await prisma.technicianApplication.count({ where: { userId: t.userId } }), await prisma.technicianDocument.count({ where: { userId: t.userId } }),
      await prisma.declarationAcceptance.count({ where: { userId: t.userId } })], [0, 0, 0, 0]);
    await assert.rejects(access(join(config.storageDir, file)));
  });

  it("an account from the former sign-up: the emailed link lets the password in, and so does a password reset from the same mailbox", async () => {
    const http = () => request(app.getHttpServer());
    for (const mail of ["old-link@example.test", "old-reset@example.test"]) {
      await oldApplicant(app, mail);
      await prisma.user.update({ where: { email: mail }, data: { emailVerified: false } });
      assert.notEqual((await signIn(app, mail)).status, 200, "not before the email is confirmed");
    }
    await withHumanCheck(http().post("/api/auth/send-verification-email")).set("Origin", ORIGIN).send({ email: "old-link@example.test" });
    const link = new URL((await lastOutbox("old-link@example.test", "email")).body.match(/https?:\/\/\S+/)![0]), agent = request.agent(app.getHttpServer());
    assert.equal(link.origin, config.portalUrl);
    await agent.get(link.pathname + link.search);
    assert.equal((await agent.get("/api/me")).status, 401, "the link alone signs nobody in");
    assert.equal((await signIn(app, "old-link@example.test")).status, 200);

    const lost = request.agent(app.getHttpServer());
    await lost.post("/api/auth/reset/start").set("Origin", ORIGIN).send({ name: "old-reset@example.test" });
    await withHumanCheck(lost.post("/api/auth/reset/send")).set("Origin", ORIGIN).send({ way: "email" });
    await lost.post("/api/auth/reset/prove").set("Origin", ORIGIN).send({ way: "email", value: (await lastOutbox("old-reset@example.test", "email", /کد/)).body.match(/\d{6}/)![0] });
    assert.equal((await lost.post("/api/auth/reset/finish").set("Origin", ORIGIN).send({ password: "a-new-long-password-9" })).status, 200);
    assert.equal((await signIn(app, "old-reset@example.test", "a-new-long-password-9")).status, 200);
  });

  it("a document that arrives while the account is being deleted is not kept", async () => {
    const t = await submittedTechnician(app, "join-late@example.test");
    await prisma.technicianApplication.update({ where: { userId: t.userId }, data: { status: "draft" } });
    const before = (await readdir(config.storageDir)).length, real = prisma.technicianDocument.count;
    // the count comes after the check of the status and before the file is written
    (prisma.technicianDocument as any).count = async (a: any) => { (prisma.technicianDocument as any).count = real; await prisma.$transaction((tx) => eraseApplication(tx, t.userId)); return 0; };
    try {
      const res = await t.agent.post("/api/applications/me/documents").set("Origin", ORIGIN).field("type", "national_id").attach("file", fixture("national-id-sample.jpg"), "id.jpg");
      assert.equal(res.status, 404, JSON.stringify(res.body));
    } finally { (prisma.technicianDocument as any).count = real; }
    assert.equal(await prisma.technicianDocument.count({ where: { userId: t.userId } }), 0);
    assert.ok((await readdir(config.storageDir)).length <= before);
  });

  it("the migration: applicants with a confirmed email become customers, nobody else changes", async () => {
    const sql = readFileSync(new URL("../../prisma/migrations/20270101090000_applicants_are_customers/migration.sql", import.meta.url), "utf8");
    const all = ["contact_unverified", "draft", ...PENDING, "rejected", "withdrawn", "approved", "suspended", "revoked"] as const;
    const make = async (status: string, emailVerified: boolean, key = `${status}-${emailVerified}`) => (await prisma.user.create({ data: { id: `mig-${key}`, name: "x", email: `mig-${key}@example.test`, emailVerified, role: "technician" } })).id;
    const add = async (s: (typeof all)[number], v: boolean, key?: string) => { const userId = await make(s, v, key); await prisma.technicianApplication.create({ data: { userId, status: s } }); return userId; };
    for (const s of all) for (const v of [true, false]) await add(s, v);
    const once = await add("draft", true, "once"); // approved long ago
    for (const userId of ["mig-withdrawn-true", "mig-approved-true"]) await prisma.changeRequest.create({ data: { userId, subject: "name", note: "x", newName: "نام" } });
    await prisma.auditLog.create({ data: { action: "application.approved", target: once } });
    await prisma.$executeRawUnsafe(sql);
    const customers = (await prisma.user.findMany({ where: { id: { startsWith: "mig-" }, role: "customer" }, select: { id: true } })).map((u) => u.id).sort();
    assert.deepEqual(customers, ["contact_unverified", "draft", ...PENDING, "rejected", "withdrawn"].map((s) => `mig-${s}-true`).sort());
    // the 12-month clean-up of customers finds them by this row
    assert.deepEqual((await prisma.customerProfile.findMany({ where: { userId: { startsWith: "mig-" } }, select: { userId: true } })).map((p) => p.userId).sort(), customers);
    // a customer changes the name in the account: an old request must not overwrite it later
    assert.deepEqual((await prisma.changeRequest.findMany({ where: { userId: { startsWith: "mig-" } }, orderBy: { userId: "asc" }, select: { status: true } })).map((r) => r.status), ["open", "withdrawn"]);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { email: "join-admin@example.test" } })).role, "admin");
  });
});
