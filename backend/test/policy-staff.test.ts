import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, type Agent, makeApp, ORIGIN, prisma, request, resetAll, signUpTechnician } from "./helpers.js";
import { setOwner } from "../src/cli/owner.js";
import { SETTING_KEYS } from "../src/policy/load.js";
import { ACTIONS } from "../src/policy/rules.js";
import { staff } from "./money-helpers.js";
import { jobsOf, setAccess } from "./old-roles.js";

describe("staff jobs and settings endpoints", () => {
  let app: INestApplication;
  let md: Agent, partner: Agent;
  let mdId: string, partnerId: string;
  const put = (a: Agent, url: string, body: object) => a.put(url).set("Origin", ORIGIN).send(body);
  /** The list as the screen would show it, then the change. */
  const shown = async (userId: string) => ({ admin: !!await prisma.staffRoleGrant.count({ where: { userId, role: "md" } }), jobs: (await prisma.staffJob.findMany({ where: { userId } })).map((j) => j.job).sort() });
  const give = async (a: Agent, userId: string, admin: boolean, jobs: string[], reason = "test reason", was?: object) => put(a, `/api/admin/staff/${userId}/jobs`, { admin, jobs, reason, was: was ?? await shown(userId) });
  const audits = (action: string, target: string) => prisma.auditLog.findMany({ where: { action, target } });

  before(async () => {
    app = await makeApp();
    await resetAll();
    md = (await adminWithTotp(app, "owner@example.test")).agent;
    partner = (await adminWithTotp(app, "partner@example.test")).agent;
    mdId = (await prisma.user.findUniqueOrThrow({ where: { email: "owner@example.test" } })).id;
    partnerId = (await prisma.user.findUniqueOrThrow({ where: { email: "partner@example.test" } })).id;
  });
  beforeEach(async () => {
    await prisma.setting.deleteMany();
    await setAccess(partnerId, ["md"]);
  });
  after(async () => { await app.close(); });

  it("GET /api/admin/staff lists staff with their level and jobs", async () => {
    await setAccess(partnerId, ["dispatcher"]);
    const { status, body } = await md.get("/api/admin/staff");
    assert.equal(status, 200);
    const of = (id: string) => body.find((s: { userId: string }) => s.userId === id);
    assert.deepEqual([of(mdId).isAdmin, of(mdId).jobs, typeof of(mdId).name], [true, [], "string"]);
    assert.deepEqual([of(partnerId).isAdmin, of(partnerId).jobs], [false, ["requests.assign", "requests.view_all"]]);
  });

  it("jobs are given and taken one by one, each with its own audit row", async () => {
    await setAccess(partnerId, []);
    assert.equal((await give(md, partnerId, false, ["leave.decide", "stats.view"], "covers leave")).status, 204);
    assert.deepEqual(await shown(partnerId), { admin: false, jobs: ["leave.decide", "stats.view"] });
    assert.deepEqual((await partner.get("/api/me/permissions")).body, { admin: false, jobs: ["leave.decide", "stats.view"], actions: ["leave.view", "leave.decide", "stats.view"] });
    assert.equal((await partner.get("/api/admin/applications")).status, 403, "another job of the same department");
    assert.equal((await give(md, partnerId, false, ["stats.view"], "hired somebody")).status, 204);
    assert.equal((await partner.get("/api/admin/leave")).status, 403, "closed at the next click");
    const rows = async (action: string) => (await audits(action, partnerId)).map((r) => r.details as { job: string; reason: string });
    assert.deepEqual((await rows("staff.job_granted")).map((d) => d.job).sort(), ["leave.decide", "stats.view"]);
    assert.deepEqual(await rows("staff.job_removed"), [{ job: "leave.decide", reason: "hired somebody" }]);
  });

  it("a department manager has every job of it and none of the others; single jobs of that department are not kept beside it", async () => {
    await setAccess(partnerId, []);
    assert.equal((await give(md, partnerId, false, ["manager:hr", "leave.view", "stats.view"])).status, 204);
    assert.deepEqual((await shown(partnerId)).jobs, ["manager:hr", "stats.view"]);
    const { actions } = (await partner.get("/api/me/permissions")).body;
    assert.deepEqual(actions.toSorted(), ["applications.decide", "applications.view", "change_requests.decide", "change_requests.view", "documents.view", "leave.decide", "leave.view", "stats.view", "technicians.senior_set"]);
    const url = `/api/admin/staff/${mdId}/jobs`;
    assert.equal((await put(partner, url, { admin: true, jobs: ["stats.view"], was: { admin: true, jobs: [] }, reason: "not mine to give" })).status, 403, "a manager gives access to nobody");
  });

  it("somebody else's change in the meantime is not undone: 409, nothing changes", async () => {
    await setAccess(partnerId, ["growth"]);
    const res = await give(md, partnerId, false, ["leave.view"], "old screen", { admin: false, jobs: [] });
    assert.deepEqual([res.status, res.body.message], [409, "CHANGED_MEANWHILE"]);
    assert.deepEqual((await shown(partnerId)).jobs, ["stats.view"]);
    const was = await shown(partnerId);
    const both = await Promise.all([give(md, partnerId, false, ["stats.view", "leave.view"], "first", was), give(md, partnerId, false, ["stats.view", "audit.read"], "second", was)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [204, 409]);
    assert.equal((await shown(partnerId)).jobs.length, 2);
  });

  it("two admins can't take each other's admin level, so the company never ends up without one", async () => {
    const both = await Promise.all([give(md, partnerId, false, ["stats.view"]), give(partner, mdId, false, ["stats.view"])]);
    for (const r of both) assert.deepEqual([r.status, r.body.message], [403, "POLICY_DENIED:admin-by-owner-only"]);
    assert.equal(await prisma.staffRoleGrant.count({ where: { role: "md" } }), 2);
  });

  it("an admin can't remove an admin's account, not even their own", async () => {
    for (const id of [mdId, partnerId]) {
      const res = await md.delete(`/api/admin/admins/${id}`).set("Origin", ORIGIN);
      assert.deepEqual([res.status, res.body.message], [403, "POLICY_DENIED:admin-by-owner-only"]);
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id } })).banned, false);
    }
  });

  it("only an owner gives or takes the admin level; nobody changes an owner here", async () => {
    const owner = await staff(app, "real-owner@example.test", ["md"]), second = await staff(app, "second-owner@example.test", ["md"]);
    const plain = await staff(app, "plain-staff@example.test", ["support"]);
    await setOwner("real-owner@example.test", true);
    await setOwner("second-owner@example.test", true);
    const support = jobsOf(["support"]).sort();
    const no = await give(md, plain.id, true, support, "promote");
    assert.deepEqual([no.status, no.body.message], [403, "POLICY_DENIED:admin-by-owner-only"]);
    assert.deepEqual(await shown(plain.id), { admin: false, jobs: support });
    assert.equal((await give(owner.agent, plain.id, true, support, "promote")).status, 204);
    assert.deepEqual(await shown(plain.id), { admin: true, jobs: support });
    assert.equal((await give(owner.agent, plain.id, false, support, "back")).status, 204);
    for (const a of [md, owner.agent]) {
      const r = await give(a, second.id, true, support, "try");
      assert.deepEqual([r.status, r.body.message], [403, "POLICY_DENIED:owner-by-command-only"]);
      const d = await a.delete(`/api/admin/admins/${second.id}`).set("Origin", ORIGIN);
      assert.deepEqual([d.status, d.body.message], [403, "POLICY_DENIED:owner-by-command-only"]);
    }
    assert.deepEqual(await shown(second.id), { admin: true, jobs: [] });
    assert.equal((await md.delete(`/api/admin/admins/${plain.id}`).set("Origin", ORIGIN)).status, 204, "staff without the admin role");
    assert.equal((await owner.agent.delete(`/api/admin/admins/${partnerId}`).set("Origin", ORIGIN)).status, 204, "an owner removes an admin");
    await prisma.user.update({ where: { id: partnerId }, data: { role: "admin" } }); // back to staff for the tests below
  });

  it("an empty or under-3-letter reason → 400 REASON_REQUIRED", async () => {
    for (const reason of ["  ", " ab "]) {
      const res = await give(md, partnerId, true, ["stats.view"], reason);
      assert.deepEqual([res.status, res.body.message], [400, "REASON_REQUIRED"]);
    }
  });

  it("an unknown job, a management action or a broken body → 400 INVALID_JOB", async () => {
    for (const job of ["wizard", "manager:wizards", "md", "settings.edit", "staff.grant_role", "onsite.schedule"]) {
      const res = await give(md, partnerId, true, [job]);
      assert.deepEqual([res.status, res.body.message], [400, "INVALID_JOB"], job);
    }
    for (const body of [{}, { admin: true, jobs: "x", was: { admin: true, jobs: [] } }, { admin: true, jobs: [] }, { admin: "yes", jobs: [], was: { admin: true, jobs: [] } }])
      assert.equal((await put(md, `/api/admin/staff/${partnerId}/jobs`, { ...body, reason: "test reason" })).status, 400);
  });

  it("access for yourself → 403 POLICY_DENIED:no-self-grant", async () => {
    const res = await give(md, mdId, true, ["stats.view"], "me too");
    assert.deepEqual([res.status, res.body.message], [403, "POLICY_DENIED:no-self-grant"]);
  });

  it("two jobs that check each other: with a reason while strict is off, recorded once", async () => {
    await setAccess(partnerId, []);
    const before = (await audits("control_exception", partnerId)).length, pair = ["cashouts.approve", "cashouts.prepare"];
    assert.equal((await give(md, partnerId, false, pair, "one person for now")).status, 204);
    assert.equal((await audits("control_exception", partnerId)).length, before + 1);
    assert.equal((await give(md, partnerId, false, [...pair, "stats.view"], "covers reports")).status, 204);
    assert.equal((await audits("control_exception", partnerId)).length, before + 1, "not for every later edit");
    assert.equal((await give(md, partnerId, false, [...pair, "payouts.approve", "payouts.prepare"], "covers payouts")).status, 204);
    assert.equal((await audits("control_exception", partnerId)).length, before + 2, "a second pair is a second exception");
    assert.equal((await give(md, partnerId, false, ["manager:finance"], "runs finance")).status, 204);
    assert.equal((await audits("control_exception", partnerId)).length, before + 3, "more pairs with the department");
  });

  it("strict on: who already holds a pair can lose other jobs, and one side of a pair, in any order", async () => {
    await setAccess(partnerId, ["billing", "finance_manager", "growth"]);
    assert.equal((await put(md, "/api/admin/settings/separation.strict", { value: true, was: false, reason: "test reason" })).status, 204);
    const { jobs } = await shown(partnerId);
    assert.equal((await give(md, partnerId, false, jobs.filter((j) => j !== "stats.view"), "less work")).status, 204);
    assert.equal((await give(md, partnerId, false, jobs.filter((j) => j !== "stats.view" && j !== "payouts.approve"), "less work")).status, 204);
    const back = await give(md, partnerId, false, jobs, "and back");
    assert.deepEqual([back.status, back.body.message], [403, "POLICY_DENIED:strict-pairing"]);
    await setAccess(partnerId, ["manager:finance"]);
    assert.equal((await give(md, partnerId, false, ["cashouts.prepare", "cashouts.approve"], "no longer manager")).status, 403, "only a manager may hold both");
  });

  it("strict on: refused; the finance manager of the department may hold both, and that is recorded", async () => {
    await setAccess(partnerId, []);
    assert.equal((await put(md, "/api/admin/settings/separation.strict", { value: true, was: false, reason: "test reason" })).status, 204);
    const res = await give(md, partnerId, false, ["payouts.approve", "payouts.mark_paid"], "one person");
    assert.deepEqual([res.status, res.body.message], [403, "POLICY_DENIED:strict-pairing"]);
    assert.deepEqual((await shown(partnerId)).jobs, [], "nothing changed");
    const before = (await audits("control_exception", partnerId)).length;
    assert.equal((await give(md, partnerId, false, ["manager:finance"], "runs finance")).status, 204);
    assert.equal((await audits("control_exception", partnerId)).length, before + 1);
  });

  it("GET /api/me/permissions lists all actions for md and none for a technician", async () => {
    const mine = (await md.get("/api/me/permissions")).body;
    assert.deepEqual([mine.admin, mine.jobs], [true, []]);
    assert.deepEqual([...mine.actions].sort(), [...ACTIONS].sort());
    const tech = await signUpTechnician(app, "perm-tech@example.test");
    assert.deepEqual((await tech.get("/api/me/permissions")).body, { admin: false, jobs: [], actions: [] });
  });

  it("the MD closes the office for a day: the public answer shows it, without past days; nothing but real dates is taken", async () => {
    const day = (offset: number) => {
      const p = Object.fromEntries(new Intl.DateTimeFormat("en-US-u-ca-persian-nu-latn", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(Date.now() + offset * 86_400_000)).map((x) => [x.type, x.value]));
      return `${p.year}-${p.month}-${p.day}`;
    };
    const path = "/api/admin/settings/office.closed_days";
    const shown = async () => (await request(app.getHttpServer()).get("/api/presence")).body.officeClosedDays;
    assert.deepEqual(await shown(), []);
    assert.equal((await put(md, path, { value: [day(-3), day(0), day(5)] })).status, 204);
    assert.deepEqual(await shown(), [day(0), day(5)]);
    for (const value of ["1405-10-05", ["1405-13-01"], ["2026-12-23"], ["1405-10-05", "1405-10-05"], [5], Array.from({ length: 101 }, (_, i) => `14${10 + (i % 80)}-01-01`)])
      assert.equal((await put(md, path, { value })).status, 400, JSON.stringify(value).slice(0, 40));
    assert.equal((await put(md, path, { value: [] })).status, 204);
    assert.deepEqual(await shown(), []);
  });
  it('PUT /api/admin/settings/stage with "x" → 400 INVALID_VALUE; GET lists values', async () => {
    const res = await put(md, "/api/admin/settings/stage", { value: "x" });
    assert.deepEqual([res.status, res.body.message], [400, "INVALID_VALUE"]);
    assert.equal((await put(md, "/api/admin/settings/nope", { value: 1 })).status, 404);
    assert.equal((await put(md, "/api/admin/settings/limits.refund_credits", { value: 50, was: 45, reason: "test reason" })).status, 204);
    for (const [key, value] of [["jobs.welcome_off_percent", 101], ["jobs.company_share_percent", 101], ["jobs.confirm_hours", 8761], ["jobs.dispute_hours", 8761],
      ["plans.reminder_days", 366], ["pay.sheba_wait_days", 366], ["jobs.visit_fee_credits", 2_000_000_001]] as const)
      assert.equal((await put(md, `/api/admin/settings/${key}`, { value, was: SETTING_KEYS[key].default, reason: "test reason" })).body.message, "INVALID_VALUE", key);
    for (const value of [0, 1441]) assert.equal((await put(md, "/api/admin/settings/urgent.deadline_minutes", { value, was: 15, reason: "test reason" })).body.message, "INVALID_VALUE");
    // a value left over from a setting that no longer exists is ignored
    await prisma.setting.upsert({ where: { key: "credits.min_purchase" }, create: { key: "credits.min_purchase", value: 5, updatedBy: "test" }, update: { value: 5 } });
    const all = (await md.get("/api/admin/settings")).body;
    assert.deepEqual(all, { stage: 0, "separation.strict": false, "limits.refund_credits": 50, "limits.goodwill_credits": 45,
      "cashout.sources": ["refund"], "limits.cashout_toman": 2_000_000,
      "jobs.free_check_minutes": 15, "jobs.confirm_hours": 48, "jobs.dispute_hours": 48, "jobs.visit_fee_credits": 50,
      "jobs.welcome_off_percent": 50, "jobs.welcome_max_credits": 60, "jobs.company_share_percent": 15,
      "plans.priority_per_month": 4, "plans.reminder_days": 3, "plans.device_changes_per_month": 1,
      "pay.share_percent": 70, "pay.senior_bonus_percent": 3, "pay.night_bonus_percent": 5, "pay.night_from_hour": 22, "pay.night_to_hour": 7,
      "pay.min_withdrawal_toman": 500000, "pay.debt_limit_toman": 2000000, "pay.sheba_wait_days": 7, "limits.payout_toman": 20000000,
      "credits.toman": 7000, "urgent.fee_credits": 30, "urgent.deadline_minutes": 15, "office.closed_days": [] });
    assert.equal((await put(md, "/api/admin/settings/cashout.sources", { value: ["refund", "plan"], was: ["refund"], reason: "test reason" })).status, 204);
    assert.equal((await put(md, "/api/admin/settings/cashout.sources", { value: ["refund"], was: ["refund", "plan"], reason: "test reason" })).status, 204);
  });
});
