import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import { approvedTechnician, type Agent, makeApp, ORIGIN, prisma, resetAll } from "./helpers.js";
import { staff } from "./money-helpers.js";

describe("the service list", () => {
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
    const c = await finance.agent.post("/api/admin/prices").set("Origin", ORIGIN).send({ name: "آزمایش نصب آفیس", group: "software", place: "any", credits: 40, about: " توضیح ", nameEn: "Office", aboutEn: "" });
    assert.deepEqual([c.status, c.body.about, c.body.aboutEn, c.body.kind, c.body.sort], [201, "توضیح", null, "remote", 100]);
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
    assert.deepEqual(Object.keys(r.body[0]).sort(), ["credits", "group", "id", "kind", "name", "place"]);
  });
  it("billing can list but not edit", async () => {
    assert.equal((await billing.agent.get("/api/admin/prices")).status, 200);
    const r = await billing.agent.post("/api/admin/prices").set("Origin", ORIGIN).send({ name: "آزمایش بیلینگ", group: "software", place: "any", credits: 40 });
    assert.equal(r.status, 403);
  });
  it("credits 0 or 3001 is refused", async () => {
    for (const credits of [0, 3001, 2.5]) {
      const r = await finance.agent.post("/api/admin/prices").set("Origin", ORIGIN).send({ name: "آزمایش بد", group: "software", place: "any", credits });
      assert.deepEqual([r.status, r.body.message], [400, "INVALID_PRICE"]);
    }
    const good = { name: "آزمایش بد", group: "software", place: "any", credits: 10 };
    for (const bad of [{ place: "boat" }, { group: "boat" }, { group: ["windows"] }, { place: undefined }, { group: undefined }, { credits: undefined }, { about: "x".repeat(201) }, { nameEn: 5 }, { sort: -1 }, { sort: 1.5 }, { name: "x" }])
      assert.equal((await finance.agent.post("/api/admin/prices").set("Origin", ORIGIN).send({ ...good, ...bad })).status, 400, JSON.stringify(bad));
    assert.equal(await prisma.priceItem.count({ where: { name: "آزمایش بد" } }), 0);
  });
  it("a service without a fixed price, and a change of place moves its kind", async () => {
    const c = await finance.agent.post("/api/admin/prices").set("Origin", ORIGIN).send({ name: "آزمایش تعمیر", group: "hardware", place: "office", credits: null });
    assert.deepEqual([c.status, c.body.credits, c.body.kind], [201, null, "onsite"]);
    const url = `/api/admin/prices/${c.body.id}`;
    const e = await finance.agent.patch(url).set("Origin", ORIGIN).send({ place: "any", credits: 20 });
    assert.deepEqual([e.status, e.body.kind, e.body.place, e.body.credits], [200, "remote", "any", 20]);
    assert.equal((await finance.agent.patch(url).set("Origin", ORIGIN).send({ credits: null })).body.credits, null);
    assert.equal((await finance.agent.patch(url).set("Origin", ORIGIN).send({ place: "boat" })).status, 400);
    await finance.agent.patch(url).set("Origin", ORIGIN).send({ active: false });
  });
  it("everybody sees the active services with the credit price, in order, and nothing internal", async () => {
    await prisma.setting.create({ data: { key: "credits.toman", value: 8000, updatedBy: "test" } });
    const r = await request(app.getHttpServer()).get("/api/services");
    await prisma.setting.delete({ where: { key: "credits.toman" } });
    assert.deepEqual([r.status, r.body.creditToman, Object.keys(r.body).sort()], [200, 8000, ["creditToman", "services"]]);
    const all = r.body.services as { group: string; name: string; credits: number | null; place: string }[];
    assert.deepEqual(Object.keys(all[0]).sort(), ["about", "aboutEn", "credits", "group", "id", "name", "nameEn", "place"]);
    assert.ok(!all.some((s) => s.name.startsWith("آزمایش")), "hidden services stay hidden");
    // the site's tests, and its built-in list, stand on this same answer
    const site = JSON.parse(readFileSync("../tools/fixtures/services.json", "utf8")).services as Record<string, unknown>[];
    const bare = (x: Record<string, unknown>) => ({ ...x, id: "" });
    assert.deepEqual(all.map(bare), site.map(bare));
    assert.equal(all.length, 21);
    assert.deepEqual([...new Set(all.map((s) => s.group))], ["windows", "software", "network", "security", "files", "hardware", "printers"]);
    assert.deepEqual(all.filter((s) => s.credits === null).map((s) => s.place), ["office", "office"]);
    assert.deepEqual([all[0].name, all[0].credits, all[0].place], ["نصب ویندوز و درایورها", 90, "in_person"]);
  });
});
