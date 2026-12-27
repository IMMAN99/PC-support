import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { customerAgent, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { claimedRequest, type Customer, jobCast, post, priceId, SOFTWARE, type Tech, end, accept, confirm } from "./job-helpers.js";
import { giveLot } from "./money-helpers.js";
import { holdVisitFee } from "../src/jobs/jobs.js";
import { startUrgent } from "../src/jobs/urgent.js";

type Row = { code: string; kind: string; title: string | null; credits: number; status: string; doneAt: string | null; disputed: boolean };
describe("credits in process, job by job", () => {
  let app: INestApplication, t1: Tech, c: Customer;
  before(async () => {
    app = await makeApp(); await resetAll(); await resetRequests();
    ({ t1 } = await jobCast(app, "pr"));
    await prisma.setting.create({ data: { key: "jobs.welcome_off_percent", value: 0, updatedBy: "test" } });
    c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 500, 7000);
  });
  after(async () => { await prisma.setting.deleteMany({ where: { key: "jobs.welcome_off_percent" } }); await app.close(); });
  const credits = async (who = c) => (await who.agent.get("/api/customer/credits")).body as { heldForJobs: number; available: number; creditToman: number; confirmHours: number; inProcess: Row[] };
  const job = async (quote: Record<string, unknown>, pay = "credits", type?: "onsite") => {
    const { request } = await claimedRequest(app, t1, { customer: c, type });
    const q = await post(t1.agent, `/api/requests/${request.id}/quote`, quote), url = `/api/customer/requests/${request.code}/quotes/${q.body.id}`;
    assert.equal((await accept(c, request.code, q.body.id, { pay })).status, 200);
    return { request, url, id: q.body.id as string };
  };
  const done = async (id: string) => assert.equal((await end(t1, id)).status, 200);

  it("nothing in process: an empty list with today's price", async () => {
    const r = await credits();
    assert.deepEqual([r.inProcess, r.heldForJobs, r.creditToman, r.confirmHours], [[], 0, 7000, 48]);
  });
  it("every held line is listed once, and their sum is the total", async () => {
    const working = await job({ priceItemId: await priceId(SOFTWARE) });
    const finished = await job({ credits: 40, reason: "تنظیم شبکه" });
    await done(finished.request.id);
    const disputed = await job({ credits: 25, reason: "انتقال فایل" });
    await done(disputed.request.id);
    assert.equal((await post(c.agent, `${disputed.url}/dispute`, { reason: "کامل نبود" })).status, 201);
    const direct = await job({ credits: 70, reason: "نصب حضوری" }, "direct", "onsite");
    const over = await job({ credits: 15, reason: "تمام‌شده" });
    await done(over.request.id);
    assert.equal((await confirm(c, over.request.code, over.id)).status, 200);
    const fees = await prisma.serviceRequest.create({ data: { code: `PR-${Date.now()}`, type: "remote", category: "x", description: "x", customerId: c.userId } });
    await prisma.$transaction(async (tx) => { await holdVisitFee(tx, fees.id, c.userId); await startUrgent(tx, fees.id, c.userId, false); });

    const r = await credits();
    const by = (code: string) => r.inProcess.filter((x) => x.code === code).map((x) => [x.kind, x.title, x.credits, x.status, x.disputed]);
    assert.deepEqual(by(working.request.code), [["job", SOFTWARE, 30, "accepted", false]]);
    assert.deepEqual(by(finished.request.code), [["job", "تنظیم شبکه", 40, "done", false]]);
    assert.deepEqual(by(disputed.request.code), [["job", "انتقال فایل", 25, "done", true]]);
    assert.deepEqual(by(fees.code).map((x) => [x[0], x[2]]).sort(), [["urgent_fee", 30], ["visit_fee", 50]]);
    assert.deepEqual([by(direct.request.code), by(over.request.code)], [[], []]);
    assert.ok(r.inProcess.find((x) => x.code === finished.request.code)!.doneAt);
    assert.equal(r.inProcess.reduce((n, x) => n + x.credits, 0), r.heldForJobs);
    assert.equal(r.heldForJobs, 175);
    assert.deepEqual(Object.keys(r.inProcess[0]).sort(), ["code", "credits", "disputed", "doneAt", "kind", "quantity", "status", "title", "toldAt"]);
  });
  it("another customer sees none of it", async () => {
    assert.deepEqual((await credits(await customerAgent(app))).inProcess, []);
  });
});
