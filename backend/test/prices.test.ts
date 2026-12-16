import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { approvedTechnician, type Agent, makeApp, ORIGIN, prisma, resetAll } from "./helpers.js";
import { staff } from "./money-helpers.js";

describe("price list", () => {
  let app: INestApplication;
  let finance: { agent: Agent; id: string }, billing: { agent: Agent; id: string }, tech: Agent;
  before(async () => {
    app = await makeApp();
    await resetAll();
    finance = await staff(app, "pr-finance@example.test", ["finance_manager"]);
    billing = await staff(app, "pr-billing@example.test", ["billing"]);
    const md = await staff(app, "pr-md@example.test", ["md"]);
    tech = (await approvedTechnician(app, md.agent, "pr-tech@example.test")).agent;
  });
  after(async () => { await prisma.priceItem.deleteMany({ where: { name: { startsWith: "آزمایش" } } }); await app.close(); });

  it("finance creates, edits and hides a price; each is audited", async () => {
    const c = await finance.agent.post("/api/admin/prices").set("Origin", ORIGIN).send({ name: "آزمایش نصب آفیس", kind: "remote", credits: 40 });
    assert.equal(c.status, 201);
    const e = await finance.agent.patch(`/api/admin/prices/${c.body.id}`).set("Origin", ORIGIN).send({ credits: 45 });
    assert.equal(e.status, 200);
    assert.equal((await finance.agent.patch(`/api/admin/prices/${c.body.id}`).set("Origin", ORIGIN).send({ active: false })).status, 200);
    const row = await prisma.priceItem.findUniqueOrThrow({ where: { id: c.body.id } });
    assert.deepEqual([row.credits, row.active], [45, false]);
    assert.equal(await prisma.auditLog.count({ where: { target: c.body.id, action: { in: ["price.created", "price.updated"] } } }), 3);
  });
  it("technician lists active prices only", async () => {
    await prisma.priceItem.create({ data: { name: "آزمایش پنهان", kind: "remote", credits: 10, active: false } });
    const r = await tech.get("/api/price-items");
    assert.equal(r.status, 200);
    assert.ok(r.body.length >= 4);
    assert.ok(!r.body.some((p: { name: string }) => p.name === "آزمایش پنهان"));
    assert.deepEqual(Object.keys(r.body[0]).sort(), ["credits", "id", "kind", "name"]);
  });
  it("billing can list but not edit", async () => {
    assert.equal((await billing.agent.get("/api/admin/prices")).status, 200);
    const r = await billing.agent.post("/api/admin/prices").set("Origin", ORIGIN).send({ name: "آزمایش بیلینگ", kind: "remote", credits: 40 });
    assert.equal(r.status, 403);
  });
  it("credits 0 or 3001 is refused", async () => {
    for (const credits of [0, 3001, 2.5]) {
      const r = await finance.agent.post("/api/admin/prices").set("Origin", ORIGIN).send({ name: "آزمایش بد", kind: "remote", credits });
      assert.deepEqual([r.status, r.body.message], [400, "INVALID_PRICE"]);
    }
    const k = await finance.agent.post("/api/admin/prices").set("Origin", ORIGIN).send({ name: "آزمایش بد", kind: "boat", credits: 10 });
    assert.equal(k.status, 400);
  });
});
