import "./cookie-secure-env.js";
import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { createAdmin, loginPost, makeApp, PASSWORD, request } from "./helpers.js";

describe("session cookie over https (audit F-26)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });

  it("is Secure, HttpOnly and SameSite=Lax when BETTER_AUTH_URL is https", async () => {
    await createAdmin("secure@example.test", "Secure", PASSWORD);
    const http = request(app.getHttpServer()), start = await loginPost(http, "start", { name: "secure@example.test" });
    const cookie = String(start.headers["set-cookie"]).split(";")[0]; // by hand: the test talks plain http, where a Secure cookie is not sent back
    const res = await loginPost(http, "prove", { way: "password", value: PASSWORD }).set("Cookie", cookie);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const session = ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => /session_token=/.test(c));
    assert.ok(session);
    assert.match(session!, /;\s*Secure/i);
    assert.match(session!, /HttpOnly/i);
    assert.match(session!, /SameSite=Lax/i);
  });
});
