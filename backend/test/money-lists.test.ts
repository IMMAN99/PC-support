import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { staff, VALID_SHEBA } from "./money-helpers.js";

/** Each list gets 210 closed rows of the last hours and 3 open ones that are older than all of them. */
const HOUR = 3_600_000;
const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR);
const CLOSED = Array.from({ length: 210 }, (_, i) => ({ id: `closed-${i}`, createdAt: at(1 + i / 100) }));
const OPEN = [50, 52, 51].map((h) => ({ id: `open-${h}`, createdAt: at(h) }));

describe("staff money lists", () => {
  let app: INestApplication;
  let finance: { agent: Agent; id: string };
  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    for (const t of [prisma.payment, prisma.cashout, prisma.techPayout] as unknown as { deleteMany(): Promise<unknown> }[]) await t.deleteMany();
    finance = await staff(app, "ml-fin@example.test", ["finance_manager"]);
    const rows = <T extends object>(closed: string, open: string, extra: (id: string) => T) =>
      [...CLOSED.map((r) => ({ ...r, status: closed, ...extra(r.id) })), ...OPEN.map((r) => ({ ...r, status: open, ...extra(r.id) }))];
    await prisma.payment.createMany({ data: rows("paid", "pending", () => ({ credits: 60, amountToman: 420000, offPercent: 0, gateway: "fake" })) as never });
    await prisma.cashout.createMany({ data: rows("paid", "requested", () => ({ credits: 10, amountToman: 70000, sheba: VALID_SHEBA, holderName: "علی" })) as never });
    await prisma.techPayout.createMany({ data: rows("paid", "approved", (id) => ({ technicianId: `t-${id}`, amountToman: 600000, sheba: VALID_SHEBA, shebaHolder: "سارا" })) as never });
    const r = await prisma.serviceRequest.create({ data: { code: `ML-${Date.now()}`, type: "remote", category: "x", description: "y" } });
    await prisma.quote.createMany({ data: [...CLOSED, ...OPEN].map((x) => ({ id: `q-${x.id}`, requestId: r.id, kind: "job" as const, listCredits: 10, credits: 10, status: "charged" as const })) });
    await prisma.dispute.createMany({ data: rows("rejected", "open", (id) => ({ quoteId: `q-${id}`, reason: "مشکل" })) as never });
  });
  after(async () => {
    await resetRequests();
    await prisma.payment.deleteMany(); await prisma.cashout.deleteMany(); await prisma.techPayout.deleteMany();
    await app.close();
  });

  const ids = async (path: string) => {
    const r = await finance.agent.get(`/api/admin/${path}`);
    assert.equal(r.status, 200, path);
    return (r.body as { id: string }[]).map((x) => x.id);
  };
  const OLDEST_FIRST = ["open-52", "open-51", "open-50"];
  for (const [list, closed, open] of [["payments", "paid", "pending"], ["cashouts", "paid", "requested"], ["payouts", "paid", "approved"], ["disputes", "rejected", "open"]]) {
    it(`${list}: open ones first, oldest first; then the closed ones, newest first; the rest on request`, async () => {
      const first = await ids(list);
      assert.equal(first.length, 200);
      assert.deepEqual(first.slice(0, 5), [...OLDEST_FIRST, "closed-0", "closed-1"]);
      const all = await ids(`${list}?take=400`);
      assert.equal(new Set(all).size, 213);
      assert.equal(all.at(-1), "closed-209");
      assert.deepEqual(await ids(`${list}?status=${open}`), OLDEST_FIRST);
      assert.equal((await ids(`${list}?status=${closed}&take=400`))[0], "closed-0");
      for (const bad of ["0", "-5", "x", "1.5", ""]) assert.equal((await ids(`${list}?take=${bad}`)).length, 200, `take=${bad}`);
    });
  }
});
