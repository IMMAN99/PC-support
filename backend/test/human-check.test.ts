import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { createHumanCheck, solveForTest, verifyHumanCheck } from "../src/human-check/human-check.js";
import { makeApp, request } from "./helpers.js";

const fails = (h: string | undefined) => assert.throws(() => verifyHumanCheck(h), /HUMAN_CHECK_FAILED/);
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const sign = (c: string) => createHmac("sha256", config.authSecret).update(c).digest("hex");

describe("human check (proof of work)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });

  it("issues_signed_puzzle", () => {
    const p = createHumanCheck();
    assert.equal(p.algorithm, "SHA-256");
    assert.equal(p.maxNumber, 50);
    assert.match(p.salt, /^expires=\d+&[0-9a-f]{32}$/);
    assert.match(p.challenge, /^[0-9a-f]{64}$/);
    assert.match(p.signature, /^[0-9a-f]{64}$/);
  });
  it("accepts_solved", () => { verifyHumanCheck(solveForTest(createHumanCheck())); });
  it("rejects_other_address", () => {
    const h = solveForTest(createHumanCheck("203.0.113.5"));
    assert.throws(() => verifyHumanCheck(h, "198.51.100.7"), /HUMAN_CHECK_FAILED/);
    verifyHumanCheck(h, "203.0.113.5");
  });
  it("rejects_bad_signature", () => {
    const p = createHumanCheck();
    fails(solveForTest({ ...p, signature: "0".repeat(64) }));
  });
  it("rejects_wrong_number", () => {
    const p = createHumanCheck();
    const h = JSON.parse(Buffer.from(solveForTest(p), "base64").toString());
    fails(b64({ ...h, number: h.number + 1 }));
  });
  it("rejects_expired", () => {
    const salt = `expires=${Math.floor(Date.now() / 1000) - 10}&${"ab".repeat(16)}`;
    const challenge = sha(salt + 3);
    const p = { algorithm: "SHA-256" as const, challenge, salt, maxNumber: 50, signature: sign(challenge) };
    fails(solveForTest(p));
  });
  it("rejects_garbage_header", () => {
    for (const h of [undefined, "", "!!!notbase64", b64("str"), b64(null), b64({}), b64({ number: "x" }), Buffer.from("{bad").toString("base64"), b64([1])]) fails(h);
  });
  it("rejects_reuse", () => {
    const h = solveForTest(createHumanCheck());
    const r = [h, h].map((x) => { try { verifyHumanCheck(x); return true; } catch { return false; } });
    assert.equal(r.filter(Boolean).length, 1);
  });
  it("endpoint_returns_puzzle", async () => {
    const r = await request(app.getHttpServer()).get("/api/human-check");
    assert.equal(r.status, 200);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.body.algorithm, "SHA-256");
  });
});
