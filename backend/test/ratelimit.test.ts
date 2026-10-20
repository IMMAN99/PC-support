import "./ratelimit-env.js";
import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { createAdmin, makeApp, ORIGIN, PASSWORD, request, resetAll } from "./helpers.js";

describe("rate limiting", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); await resetAll(); await createAdmin("rl@example.test", "RL", PASSWORD); });
  after(async () => { await app.close(); });

  it("repeated sign-in attempts are slowed down (429)", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await request(app.getHttpServer()).post("/api/auth/sign-in/email").set("Origin", ORIGIN)
        .send({ email: "rl@example.test", password: "wrong-password-123" });
      codes.push(res.status);
    }
    assert.ok(codes.includes(429), `codes: ${codes}`);
  });

  it("technician sign-up allows 5 attempts per minute per address", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await request(app.getHttpServer()).post("/api/technicians/sign-up").set("Origin", ORIGIN).send({})).status);
    assert.deepEqual(codes, [400, 400, 400, 400, 400, 429]);
  });

  it("tracking allows 10 lookups per minute per address", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await request(app.getHttpServer()).post("/api/requests/track").set("Origin", ORIGIN).send({ code: "PC-ZZZZZZ", last4: "1234" })).status);
    assert.deepEqual(codes, [...Array(10).fill(404), 429]);
  });
});
