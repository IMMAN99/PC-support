import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, approvedTechnician, makeApp, resetAll, signUpTechnician } from "./helpers.js";

describe("GET /api/me", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(async () => { await resetAll(); });

  it("GET /api/me returns applicationStatus for technicians", async () => {
    const { agent: admin } = await adminWithTotp(app);
    const approved = await approvedTechnician(app, admin, "t1@test.example");
    const a = await approved.agent.get("/api/me");
    assert.equal(a.status, 200);
    assert.equal(a.body.applicationStatus, "approved");
    assert.match(a.body.phoneNumber, /^09\d{9}$/);
    assert.equal(a.body.username, "u_t1");
    assert.equal(a.body.displayUsername, "u_t1");

    const draft = await signUpTechnician(app, "t2@test.example");
    assert.equal((await draft.get("/api/me")).body.applicationStatus, "contact_unverified");

    const adminMe = await admin.get("/api/me");
    assert.equal(adminMe.body.applicationStatus, null);
    assert.equal(adminMe.body.phoneNumber.slice(0, 2), "09");
  });
});
