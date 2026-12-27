import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, type Agent, makeApp, ORIGIN, prisma, request, resetAll, signUpTechnician } from "./helpers.js";
import { setOwner } from "../src/cli/owner.js";
import { ACTIONS } from "../src/policy/rules.js";
import { staff } from "./money-helpers.js";

describe("staff roles and settings endpoints", () => {
  let app: INestApplication;
  let md: Agent, partner: Agent;
  let mdId: string, partnerId: string;
  const put = (a: Agent, url: string, body: object) => a.put(url).set("Origin", ORIGIN).send(body);
  const roles = async (userId: string) => (await prisma.staffRoleGrant.findMany({ where: { userId } })).map((g) => g.role).sort();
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
    await prisma.staffRoleGrant.deleteMany({ where: { userId: partnerId } });
    await prisma.staffRoleGrant.create({ data: { userId: partnerId, role: "md", grantedBy: "test", reason: "partner" } });
  });
  after(async () => { await app.close(); });

  it("GET /api/admin/staff lists staff users with their roles", async () => {
    const res = await md.get("/api/admin/staff");
    assert.equal(res.status, 200);
    const me = res.body.find((s: { userId: string }) => s.userId === mdId);
    assert.deepEqual(me.roles, ["md"]);
    assert.equal(typeof me.name, "string");
  });

  it("md replaces a partner's roles and two audit rows appear", async () => {
    const res = await put(md, `/api/admin/staff/${partnerId}/roles`, { roles: ["md", "dispatcher", "support"], reason: "covers dispatch" });
    assert.equal(res.status, 204, JSON.stringify(res.body));
    assert.deepEqual(await roles(partnerId), ["dispatcher", "md", "support"]);
    assert.equal((await audits("staff.role_granted", partnerId)).length, 2);
    await put(md, `/api/admin/staff/${partnerId}/roles`, { roles: ["md", "support"], reason: "dispatch hired" });
    const removed = await audits("staff.role_removed", partnerId);
    assert.equal(removed.length, 1);
    assert.deepEqual(removed[0].details, { role: "dispatcher", reason: "dispatch hired" });
  });

  it("two admins can't take each other's admin role, so the company never ends up without one", async () => {
    const both = await Promise.all([
      put(md, `/api/admin/staff/${partnerId}/roles`, { roles: ["support"], reason: "swap" }),
      put(partner, `/api/admin/staff/${mdId}/roles`, { roles: ["support"], reason: "swap" }),
    ]);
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

  it("only an owner gives or takes the admin role; nobody changes an owner here", async () => {
    const owner = await staff(app, "real-owner@example.test", ["md"]), second = await staff(app, "second-owner@example.test", ["md"]);
    const plain = await staff(app, "plain-staff@example.test", ["support"]);
    await setOwner("real-owner@example.test", true);
    await setOwner("second-owner@example.test", true);
    const url = `/api/admin/staff/${plain.id}/roles`;
    const no = await put(md, url, { roles: ["md", "support"], reason: "promote" });
    assert.deepEqual([no.status, no.body.message], [403, "POLICY_DENIED:admin-by-owner-only"]);
    assert.deepEqual(await roles(plain.id), ["support"]);
    assert.equal((await put(owner.agent, url, { roles: ["md", "support"], reason: "promote" })).status, 204);
    assert.deepEqual(await roles(plain.id), ["md", "support"]);
    assert.equal((await put(owner.agent, url, { roles: ["support"], reason: "back" })).status, 204);
    for (const a of [md, owner.agent]) {
      const r = await put(a, `/api/admin/staff/${second.id}/roles`, { roles: ["md", "support"], reason: "try" });
      assert.deepEqual([r.status, r.body.message], [403, "POLICY_DENIED:owner-by-command-only"]);
      const d = await a.delete(`/api/admin/admins/${second.id}`).set("Origin", ORIGIN);
      assert.deepEqual([d.status, d.body.message], [403, "POLICY_DENIED:owner-by-command-only"]);
    }
    assert.deepEqual(await roles(second.id), ["md"]);
    assert.equal((await md.delete(`/api/admin/admins/${plain.id}`).set("Origin", ORIGIN)).status, 204, "staff without the admin role");
    assert.equal((await owner.agent.delete(`/api/admin/admins/${partnerId}`).set("Origin", ORIGIN)).status, 204, "an owner removes an admin");
    await prisma.user.update({ where: { id: partnerId }, data: { banned: false, banReason: null } });
  });

  it("an empty or under-3-letter reason → 400 REASON_REQUIRED", async () => {
    const res = await put(md, `/api/admin/staff/${partnerId}/roles`, { roles: ["md", "support"], reason: "  " });
    assert.deepEqual([res.status, res.body.message], [400, "REASON_REQUIRED"]);
    const short = await put(md, `/api/admin/staff/${partnerId}/roles`, { roles: ["md", "support"], reason: " ab " });
    assert.deepEqual([short.status, short.body.message], [400, "REASON_REQUIRED"], "fewer than 3 letters, as the portal message says");
  });

  it("an unknown role → 400 INVALID_ROLE", async () => {
    const res = await put(md, `/api/admin/staff/${partnerId}/roles`, { roles: ["wizard"], reason: "x" });
    assert.deepEqual([res.status, res.body.message], [400, "INVALID_ROLE"]);
  });

  it("granting yourself → 403 POLICY_DENIED:no-self-grant", async () => {
    const res = await put(md, `/api/admin/staff/${mdId}/roles`, { roles: ["md", "support"], reason: "me too" });
    assert.deepEqual([res.status, res.body.message], [403, "POLICY_DENIED:no-self-grant"]);
  });

  it("strict off + forbidden pairing + reason → 204 and one control_exception audit row", async () => {
    const res = await put(md, `/api/admin/staff/${partnerId}/roles`, { roles: ["md", "quality_trust", "head_of_ops"], reason: "one person for now" });
    assert.equal(res.status, 204, JSON.stringify(res.body));
    assert.equal((await audits("control_exception", partnerId)).length, 1);
  });

  it("adding an unrelated role to someone who already holds a forbidden pair logs no new control_exception", async () => {
    await put(md, `/api/admin/staff/${partnerId}/roles`, { roles: ["md", "quality_trust", "head_of_ops"], reason: "one person for now" });
    const before = (await audits("control_exception", partnerId)).length;
    assert.equal((await put(md, `/api/admin/staff/${partnerId}/roles`, { roles: ["md", "quality_trust", "head_of_ops", "support"], reason: "covers support" })).status, 204);
    assert.equal((await audits("control_exception", partnerId)).length, before);
  });

  it("strict on + same → 403 POLICY_DENIED:strict-pairing", async () => {
    assert.equal((await put(md, "/api/admin/settings/separation.strict", { value: true })).status, 204);
    const res = await put(md, `/api/admin/staff/${partnerId}/roles`, { roles: ["md", "quality_trust", "head_of_ops"], reason: "one person" });
    assert.deepEqual([res.status, res.body.message], [403, "POLICY_DENIED:strict-pairing"]);
    assert.deepEqual(await roles(partnerId), ["md"], "nothing changed");
  });

  it("GET /api/me/permissions lists all actions for md and none for a technician", async () => {
    const mine = (await md.get("/api/me/permissions")).body;
    assert.deepEqual(mine.roles, ["md"]);
    assert.deepEqual([...mine.actions].sort(), [...ACTIONS].sort());
    const tech = await signUpTechnician(app, "perm-tech@example.test");
    assert.deepEqual((await tech.get("/api/me/permissions")).body, { roles: [], actions: [] });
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
    assert.equal((await put(md, "/api/admin/settings/limits.refund_credits", { value: 50 })).status, 204);
    for (const [key, value] of [["jobs.welcome_off_percent", 101], ["jobs.company_share_percent", 101], ["jobs.confirm_hours", 8761], ["jobs.dispute_hours", 8761],
      ["plans.reminder_days", 366], ["pay.sheba_wait_days", 366], ["jobs.visit_fee_credits", 2_000_000_001]] as const)
      assert.equal((await put(md, `/api/admin/settings/${key}`, { value })).status, 400, key);
    for (const value of [0, 1441]) assert.equal((await put(md, "/api/admin/settings/urgent.deadline_minutes", { value })).status, 400);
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
    assert.equal((await put(md, "/api/admin/settings/cashout.sources", { value: ["refund", "plan"] })).status, 204);
    assert.equal((await put(md, "/api/admin/settings/cashout.sources", { value: ["refund"] })).status, 204);
  });
});
