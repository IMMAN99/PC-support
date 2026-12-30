import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, approvedTechnician, createRequest, customerAgent, lastOutbox, loginPost, makeApp, makeInside, nextMobile, ORIGIN, PASSWORD, prisma, prove, request, resetAll, signIn, signInFull, signUpTechnician, submittedTechnician, usernameFor } from "./helpers.js";
import { giveLot, staff } from "./money-helpers.js";
import { setOwner } from "../src/cli/owner.js";
import { config } from "../src/config.js";

/** One person, one account (claude/Poshtiban_PC_Staff_From_Customer_Plan.md): a customer becomes office staff, and back. */
describe("a customer becomes office staff, and back", () => {
  let app: INestApplication, md: Agent, mdId: string, owner: Agent, ownerId: string, n = 0;
  const add = (a: Agent, body: object) => a.post("/api/admin/admins").set("Origin", ORIGIN).send(body);
  const remove = (a: Agent, id: string) => a.delete(`/api/admin/admins/${id}`).set("Origin", ORIGIN);
  const give = (id: string, jobs: string[], was: string[] = []) => md.put(`/api/admin/staff/${id}/jobs`).set("Origin", ORIGIN).send({ admin: false, jobs, was: { admin: false, jobs: was }, reason: "test reason" });
  const user = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });
  /** A customer whose account has everything a worker's needs. */
  async function complete() {
    const c = await customerAgent(app), email = `sfc-${++n}@example.test`, username = usernameFor(email);
    await prisma.user.update({ where: { id: c.userId }, data: { name: "سارا احمدی", email, emailVerified: true, username, displayUsername: username } });
    assert.equal((await c.agent.post("/api/account/password").set("Origin", ORIGIN).send({ password: PASSWORD })).status, 204);
    return { ...c, email };
  }

  before(async () => {
    app = await makeApp();
    await resetAll();
    ({ agent: md, id: mdId } = await staff(app, "sfc-md@example.test", ["md"]));
    ({ agent: owner, id: ownerId } = await staff(app, "sfc-owner@example.test", ["md"]));
    await setOwner("sfc-owner@example.test", true);
  });
  after(async () => { await app.close(); });

  it("the same account, with its requests and credits; old sign-ins end and no office page opens before a job is given", async () => {
    const c = await complete();
    await giveLot(c.userId, "purchase", 40, 7000);
    const r = await createRequest(app, {}, c), before = (await c.agent.get("/api/customer/credits")).body;
    const res = await add(md, { email: c.email.toUpperCase() });
    assert.deepEqual([res.status, res.body], [201, { id: c.userId, name: "سارا احمدی", existing: true }]);
    assert.equal((await c.agent.get("/api/me")).status, 401, "the old sign-in is over");
    const mails = await prisma.devOutbox.count({ where: { recipient: c.email, body: { contains: "reset-password" } } });
    assert.equal(mails, 0, "they have a password already");
    const [row] = await prisma.auditLog.findMany({ where: { action: "admin.created", target: c.userId } });
    assert.deepEqual([row.actorId, row.details], [mdId, { via: "customer" }]);

    const sms = request.agent(app.getHttpServer());
    await loginPost(sms, "start", { name: c.phone }, false);
    await loginPost(sms, "send", {});
    assert.equal((await prove(sms, "sms", (await lastOutbox(c.phone, "sms")).body)).body.done, false, "an SMS code alone is not enough for a worker");
    const { agent, body } = await signInFull(app, c.email);
    assert.equal(body.done, true);
    assert.equal((await agent.get("/api/me")).body.role, "admin");
    assert.deepEqual((await agent.get("/api/me/permissions")).body, { admin: false, jobs: [], actions: [] });
    assert.equal((await agent.get("/api/admin/requests")).status, 403);
    assert.deepEqual((await agent.get("/api/customer/credits")).body, before);
    assert.ok(JSON.stringify((await agent.get("/api/customer/requests")).body).includes(r.code));

    assert.equal((await give(c.userId, ["requests.work", "requests.view_all"])).status, 204);
    assert.equal((await agent.get("/api/admin/requests")).status, 200);
    const own = await agent.post(`/api/queue/${r.id}/claim`).set("Origin", ORIGIN);
    assert.equal(own.status >= 400 && own.status < 500, true, `own request: ${own.status}`);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).assigneeId, null);
  });

  it("found by the number too; a number nobody has makes no account", async () => {
    const c = await complete();
    assert.equal((await add(md, { phone: c.phone })).body.id, c.userId);
    const free = nextMobile(), users = await prisma.user.count();
    const no = await add(md, { phone: free, name: "کسی دیگر" });
    assert.deepEqual([no.status, no.body.message], [404, "NO_SUCH_NUMBER"]);
    for (const body of [{ phone: "123" }, { phone: { startsWith: "09" } }, {}, { email: `${c.phone}@customer.invalid`, name: "کسی دیگر" }]) assert.equal((await add(md, body)).status, 400, JSON.stringify(body));
    assert.equal(await prisma.user.count(), users);
  });

  it("an incomplete account stays a customer, and the admin reads what is missing", async () => {
    const c = await customerAgent(app);
    const res = await add(md, { phone: c.phone });
    assert.deepEqual([res.status, res.body.message, res.body.missing.toSorted()], [409, "ACCOUNT_INCOMPLETE", ["account:email", "account:name", "account:password", "account:username"]]);
    assert.equal((await user(c.userId)).role, "customer");
    assert.equal((await c.agent.get("/api/customer/me")).status, 200, "still signed in");
  });

  it("not a technician, not somebody whose application waits, not twice, not a blocked account", async () => {
    const refused = async (body: object, code: string) => { const r = await add(md, body); assert.deepEqual([r.status, r.body.message], [409, code]); };
    const t = await approvedTechnician(app, md, "sfc-tech@example.test"), w = await submittedTechnician(app, "sfc-waits@example.test");
    await refused({ email: "sfc-tech@example.test" }, "TECHNICIAN_ACCOUNT");
    await refused({ email: "sfc-waits@example.test" }, "APPLICATION_WAITS");
    assert.deepEqual([(await user(t.userId)).role, (await user(w.userId)).role], ["technician", "customer"]);
    assert.equal((await w.agent.post("/api/applications/me/withdraw").set("Origin", ORIGIN)).status, 200);
    assert.equal((await add(md, { email: "sfc-waits@example.test" })).status, 201, "withdrawn");
    await signUpTechnician(app, "sfc-draft@example.test");
    assert.equal((await add(md, { email: "sfc-draft@example.test" })).status, 201, "a draft nobody has sent holds nothing back");
    await refused({ email: "sfc-draft@example.test" }, "ALREADY_STAFF");
    await refused({ email: "sfc-md@example.test" }, "ALREADY_STAFF");
    const b = await complete();
    await prisma.user.update({ where: { id: b.userId }, data: { banned: true } });
    await refused({ email: b.email }, "ACCOUNT_BLOCKED");
  });

  it("two admins at the same moment: one account, one record", async () => {
    const c = await complete(), both = await Promise.all([add(md, { email: c.email }), add(owner, { phone: c.phone })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
    assert.equal(await prisma.auditLog.count({ where: { action: "admin.created", target: c.userId } }), 1);
  });

  it("removed: a customer again with everything of their own, no job left, held work back in the queue", async () => {
    const c = await complete();
    await giveLot(c.userId, "purchase", 25, 7000);
    await add(md, { email: c.email });
    await give(c.userId, ["requests.work", "requests.view_all"]);
    const { agent } = await signInFull(app, c.email), credits = (await agent.get("/api/customer/credits")).body;
    const r = await createRequest(app);
    assert.equal((await agent.post(`/api/queue/${r.id}/claim`).set("Origin", ORIGIN)).status, 200);
    await prisma.customerProfile.updateMany({ where: { userId: c.userId }, data: { lastActiveAt: new Date(Date.now() - (config.customerRetentionDays + 5) * 86_400_000) } });

    assert.equal((await remove(md, c.userId)).status, 204);
    const u = await user(c.userId);
    assert.deepEqual([u.role, u.banned, u.phoneNumber, u.email], ["customer", false, c.phone, c.email]);
    assert.equal(await prisma.staffJob.count({ where: { userId: c.userId } }), 0);
    assert.equal((await agent.get("/api/me")).status, 401);
    const back = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } });
    assert.deepEqual([back.status, back.assigneeId], ["new", null]);
    const profile = await prisma.customerProfile.findUniqueOrThrow({ where: { userId: c.userId } });
    assert.ok(Date.now() - profile.lastActiveAt.getTime() < 60_000, "counts as active: the nightly clean-up must not delete the account");
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "admin.removed", target: c.userId, actorId: mdId } }));

    const s = await signIn(app, c.email);
    assert.deepEqual([s.status, s.body.done], [200, true], "signs in like any customer");
    assert.equal((await s.agent.get("/api/me")).body.role, "customer");
    assert.deepEqual((await s.agent.get("/api/customer/credits")).body, credits);
    assert.equal((await s.agent.get("/api/admin/requests")).status, 403);
    assert.equal((await remove(md, c.userId)).status, 404, "not staff any more");

    assert.equal((await add(md, { phone: c.phone })).status, 201, "and staff once more");
    assert.equal((await s.agent.get("/api/me")).status, 401);
    assert.deepEqual((await (await signInFull(app, c.email)).agent.get("/api/me/permissions")).body.jobs, [], "the old jobs don't come back");
  });

  it("an unfinished sign-in, a reset link and a code given in person end with the change, both ways", async () => {
    const c = await complete();
    const open = async () => {
      await prisma.signInTry.create({ data: { id: `t-${Math.random()}`, kind: "login", name: c.phone, userId: c.userId, proofs: "sms", expiresAt: new Date(Date.now() + 600_000) } });
      await prisma.accountRecovery.create({ data: { userId: c.userId, codeHash: `h-${Math.random()}`, byId: mdId, reason: "test", expiresAt: new Date(Date.now() + 600_000) } });
      await prisma.verification.create({ data: { id: `v-${Math.random()}`, identifier: `reset-password:${Math.random()}`, value: c.userId, expiresAt: new Date(Date.now() + 600_000) } });
    };
    const left = async () => [await prisma.signInTry.count({ where: { userId: c.userId } }), await prisma.accountRecovery.count({ where: { userId: c.userId } }), await prisma.verification.count({ where: { value: c.userId, identifier: { startsWith: "reset-password:" } } })];
    await open(); assert.deepEqual(await left(), [1, 1, 1]);
    await add(md, { email: c.email }); assert.deepEqual(await left(), [0, 0, 0]);
    await open();
    await remove(md, c.userId); assert.deepEqual(await left(), [0, 0, 0]);
  });

  it("without a confirmed number there is no customer to go back to: blocked as before", async () => {
    const made = await add(md, { email: "sfc-nonumber@example.test", name: "بدون شماره" });
    assert.deepEqual([made.status, made.body.existing], [201, false]);
    assert.equal((await remove(md, made.body.id)).status, 204);
    const u = await user(made.body.id);
    assert.deepEqual([u.role, u.banned], ["admin", true]);
  });

  it("only who may add staff: not a department manager, not a customer, not an owner inside another account", async () => {
    const c = await complete(), hr = await staff(app, "sfc-hr@example.test", ["manager:hr"]);
    assert.equal((await add(hr.agent, { email: c.email })).status, 403);
    assert.equal((await add(c.agent, { email: c.email })).status, 403);
    await makeInside(mdId, ownerId);
    assert.equal((await add(md, { email: c.email })).status, 403);
    assert.equal((await remove(md, hr.id)).status, 403);
    assert.equal((await user(c.userId)).role, "customer");
  });
});
