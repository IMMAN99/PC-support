// A write with no body, `null` or an array as its body is answered like an empty form (400 or a normal reply), never a crash (500) (audit F-15).
import "./env.js";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, customerAgent, makeApp, ORIGIN, REMOTE_REQUEST, request, resetAll, withHumanCheck } from "./helpers.js";

describe("request body shape", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); await resetAll(); });
  after(async () => { await app.close(); });

  it("anonymous tracking without a body does not crash", async () => {
    const r = await withHumanCheck(request(app.getHttpServer()).post("/api/requests/track")).set("Origin", ORIGIN);
    assert.ok(r.status < 500, `answered ${r.status}`);
  });

  it("admin and customer writes with no body, null or [] do not crash", async () => {
    const admin = (await adminWithTotp(app)).agent;
    const customer = (await customerAgent(app)).agent;
    for (const [agent, method, path] of [[admin, "post", "/api/admin/audit/search"], [customer, "patch", "/api/customer/me"], [customer, "post", "/api/customer/devices"]] as const) {
      for (const body of [undefined, "null", "[]"]) {
        const req = (agent as any)[method](path).set("Origin", ORIGIN);
        const r = body === undefined ? await req : await req.set("Content-Type", "application/json").send(body);
        assert.ok(r.status < 500, `${method} ${path} body ${body ?? "none"} answered ${r.status}`);
      }
    }
  });

  it("text holding a NUL character is a bad request, not a database crash", async () => {
    const c = await customerAgent(app);
    const r = await withHumanCheck(c.agent.post("/api/requests")).set("Origin", ORIGIN).send({ ...REMOTE_REQUEST, name: "\u0000nul" });
    assert.equal(r.status, 400); assert.equal(r.body.message, "NUL_CHARACTER");
    const nested = await c.agent.patch("/api/customer/me").set("Origin", ORIGIN).send({ address: { line: "a\u0000b" } });
    assert.equal(nested.status, 400);
  });

  it("addresses with a NUL character or a repeated value are bad requests, not crashes", async () => {
    const admin = (await adminWithTotp(app, "address@example.test")).agent;
    const customer = (await customerAgent(app)).agent;
    const anonymous = request.agent(app.getHttpServer());
    for (const [agent, path] of [[anonymous, "/api/payments/callback?Authority=%00"], [customer, "/api/customer/requests/%00"], [admin, "/api/admin/credits/%00"], [admin, "/api/admin/debts/%00"],
      [admin, "/api/admin/requests?customerUsername=%00"], [admin, "/api/admin/credits?q=aaa&q=bbb"], [admin, "/api/admin/jobs?technicianId=a&technicianId=b"]] as const)
      assert.equal((await agent.get(path)).status, 400, path);
    assert.equal((await anonymous.get("/api/payments/callback?Authority=unknown&Status=NOK")).status, 302);
  });
});
