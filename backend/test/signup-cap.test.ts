// Technician sign-up has a daily ceiling per address and for everyone: each sign-up creates an account and mails
// the typed address, so a per-minute limit alone still allowed thousands a day (audit SA-11).
import "./ratelimit-env.js";
import "./env.js";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { makeApp, ORIGIN, PASSWORD, request, resetAll, withHumanCheck } from "./helpers.js";

describe("technician sign-up daily ceiling", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); await resetAll(); });
  after(async () => { await app.close(); });
  const signUp = (n: number) => withHumanCheck(request(app.getHttpServer()).post("/api/technicians/sign-up")).set("Origin", ORIGIN)
    .send({ name: "کارشناس آزمایشی", email: `cap${n}-${Date.now()}@example.test`, username: `cap${n}${Date.now() % 1e6}`, password: PASSWORD, acceptTerms: true, acceptPrivacy: true });

  it("refuses once an address reached its daily sign-ups", async () => {
    const saved = config.technicianSignUpsPerIpPerDay;
    try {
      config.technicianSignUpsPerIpPerDay = 0;
      const r = await signUp(1);
      assert.equal(r.status, 429); assert.equal(r.body.message, "TOO_MANY_ATTEMPTS");
    } finally { config.technicianSignUpsPerIpPerDay = saved; }
  });

  it("refuses once everyone together reached the daily sign-ups", async () => {
    const saved = config.technicianSignUpsPerDayGlobal;
    try {
      config.technicianSignUpsPerDayGlobal = 0;
      assert.equal((await signUp(2)).status, 429);
    } finally { config.technicianSignUpsPerDayGlobal = saved; }
  });

  it("still lets a sign-up through under the ceiling", async () => {
    // the audit log is append-only and keeps earlier runs' sign-ups from this address, so lift the ceiling above them
    const saved = [config.technicianSignUpsPerIpPerDay, config.technicianSignUpsPerDayGlobal];
    try {
      config.technicianSignUpsPerIpPerDay = config.technicianSignUpsPerDayGlobal = 1_000_000;
      assert.equal((await signUp(3)).status, 201);
    } finally { [config.technicianSignUpsPerIpPerDay, config.technicianSignUpsPerDayGlobal] = saved; }
  });
});
