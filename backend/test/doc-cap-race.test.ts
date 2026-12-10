// The 10-document cap holds even when uploads arrive at the same moment: count-then-insert used to let 14 through (audit B-8).
import "./env.js";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { fixture, makeApp, ORIGIN, prisma, resetAll, signUpTechnician, verifyContact } from "./helpers.js";

describe("document cap under parallel uploads", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); await resetAll(); });
  after(async () => { await app.close(); });

  it("never stores more than the cap", async () => {
    const agent = await signUpTechnician(app, "race@example.test");
    const { userId } = { userId: (await prisma.user.findUniqueOrThrow({ where: { email: "race@example.test" } })).id };
    await verifyContact(agent, "race@example.test");
    const png = fixture("national-id-sample.png");
    const res = await Promise.all(Array.from({ length: config.maxDocumentsPerApplicant + 6 }, () =>
      agent.post("/api/applications/me/documents").set("Origin", ORIGIN).field("type", "certificate").attach("file", png, "id.png")));
    const stored = await prisma.technicianDocument.count({ where: { userId, deletedAt: null } });
    assert.ok(stored > 0, "uploads went through");
    assert.ok(stored <= config.maxDocumentsPerApplicant, `${stored} stored, statuses ${res.map((r) => r.status).join(",")}`);
  });
});
