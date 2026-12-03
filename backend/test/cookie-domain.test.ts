import "./cookie-env.js";
import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { lastOutbox, makeApp, ORIGIN, request, withHumanCheck } from "./helpers.js";

describe("one sign-in for the website and the portal sub-domain (COOKIE_DOMAIN)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });

  it("the session cookie is set for the parent domain", async () => {
    const phone = `0935${String(Date.now()).slice(-7)}`;
    await withHumanCheck(request(app.getHttpServer()).post("/api/auth/phone-number/send-otp")).set("Origin", ORIGIN).send({ phoneNumber: phone });
    const code = (await lastOutbox(phone, "sms")).body;
    const res = await request(app.getHttpServer()).post("/api/auth/phone-number/verify").set("Origin", ORIGIN).send({ phoneNumber: phone, code });
    assert.equal(res.status, 200);
    const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
    const session = cookies.find((c) => /session_token=/.test(c));
    assert.ok(session, JSON.stringify(cookies));
    assert.match(session!, /Domain=poshtiban\.example/i);
  });
});
