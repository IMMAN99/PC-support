import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, approvedTechnician, completeDraft, createRequest, customerAgent, lastOutbox, loginPost, makeApp, makeInside, nextMobile, ORIGIN, PASSWORD, prisma, prove, request, resetAll, signIn, signInFull, signUpTechnician, submittedTechnician, usernameFor, withHumanCheck } from "./helpers.js";
import { giveLot, staff, VALID_SHEBA } from "./money-helpers.js";
import { setOwner } from "../src/cli/owner.js";
import { changeNumber } from "../src/auth/number-change.js";
import { config } from "../src/config.js";
import type { Prisma } from "../src/generated/prisma/client.js";
import { eraseInactiveCustomers } from "../src/retention/retention.js";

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

  async function smsReset(c: { email: string; phone: string }, next: string) {
    const a = request.agent(app.getHttpServer()), at = (step: string, body: object) => withHumanCheck(a.post(`/api/auth/reset/${step}`)).set("Origin", ORIGIN).send(body);
    await prisma.devOutbox.deleteMany({ where: { recipient: c.phone } });
    await at("start", { name: c.email }); await at("send", { way: "sms" });
    assert.equal((await at("prove", { way: "sms", value: (await lastOutbox(c.phone, "sms")).body.match(/\d{6}/)![0] })).status, 200);
    assert.equal((await at("finish", { password: next })).status, 200);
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
    assert.deepEqual([own.status, own.body.message], [403, "POLICY_DENIED:not-own-request"]);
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
    for (const role of ["customer", "admin"]) { // admin: removed from the office before accounts went back to being a customer's
      await prisma.user.update({ where: { id: b.userId }, data: { banned: true, role } });
      await refused({ email: b.email }, "ACCOUNT_BLOCKED");
    }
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

  /** Holds a lock until `then` has started and waits for it, so two things that happen together meet in one known order. */
  const holding = async <T>(lock: (tx: Prisma.TransactionClient) => Promise<unknown>, first: () => Promise<T>, second: () => Promise<T>): Promise<[T, T]> => {
    const waits = () => prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`.then(([r]) => r.n);
    const until = async (n: number) => { for (let i = 0; i < 60 && await waits() < n; i++) await new Promise((r) => setTimeout(r, 50)); };
    let a!: Promise<T>, b!: Promise<T>;
    await prisma.$transaction(async (tx) => { await lock(tx); a = Promise.resolve().then(first); await until(1); b = Promise.resolve().then(second); await until(2); }, { timeout: 15_000 });
    return Promise.all([a, b]);
  };
  const staffLock = (tx: Prisma.TransactionClient) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('staff_roles'))`;
  async function hired(jobs: string[] = []) {
    const c = await complete();
    assert.equal((await add(md, { email: c.email })).status, 201);
    if (jobs.length) assert.equal((await give(c.userId, jobs)).status, 204);
    return c;
  }

  it("a job given while the person is being removed is refused, not written on a customer", async () => {
    const c = await hired();
    const [gone, given] = await holding(staffLock, async () => (await remove(md, c.userId)).status, async () => (await give(c.userId, ["manager:finance"])).status);
    assert.deepEqual([gone, given], [204, 404]);
    assert.equal(await prisma.staffJob.count({ where: { userId: c.userId } }), 0);
  });

  it("made «مدیر کل» while an admin removes them: only an owner may do that, so nothing is removed", async () => {
    const c = await hired();
    const [given, gone] = await holding(staffLock, async () => (await owner.put(`/api/admin/staff/${c.userId}/jobs`).set("Origin", ORIGIN).send({ admin: true, jobs: [], was: { admin: false, jobs: [] }, reason: "test reason" })).status,
      async () => (await remove(md, c.userId)).status);
    assert.deepEqual([given, gone], [204, 409]);
    assert.equal((await user(c.userId)).role, "admin");
  });

  it("the customer deletes the account while it becomes a staff account: it stays", async () => {
    const c = await complete(), r = await createRequest(app, {}, c);
    const deleting = holding((tx) => tx.$queryRaw`SELECT id FROM service_request WHERE id = ${r.id} FOR UPDATE`,
      async () => { const d = await c.agent.delete("/api/customer/me").set("Origin", ORIGIN).send({ forfeit: true }); return `${d.status} ${d.body.message}`; },
      async () => String((await add(md, { email: c.email })).status));
    assert.deepEqual(await deleting, ["409 WORK_ACCESS", "201"]);
    assert.equal((await user(c.userId)).role, "admin");
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).status, "new", "and nothing of it was cancelled");
  });

  it("a request taken while the person is being removed goes to nobody", async () => {
    const c = await hired(["requests.work", "requests.view_all"]), { agent } = await signInFull(app, c.email), r = await createRequest(app);
    const [gone, taken] = await holding((tx) => tx.$queryRaw`SELECT id FROM "user" WHERE id = ${c.userId} FOR UPDATE`, async () => (await remove(md, c.userId)).status,
      async () => (await agent.post(`/api/queue/${r.id}/claim`).set("Origin", ORIGIN)).status);
    assert.deepEqual([gone, taken], [204, 403]);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).assigneeId, null);
  });

  it("an application sent while the person becomes staff is refused", async () => {
    const agent = await signUpTechnician(app, "sfc-sends@example.test");
    await completeDraft(agent);
    const id = (await prisma.user.findUniqueOrThrow({ where: { email: "sfc-sends@example.test" } })).id;
    const [made, sent] = await holding((tx) => tx.$queryRaw`SELECT id FROM "user" WHERE id = ${id} FOR UPDATE`, async () => (await add(md, { email: "sfc-sends@example.test" })).status,
      async () => (await agent.post("/api/applications/me/submit").set("Origin", ORIGIN).send({})).status);
    assert.deepEqual([made, sent], [201, 409]);
    assert.equal((await prisma.technicianApplication.findUniqueOrThrow({ where: { userId: id } })).status, "draft");
  });

  it("the clean-up of inactive customers and a new number at the same moment break nothing", async () => {
    const c = await complete(), to = nextMobile();
    await prisma.customerProfile.update({ where: { userId: c.userId }, data: { lastActiveAt: new Date(Date.now() - (config.customerRetentionDays + 5) * 86_400_000) } });
    await eraseInactiveCustomers(new Date(), async () => { assert.equal((await add(md, { email: c.email })).status, 201); });
    assert.equal((await user(c.userId)).role, "admin");
    const d = await complete();
    const [, made] = await holding((tx) => tx.$queryRaw`SELECT id FROM session WHERE "userId" = ${d.userId} FOR UPDATE`, () => changeNumber(d.userId, to, "none"), async () => (await add(md, { email: d.email })).status as unknown as string);
    assert.equal(made, 201);
    assert.deepEqual([(await user(d.userId)).role, (await user(d.userId)).phoneNumber], ["admin", to]);
  });

  for (const change of [3_000_000, -1_500_000]) it(`money from the work (${change}): the former staff member can't delete the account, and the clean-up leaves it`, async () => {
    const c = await hired();
    await prisma.techWalletEntry.create({ data: { technicianId: c.userId, change, reason: "job_earning" } });
    assert.equal((await remove(md, c.userId)).status, 204);
    const { agent } = await signInFull(app, c.email), d = await agent.delete("/api/customer/me").set("Origin", ORIGIN).send({ forfeit: true });
    assert.deepEqual([d.status, d.body.message], [409, "WORK_MONEY_OPEN"]);
    await prisma.customerProfile.update({ where: { userId: c.userId }, data: { lastActiveAt: new Date(Date.now() - (config.customerRetentionDays + 5) * 86_400_000) } });
    await eraseInactiveCustomers();
    assert.equal((await user(c.userId)).name, "سارا احمدی");
    await prisma.techWalletEntry.create({ data: { technicianId: c.userId, change: -change, reason: "adjustment" as never } }).catch(() => prisma.techWalletEntry.create({ data: { technicianId: c.userId, change: -change, reason: "earning_reversal" } }));
    assert.equal((await agent.delete("/api/customer/me").set("Origin", ORIGIN).send({ forfeit: true })).status, 204, "settled");
  });

  it("a former staff member takes out what they earned, with two proofs like a worker; at zero they are an ordinary customer", async () => {
    const c = await hired(), wallet = "/api/technician/wallet";
    await prisma.techWalletEntry.create({ data: { technicianId: c.userId, change: 600_000, reason: "job_earning" } });
    await remove(md, c.userId);
    const half = await signIn(app, c.email);
    assert.equal(half.body.done, false, "a password alone opens nothing while there is money");
    assert.equal((await half.agent.get(wallet)).status, 401);
    const { agent } = await signInFull(app, c.email);
    assert.deepEqual([(await agent.get("/api/me")).body.role, (await agent.get("/api/me")).body.workWallet], ["customer", true]);
    assert.equal((await agent.get(wallet)).body.available, 600_000);
    for (const path of ["/api/queue", "/api/admin/requests", "/api/technician/account"]) assert.equal((await agent.get(path)).status, 403, path);
    await prisma.user.update({ where: { id: c.userId }, data: { payoutSheba: VALID_SHEBA, payoutShebaHolder: "سارا احمدی", payoutShebaChangedAt: new Date(Date.now() - 30 * 86_400_000) } });
    const w = await agent.post(`${wallet}/withdrawals`).set("Origin", ORIGIN).send({ amountToman: 600_000 });
    assert.equal(w.status, 201);
    assert.equal((await agent.get(wallet)).status, 200, "the wallet is at zero, but the money is still on its way");
    await prisma.techPayout.update({ where: { id: w.body.id }, data: { status: "paid" } });
    assert.deepEqual([(await agent.get(wallet)).status, (await agent.get("/api/me")).body.workWallet], [403, false]);
    assert.equal((await signIn(app, c.email)).body.done, true, "one proof is enough again");
    const other = await customerAgent(app);
    assert.deepEqual([(await other.agent.get(wallet)).status, (await other.agent.get("/api/me")).body.workWallet], [403, false]);
  });

  it("the password was reset by SMS before the money came: the SMS code is no second proof for the wallet", async () => {
    const c = await hired(), next = "Another-Pass-2026!y";
    await remove(md, c.userId);
    await smsReset(c, next);
    assert.equal((await signIn(app, c.email, next)).body.done, true, "nothing to protect yet: an ordinary customer");
    await prisma.techWalletEntry.create({ data: { technicianId: c.userId, change: 900_000, reason: "job_earning" } });
    assert.deepEqual((await signIn(app, c.email, next)).body.ways, ["email"]);
  });

  it("while money is open: the email stays, the sign-in ends after a day, the desk can help, and less than the minimum can be taken out whole", async () => {
    const c = await hired();
    await prisma.techWalletEntry.create({ data: { technicianId: c.userId, change: 300_000, reason: "job_earning" } });
    await remove(md, c.userId);
    const { agent } = await signInFull(app, c.email), wallet = "/api/technician/wallet";
    const mail = await agent.delete("/api/account/email").set("Origin", ORIGIN);
    assert.deepEqual([mail.status, mail.body.message], [403, "WORK_EMAIL_STAYS"]);
    const rows: { technicianId: string; former: boolean }[] = (await md.get("/api/admin/wallets")).body;
    assert.equal(rows.find((r) => r.technicianId === c.userId)?.former, true);
    assert.equal((await md.post(`/api/admin/people/${c.userId}/recover`).set("Origin", ORIGIN).send({ reason: "at the desk" })).status, 201);
    await prisma.user.update({ where: { id: c.userId }, data: { payoutSheba: VALID_SHEBA, payoutShebaHolder: "سارا احمدی", payoutShebaChangedAt: new Date(Date.now() - 30 * 86_400_000) } });
    assert.equal((await agent.get(wallet)).body.minWithdrawalToman, 300_000);
    const take = (amountToman: number) => agent.post(`${wallet}/withdrawals`).set("Origin", ORIGIN).send({ amountToman });
    assert.equal((await take(200_000)).status, 400);
    assert.equal((await take(300_000)).status, 201);
    await prisma.session.updateMany({ where: { userId: c.userId }, data: { createdAt: new Date(Date.now() - 25 * 3_600_000) } });
    assert.equal((await agent.get("/api/me")).status, 401);
  });

  it("a customer who reset the password by SMS and becomes a technician: the first work sign-in asks for an email code", async () => {
    const t = await submittedTechnician(app, "sfc-reset-tech@example.test");
    await smsReset({ email: "sfc-reset-tech@example.test", phone: (await user(t.userId)).phoneNumber! }, PASSWORD);
    for (const step of ["open", "approve"]) assert.ok((await md.post(`/api/admin/applications/${t.applicationId}/${step}`).set("Origin", ORIGIN)).status < 300, step);
    assert.deepEqual((await signIn(app, "sfc-reset-tech@example.test")).body.ways, ["email"]);
  });

  it("a password reset by SMS doesn't make the SMS code a second proof of the new staff account", async () => {
    const c = await complete(), next = "Another-Pass-2026!x";
    await smsReset(c, next);
    assert.equal((await add(md, { email: c.email })).status, 201);
    const s = await signIn(app, c.email, next);
    assert.deepEqual([s.body.done, s.body.ways], [false, ["email"]]);
  });

  it("the app code stays a second step after leaving, and the SMS code can take its place", async () => {
    const c = await hired();
    await prisma.user.update({ where: { id: c.userId }, data: { twoFactorEnabled: true } });
    await remove(md, c.userId);
    assert.ok((await signIn(app, c.email)).body.ways.includes("sms"));
  });

  it("odd input is refused, never cut or half taken", async () => {
    for (const body of [{ email: `${"a".repeat(250)}@example.test`, name: "کسی دیگر" }, { email: "a@b..test", name: "کسی دیگر" }, { email: "x@customer.invalid.", name: "کسی دیگر" }, { email: "long-name@example.test", name: "ن".repeat(101) }])
      assert.equal((await add(md, body)).status, 400, JSON.stringify(body).slice(0, 60));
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
