// The access log must not keep password-reset or email-verification tokens: they travel in the URL (audit F-10).
// Reads deploy/Caddyfile and applies its log filters (RE2 patterns, also valid in JS) to real link shapes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const caddy = readFileSync(new URL("../../../deploy/Caddyfile", import.meta.url), "utf8");

describe("Caddy access logs", () => {
  it("every site logs through the token filter, never a bare `log`", () => {
    assert.doesNotMatch(caddy, /^\s*log\s*$/m, "a bare `log` writes the full URI");
    assert.equal((caddy.match(/^\s*import access_log\s*$/gm) ?? []).length, (caddy.match(/^\S+\.\{\$SITE_DOMAIN\}|^\{\$SITE_DOMAIN\}/gm) ?? []).length, "each site block imports access_log");
  });

  it("the filter removes reset and verification tokens from the URI and the Referer", () => {
    const rules = [...caddy.matchAll(/^\s*request>(uri|headers>Referer) regexp (\S+) (\S+)\s*$/gm)];
    assert.deepEqual(rules.map((r) => r[1]).sort(), ["headers>Referer", "uri"]);
    for (const [, , pattern, replacement] of rules) {
      const scrub = (s: string) => s.replace(new RegExp(pattern, "g"), replacement.replace(/\$\{(\d+)\}/g, "$$$1"));
      for (const url of ["/api/auth/reset-password/AbCdEf123456?callbackURL=https%3A%2F%2Fportal.x%2Freset", "/reset?token=AbCdEf123456",
        "/api/auth/verify-email?token=eyJAbCdEf123456.x.y&callbackURL=%2Fverify", "/verify-email?callbackURL=%2Fverify&token=AbCdEf123456"])
        assert.doesNotMatch(scrub(url), /AbCdEf123456/, `${pattern} left the token in ${scrub(url)}`);
      assert.equal(scrub("/api/map/search?q=%D8%A2&lat=35.7&lng=51.4"), "/api/map/search?q=REDACTED&lat=REDACTED&lng=REDACTED", "a home's place never stays in the log");
      assert.equal(scrub("/api/requests/track?code=PC-ABC123"), "/api/requests/track?code=PC-ABC123", "other URLs are untouched");
    }
  });
});
