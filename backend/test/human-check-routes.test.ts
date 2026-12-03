import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { createHumanCheck, solveForTest } from "../src/human-check/human-check.js";
import { makeApp, ORIGIN, request, resetAll, usernameFor, PASSWORD, TEST_IP, withHumanCheck } from "./helpers.js";

describe("human check guards the public routes", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); await resetAll(); });
  after(async () => { await app.close(); });
  const post = (path: string) => request(app.getHttpServer()).post(path).set("Origin", ORIGIN);
  const signUpBody = { name: "کارشناس", email: "hc@example.test", username: usernameFor("hc@example.test"), password: PASSWORD, acceptTerms: true, acceptPrivacy: true };

  const routes: Array<[string, object, number]> = [
    ["/api/technicians/sign-up", signUpBody, 201],
    ["/api/requests", {}, 401],
    ["/api/requests/track", { code: "PC-ZZZZZZ", last4: "1234" }, 404],
  ];
  for (const [path, body, ok] of routes) {
    it(`${path}: no header gives 400 HUMAN_CHECK_FAILED`, async () => {
      const res = await post(path).send(body);
      assert.equal(res.status, 400);
      assert.match(JSON.stringify(res.body), /HUMAN_CHECK_FAILED/);
    });
    it(`${path}: a solved header passes the check, and it works only once`, async () => {
      const h = solveForTest(createHumanCheck(TEST_IP));
      assert.equal((await post(path).set("x-human-check", h).send(body)).status, ok);
      const again = await post(path).set("x-human-check", h).send(body);
      assert.equal(again.status, 400);
      assert.match(JSON.stringify(again.body), /HUMAN_CHECK_FAILED/);
    });
  }
  it("helper sends a fresh header each call", async () => {
    assert.equal((await withHumanCheck(post("/api/requests/track")).send({})).status, 404);
    assert.equal((await withHumanCheck(post("/api/requests/track")).send({})).status, 404);
  });
});
