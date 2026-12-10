// "Years of experience" must be a whole number: null, "", true, [] or "0x10" used to be saved as 0, 1 or 16 (audit F-17).
import "./env.js";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { INestApplication } from "@nestjs/common";
import { makeApp, ORIGIN, PROFILE, resetAll, signUpTechnician, verifyContact } from "./helpers.js";

describe("applicant profile: years of experience", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); await resetAll(); });
  after(async () => { await app.close(); });

  it("refuses anything but a whole number from 0 to 60", async () => {
    const agent = await signUpTechnician(app, "years@example.test");
    await verifyContact(agent, "years@example.test");
    const put = (yearsExperience: unknown) => agent.put("/api/applications/me/profile").set("Origin", ORIGIN).send({ ...PROFILE, yearsExperience });
    for (const bad of [null, "", true, false, [], "0x10", " 7 ", 5.5, -1, 61]) {
      const r = await put(bad);
      assert.equal(r.status, 400, `${JSON.stringify(bad)} answered ${r.status}`);
      assert.equal(r.body.message, "INVALID_YEARS");
    }
    assert.equal((await put(0)).status, 204);
    assert.equal((await put(12)).status, 204);
  });
});
