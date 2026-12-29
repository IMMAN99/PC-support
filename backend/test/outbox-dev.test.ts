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
    const res = await withHumanCheck(request(app.getHttpServer()).post("/api/auth/request-password-reset")).set("Origin", ORIGIN)
      .send({ email: "dev-admin@example.test", redirectTo: "http://127.0.0.1:5173/reset" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    await lastOutbox("dev-admin@example.test", "email", /reset/); // sent in the background, after the answer
    const box = await agent.get("/api/dev/outbox");
    assert.equal(box.status, 200);
    assert.ok(box.body.some((m: { recipient: string; channel: string }) => m.recipient === "dev-admin@example.test" && m.channel === "email"));
  });
});
