import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { type Account, isFull, next, type Proof, setupOnly } from "../src/auth/proofs.js";

const base: Account = { worker: false, owner: false, app: false, phone: true, email: false, smsOn: false, resetWay: null };
const customer = (o: Partial<Account> = {}): Account => ({ ...base, ...o });
const worker = (o: Partial<Account> = {}): Account => ({ ...base, worker: true, email: true, ...o });
const owner = worker({ owner: true, app: true });
/** "done", or the ways that are asked for. */
const ask = (a: Account, ...given: Proof[]) => { const n = next(a, given); return n.done ? "done" : n.ways.join(); };

describe("which proofs are enough (One_Account_Login_Design.md §4 and §5)", () => {
  it("a worker: the password and a second step, whichever comes first", () => {
    assert.equal(ask(worker(), "sms"), "password");
    assert.equal(ask(worker({ app: true }), "sms"), "password");
    assert.equal(ask(worker({ app: true }), "password"), "app,backup,sms");
    assert.equal(ask(worker(), "password"), "sms");
    assert.equal(ask(worker({ app: true, phone: false }), "password"), "app,backup");
    for (const second of ["sms", "app", "backup"] as const) assert.equal(ask(worker({ app: true }), "password", second), "done");
    assert.equal(ask(worker({ app: true }), "sms", "app"), "password");
    assert.equal(ask(worker(), "link", "sms"), "password"); // the sign-up mail's link is no password
  });
  it("an owner: the password and the app, never SMS", () => {
    assert.equal(ask(owner, "sms"), "password");
    assert.equal(ask(owner, "password"), "app,backup");
    assert.equal(ask(owner, "password", "sms"), "app,backup");
    assert.equal(ask(owner, "password", "app"), "done");
    assert.equal(ask(owner, "password", "backup"), "done");
  });
  it("a customer without a second step: any one proof", () => {
    for (const p of ["sms", "password", "link"] as const) assert.equal(ask(customer(), p), "done");
    assert.equal(ask(customer({ resetWay: "sms" }), "sms"), "done"); // an SMS code is their normal sign-in
  });
  it("a customer with a second step: two different proofs", () => {
    assert.equal(ask(customer({ smsOn: true }), "sms"), "password");
    assert.equal(ask(customer({ app: true }), "sms"), "password,app,backup");
    assert.equal(ask(customer({ app: true }), "password"), "app,backup");
    assert.equal(ask(customer({ smsOn: true }), "password"), "sms");
    assert.equal(ask(customer({ app: true, smsOn: true }), "password"), "app,backup,sms");
    assert.equal(ask(customer({ smsOn: true }), "password", "sms"), "done");
    assert.equal(ask(customer({ app: true }), "sms", "app"), "done");
    assert.equal(ask(customer({ app: true }), "app", "backup"), "password"); // one app is one proof
  });
  it("after a reset the same way doesn't count, and an email code does", () => {
    const bySms = worker({ app: true, resetWay: "sms" });
    assert.equal(ask(bySms, "password", "sms"), "app,backup,email");
    assert.equal(ask(bySms, "sms"), "password");
    assert.equal(ask(bySms, "password", "email"), "done");
    assert.equal(ask(bySms, "password", "app"), "done");
    assert.equal(ask(worker(), "password", "recovered"), "done"); // the rule is over, that one sign-in stays full
    assert.equal(ask(owner, "password", "recovered"), "app,backup");
    assert.equal(ask(worker(), "sms", "recovered"), "password");
    assert.equal(ask(worker({ app: true, resetWay: "app" }), "password", "app"), "sms,email");
    assert.equal(ask(worker({ app: true, resetWay: "email" }), "password", "email"), "app,backup,sms");
    assert.equal(ask(worker({ app: true }), "password", "email"), "app,backup,sms"); // without a reset, never
    assert.equal(ask(customer({ app: true, email: true, resetWay: "sms" }), "sms", "password"), "app,backup,email");
    assert.equal(ask({ ...owner, resetWay: "email" }, "password", "app"), "done"); // the reset already took both
  });
  it("a worker with no second way yet: the password opens only the setup", () => {
    const fresh = worker({ phone: false });
    assert.equal(isFull(fresh, "password"), false);
    assert.equal(setupOnly(fresh, "password"), true);
    assert.equal(setupOnly(fresh, ""), false);
    assert.equal(setupOnly(worker(), "password"), false);
    assert.equal(isFull(worker({ phone: false, app: true }), "password,app"), true);
  });
  it("an owner whose app was switched off on the server sets up a new one, after the SMS code if there is a number", () => {
    const o = worker({ owner: true });
    assert.equal(ask(o, "password"), "sms");
    assert.deepEqual([isFull(o, "password,sms"), setupOnly(o, "password,sms"), setupOnly(o, "password"), setupOnly(o, "sms")], [false, true, false, false]);
    assert.equal(setupOnly(worker({ owner: true, phone: false }), "password"), true);
    assert.equal(setupOnly(owner, "password,sms"), false);
  });
  it("a way switched off since the sign-in no longer counts", () => {
    assert.equal(isFull(worker(), "password,app"), false);
    assert.equal(isFull(worker({ app: true, phone: false }), "password,sms"), false);
  });
  it("an SMS code is only offered to a number that exists", () => {
    assert.equal(ask(customer({ phone: false })), "password");
    assert.equal(ask(customer()), "password,sms");
  });
  it("nothing proven is never enough", () => {
    for (const a of [customer(), worker(), owner, worker({ phone: false })]) assert.equal(isFull(a, ""), false);
  });
});
