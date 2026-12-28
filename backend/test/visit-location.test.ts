import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { customerAgent, makeApp, ORIGIN, prisma, resetAll, resetRequests, withHumanCheck } from "./helpers.js";
import { jobCast, type Tech } from "./job-helpers.js";
import { giveLot } from "./money-helpers.js";
import { eraseOldRequests } from "../src/retention/retention.js";

const VISIT = { type: "onsite", name: "مشتری حضوری", category: "ارتقای رم", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۱" };
const HOME = { lat: 35.7, lng: 51.4 };

describe("the place of a home visit", () => {
  let app: INestApplication;
  let t1: Tech, md: { agent: import("./helpers.js").Agent; id: string };
  before(async () => {
    app = await makeApp();
    await resetAll(); await resetRequests();
    ({ t1, md } = await jobCast(app, "vl"));
  });
  after(async () => { await app.close(); });

  async function book(extra: Record<string, unknown>) {
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 100, 7000);
    const res = await withHumanCheck(c.agent.post("/api/requests")).set("Origin", ORIGIN).send({ ...VISIT, ...extra });
    const row = res.status === 201 ? await prisma.serviceRequest.findUniqueOrThrow({ where: { code: res.body.code } }) : null;
    return { c, res, row };
  }

  it("is saved with a home visit, and is optional", async () => {
    const { row } = await book({ location: HOME });
    assert.deepEqual([row!.locationLat, row!.locationLng], [35.7, 51.4]);
    const { row: without } = await book({});
    assert.deepEqual([without!.locationLat, without!.locationLng], [null, null]);
  });
  it("the neighbourhood is saved with a home visit only; a page from before it existed still books", async () => {
    assert.equal((await book({ neighbourhood: " ونک " })).row!.neighbourhood, "ونک");
    assert.equal((await book({})).row!.neighbourhood, null);
    assert.equal((await book({ visitChoice: "office", address: undefined, neighbourhood: "ونک" })).row!.neighbourhood, null);
    for (const neighbourhood of ["و", "و".repeat(61)]) assert.deepEqual((await book({ neighbourhood })).res.body.message, "FIELD_LENGTH:neighbourhood");
  });
  it("is not kept for an office visit", async () => {
    const { row } = await book({ visitChoice: "office", address: undefined, location: HOME });
    assert.deepEqual([row!.locationLat, row!.locationLng], [null, null]);
  });
  it("outside Tehran, or not a place at all, is refused", async () => {
    for (const location of [{ lat: 36.3, lng: 59.5 }, { lat: 35.7, lng: 50.99 }, { lat: 51.4, lng: 35.7 }]) {
      const { res } = await book({ location });
      assert.deepEqual([res.status, res.body.message], [400, "OUTSIDE_TEHRAN"]);
    }
    for (const location of [{ lat: "35.7", lng: 51.4 }, { lat: 35.7 }, { lat: null, lng: null }, "x", 5, [], null]) {
      const { res } = await book({ location });
      assert.deepEqual([res.status, res.body.message], [400, "INVALID_LOCATION"], JSON.stringify(location));
    }
  });
  it("staff see it where they see the address; the technician loses both when the job is over; the customer's page doesn't carry it", async () => {
    const { c, row } = await book({ location: HOME });
    await prisma.serviceRequest.update({ where: { id: row!.id }, data: { status: "assigned", assigneeId: t1.userId } });
    const detail = (await t1.agent.get(`/api/requests/${row!.id}`)).body;
    assert.deepEqual([detail.address, detail.locationLat, detail.locationLng], [VISIT.address, 35.7, 51.4]);
    const listed = (await md.agent.get("/api/admin/onsite")).body.find((r: { id: string }) => r.id === row!.id);
    assert.deepEqual([listed.locationLat, listed.locationLng], [35.7, 51.4]);
    const own = await c.agent.get(`/api/customer/requests/${row!.code}`);
    assert.equal(own.status, 200);
    assert.equal(JSON.stringify(own.body).includes("location"), false);
    await prisma.serviceRequest.update({ where: { id: row!.id }, data: { status: "resolved", closedAt: new Date() } });
    const over = (await t1.agent.get(`/api/requests/${row!.id}`)).body;
    assert.deepEqual([over.address, over.locationLat, over.locationLng], [null, null, null]);
  });
  it("is erased together with the address", async () => {
    const { row } = await book({ location: HOME });
    await prisma.serviceRequest.update({ where: { id: row!.id }, data: { status: "cancelled", closedAt: new Date(Date.now() - 400 * 86_400_000) } });
    await eraseOldRequests();
    const gone = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: row!.id } });
    assert.deepEqual([gone.address, gone.locationLat, gone.locationLng], [null, null, null]);
  });
});
