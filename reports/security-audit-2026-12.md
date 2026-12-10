# Security audit and hardening — 2026-12-07

Branch `security/hardening-2026-12`, from `dev` at `e6dac49`. Local only; nothing is deployed.

## 1. Summary

- **Overall risk: Medium.** No Critical or High finding.
- 17 problems were fixed, one commit each, each with a test that fails before its fix and passes after. Backend: 1245 of 1246 passed in the full run; the one failure was `search-audit.test.ts` expecting the old NUL message, updated in `03c979d` and passing (15/15). Portal: 363 of 363 and the build passes. `tools/audit.py`: 196 PASS, 0 FAIL. `npm audit --audit-level=high` passes in both.
- What remains is either Medium by design or waiting for your approval or for hosting. The main items are the cookie shared with the public site, the database role that owns the audit log, and sign-up revealing existing emails.

## 2. Fixed

| ID | Item | Problem | Fix | Commit | Test that proves it |
|---|---|---|---|---|---|
| A-1 | 1 | Password reset revealed registered emails by timing: 1218 ms for a known email vs 9 ms for an unknown one with a slow mail server. | Reset and verification mails are sent in the background; a failure is logged without the address. | `9195eed` | `backend/test/reset-timing.test.ts` |
| A-3 (SA-11) | 8 | Technician sign-up had no daily cap: about 7,000 accounts and mails a day from one address. | At most 20 per address and 300 overall per 24 h (429). | `d9644d9` | `backend/test/signup-cap.test.ts`; red shown on the parent commit |
| B-2 (F-15) | 5 | 13 routes answered 500 for no body, `null` or `[]`, including anonymous `/requests/track`. | A global body pipe hands those routes `{}` instead. | `ecadee7` | `backend/test/body-shape.test.ts` |
| C-7 | 9 | The 403 `ORIGIN_NOT_ALLOWED` reply had no `Cache-Control: no-store`. | The header is now set before the origin check. | `38d7ab2` | `presence.test.ts` "refuses writes from untrusted browser origins" |
| B-3 (F-17) | 5 | Years of experience saved `null`, `""`, `true` and `[]` as 0 or 1, and `"0x10"` as 16. | Only a JSON number from 0 to 60 is accepted. | `897df61` | `backend/test/profile-years.test.ts` |
| B-5a | 5 | A NUL character in any text field crashed PostgreSQL with a 500. | Refused with 400 `NUL_CHARACTER` in the global body pipe. | `3394dcf` | `body-shape.test.ts` "text holding a NUL character…" |
| B-5b | 5 | An appointment time of year −1 crashed with a 500; year +275760 was stored. | Only times from yesterday to two years ahead are accepted (409). | `6183a41` | `requests.test.ts` "appointment needs kind and time…" |
| A-13 | 8, 12 | Uploads, buffered in memory at up to 10 MB each, had only the general limit of 120 per minute. | 10 per minute per address on both upload routes, checked before the file is read. | `1f6d7a7` | `backend/test/upload-rate.test.ts` |
| B-8 | 12 | 16 parallel uploads all got past the 10-document cap. | Count and insert run in one transaction under a per-applicant advisory lock. | `131f7ed` | `backend/test/doc-cap-race.test.ts` |
| B-9 (F-06) | 12 | A failed audit write deleted the file of a change request that had already been saved. | The audit write now runs after the cleanup `try`. | `122c3f3` | `change-requests.test.ts` "a failed audit write after the row is saved…" |
| B-10 (SA-15) | 3 | The request detail returned the internal `customerId` and `assigneeId`. | Both are left out; the portal never used them. | `4a755c8` | `requests.test.ts` (asserts the internal fields are absent) |
| B-11 (SA-21) | 8 | Cancelling and re-asking for leave was unlimited. | At most 20 leave requests per technician per 24 h (429). | `980c0b5` | `leave.test.ts` "at most 20 requests per technician per 24 hours…" |
| A-11 | 13 | Production accepted a plain `smtp://` mail URL, so reset links could travel in clear text. | `smtps://`, or `smtp://…?requireTLS=true`, is required. | `c7ebede` | `production-config.test.ts` "mail must travel encrypted…" |
| A-12 | 13 | `NODE_ENV=development` online skipped every launch check and exposed the dev outbox, where anyone could read any number's code. | Development on an https address is checked like production, so it refuses to start. | `644ed43` | `production-config.test.ts` "development mode with an https address…" |
| A-10 / C-2 (F-10) | 9, 13 | Caddy's bare `log` recorded reset and verification tokens from the URL and the Referer. | A shared `access_log` snippet replaces the token with `REDACTED`. | `d3e255a` | `backend/test/caddy-logs.test.ts` (not run against a real Caddy) |
| C-6 | 1 | `/reset?token=…` stayed in the address bar and the browser history. | The token is read once, then the URL is replaced with `/reset`. | `612830c` | `portal/src/test/reset-token.test.tsx` |
| B-12 (F-22) | 5 | The portal's new-request form sent no retry key, so a retry after a lost reply made a second request. | One `clientKey` is sent per filled form. | `1a021de` | `customer.test.tsx` "a retry after a lost answer sends the same clientKey…" |

