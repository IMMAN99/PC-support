import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { customerAgent, makeApp } from "./helpers.js";
import { VALID_SHEBA } from "./money-helpers.js";
import { post } from "./job-helpers.js";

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
});
