import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, lastOutbox, makeApp, ORIGIN, request, resetAll as resetUsers, withHumanCheck } from "./helpers.js";

describe("dev outbox in development", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); await resetUsers(); });
  after(async () => { await app.close(); });

  it("captures a password-reset email instead of sending it", async () => {
    const { agent } = await adminWithTotp(app, "dev-admin@example.test");
    const lost = request.agent(app.getHttpServer());
    await lost.post("/api/auth/reset/start").set("Origin", ORIGIN).send({ name: "dev-admin@example.test" });
    const res = await withHumanCheck(lost.post("/api/auth/reset/send")).set("Origin", ORIGIN).send({ way: "email" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    await lastOutbox("dev-admin@example.test", "email", /کد/); // sent in the background, after the answer
    const box = await agent.get("/api/dev/outbox");
    assert.equal(box.status, 200);
    assert.ok(box.body.some((m: { recipient: string; channel: string }) => m.recipient === "dev-admin@example.test" && m.channel === "email"));
  });
});
