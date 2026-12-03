import "./proxy-env.js";
import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { createHumanCheck, solveForTest } from "../src/human-check/human-check.js";
import { makeApp, request } from "./helpers.js";

describe("behind the reverse proxy (TRUST_PROXY, TRUSTED_ORIGINS)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });

  // Behind the proxy the visitor's address is the forwarded one, and the puzzle is bound to it.
  const track = (ip: string, origin = "https://poshtiban.example") => request(app.getHttpServer()).post("/api/requests/track")
    .set("x-human-check", solveForTest(createHumanCheck(ip))).set("Origin", origin).set("X-Forwarded-For", ip).send({ code: "PC-ZZZZZZ", last4: "1234" });

  it("rate limits count each visitor, not the proxy", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await track("203.0.113.7")).status);
    assert.deepEqual(codes, [...Array(10).fill(404), 429]);
    assert.equal((await track("203.0.113.8")).status, 404); // another visitor is not blocked
  });

  it("writes are allowed from the configured site addresses only", async () => {
    assert.equal((await track("203.0.113.9", "https://portal.poshtiban.example")).status, 404);
    const local = await track("203.0.113.9", "http://127.0.0.1:8899");
    assert.equal(local.status, 403);
    assert.equal(local.body.message, "ORIGIN_NOT_ALLOWED");
  });
});
