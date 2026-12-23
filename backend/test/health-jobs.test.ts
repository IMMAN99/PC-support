import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { makeApp } from "./helpers.js";
import { jobsLate, timed } from "../src/health/jobs-clock.js";

const MIN = 60_000;
describe("are the timed jobs still running", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });

  it("late when a job has not finished in time, each by its own limit", () => {
    const now = Date.now();
    assert.equal(jobsLate(now), false);
    assert.equal(jobsLate(now + 4 * MIN), false);
    assert.equal(jobsLate(now + 6 * MIN), true); // the every-minute job
  });
  it("a failed minute job may try again first; a failed daily one is told at once, until it works", async () => {
    const log = console.error; console.error = () => {};
    try {
      await timed("urgent", async () => { throw new Error("x"); });
      assert.equal(jobsLate(), false);
      await timed("daily", async () => { throw new Error("x"); });
      assert.equal(jobsLate(), true);
      const r = await request(app.getHttpServer()).get("/api/health/jobs");
      assert.deepEqual([r.status, r.body], [503, { status: "late" }]); // no word about which job or why
      await timed("daily", async () => {});
      assert.equal(jobsLate(), false);
    } finally { console.error = log; }
  });
  it("anyone may ask, and gets one word", async () => {
    const r = await request(app.getHttpServer()).get("/api/health/jobs");
    assert.deepEqual([r.status, r.body], [200, { status: "ok" }]);
  });
});
