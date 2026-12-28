import "./env.js";
import { before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { prisma, resetAll, resetRequests } from "./helpers.js";
import { fresh, messages, tehranAt } from "./reservation-helpers.js";
import { sweepHandovers } from "../src/requests/handover-sweep.js";
import { SmsError } from "../src/messaging/messaging.js";

const REMIND = "In-person choice reminder", CLOSED = "Closed without an answer";
let seq = 0;
/** Handed over on Saturday at `hour`, waiting for the customer. */
const waiting = (hour: number, data: Record<string, unknown> = {}) => prisma.serviceRequest.create({ data: { code: `HS-${++seq}`, type: "remote", category: "x", description: "x",
  customerPhone: `0936${String(process.pid % 1000).padStart(3, "0")}${String(seq).padStart(4, "0")}`, status: "awaiting_choice", handoverText: "متن", handedOverAt: tehranAt("2026-12-26", hour), ...data } });
const at = (day: string, hour: number) => sweepHandovers(tehranAt(day, hour));

describe("a handover nobody answers", () => {
  before(async () => { await resetAll(); });
  beforeEach(async () => { await resetRequests(); await prisma.devOutbox.deleteMany(); });

  it("reminds once after a day and closes after three", async () => {
    const r = await waiting(11);
    assert.deepEqual(await at("2026-12-27", 10.9), { reminded: 0, closed: 0 });
    assert.deepEqual(await at("2026-12-27", 11), { reminded: 1, closed: 0 });
    assert.deepEqual(await at("2026-12-27", 12), { reminded: 0, closed: 0 });
    assert.deepEqual((await messages(r.customerPhone, REMIND)).map((m) => m.body), [r.code]);
    assert.deepEqual(await at("2026-12-29", 10.9), { reminded: 0, closed: 0 });
    assert.deepEqual(await at("2026-12-29", 11), { reminded: 0, closed: 1 });
    const x = await fresh(r.id);
    assert.equal(x.status, "cancelled"); assert.ok(x.closedAt);
    assert.deepEqual((await messages(r.customerPhone, CLOSED)).map((m) => m.body), [r.code]);
    assert.deepEqual(await at("2026-12-29", 12), { reminded: 0, closed: 0 });
  });

  it("nothing at night: a late reminder still leaves the two days it promises", async () => {
    const r = await waiting(22);
    assert.deepEqual(await at("2026-12-27", 22), { reminded: 0, closed: 0 });
    assert.deepEqual(await at("2026-12-28", 8.9), { reminded: 0, closed: 0 });
    assert.deepEqual(await at("2026-12-28", 9), { reminded: 1, closed: 0 });
    assert.deepEqual(await at("2026-12-29", 22.5), { reminded: 0, closed: 0 });
    assert.deepEqual(await at("2026-12-30", 8.5), { reminded: 0, closed: 0 });
    assert.deepEqual(await at("2026-12-30", 9), { reminded: 0, closed: 1 });
    assert.equal((await fresh(r.id)).status, "cancelled");
  });

  it("a reminder that went out late (the server was down) moves the closing", async () => {
    await waiting(10);
    assert.deepEqual(await at("2026-12-28", 15), { reminded: 1, closed: 0 });
    assert.deepEqual(await at("2026-12-29", 16), { reminded: 0, closed: 0 });
    assert.deepEqual(await at("2026-12-30", 14.9), { reminded: 0, closed: 0 });
    assert.deepEqual(await at("2026-12-30", 15), { reminded: 0, closed: 1 });
  });

  it("two rounds at once send one reminder, samples get none, and an answered one is left alone", async () => {
    const r = await waiting(11);
    await waiting(11, { isSample: true });
    await waiting(11, { status: "new", type: "onsite" });
    const [a, b] = await Promise.all([at("2026-12-27", 12), at("2026-12-27", 12)]);
    assert.equal(a.reminded + b.reminded, 1);
    assert.equal((await messages(r.customerPhone, REMIND)).length, 1);
    assert.deepEqual(await at("2026-12-29", 13), { reminded: 0, closed: 1 });
  });

  it("a refused reminder is tried again, a doubtful one isn't, and one that never goes doesn't stop the closing", async () => {
    const r = await waiting(11), now = tehranAt("2026-12-27", 12);
    const fail = (doubtful: boolean) => async () => { throw new SmsError(doubtful); };
    assert.equal((await sweepHandovers(now, fail(false))).reminded, 0);
    assert.equal((await fresh(r.id)).choiceRemindedAt, null);
    assert.equal((await sweepHandovers(now, fail(true))).reminded, 0);
    assert.ok((await fresh(r.id)).choiceRemindedAt);
    const s = await waiting(11);
    for (const h of [10, 12]) await sweepHandovers(tehranAt("2026-12-28", h), fail(false));
    assert.equal((await sweepHandovers(tehranAt("2026-12-29", 11), fail(false))).closed, 1);
    assert.equal((await fresh(s.id)).status, "cancelled");
  });
});
