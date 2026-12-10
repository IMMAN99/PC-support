// Uploads are held in memory (up to 10 MB each), so they get a tight limit of their own: 10 per minute per address,
// checked before the file is read (audit A-13). The general limit alone allowed 120.
import "./ratelimit-env.js";
import "./env.js";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { INestApplication } from "@nestjs/common";
import { makeApp, ORIGIN, resetAll, signUpTechnician, verifyContact } from "./helpers.js";

describe("upload rate limit", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); await resetAll(); });
  after(async () => { await app.close(); });

  it("the 11th upload in a minute is refused before it is read", async () => {
    const agent = await signUpTechnician(app, "uploads@example.test");
    await verifyContact(agent, "uploads@example.test");
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await agent.post("/api/applications/me/documents").set("Origin", ORIGIN).field("type", "national_id")).status);
    assert.deepEqual(codes, [...Array(10).fill(400), 429]);
  });
});