## 3. Still risky

| ID | Severity | Problem | Why not fixed | Recommended fix |
|---|---|---|---|---|
| A-5 (F-03) | Medium | `guides/launch.md:90` sets `COOKIE_DOMAIN`, so the staff session cookie also goes to the public site and every sibling subdomain. The site's CSP is the looser one. | Needs your approval: it changes sign-in across the site and the portal. | Drop `COOKIE_DOMAIN` so each host gets its own cookie, or keep the shared cookie for customers only. |
| B-1 | Medium | The app's database role owns the database. It can turn off the audit log's append-only trigger and delete audit rows; the agent proved this on its test database. `launch.md:51-52` sets up production the same way. | Needs hosting, and a change to migrations and grants. | Two roles: an owner that runs migrations, and an app role with only DML rights and no trigger or DDL rights on `audit_log`. |
| A-2 (F-27) | Medium | Sign-up answers 409 `EMAIL_IN_USE`, or 400 for a taken username, which reveals existing accounts. | Your product choice; it changes the sign-up flow. | Always answer 201, and email the owner of an existing address. |
| C-1 (F-03 CSP) | Medium | The site's CSP has `connect-src 'self' https:`, so an injected script could send data to any https host. | By design: visitors choose their own AI provider. | Allow-list the known providers and drop the custom URL, or keep it and accept the risk. |
| A-14 | Low | 2FA and password locks reset every 15 minutes, allowing about 960 TOTP guesses a day per account once the password is known. | Changes a sign-in rule users can notice. | Lock for 24 h after N locks in a day; Better Auth `accountLockout` 5 tries per hour. |
| A-4 (F-11c) | Low | A new admin keeps the password another admin typed, and whoever signs in first can enrol TOTP. | Needs a schema change. | A `mustChangePassword` flag, or send the new admin a reset link instead. |
| A-8 | Low | scrypt N=2^14, r=16, p=1 is below the OWASP minimum, and the hash compare is not constant-time. | Auth change, plus re-hashing on sign-in. | A custom `password.hash/verify` with N=2^17, r=8, p=1 and `timingSafeEqual`. |
| A-9 | Low | SMS codes, email OTPs and reset tokens are stored readable in the `verification` table, for 5 to 60 minutes. | The phone plugin has no hashing option. | `emailOTP({ storeOTP: "hashed" })`; ask upstream for phone code hashing. |
| A-6 (CR-06) | Low | A staff number's fake SMS delay starts at 50 ms, while a real send takes hundreds of ms. | Needs a real SMS provider to measure. | Send every code in the background, or seed the delay from config. |
| A-7 (CR-26) | Low | The admin branch of the request detail does not re-check "banned" in the database. Not exploitable: the session hook already ends a banned user's sessions. | No test can fail before a fix. | Call `canDoTechWork` for any admin in `actor()`. |
| B-4 (F-17) | Low | Request category is free text, not checked against the topic list. | The site's in-person booking sends several services joined into one string, so a check would break it. | Decide the category format, then validate it. |
| B-7 (F-04) | Low | A PDF with JavaScript inside a compressed stream is accepted. Mitigated: files are served with `CSP: sandbox`, `nosniff` and as attachments. | Needs a PDF parser, which is a new dependency. | Approve a parser, or refuse PDFs and accept images only. |
| C-3 (PF-12) | Low | The portal's `index.html` is served without `Cache-Control`. | No Caddy binary here to test the header placement. | `header Cache-Control "no-cache"` on the portal fallback. |
| C-4 (SA-13) | Low | Two dead test-only AI scripts ship in the page. | Removing them also changes the smoke checks S-11 and S-12, which needs your yes. | Load them in tests only. |
| C-5 | Low | `style-src 'unsafe-inline'` on both CSPs. | Inline styles are used across the site. | Hash or move the inline styles. |
| — | Info | `npm audit`: 0 High or Critical. The backend has 2 Moderate advisories in the dev-only `@nestjs/cli` (minimatch). | An upgrade needs your approval. | Upgrade `@nestjs/cli` when convenient. |

## 4. Checked and OK

