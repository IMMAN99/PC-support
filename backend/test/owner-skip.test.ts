import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { setOwner } from "../src/cli/owner.js";
import { adminWithTotp, type Agent, customerAgent, makeApp, ORIGIN, prisma, REMOTE_REQUEST, resetAll, resetRequests, totp, withHumanCheck } from "./helpers.js";
import type { Person } from "../src/policy/engine.js";
import { loadEnv } from "../src/policy/load.js";
import { settle } from "../src/policy/skip.js";
import { giveLot, staff, VALID_SHEBA } from "./money-helpers.js";
import { jobsOf } from "./old-roles.js";
import { actionsOf } from "../src/policy/jobs.js";

type Owner = { agent: Agent; secret: string; id: string };

describe("an owner skips a safety rule with a reason and an app code", () => {
  let app: INestApplication, o1: Owner, o2: Owner, o3: Owner, md: { agent: Agent; id: string }, customerId: string;
  before(async () => {
    app = await makeApp();
    await resetRequests(); await resetAll();
    const owner = async (n: number): Promise<Owner> => {
      const email = `sk-o${n}@example.test`, a = await adminWithTotp(app, email);
      return { ...a, id: await setOwner(email, true) };
    };
    o1 = await owner(1); o2 = await owner(2); o3 = await owner(3);
    md = await staff(app, "sk-md@example.test", ["md"]);
    customerId = (await customerAgent(app)).userId;
  });
  beforeEach(async () => {
    await prisma.cashout.deleteMany();
    await prisma.staffMessage.deleteMany();
    await prisma.user.updateMany({ data: { ownerSkipCode: null } });
  });
  after(async () => { await app.close(); });

  const said = (r: { status: number; body: { message?: string } }) => [r.status, r.body.message];
  const post = (a: Agent, path: string, body: object = {}, skip?: { code: string; reason?: string }) => {
    const req = a.post(path).set("Origin", ORIGIN);
    if (skip) req.set("x-owner-skip-code", skip.code).set("x-owner-skip-reason", encodeURIComponent(skip.reason ?? "حسابدار در مرخصی است"));
    return req.send(body);
  };
  /** A cash-out this person prepared, so the next step is refused to them. */
  const prepared = (by: string) => prisma.cashout.create({ data: { userId: customerId, credits: 10, amountToman: 70_000, sheba: VALID_SHEBA, holderName: "x", status: "prepared", preparedBy: by } });
  const status = async (id: string) => (await prisma.cashout.findUniqueOrThrow({ where: { id } })).status;
  const skips = (actorId: string) => prisma.auditLog.findMany({ where: { action: "owner.rule_skipped", actorId }, orderBy: { createdAt: "asc" } });

  it("an owner is asked, an admin is refused whatever they send", async () => {
    const c = await prepared(o1.id), url = `/api/admin/cashouts/${c.id}/approve`;
    assert.deepEqual(said(await post(o1.agent, url)), [403, "OWNER_SKIP:money-prepare-approve"]);
    await prisma.cashout.update({ where: { id: c.id }, data: { preparedBy: md.id } });
    for (const skip of [undefined, { code: totp(o1.secret) }]) assert.deepEqual(said(await post(md.agent, url, {}, skip)), [403, "POLICY_DENIED:money-prepare-approve"]);
    assert.equal(await status(c.id), "prepared");
  });

  it("with a reason and a fresh code it works for that one action, is recorded, and the other owners are told", async () => {
    const c = await prepared(o1.id), before = (await skips(o1.id)).length;
    assert.equal((await post(o1.agent, `/api/admin/cashouts/${c.id}/approve`, {}, { code: totp(o1.secret) })).status, 200);
    assert.equal(await status(c.id), "approved");
    const rows = (await skips(o1.id)).slice(before);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].target, rows[0].details], [c.id, { rules: ["money-prepare-approve"], action: "cashouts.approve", reason: "حسابدار در مرخصی است" }]);
    const told = await prisma.staffMessage.findMany({ where: { kind: "owner_skipped" } });
    assert.deepEqual(told.map((m) => m.userId).sort(), [o2.id, o3.id].sort());
    assert.deepEqual(said(await post(o1.agent, `/api/admin/cashouts/${c.id}/paid`, { bankRef: "REF-1234" })), [403, "OWNER_SKIP:money-prepare-approve"], "the next step asks again");
  });

  it("the same code twice is refused, also when both arrive together", async () => {
    const code = totp(o1.secret), c = await prepared(o1.id);
    const lone = await prisma.user.findUniqueOrThrow({ where: { id: customerId } });
    const other = await prisma.cashout.create({ data: { userId: (await customerAgent(app)).userId, credits: 10, amountToman: 70_000, sheba: VALID_SHEBA, holderName: lone.name, status: "prepared", preparedBy: o1.id } });
    const both = await Promise.all([c, other].map((x) => post(o1.agent, `/api/admin/cashouts/${x.id}/approve`, {}, { code })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 403]);
    assert.equal(both.find((r) => r.status === 403)!.body.message, "OWNER_SKIP_CODE_WRONG");
    const left = both[0].status === 403 ? c : other;
    assert.deepEqual(said(await post(o1.agent, `/api/admin/cashouts/${left.id}/approve`, {}, { code })), [403, "OWNER_SKIP_CODE_WRONG"]);
    assert.equal(await status(left.id), "prepared");
  });

  it("a used code stays used while it lives, also after a newer one", async () => {
    const [now, next] = [totp(o1.secret), totp(o1.secret, 1)], c = await prepared(o1.id), url = `/api/admin/cashouts/${c.id}/approve`;
    const again = () => prisma.cashout.update({ where: { id: c.id }, data: { status: "prepared", approvedBy: null } });
    assert.equal((await post(o1.agent, url, {}, { code: now })).status, 200); await again();
    assert.equal((await post(o1.agent, url, {}, { code: next })).status, 200); await again();
    for (const code of [now, next]) assert.deepEqual(said(await post(o1.agent, url, {}, { code })), [403, "OWNER_SKIP_CODE_WRONG"]);
  });

  it("a skip never gives an action the owner's roles don't allow", async () => {
    const person: Person = { id: "x", accountType: "staff", admin: false, jobs: jobsOf(["support"]), actions: actionsOf(jobsOf(["support"])), owner: true, totp: true, phone: true, banned: false, senior: false, technicianStatus: null, cityId: null };
    const n = (await skips("x")).length;
    await assert.rejects(settle(prisma, { person, env: await loadEnv(), action: "cashouts.approve", skip: { reason: "تست" }, records: [{ customerId: "x" }] }), /POLICY_DENIED/);
    assert.equal((await skips("x")).length, n);
  });

  it("an owner may reject their own approved cash-out with a skip", async () => {
    const c = await prisma.cashout.create({ data: { userId: o1.id, credits: 10, amountToman: 70_000, sheba: VALID_SHEBA, holderName: "x", status: "approved", preparedBy: md.id, approvedBy: md.id } });
    const url = `/api/admin/cashouts/${c.id}/reject`, b = { reason: "تست رد" };
    assert.deepEqual(said(await post(o1.agent, url, b)), [403, "OWNER_SKIP:not-own-credits"]);
    assert.equal((await post(o1.agent, url, b, { code: totp(o1.secret) })).status, 200);
    assert.equal(await status(c.id), "rejected");
  });

  it("a wrong code or a short reason changes nothing; wrong codes count for the second-step lock", async () => {
    const c = await prepared(o1.id), url = `/api/admin/cashouts/${c.id}/approve`, before = (await skips(o1.id)).length;
    const failed = () => prisma.auditLog.count({ where: { action: "auth.second_step_failed" } });
    const n = await failed();
    const wrong = totp(o1.secret) === "000000" ? "000001" : "000000";
    assert.deepEqual(said(await post(o1.agent, url, {}, { code: wrong })), [403, "OWNER_SKIP_CODE_WRONG"]);
    assert.deepEqual(said(await post(o1.agent, url, {}, { code: "abc" })), [403, "OWNER_SKIP_CODE_WRONG"]);
    assert.equal(await failed(), n + 1);
    assert.deepEqual(said(await post(o1.agent, url, {}, { code: totp(o1.secret), reason: " x " })), [400, "REASON_REQUIRED"]);
    assert.equal((await o1.agent.post(url).set("Origin", ORIGIN).set("x-owner-skip-code", totp(o1.secret)).set("x-owner-skip-reason", "%E0%A4%A").send({})).status, 400, "a broken header is no crash");
    assert.equal(await status(c.id), "prepared");
    assert.equal((await skips(o1.id)).length, before);
  });

  it("headers on an action no rule refuses: it works and nothing is recorded as a skip", async () => {
    const c = await prepared(md.id), before = (await skips(o1.id)).length;
    assert.equal((await post(o1.agent, `/api/admin/cashouts/${c.id}/approve`, {}, { code: totp(o1.secret) })).status, 200);
    assert.equal((await skips(o1.id)).length, before);
  });

  it("some rules are never skipped", async () => {
    const r = await o1.agent.put(`/api/admin/staff/${o2.id}/jobs`).set("Origin", ORIGIN).set("x-owner-skip-code", totp(o1.secret)).set("x-owner-skip-reason", "test").send({ admin: true, jobs: jobsOf(["support"]), was: { admin: true, jobs: [] }, reason: "تست" });
    assert.deepEqual(said(r), [403, "POLICY_DENIED:owner-by-command-only"]);
    await prisma.user.update({ where: { id: o3.id }, data: { phoneNumberVerified: false } });
    const c = await prepared(o3.id);
    assert.deepEqual(said(await post(o3.agent, `/api/admin/cashouts/${c.id}/approve`, {}, { code: totp(o3.secret) })), [403, "POLICY_DENIED:number-not-confirmed"]);
    await prisma.user.update({ where: { id: o3.id }, data: { phoneNumberVerified: true } });
  });

  it("a credit correction and a dispute: the skip is written with the change, and not at all when the change fails", async () => {
    const adj = () => prisma.creditAdjustment.create({ data: { userId: customerId, kind: "goodwill", credits: 5, reason: "تست", tomanPerCredit: 0, preparedBy: o2.id } });
    const a = await adj(), before = (await skips(o2.id)).length;
    assert.deepEqual(said(await post(o2.agent, `/api/admin/adjustments/${a.id}/approve`)), [403, "OWNER_SKIP:money-prepare-approve"]);
    assert.equal((await post(o2.agent, `/api/admin/adjustments/${a.id}/approve`, {}, { code: totp(o2.secret) })).status, 200);
    assert.equal((await skips(o2.id)).length, before + 1);

    await giveLot(o2.id, "purchase", 50, 7000);
    const made = await withHumanCheck(o2.agent.post("/api/requests")).set("Origin", ORIGIN).send(REMOTE_REQUEST);
    const req = await prisma.serviceRequest.findUniqueOrThrow({ where: { code: made.body.code } });
    const q = await prisma.quote.create({ data: { requestId: req.id, kind: "job", technicianId: md.id, customerId: o2.id, listCredits: 30, credits: 30, status: "done", payMethod: "credits", doneAt: new Date() } });
    const d = await prisma.dispute.create({ data: { quoteId: q.id, customerId: o2.id, reason: "کار درست نشد", status: "rejected" } });
    const late = await post(o2.agent, `/api/admin/disputes/${d.id}/approve`, { note: "بررسی شد" }, { code: totp(o2.secret, 1) });
    assert.deepEqual(said(late), [409, "STATUS_CHANGED"]);
    assert.equal((await skips(o2.id)).length, before + 1, "the failed change left no skip");
  });

  it("an owner may take and cancel their own request with a skip", async () => {
    await prisma.serviceRequest.updateMany({ data: { status: "cancelled", closedAt: new Date() } });
    const make = async () => (await prisma.serviceRequest.findUniqueOrThrow({ where: { code: (await withHumanCheck(o1.agent.post("/api/requests")).set("Origin", ORIGIN).send(REMOTE_REQUEST)).body.code } })).id;
    const id = await make();
    assert.deepEqual(said(await post(o1.agent, `/api/queue/${id}/claim`)), [403, "OWNER_SKIP:not-own-request"]);
    assert.equal((await post(o1.agent, `/api/queue/${id}/claim`, {}, { code: totp(o1.secret) })).status, 200);
    const second = await make();
    assert.equal((await post(o1.agent, `/api/requests/${second}/move`, { to: "cancelled", note: "بستن" }, { code: totp(o1.secret, 1) })).status, 200);
  });
});
