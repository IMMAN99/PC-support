import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { customerAgent, makeApp, prisma } from "./helpers.js";
import { VALID_SHEBA } from "./money-helpers.js";
import { claimedRequest, jobCast, post } from "./job-helpers.js";

describe("many requests of one customer at once", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });

  it("each one gets its own answer and another customer is not held up", async () => {
    const [busy, other] = [await customerAgent(app), await customerAgent(app)];
    const burst = Array.from({ length: 20 }, () => post(busy.agent, "/api/customer/cashouts", { credits: 1, sheba: VALID_SHEBA, holderName: "علی رضایی" }).then((r) => r.status));
    await new Promise((r) => setTimeout(r, 50));
    const started = Date.now();
    assert.equal((await other.agent.get("/api/customer/me")).status, 200);
    assert.ok(Date.now() - started < 2000, `waited ${Date.now() - started} ms`);
    assert.deepEqual([...new Set(await Promise.all(burst))], [409]); // no credit to cash out
  });

  it("the free check's audit row names no remote-access ID", async () => {
    const cast = await jobCast(app, `cu${Date.now()}`);
    const { request: r } = await claimedRequest(app, cast.t1);
    const deviceId = String(Date.now()).slice(-9);
    assert.equal((await post(cast.t1.agent, `/api/requests/${r.id}/free-check`, { deviceId })).status, 201);
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "job.free_check", target: r.id } });
    assert.deepEqual(row.details, { byPlan: false });
  });
});
