import "./cookie-secure-env.js";
import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { createAdmin, makeApp, ORIGIN, PASSWORD, request } from "./helpers.js";

describe("session cookie over https (audit F-26)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });

  it("is Secure, HttpOnly and SameSite=Lax when BETTER_AUTH_URL is https", async () => {
    await createAdmin("secure@example.test", "Secure", PASSWORD);
    const res = await request(app.getHttpServer()).post("/api/auth/sign-in/email").set("Origin", ORIGIN).send({ email: "secure@example.test", password: PASSWORD });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const session = ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => /session_token=/.test(c));
    assert.ok(session);
    assert.match(session!, /;\s*Secure/i);
    assert.match(session!, /HttpOnly/i);
    assert.match(session!, /SameSite=Lax/i);
  });
});
