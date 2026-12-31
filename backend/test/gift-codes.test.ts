import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { type Agent, customerAgent, makeApp, nextMobile, ORIGIN, prisma, request, resetAll, totp } from "./helpers.js";
import { staff, VALID_SHEBA } from "./money-helpers.js";
import { adminWithTotp } from "./helpers.js";
import { changeNumber } from "../src/auth/number-change.js";
import { setOwner } from "../src/cli/owner.js";
import { giftFor, percentLimit } from "../src/codes/codes.js";
import { addLot, balanceOf, holdForQuote, lockUser, refundQuote, releaseQuote } from "../src/credits/ledger.js";
import { type FakeGateway, fakeGateway, useGateway } from "../src/payments/gateway.js";
import { settlePayment, sweepPending } from "../src/payments/settle.js";
import { addDays, tehranAt, tehranIso } from "../src/reservations/office-days.js";
import { giftToman } from "../src/wallet/earnings.js";

/** claude/Poshtiban_PC_Discount_Codes_Design.md */
describe("gift codes", () => {
  let app: INestApplication, g: FakeGateway, maker: { agent: Agent; id: string }, starter: { agent: Agent; id: string }, billing: { agent: Agent; id: string }, finance: { agent: Agent; id: string }, n = 0;
  const run = randomUUID().slice(0, 6).toUpperCase(); // codes stay in the test database, so each run has its own
  type C = Awaited<ReturnType<typeof customerAgent>>;
  const post = (a: Agent, url: string, body: object = {}) => a.post(url).set("Origin", ORIGIN).send(body);
  const said = (r: { status: number; body: { message?: string } }) => [r.status, r.body.message];
  const today = () => tehranIso(new Date());
  const offer = (o: object = {}) => ({ code: `G${run}N${++n}`, name: "نوروز", percent: 20, maxGift: 100, minCredits: 30, from: today(), to: addDays(today(), 7), maxUses: 100, ...o });
  const make = (o: object = {}, a = maker.agent) => post(a, "/api/admin/codes", offer(o));
  async function running(o: object = {}): Promise<{ id: string; code: string }> {
    const m = await make(o);
    assert.equal(m.status, 201, JSON.stringify(m.body));
    assert.equal((await post(starter.agent, `/api/admin/codes/${m.body.id}/start`)).status, 200);
    return m.body;
  }
  const listed = async (id: string) => (await maker.agent.get("/api/admin/codes")).body.find((c: { id: string }) => c.id === id);
  const buy = (c: C, credits: number, code?: string, giftCredits?: number) => post(c.agent, "/api/customer/payments", { credits, ...(code ? { code } : {}), ...(giftCredits === undefined ? {} : { giftCredits }) });
  const authority = (r: { body: { redirectUrl: string } }) => r.body.redirectUrl.split("/").pop()!;
  async function paid(c: C, credits: number, code?: string): Promise<string> {
    const r = await buy(c, credits, code);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    g.pay(authority(r));
    assert.equal(await settlePayment(r.body.paymentId), "paid");
    return r.body.paymentId;
  }
  const lotsOf = async (userId: string) => (await prisma.creditLot.findMany({ where: { userId }, orderBy: { expiresAt: "asc" } })).map((l) => [l.source, l.credits, l.tomanPerCredit]);

  before(async () => {
    app = await makeApp(); await resetAll();
    maker = await staff(app, "gc-maker@example.test", ["codes.prepare"]); starter = await staff(app, "gc-starter@example.test", ["codes.start"]);
    billing = await staff(app, "gc-billing@example.test", ["billing"]); finance = await staff(app, "gc-finance@example.test", ["finance_manager"]);
  });
  beforeEach(() => { g = fakeGateway("http://api"); useGateway(g); });
  after(async () => { useGateway(null); await prisma.setting.deleteMany(); await app.close(); });

  describe("in the office", () => {
    it("made by one, started by another; nobody does both, a «مدیر کل» neither; an owner with a reason and a code", async () => {
      const md = await staff(app, "gc-md@example.test", ["md"]), m = await make({}, md.agent);
      assert.deepEqual(said(await post(md.agent, `/api/admin/codes/${m.body.id}/start`)), [403, "POLICY_DENIED:money-prepare-approve"]);
      assert.equal((await post(maker.agent, `/api/admin/codes/${m.body.id}/start`)).status, 403);
      assert.equal((await make({}, starter.agent)).status, 403);
      assert.equal((await post(starter.agent, `/api/admin/codes/${m.body.id}/start`)).status, 200);
      const o = await adminWithTotp(app, "gc-owner@example.test"); await setOwner("gc-owner@example.test", true);
      await prisma.staffRoleGrant.createMany({ data: [{ userId: (await prisma.user.findUniqueOrThrow({ where: { email: "gc-owner@example.test" } })).id, role: "md", grantedBy: "t", reason: "t" }], skipDuplicates: true });
      const own = await make({}, o.agent);
      assert.deepEqual(said(await post(o.agent, `/api/admin/codes/${own.body.id}/start`)), [403, "OWNER_SKIP:money-prepare-approve"]);
      const skip = await o.agent.post(`/api/admin/codes/${own.body.id}/start`).set("Origin", ORIGIN).set("x-owner-skip-reason", encodeURIComponent("جشن امروز")).set("x-owner-skip-code", totp(o.secret, 1)).send({});
      assert.equal(skip.status, 200, JSON.stringify(skip.body));
      const rows = await prisma.auditLog.findMany({ where: { target: m.body.id }, orderBy: { createdAt: "asc" } });
      assert.deepEqual(rows.map((r) => [r.action, r.actorId]), [["code.made", md.id], ["code.started", starter.id]]);
    });

    it("whoever may start it hears that it waits, and not after it started", async () => {
      const m = await make();
      const mine = async () => (await prisma.staffMessage.findMany({ where: { kind: "code_start", target: m.body.id } })).map((x) => x.userId);
      assert.deepEqual(await mine(), [starter.id]);
      const waiting = async () => (await starter.agent.get("/api/messages")).body.items.filter((x: { kind: string; link: string; unread: boolean }) => x.unread && x.kind === "code_start" && x.link === "/dashboard/office/codes").length, had = await waiting();
      assert.ok(had >= 1);
      await post(starter.agent, `/api/admin/codes/${m.body.id}/start`);
      assert.equal(await waiting(), had - 1);
    });

    it("refuses what is out of range, field by field, and takes the edges", async () => {
      const bad: [object, string][] = [[{ code: "ABC" }, "code"], [{ code: "A".repeat(21) }, "code"], [{ code: "نوروز" }, "code"], [{ code: "AB CD" }, "code"], [{ code: 1234 }, "code"], [{ name: "" }, "name"], [{ percent: 0 }, "percent"], [{ percent: 26 }, "percent"], [{ percent: 1.5 }, "percent"], [{ percent: "20" }, "percent"],
        [{ maxGift: 0 }, "maxGift"], [{ maxGift: 301 }, "maxGift"], [{ minCredits: 29 }, "minCredits"], [{ minCredits: 3001 }, "minCredits"], [{ maxUses: 0 }, "maxUses"], [{ maxUses: 10_001 }, "maxUses"], [{ from: "2027-02-30" }, "from"], [{ to: undefined }, "to"], [{ to: addDays(today(), -1), from: addDays(today(), -3) }, "to"], [{ from: addDays(today(), 3), to: addDays(today(), 2) }, "to"], [{ to: addDays(today(), 400) }, "to"]];
      for (const [o, field] of bad) assert.deepEqual(said(await make(o)), [400, `CODE_INVALID:${field}`], JSON.stringify(o));
      const m = await make({ code: ` eid${run.toLowerCase()}۱۴۰۶ `, percent: 25, maxGift: 300, maxUses: 10_000, to: today() });
      assert.deepEqual([m.status, m.body.code], [201, `EID${run}1406`]);
      assert.deepEqual(said(await make({ code: `Eid${run}1406` })), [409, "CODE_TAKEN"]);
      const row = await prisma.giftCode.findUniqueOrThrow({ where: { id: m.body.id } });
      assert.deepEqual([row.startsAt, row.endsAt], [tehranAt(today(), 0), tehranAt(addDays(today(), 1), 0)], "the last day counts whole, by Tehran's clock");
    });

    it("the highest percent follows the pay settings, when it is made and again when it is started", async () => {
      assert.deepEqual([percentLimit(78), percentLimit(80), percentLimit(70), percentLimit(100)], [25, 22, 25, 0]);
      const m = await make({ percent: 25 });
      await prisma.setting.upsert({ where: { key: "pay.share_percent" }, create: { key: "pay.share_percent", value: 72, updatedBy: "t" }, update: { value: 72 } });
      try {
        assert.deepEqual(said(await post(starter.agent, `/api/admin/codes/${m.body.id}/start`)), [409, "CODE_OVER_LIMIT:22"]);
        assert.deepEqual(said(await make({ percent: 23 })), [409, "CODE_OVER_LIMIT:22"]);
      } finally { await prisma.setting.deleteMany({ where: { key: "pay.share_percent" } }); }
    });

    it("starts once, ends once; a started one can't be changed, an ended one can't start; the list says how it stands", async () => {
      const m = await make({ maxGift: 10, maxUses: 5 }), id = m.body.id;
      assert.equal((await listed(id)).state, "waiting");
      const both = await Promise.all([post(starter.agent, `/api/admin/codes/${id}/start`), post(starter.agent, `/api/admin/codes/${id}/start`)]);
      assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
      const row = await listed(id);
      assert.deepEqual([row.state, row.used, row.left, row.givenCredits, row.maxCostToman], ["running", 0, 5, 0, 5 * 10 * 7000 * 78 / 100]);
      assert.equal((await post(maker.agent, `/api/admin/codes/${id}/stop`)).status, 200);
      assert.deepEqual([(await listed(id)).state, (await listed(id)).maxCostToman], ["ended", 0]);
      assert.equal((await post(maker.agent, `/api/admin/codes/${id}/stop`)).status, 409);
      const never = await make(); await post(maker.agent, `/api/admin/codes/${never.body.id}/stop`);
      assert.equal((await post(starter.agent, `/api/admin/codes/${never.body.id}/start`)).status, 409);
      const later = await running({ from: addDays(today(), 2) });
      assert.equal((await listed(later.id)).state, "planned");
      const old = await make(); await prisma.giftCode.update({ where: { id: old.body.id }, data: { startsAt: new Date(Date.now() - 9 * 86_400_000), endsAt: new Date(Date.now() - 1000) } });
      assert.deepEqual(said(await post(starter.agent, `/api/admin/codes/${old.body.id}/start`)), [409, "CODE_OVER"]);
    });
  });

  describe("buying with one", () => {
    it("the gift: percent, rounded down, up to the most", () => {
      const o = { percent: 20, maxGift: 50 };
      assert.deepEqual([60, 61, 64, 300, 3000].map((c) => giftFor(o, c)), [12, 12, 12, 50, 50]);
    });

    it("same price, bought credits and the gift in one step; a second answer adds nothing", async () => {
      const c = await customerAgent(app), code = await running();
      const look = await post(c.agent, "/api/customer/codes/check", { code: ` ${code.code.toLowerCase()} ` });
      assert.deepEqual([look.status, look.body], [200, { code: code.code, percent: 20, maxGift: 100, minCredits: 30 }]);
      const r = await buy(c, 60, code.code.toLowerCase(), 12);
      assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: r.body.paymentId } })).amountToman, 420_000);
      assert.equal((await balanceOf(c.userId)).available, 0, "nothing before it is paid");
      g.pay(authority(r));
      await Promise.all([settlePayment(r.body.paymentId), settlePayment(r.body.paymentId), sweepPending(new Date(Date.now() + 31 * 60_000))]);
      assert.deepEqual(await lotsOf(c.userId), [["purchase", 60, 7000], ["goodwill", 12, 0]]);
      assert.deepEqual(await balanceOf(c.userId), { available: 72, cashable: 0, held: 0, heldForJobs: 0 });
      const page = (await c.agent.get("/api/customer/credits")).body;
      assert.equal(page.payments[0].giftCredits, 12);
      assert.ok(page.history.some((h: { reason: string; source: string; change: number }) => h.reason === "purchase" && h.source === "goodwill" && h.change === 12));
      assert.equal(await prisma.auditLog.count({ where: { action: "code.used", target: code.id, actorId: c.userId } }), 1);
      assert.deepEqual([(await listed(code.id)).used, (await listed(code.id)).givenCredits], [1, 12]);
    });

    it("what the page showed must still hold", async () => {
      const c = await customerAgent(app), code = await running({ minCredits: 100 });
      assert.deepEqual(said(await buy(c, 300, code.code, 99)), [409, "GIFT_CHANGED:60"]);
      assert.deepEqual(said(await buy(c, 99, code.code)), [409, "CODE_MIN:100"]);
      assert.deepEqual(said(await post(c.agent, "/api/customer/payments", { plan: "home", code: code.code })), [400, "CODE_NOT_FOR_PLANS"]);
      const tiny = await running({ percent: 1 });
      assert.deepEqual(said(await buy(c, 99, tiny.code)), [409, "CODE_MIN:100"], "1% of 99 is no credit");
    });

    it("ended while the customer pays: they get what they were promised, also hours later", async () => {
      const c = await customerAgent(app), code = await running(), r = await buy(c, 60, code.code);
      await post(maker.agent, `/api/admin/codes/${code.id}/stop`);
      await prisma.payment.update({ where: { id: r.body.paymentId }, data: { createdAt: new Date(Date.now() - 5 * 3_600_000) } });
      g.pay(authority(r));
      await sweepPending(new Date());
      assert.deepEqual((await lotsOf(c.userId)).at(-1), ["goodwill", 12, 0]);
      const d = await customerAgent(app);
      assert.deepEqual(said(await buy(d, 60, code.code)), [409, "CODE_OVER"]);
    });

    it("once per person: again, in two windows, after deleting the account, after a new number", async () => {
      const code = await running(), c = await customerAgent(app);
      const two = await Promise.all([buy(c, 60, code.code), buy(c, 60, code.code)]);
      assert.deepEqual(two.map((r) => said(r)).sort(), [[201, undefined], [409, "CODE_OPEN"]]);
      const first = two.find((r) => r.status === 201)!;
      await prisma.payment.update({ where: { id: first.body.paymentId }, data: { createdAt: new Date(Date.now() - 40 * 60_000) } });
      const second = await buy(c, 60, code.code); // the first one was left behind, so another may be started
      assert.equal(second.status, 201);
      g.pay(authority(first)); g.pay(authority(second));
      await Promise.all([settlePayment(first.body.paymentId), settlePayment(second.body.paymentId)]);
      assert.deepEqual((await lotsOf(c.userId)).map((l) => l[0]).sort(), ["goodwill", "purchase", "purchase"], "both paid: one gift, no money lost");
      assert.deepEqual(said(await buy(c, 60, code.code)), [409, "CODE_USED"]);
      assert.deepEqual(said(await post(c.agent, "/api/customer/codes/check", { code: code.code })), [409, "CODE_USED"]);

      const to = nextMobile(); await changeNumber(c.userId, to, "none");
      const moved = await customerAgent(app, to);
      assert.equal(moved.userId, c.userId);
      assert.deepEqual(said(await buy(moved, 60, code.code)), [409, "CODE_USED"]);
      assert.equal((await moved.agent.delete("/api/customer/me").set("Origin", ORIGIN).send({ forfeit: true })).status, 204);
      const again = await customerAgent(app, to);
      assert.notEqual(again.userId, c.userId);
      assert.deepEqual(said(await buy(again, 60, code.code)), [409, "CODE_USED"]);
    });

    it("the last use goes to one of two people", async () => {
      const code = await running({ maxUses: 1 }), [a, b] = [await customerAgent(app), await customerAgent(app)];
      const both = await Promise.all([buy(a, 60, code.code), buy(b, 60, code.code)]);
      assert.deepEqual(both.map((r) => said(r)).sort(), [[201, undefined], [409, "CODE_OVER"]]);
      const won = both.find((r) => r.status === 201)!;
      g.cancel(authority(won)); await settlePayment(won.body.paymentId);
      assert.equal((await buy(both[0] === won ? b : a, 60, code.code)).status, 201, "not paid: free again");
    });

    it("while the last use is only held the code isn't over, and its cost still counts it", async () => {
      const code = await running({ maxUses: 1, maxGift: 10 }), c = await customerAgent(app);
      const r = await buy(c, 60, code.code), row = await listed(code.id);
      assert.deepEqual([row.state, row.left, row.used, row.maxCostToman], ["running", 0, 0, 10 * 7000 * 78 / 100]);
      g.pay(authority(r)); await settlePayment(r.body.paymentId);
      assert.deepEqual([(await listed(code.id)).state, (await listed(code.id)).maxCostToman], ["ended", 0]);
    });
    it("stopped while the purchase waits for its turn: no gift any more", async () => {
      const code = await running(), c = await customerAgent(app);
      let r!: ReturnType<typeof buy>;
      await prisma.$transaction(async (tx) => {
        await lockUser(tx, c.userId);
        r = buy(c, 60, code.code); void r.then(() => {});
        await new Promise((done) => setTimeout(done, 400));
        await tx.giftCode.update({ where: { id: code.id }, data: { stoppedAt: new Date() } });
      });
      assert.deepEqual(said(await r), [409, "CODE_OVER"]);
    });
    it("a code whose first day is still to come doesn't use up tries", async () => {
      const c = await customerAgent(app), later = await running({ from: addDays(today(), 2) }), now = await running();
      for (let i = 0; i < 11; i++) assert.equal((await post(c.agent, "/api/customer/codes/check", { code: later.code })).status, 404);
      assert.equal((await post(c.agent, "/api/customer/codes/check", { code: now.code })).status, 200);
    });
    it("the new number had this gift itself: each number keeps its own, and neither gets another", async () => {
      const code = await running(), a = await customerAgent(app), to = nextMobile(), b = await customerAgent(app, to);
      await paid(a, 60, code.code); await paid(b, 60, code.code);
      assert.equal((await b.agent.delete("/api/customer/me").set("Origin", ORIGIN).send({ forfeit: true })).status, 204);
      await changeNumber(a.userId, to, "none");
      const moved = await customerAgent(app, to);
      assert.deepEqual([moved.userId, said(await buy(moved, 60, code.code))], [a.userId, [409, "CODE_USED"]]);
    });
    it("a purchase that never happened forgets the number after two days; a paid one keeps it", async () => {
      const code = await running(), a = await customerAgent(app), b = await customerAgent(app), kept = await paid(a, 60, code.code), lost = (await buy(b, 60, code.code)).body.paymentId;
      await prisma.payment.updateMany({ where: { id: { in: [kept, lost] } }, data: { createdAt: new Date(Date.now() - 49 * 3_600_000) } });
      await sweepPending(new Date());
      const key = async (id: string) => (await prisma.payment.findUniqueOrThrow({ where: { id } })).phoneKey;
      assert.deepEqual([!!await key(kept), await key(lost)], [true, null]);
    });
    it("a code that isn't running is a wrong one; ten wrong ones an hour, and a right one doesn't count", async () => {
      const c = await customerAgent(app), code = await running(), waits = await make();
      const check = (v: unknown) => post(c.agent, "/api/customer/codes/check", { code: v });
      for (const v of [waits.body.code, "NOPE1", "", null, { a: 1 }]) assert.deepEqual(said(await check(v)), [404, "CODE_UNKNOWN"], String(v));
      for (let i = 0; i < 3; i++) assert.equal((await check(code.code)).status, 200);
      const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => buy(c, 60, `NOPE${i}X`)));
      assert.equal(burst.filter((r) => r.status === 404).length, 5, "ten in all, also when they come at once");
      assert.deepEqual(said(await check(code.code)), [429, "TOO_MANY_TRIES"]);
      assert.deepEqual(said(await buy(c, 60, code.code)), [429, "TOO_MANY_TRIES"]);
      assert.equal((await buy(c, 60)).status, 201, "buying without one goes on");
    });
  });

  describe("afterwards", () => {
    async function refund(c: C, credits: number) {
      const lot = await prisma.creditLot.findFirstOrThrow({ where: { userId: c.userId, source: "purchase" } }); // the one purchase
      const p = await post(billing.agent, "/api/admin/adjustments", { userId: c.userId, kind: "refund", credits, reason: "انصراف", sourceLotId: lot.id });
      return post(finance.agent, `/api/admin/adjustments/${p.body.id}/approve`);
    }
    it("a refunded purchase takes its gift along, in parts and in full", async () => {
      const c = await customerAgent(app); await paid(c, 30, (await running()).code);
      assert.equal((await refund(c, 15)).status, 200);
      assert.deepEqual(await balanceOf(c.userId), { available: 33, cashable: 15, held: 0, heldForJobs: 0 });
      assert.equal((await refund(c, 15)).status, 200);
      assert.deepEqual(await balanceOf(c.userId), { available: 30, cashable: 30, held: 0, heldForJobs: 0 });
    });

    /** A job of `credits` for this customer, held from their credit. */
    async function job(c: C, credits: number, technicianId?: string) {
      const r = await prisma.serviceRequest.create({ data: { code: `GC${randomUUID().slice(0, 6)}`, type: "remote", category: "x", description: "x", customerId: c.userId } });
      const q = await prisma.quote.create({ data: { requestId: r.id, kind: "job", customerId: c.userId, technicianId, listCredits: credits, credits, status: "accepted", creditToman: 7000 } });
      await prisma.$transaction((tx) => holdForQuote(tx, c.userId, credits, q.id));
      return q.id;
    }
    it("many small refunds take no more of the gift than one big one", async () => {
      const c = await customerAgent(app); await paid(c, 30, (await running()).code);
      for (let i = 0; i < 6; i++) assert.equal((await refund(c, 1)).status, 200);
      assert.equal((await balanceOf(c.userId)).available, 34, "6 of 30 back is a fifth: 2 of the 6 gone");
    });
    it("a gift that is held for a job isn't forgotten: the refund waits", async () => {
      const c = await customerAgent(app); await paid(c, 30, (await running()).code);
      const first = await job(c, 30), second = await job(c, 6), end = (id: string) => prisma.$transaction(async (tx) => { await releaseQuote(tx, id); await tx.quote.update({ where: { id }, data: { status: "cancelled" } }); });
      await end(first);
      assert.deepEqual(said(await refund(c, 30)), [409, "GIFT_IN_JOB"]);
      assert.equal((await balanceOf(c.userId)).cashable, 0, "nothing half done");
      await end(second);
      const waiting = await prisma.creditAdjustment.findFirstOrThrow({ where: { userId: c.userId, status: "prepared" } });
      assert.equal((await post(finance.agent, `/api/admin/adjustments/${waiting.id}/approve`)).status, 200);
      assert.deepEqual(await balanceOf(c.userId), { available: 30, cashable: 30, held: 0, heldForJobs: 0 });
    });
    it("bought credits go first, so what can still be refunded still has its gift", async () => {
      const c = await customerAgent(app); await paid(c, 60, (await running()).code);
      await job(c, 40);
      assert.equal((await refund(c, 30)).body.message, "LOT_ALREADY_SPENT");
      assert.equal((await refund(c, 20)).status, 200);
      assert.deepEqual(await balanceOf(c.userId), { available: 28, cashable: 20, held: 0, heldForJobs: 0 }, "20 back, and 4 of the 12 gone");
    });
    it("a failed job gives the gift back as gift", async () => {
      const c = await customerAgent(app); await paid(c, 60, (await running()).code);
      const q = await job(c, 72);
      await prisma.$transaction((tx) => refundQuote(tx, q, null));
      assert.deepEqual(await balanceOf(c.userId), { available: 72, cashable: 60, held: 0, heldForJobs: 0 });
    });
    it("the technician is paid in full for the gift, but not for a code they made or started, also after it came back", async () => {
      const c = await customerAgent(app); await paid(c, 60, (await running()).code);
      const q = await job(c, 72);
      const worth = async (quote: string, who: string) => (await giftToman(prisma, [quote], who)).get(quote) ?? 0;
      assert.deepEqual([await worth(q, "somebody"), await worth(q, maker.id), await worth(q, starter.id)], [84_000, 0, 0]);
      await prisma.$transaction((tx) => refundQuote(tx, q, null));
      const again = await job(c, 72);
      assert.deepEqual([await worth(again, "somebody"), await worth(again, maker.id)], [84_000, 0]);
    });

    describe("money that leaves takes its part of the gift along", () => {
      const cashOut = (c: C, credits: number) => post(c.agent, "/api/customer/cashouts", { credits, sheba: VALID_SHEBA, holderName: "علی رضایی" });
      /** The office gives a charged job back, as an accepted dispute does. */
      const giveBack = (id: string) => prisma.$transaction(async (tx) => { await tx.quote.update({ where: { id }, data: { status: "charged" } }); await refundQuote(tx, id, null); });
      const free = async (c: C) => (await balanceOf(c.userId)).available;

      it("a failed job cashed out in full: nothing is left; and it comes back when the cash-out is cancelled or rejected", async () => {
        const c = await customerAgent(app); await paid(c, 60, (await running()).code);
        await giveBack(await job(c, 60));
        assert.equal(await free(c), 72);
        const a = await cashOut(c, 60);
        assert.deepEqual([a.status, a.body.amountToman, await free(c)], [201, 420_000, 0]);
        assert.equal((await post(c.agent, `/api/customer/cashouts/${a.body.id}/cancel`)).status, 200);
        assert.deepEqual([await free(c), (await balanceOf(c.userId)).cashable], [72, 60]);
        const b = await cashOut(c, 60);
        assert.equal((await post(billing.agent, `/api/admin/cashouts/${b.body.id}/reject`, { reason: "شبا اشتباه است" })).status, 200);
        assert.equal(await free(c), 72);
        assert.equal((await cashOut(c, 60)).status, 201);
        assert.equal(await free(c), 0);
      });
      it("also when the gift itself was used in that job, twice over", async () => {
        const c = await customerAgent(app); await paid(c, 60, (await running()).code);
        await giveBack(await job(c, 72)); await giveBack(await job(c, 72));
        assert.equal(await free(c), 72);
        assert.equal((await cashOut(c, 60)).status, 201);
        assert.equal(await free(c), 0);
      });
      it("only its part, counted over all of them, together with refunds by the office", async () => {
        const c = await customerAgent(app); await paid(c, 60, (await running()).code);
        await giveBack(await job(c, 30));
        const pay = async (credits: number) => { const r = await cashOut(c, credits); assert.equal(r.status, 201, JSON.stringify(r.body)); await prisma.cashout.update({ where: { id: r.body.id }, data: { status: "paid" } }); };
        await pay(1); await pay(1); await pay(8);
        assert.equal(await free(c), 60, "10 of 60 gone, and 2 of the 12, not one for each");
        assert.equal((await refund(c, 30)).status, 200);
        assert.equal(await free(c), 54, "40 of 60: 8 of the 12");
        await pay(30); // the oldest first: 20 of the failed job, and 10 of what the office refunded, which was counted already
        assert.equal(await free(c), 20);
        await pay(20);
        assert.equal(await free(c), 0);
      });
      it("another purchase, without a code, costs no gift", async () => {
        const c = await customerAgent(app); await paid(c, 90);
        await giveBack(await job(c, 90)); await paid(c, 60, (await running()).code);
        assert.equal((await cashOut(c, 90)).status, 201);
        assert.equal(await free(c), 72);
      });
      it("both in one job: each part follows its own purchase", async () => {
        const c = await customerAgent(app); await paid(c, 90); await paid(c, 60, (await running()).code);
        await giveBack(await job(c, 162));
        assert.equal((await cashOut(c, 150)).status, 201);
        assert.equal(await free(c), 0);
      });
      it("credit from a job paid straight to its technician, of the same size and price, doesn't hide the purchase", async () => {
        const c = await customerAgent(app), tech = await staff(app, `gc-direct${++n}@example.test`, []);
        const r = await prisma.serviceRequest.create({ data: { code: `GC${randomUUID().slice(0, 6)}`, type: "remote", category: "x", description: "x", customerId: c.userId } });
        const direct = (await prisma.quote.create({ data: { requestId: r.id, kind: "job", customerId: c.userId, technicianId: tech.id, listCredits: 60, credits: 60, status: "charged", payMethod: "direct", creditToman: 7000, tomanValue: 420_000, refundedAt: new Date() } })).id;
        await prisma.$transaction((tx) => addLot(tx, { userId: c.userId, source: "refund", credits: 60, tomanPerCredit: 7000, reason: "adjustment", quoteId: direct }));
        await prisma.techWalletEntry.create({ data: { technicianId: tech.id, quoteId: direct, change: -420_000, reason: "dispute_refund" } });
        await paid(c, 60, (await running()).code);
        await giveBack(await job(c, 120));
        assert.equal((await balanceOf(c.userId)).cashable, 60, "the direct one isn't covered yet");
        assert.equal((await cashOut(c, 60)).status, 201);
        assert.equal(await free(c), 60, "the 12 went with the purchase");
      });
      it("a gift that comes back after its money has left goes too; back again if the open cash-out is cancelled", async () => {
        for (const open of [true, false]) {
          const c = await customerAgent(app); await paid(c, 60, (await running()).code);
          const first = await job(c, 60), second = await job(c, 12);
          await prisma.quote.update({ where: { id: second }, data: { status: "charged" } });
          await giveBack(first);
          const r = await cashOut(c, 60);
          if (!open) await prisma.cashout.update({ where: { id: r.body.id }, data: { status: "paid" } });
          await giveBack(second);
          assert.equal(await free(c), 0, String(open));
          if (open) { await post(c.agent, `/api/customer/cashouts/${r.body.id}/cancel`); assert.equal(await free(c), 72); }
        }
      });
      it("a cancelled cash-out doesn't count for the next one", async () => {
        const c = await customerAgent(app); await paid(c, 60, (await running()).code);
        await giveBack(await job(c, 60));
        const a = await cashOut(c, 30); await post(c.agent, `/api/customer/cashouts/${a.body.id}/cancel`);
        assert.equal((await cashOut(c, 30)).status, 201);
        assert.equal(await free(c), 36, "30 left, and 6 of the 12");
      });
      it("a gift held for a job doesn't stop the cash-out of another purchase", async () => {
        const c = await customerAgent(app); await paid(c, 90); await giveBack(await job(c, 90));
        await prisma.creditLot.updateMany({ where: { userId: c.userId, source: "refund" }, data: { expiresAt: new Date(Date.now() + 500 * 86_400_000) } }); // spent last
        await paid(c, 60, (await running()).code);
        const first = await job(c, 60), second = await job(c, 12);
        await prisma.quote.update({ where: { id: second }, data: { status: "charged" } });
        await giveBack(first);
        assert.equal((await cashOut(c, 60)).status, 201); // this purchase's: the oldest cashable goes first
        await prisma.cashout.updateMany({ where: { userId: c.userId }, data: { status: "paid" } });
        await prisma.quote.update({ where: { id: second }, data: { status: "accepted" } }); // its gift is in an open job
        assert.equal((await cashOut(c, 90)).status, 201);
      });
      it("a gift held for a job: the cash-out waits, as long as that job is open", async () => {
        const c = await customerAgent(app); await paid(c, 60, (await running()).code);
        await giveBack(await job(c, 60));
        await prisma.creditLot.updateMany({ where: { userId: c.userId, source: "goodwill" }, data: { expiresAt: new Date(Date.now() + 86_400_000) } }); // spent first
        const open = await job(c, 12);
        assert.deepEqual(said(await cashOut(c, 60)), [409, "GIFT_IN_JOB"]);
        assert.deepEqual([(await balanceOf(c.userId)).cashable, await prisma.cashout.count({ where: { userId: c.userId } })], [60, 0], "nothing half done");
        await prisma.quote.update({ where: { id: open }, data: { status: "charged" } });
        assert.equal((await cashOut(c, 60)).status, 201, "a gift that was really used is used");
      });
    });

    it("a gift counts at most at the credit price of the day it was bought with, and at the lower one of today; also after it came back", async () => {
      const worth = async (quote: string) => (await giftToman(prisma, [quote], "somebody")).get(quote) ?? 0;
      for (const credits of [31, 300, 901]) { // the amount paid is rounded, the price behind it isn't
        const c = await customerAgent(app); await paid(c, credits, (await running({ maxGift: 10, percent: 25 })).code);
        const gift = Math.min(10, Math.floor(credits / 4)), q = await job(c, credits + gift);
        const at = (id: string, creditToman: number) => prisma.quote.update({ where: { id }, data: { creditToman } });
        await at(q, 10_000); assert.equal(await worth(q), gift * 7000, String(credits));
        await at(q, 6500); assert.equal(await worth(q), gift * 6500);
        await prisma.$transaction((tx) => refundQuote(tx, q, null));
        const again = await job(c, credits + gift);
        await at(again, 10_000); assert.equal(await worth(again), gift * 7000);
      }
    });
  });
});
