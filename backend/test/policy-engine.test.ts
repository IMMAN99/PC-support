import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decide, type Ctx, type Rule } from "../src/policy/engine.js";

const ctx = (action: string): Ctx => ({
  person: { id: "u1", accountType: "staff", admin: true, jobs: [], actions: new Set(), owner: false, totp: true, phone: true, banned: false, senior: false, technicianStatus: null, cityId: null },
  action,
  env: { stage: 0, strict: false, refundLimitCredits: 45, goodwillLimitCredits: 45, cashoutLimitToman: 2_000_000, payoutLimitToman: 20_000_000, mdConfirmed: true },
});
const allow = (name: string, actions: Rule["actions"], when: Rule["when"] = () => true): Rule =>
  ({ name, effect: "allow", actions, reason: name, when });
const deny = (name: string, actions: Rule["actions"], when: Rule["when"] = () => true): Rule =>
  ({ name, effect: "deny", actions, reason: name, when });

describe("policy engine: decide", () => {
  it("no allow rule → refused with rule null and reason no-rule", () => {
    assert.deepEqual(decide([], ctx("a.x")), { allowed: false, rule: null, reason: "no-rule" });
    assert.deepEqual(decide([allow("off", ["a.x"], () => false)], ctx("a.x")), { allowed: false, rule: null, reason: "no-rule" });
  });

  it("matching allow → allowed with that rule's name", () => {
    const d = decide([allow("ok", ["a.x"])], ctx("a.x"));
    assert.equal(d.allowed, true);
    assert.equal(d.rule, "ok");
  });

  it("deny beats allow: both match → refused, rule = the deny's name", () => {
    const d = decide([allow("ok", ["a.x"]), deny("nope", ["a.x"])], ctx("a.x"));
    assert.equal(d.allowed, false);
    assert.equal(d.rule, "nope");
  });

  it("rules whose actions list excludes the action are skipped", () => {
    assert.equal(decide([allow("ok", ["a.y"])], ctx("a.x")).allowed, false);
    assert.equal(decide([allow("ok", ["a.x"]), deny("nope", ["a.y"])], ctx("a.x")).allowed, true);
  });

  it('actions "*" matches any action', () => {
    assert.equal(decide([allow("all", "*")], ctx("anything.at_all")).rule, "all");
    assert.equal(decide([allow("all", "*"), deny("stop", "*")], ctx("b.z")).rule, "stop");
  });
});