1. **Auth and sessions.** Sign-in gives the same 401 body for an unknown email and a wrong password, with no timing gap (95–98 ms). Admin TOTP is required, and "trust this device" is forced off (`auth.ts:153`). Backup codes work once. The customer code is 6 digits, lasts 5 minutes, allows 5 tries and works once (`customers-auth.test.ts`). A reset link works once and lasts 60 minutes, and a reset ends all sessions. Staff sessions end at 24 h (`admin-tech.test.ts`). Sign-out ends the session on the server (`auth-flow.test.ts`).
2. **Secrets.** Git tracks only `backend/.env.example`. A full `git log -p --all` scan (474 commits) found no real key: the matches are a wasm base64 run, a TOTP test fixture and the throwaway CI database password. The portal `dist` and the site bundle contain no secrets and no source maps. The visitor's AI key lives only in the page closure (`app.js:74`) and is sent only to the AI provider. No backend route or table holds it. gitleaks and trufflehog are not installed; the scan used regex and entropy checks.
3. **Database.** All raw SQL is parameterised or built from constants. IDOR probes as another user got 404 or 403 on every id route. Mass-assignment probes found nothing.
4. **Password hashing.** Better Auth scrypt with a random salt (parameters noted in A-8). The TOTP secret and backup codes are stored encrypted. No password, code or token is written to logs or the audit log.
5. **Validation.** Typed checks in each handler; unknown fields are ignored and none can set role, status or owner. There are no money or credit fields on the server.
6. **XSS, SQL injection, CSRF.** No user or AI-model text reaches `innerHTML` unescaped. The portal has no `dangerouslySetInnerHTML`. Cross-site writes are refused with 403, and the cookie is `SameSite=Lax`. A missing Origin header is allowed on purpose, for non-browser clients (`presence.test.ts:54`).
7. **Admin routes.** `permissions.test.ts` "covers every route registered in the app" checks 83 routes against 9 personas, deny by default. Admin routes need TOTP. The dev outbox exists only in development (`outbox-prod.test.ts`). There is no Swagger.
8. **Rate limiting.** Login, codes, reset, forms and, after this audit, uploads and sign-up all have limits (agent A's table). The limits are kept in memory, which is fine for a single API process.
9. **Headers.** The Caddyfile sets CSP, HSTS, `nosniff`, `frame-ancestors 'none'`, Referrer-Policy, COOP and CORP. The API sends `nosniff` and `no-store`. [not checked] live Caddy responses.
10. **CORS.** An untrusted origin gets no `Access-Control-Allow-Origin`, and there is no `*` with credentials (agent C's probe).
11. **Cookies.** With an https base URL: `HttpOnly; Secure; SameSite=Lax; Path=/` and the `__Secure-` prefix (`cookie-secure.test.ts`, plus the probe). The 2FA cookie lasts 10 minutes. Domain: see A-5.
12. **Uploads.** Type is checked by content, not by extension. Files over 10 MiB get 413. Stored names are random UUIDs, the original name is never used in a path, and storage is outside every web root. Downloads carry `CSP: sandbox`, `nosniff` and `attachment` for PDF.
13. **Debug.** Error bodies have no stack trace (QuietErrors). There is no Swagger, and no source maps are served.
14. **Packages.** `npm audit --audit-level=high` passes in both `backend/` and `portal/`. CI runs both audits, and its actions are pinned by SHA.

Earlier audits:
- From 2026-12-01: F-01, F-02, F-07, F-08, F-09, F-11a, F-11b, F-24, F-25, F-26 and SA-23 are fixed. F-03, F-27, F-11c and CR-06 are still open (section 3). F-04 is partly fixed (B-7).
- From November and October: their security items that were still open were carried into the 2026-12-01 audit. S-01 `connect-src https:` stays by design (C-1). Their other items were not re-checked one by one.

## 5. Actions only you can do

- **Rotate keys:** none. No real secret was found in the code, the bundles or the history.
- **Decide:**
  - A-5: drop `COOKIE_DOMAIN`.
  - A-2: same reply for sign-up whether or not the email exists.
  - A-14: longer lock after repeated 2FA locks.
  - A-4: force a new admin to set their own password (schema change).
  - A-8: stronger password hashing.
  - B-4: the category format.
  - B-7: a PDF parser dependency.
  - C-4: removing the dead AI scripts.
  - C-1: CSP for custom AI providers.
- **Approve upgrades:** `@nestjs/cli`, for 2 Moderate, dev-only advisories.
- **At hosting time:**
  - Create separate database owner and app roles (B-1).
  - Run `caddy validate` on `deploy/Caddyfile` and check the live headers and the redacted access log.
  - Set `SMTP_URL=smtps://…`, keep `NODE_ENV=production`, and leave `COOKIE_DOMAIN` unset if you accept A-5.
