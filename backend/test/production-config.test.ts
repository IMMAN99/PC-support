import "./env.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tableOwnerProblem } from "../src/db-owner.js";
import { config, mustPassLaunchChecks, productionProblems } from "../src/config.js";

const launch = { ...config, isDev: false, authRateLimit: true, baseUrl: "https://poshtiban.example", trustProxy: "loopback",
  trustedOrigins: ["https://poshtiban.example"], portalUrl: "https://poshtiban.example/portal", sms: { provider: "kavenegar", apiKey: "K", template: "t", param: "", base: "" }, smtpUrl: "smtps://u:p@mail.example:465", smtpFrom: "no-reply@poshtiban.example",
  paymentGateway: "zarinpal" as const, zarinpalMerchantId: "merchant" };

describe("production start checks", () => {
  it("a fully configured launch has no problems", () => {
    assert.deepEqual(productionProblems(launch), []);
  });

  it("mail must travel encrypted: smtps://, or smtp:// with requireTLS=true (audit A-11)", () => {
    const smtp = (smtpUrl: string) => productionProblems({ ...launch, smtpUrl }).some((p) => p.startsWith("SMTP_URL"));
    assert.equal(smtp("smtp://u:p@mail.example:25"), true, "plain smtp could be downgraded to clear text");
    assert.equal(smtp("smtp://u:p@mail.example:587?requireTLS=false"), true);
    assert.equal(smtp("smtp://u:p@mail.example:587?requireTLS=true"), false);
    assert.equal(smtp("smtps://u:p@mail.example:465"), false);
  });

  it("development mode with an https address is checked like production, so it refuses to start (audit A-12)", () => {
    // NODE_ENV=development serves the outbox (anyone signed in could read any number's code); online that must never start.
    assert.equal(mustPassLaunchChecks({ ...config, isDev: true, baseUrl: "https://poshtiban.example" }), true);
    assert.ok(productionProblems({ ...launch, isDev: true }).some((p) => p.startsWith("NODE_ENV")));
    assert.equal(mustPassLaunchChecks({ ...config, isDev: true, baseUrl: "http://127.0.0.1:3000" }), false, "local development still starts");
    assert.equal(mustPassLaunchChecks({ ...config, isDev: false }), true);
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

  it("a sign-in cookie shared with the public website is refused", () => {
    assert.ok(productionProblems({ ...launch, cookieDomain: "poshtiban.example" }).some((x) => x.startsWith("COOKIE_DOMAIN")));
  });

  it("a database user that owns the tables is reported", async () => {
    assert.match((await tableOwnerProblem())!, /^DATABASE_URL/); // the test database has one user, like local development
  });

  it("TRUST_PROXY must name the proxy, not trust every hop", () => {
    for (const v of ["true", "TRUE", "*", "0.0.0.0/0", "::/0", "loopback,0.0.0.0/0", "loopback, ::/0"]) assert.ok(productionProblems({ ...launch, trustProxy: v }).some((x) => x.startsWith("TRUST_PROXY")), v);
    assert.deepEqual(productionProblems({ ...launch, trustProxy: "127.0.0.1" }), []);
    assert.deepEqual(productionProblems({ ...launch, trustProxy: "loopback, 10.0.0.0/8" }), []);
  });
});
