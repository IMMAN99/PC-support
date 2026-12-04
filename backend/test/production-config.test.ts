import "./env.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { config, productionProblems } from "../src/config.js";

const launch = { ...config, isDev: false, authRateLimit: true, baseUrl: "https://poshtiban.example", trustProxy: "loopback",
  trustedOrigins: ["https://poshtiban.example"], portalUrl: "https://poshtiban.example/portal", sms: { provider: "kavenegar", apiKey: "K", template: "t", param: "", base: "" }, smtpUrl: "smtps://u:p@mail.example:465", smtpFrom: "no-reply@poshtiban.example" };

describe("production start checks", () => {
  it("a fully configured launch has no problems", () => {
    assert.deepEqual(productionProblems(launch), []);
  });

  it("names every missing launch setting", () => {
    const p = productionProblems({ ...launch, baseUrl: "http://127.0.0.1:3000", trustedOrigins: ["http://127.0.0.1:8899"],
      portalUrl: "http://127.0.0.1:5173", sms: { ...launch.sms, provider: "outbox" }, smtpUrl: "" });
    for (const name of ["BETTER_AUTH_URL", "TRUSTED_ORIGINS", "PORTAL_URL", "SMS_PROVIDER", "SMTP_URL"]) {
      assert.ok(p.some((x) => x.startsWith(name)), `${name} missing from ${JSON.stringify(p)}`);
    }
  });

  it("development mode is never allowed to start as production", () => {
    assert.ok(productionProblems({ ...launch, isDev: true }).some((x) => x.startsWith("NODE_ENV")));
  });

  it("online, the rate limits must be on (AUTH_RATE_LIMIT=off is refused)", () => {
    assert.ok(productionProblems({ ...launch, authRateLimit: false }).some((x) => x.startsWith("AUTH_RATE_LIMIT")));
  });

  it("TRUST_PROXY must name the proxy, not trust every hop", () => {
    for (const v of ["true", "TRUE", "*", "0.0.0.0/0", "::/0", "loopback,0.0.0.0/0", "loopback, ::/0"]) assert.ok(productionProblems({ ...launch, trustProxy: v }).some((x) => x.startsWith("TRUST_PROXY")), v);
    assert.deepEqual(productionProblems({ ...launch, trustProxy: "127.0.0.1" }), []);
    assert.deepEqual(productionProblems({ ...launch, trustProxy: "loopback, 10.0.0.0/8" }), []);
  });
});
