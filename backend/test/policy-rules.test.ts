import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decide, type Ctx, type StaffRole } from "../src/policy/engine.js";
import { ACTIONS, RULES, type Action } from "../src/policy/rules.js";

const ctx = (roles: StaffRole[], action: Action, extra: Partial<Ctx> = {}, strict = false): Ctx => ({
  person: { id: "me", accountType: "staff", roles, owner: false, totp: true, phone: true, banned: false, senior: false, technicianStatus: null, cityId: null },
  action,
  env: { stage: 0, strict, refundLimitCredits: 45, goodwillLimitCredits: 45, cashoutLimitToman: 2_000_000, payoutLimitToman: 20_000_000, mdConfirmed: true },
  ...extra,
});
const person = (roles: StaffRole[]) => ({ id: "me", accountType: "staff" as const, roles, owner: false, totp: true, phone: true, banned: false, senior: false, technicianStatus: null, cityId: null });
const grant = (targetRoles: StaffRole[], role: StaffRole, targetUserId = "other") => ({ record: { targetUserId, role, targetRoles } });

describe("policy rules", () => {
  it("md may do every Action", () => {
    for (const a of ACTIONS) assert.equal(decide(RULES, ctx(["md"], a)).allowed, true, a);
  });

  it("dispatcher may assign but not decide applications", () => {
    assert.equal(decide(RULES, ctx(["dispatcher"], "requests.assign")).allowed, true);
    const d = decide(RULES, ctx(["dispatcher"], "applications.decide"));
    assert.deepEqual([d.allowed, d.rule], [false, null]);
  });

  it("quality_trust may decide applications but not leave", () => {
    assert.equal(decide(RULES, ctx(["quality_trust"], "applications.decide")).allowed, true);
    assert.equal(decide(RULES, ctx(["quality_trust"], "leave.decide")).allowed, false);
  });

  it("head_of_ops gets every requests.* and leave.* action plus senior_set", () => {
    for (const a of ["requests.view_all", "requests.assign", "requests.cancel", "leave.view", "leave.decide", "technicians.senior_set"] as Action[])
      assert.equal(decide(RULES, ctx(["head_of_ops"], a)).allowed, true, a);
    assert.equal(decide(RULES, ctx(["head_of_ops"], "audit.read")).allowed, false);
  });
  it("head_of_ops may look at an application, but not at its documents, and decides nothing", () => {
    assert.deepEqual((["applications.view", "applications.decide", "documents.view", "people.search"] as Action[]).map((a) => decide(RULES, ctx(["head_of_ops"], a)).allowed), [true, false, false, false]);
  });

  it("growth may view statistics and nothing else", () => {
    assert.ok((ACTIONS as readonly string[]).includes("stats.view"));
    for (const a of ACTIONS) assert.equal(decide(RULES, ctx(["growth"], a)).allowed, a === "stats.view", a);
  });

  it("city lead runs in-person visits only", () => {
    const own = ["onsite.view", "onsite.assign", "onsite.schedule"];
    for (const a of own) assert.ok((ACTIONS as readonly string[]).includes(a), a);
    for (const a of ACTIONS) assert.equal(decide(RULES, ctx(["city_lead"], a)).allowed, own.includes(a), a);
  });

  it("dispatcher gets none of the new actions", () => {
    for (const a of ["stats.view", "onsite.view", "onsite.assign", "onsite.schedule"] as Action[])
      assert.equal(decide(RULES, ctx(["dispatcher"], a)).allowed, false, a);
  });

  it("money roles: billing prepares, finance approves, support reads balances", () => {
    const own: Record<string, string[]> = {
      billing: ["payments.view", "balances.view", "adjustments.prepare", "cashouts.view", "cashouts.prepare", "cashouts.mark_paid"],
      finance_manager: ["payments.view", "balances.view", "adjustments.approve", "cashouts.view", "cashouts.approve"],
    };
    for (const [role, actions] of Object.entries(own))
      for (const a of actions) assert.equal(decide(RULES, ctx([role as StaffRole], a as Action, { record: { preparedBy: "someone", credits: 1, amountToman: 1, recentCredits: 0, kind: "goodwill" } })).allowed, true, `${role} ${a}`);
    assert.equal(decide(RULES, ctx(["billing"], "adjustments.approve")).allowed, false);
    assert.equal(decide(RULES, ctx(["finance_manager"], "adjustments.prepare")).allowed, false);
    assert.equal(decide(RULES, ctx(["support"], "balances.view")).allowed, true);
    assert.equal(decide(RULES, ctx(["support"], "cashouts.view")).allowed, false);
  });

  it("subscriptions list: billing, finance and support read it; dispatcher can't", () => {
    for (const r of ["billing", "finance_manager", "support"] as StaffRole[]) assert.equal(decide(RULES, ctx([r], "subscriptions.view" as Action)).allowed, true, r);
    assert.equal(decide(RULES, ctx(["dispatcher"], "subscriptions.view" as Action)).allowed, false);
  });

  it("finance can't decide a dispute on a job they did", () => {
    const me = { ...person(["finance_manager"]), id: "t1" };
    const own = decide(RULES, ctx(["finance_manager"], "disputes.decide", { person: me, record: { technicianId: "t1" } }));
    assert.deepEqual([own.allowed, own.rule], [false, "dispute-not-own-job"]);
    assert.equal(decide(RULES, ctx(["finance_manager"], "disputes.decide", { person: me, record: { technicianId: "t2" } })).allowed, true);
    assert.equal(decide(RULES, ctx(["billing"], "disputes.decide", { record: { technicianId: "t2" } })).allowed, false);
    for (const [role, a] of [["billing", "disputes.view"], ["billing", "jobs.view"], ["billing", "debts.view"], ["support", "disputes.view"], ["finance_manager", "prices.edit"], ["finance_manager", "debts.record"]] as const)
      assert.equal(decide(RULES, ctx([role], a as Action)).allowed, true, `${role} ${a}`);
    assert.equal(decide(RULES, ctx(["billing"], "prices.edit" as Action)).allowed, false);
    assert.equal(decide(RULES, ctx(["billing"], "debts.record" as Action)).allowed, false);
  });

  it("approving what you prepared is refused, md included", () => {
    for (const roles of [["finance_manager"], ["md"]] as StaffRole[][]) {
      const d = decide(RULES, ctx(roles, "adjustments.approve", { person: { ...person(roles), id: "u1" }, record: { preparedBy: "u1", credits: 1, recentCredits: 0, kind: "goodwill" } }));
      assert.deepEqual([d.allowed, d.rule], [false, "money-prepare-approve"]);
      const c = decide(RULES, ctx(roles, "cashouts.approve", { person: { ...person(roles), id: "u1" }, record: { preparedBy: "u1", amountToman: 1 } }));
      assert.deepEqual([c.allowed, c.rule], [false, "money-prepare-approve"]);
    }
  });

  it("recording a cash-out paid by the person who approved it is refused", () => {
    const d = decide(RULES, ctx(["billing"], "cashouts.mark_paid", { person: { ...person(["billing"]), id: "u1" }, record: { approvedBy: "u1" } }));
    assert.deepEqual([d.allowed, d.rule], [false, "money-prepare-approve"]);
  });

  it("technician payouts: billing prepares and pays, finance approves, support sees wallets", () => {
    const can = (roles: StaffRole[], a: string, record: Record<string, unknown> = { preparedBy: "x", approvedBy: "y", amountToman: 1 }) => decide(RULES, ctx(roles, a as Action, { record })).allowed;
    for (const a of ["wallets.view", "payouts.view", "payouts.prepare", "payouts.mark_paid"]) assert.equal(can(["billing"], a), true, `billing ${a}`);
    for (const a of ["wallets.view", "payouts.view", "payouts.approve", "debts.record"]) assert.equal(can(["finance_manager"], a), true, `finance ${a}`);
    assert.equal(can(["billing"], "payouts.approve"), false);
    assert.equal(can(["finance_manager"], "payouts.prepare"), false);
    assert.equal(can(["finance_manager"], "payouts.mark_paid"), false);
    assert.equal(can(["support"], "wallets.view"), true);
    assert.equal(can(["support"], "payouts.view"), false);
    assert.equal(can(["dispatcher"], "wallets.view"), false);
    const own = (a: string, record: Record<string, unknown>) => decide(RULES, ctx(["md"], a as Action, { person: { ...person(["md"]), id: "u1" }, record }));
    assert.equal(own("payouts.approve", { preparedBy: "u1", amountToman: 1 }).rule, "money-prepare-approve");
    assert.equal(own("payouts.mark_paid", { approvedBy: "u1" }).rule, "money-prepare-approve");
    const fin = (amountToman: number) => decide(RULES, ctx(["finance_manager"], "payouts.approve" as Action, { record: { preparedBy: "x", amountToman } }));
    assert.equal(fin(20_000_001).rule, "over-limit-needs-md");
    assert.equal(fin(20_000_000).allowed, true);
    assert.equal(decide(RULES, ctx(["billing"], "payouts.prepare" as Action, { record: { status: "approved" } })).rule, "approved-reject-needs-approver");
    for (const [roles, a] of [[["billing"], "payouts.prepare"], [["finance_manager"], "payouts.approve"], [["billing"], "payouts.mark_paid"], [["md"], "payouts.approve"]] as const)
      assert.equal(decide(RULES, ctx([...roles], a as Action, { record: { technicianId: "me", preparedBy: "x", approvedBy: "y", amountToman: 1 } })).rule, "payout-not-own", `${roles} ${a}`);
  });

  it("over the limits only md approves", () => {
    const fin = (record: Record<string, unknown>, action: Action = "adjustments.approve") => decide(RULES, ctx(["finance_manager"], action, { record: { preparedBy: "x", ...record } }));
    assert.deepEqual([fin({ kind: "goodwill", credits: 46, recentCredits: 0 }).allowed, fin({ kind: "goodwill", credits: 46, recentCredits: 0 }).rule], [false, "over-limit-needs-md"]);
    assert.equal(fin({ kind: "goodwill", credits: 30, recentCredits: 20 }).rule, "over-limit-needs-md");
    assert.equal(fin({ kind: "refund", credits: 45, recentCredits: 0 }).allowed, true);
    assert.equal(fin({ amountToman: 2_000_001 }, "cashouts.approve").rule, "over-limit-needs-md");
    assert.equal(fin({ amountToman: 2_000_000 }, "cashouts.approve").allowed, true);
    assert.equal(decide(RULES, ctx(["md"], "adjustments.approve", { record: { preparedBy: "x", kind: "goodwill", credits: 500, recentCredits: 0 } })).allowed, true);
  });

  it("no one may grant a role to themselves, md included", () => {
    const d = decide(RULES, ctx(["md"], "staff.grant_role", grant([], "support", "me")));
    assert.deepEqual([d.allowed, d.rule], [false, "no-self-grant"]);
  });

  it("strict on: granting head_of_ops to a quality_trust holder is refused by strict-pairing", () => {
    const d = decide(RULES, ctx(["md"], "staff.grant_role", { ...grant(["quality_trust"], "head_of_ops"), reason: "cover" }, true));
    assert.deepEqual([d.allowed, d.rule], [false, "strict-pairing"]);
    const b = decide(RULES, ctx(["md"], "staff.grant_role", { ...grant(["finance_manager"], "billing"), reason: "cover" }, true));
    assert.equal(b.rule, "strict-pairing");
  });

  it("strict off: the same grant without a reason is refused by needs-reason-when-loose; with a reason it is allowed", () => {
    const no = decide(RULES, ctx(["md"], "staff.grant_role", grant(["quality_trust"], "head_of_ops")));
    assert.deepEqual([no.allowed, no.rule], [false, "needs-reason-when-loose"]);
    const blank = decide(RULES, ctx(["md"], "staff.grant_role", { ...grant(["quality_trust"], "head_of_ops"), reason: "  " }));
    assert.equal(blank.rule, "needs-reason-when-loose");
    assert.equal(decide(RULES, ctx(["md"], "staff.grant_role", { ...grant(["quality_trust"], "head_of_ops"), reason: "one person for now" })).allowed, true);
  });

  it("a harmless pairing needs no reason", () => {
    assert.equal(decide(RULES, ctx(["md"], "staff.grant_role", grant(["support"], "dispatcher"))).allowed, true);
  });

  it("a person with no roles is refused every Action", () => {
    for (const a of ACTIONS) assert.equal(decide(RULES, ctx([], a)).allowed, false, a);
  });

  it("only md may grant roles, edit settings, manage admins or give a way back in", () => {
    const others: StaffRole[] = ["head_of_ops", "dispatcher", "support", "quality_trust", "recruiter_training", "finance_manager", "billing", "product_tech", "growth", "city_lead"];
    for (const a of ["staff.grant_role", "settings.edit", "staff.manage_admins", "accounts.recover"] as Action[])
      assert.equal(decide(RULES, ctx(others, a, grant([], "support"))).allowed, false, a);
  });
});
