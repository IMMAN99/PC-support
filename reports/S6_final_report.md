# Poshtiban PC — final report (S6)

**Date:** 2026-10-20 · **Branch:** `dev` · **Stages:** S0–S6 of the approved implementation plan · Persian version: [`S6_final_report.fa.md`](S6_final_report.fa.md)

## 1. What exists now

| Part | State |
|---|---|
| Public website (`پشتیبان_رایانه.html`) | Honest copy (S1); online badge from the server; remote request, booking (office or technician visit) and tracking connected to the API (S5); no fake data |
| API (`backend/`) | NestJS + Prisma + PostgreSQL; sign-in with Better Auth; admins need TOTP; technician onboarding with documents and review (S3); customer requests, queue, one-active rule, escalation, appointments (S4); presence (S5); retention clean-up; append-only activity log |
| Portal (`portal/`) | Persian RTL app for technicians and admins: sign-up, application, review, queue, request handling, admins, activity log |
| Guides | Windows setup, portal walk-through, operations, manual test checklist, future hosting plan (planning only); the S6 ones in English and Persian |

Everything runs on `127.0.0.1` only. Nothing is online, bought or connected to a paid service.

## 2. Check results (2026-10-20)

| Check | Result | Notes |
|---|---|---|
| Backend tests (`npm test`) | **passed** 298 / 0 failed | incl. permission matrix over every route × 5 personas, 20-way claim race, upload checks, retention, presence, origin check, admin CLI |
| Backend type check | **passed** | |
| Portal unit tests | **passed** 7 / 0 | |
| Portal type check + build | **passed** | |
| Website build + CSS coverage | **passed** | |
| Website audit (`tools/audit.py`) | **passed** 131 / 0, run twice | F-11 (mobile header on scroll) and S4-03 (theme in a reopened tab) each failed once in S5 while other tests ran in parallel, then passed; they depend on timing |
| AI suites (contract, key lifecycle, evaluation, benchmark) | **passed** 4 / 4 | no live AI calls |
| End-to-end (`tools/portal_smoke.py`) | **passed** | sign-up → approval → available → website request → claim → resolve → website tracking «تمام شد» → sign-out → server-down case |
| Fresh install from a clean clone | **passed** (Linux) | `npm ci`, migrate, build, 296 tests at the time, portal build/tests, website build. It found the admin CLI problem fixed below |
| Fresh install on Windows | **not run** | No Windows computer here: manual test checklist A1–A2 |
| Backup → restore round trip | **passed** | `pg_dump` / `pg_restore` into a separate database: all tables and the activity-log protection restored |
| `npm audit` backend + portal | **passed** 0 known vulnerabilities | registry data as of 2026-10-20 |
| Security pass (plan §7) | **passed after 1 fix** | see §3 |
| Privacy pass | **passed with open decisions** | see §4 |
| Owner walk-throughs S2–S5, manual test checklist | **not run** | waiting for you |
| Load / many visitors at once | **not run** | not in scope |
| Independent security review | **not run** | recommended before going online |

## 3. Problems found and fixed in S6

| Problem | Fix | Commit |
|---|---|---|
| The plan promises origin checks, but only Better Auth's own routes had them; other cookie routes relied on `SameSite=Lax` alone | Writes carrying an untrusted `Origin` get 403; test added | `b482ee4` |
| API sent `X-Powered-By: Express` and no `nosniff` | Removed / added; test added | `b482ee4` |
| `npm run admin:create` with piped input exited **0 without creating the admin** (typing it in a terminal worked) | Buffered input; if input ends early it fails with exit 1; 2 tests added | (S6 final commit) |
| Booking checklist talked about bringing the device even for a technician visit | Visit wording (Q-S6-3) | `8ef33c3` |

## 4. Security and privacy summary

**In place (each covered by tests):** deny-by-default authorisation on every route; admins need TOTP; passwords hashed by the auth library; session cookie `HttpOnly` + `SameSite=Lax`; origin check on writes; mobile codes limited (6 digits, 5 minutes, 5 tries); rate limits on public endpoints; documents outside served folders, type checked by content, size limits, photo metadata removed, every admin view logged; customer contact visible only to the assigned technician and admins; public presence returns a number only; no secrets in the repository or the website file (`.env` never committed; checked in git history); activity log can't be edited.

**Data kept, and for how long:**

| Data | Where | How long |
|---|---|---|
| Customer name, mobile, address, notes | `service_request`, `request_event` | Erased 12 months after the request is closed; **open requests are never erased** (cancel stale ones) |
| Technician documents | `backend/storage/private` | 90 days after rejection/withdrawal; 12 months after leaving |
| Technician account and profile | database | Until deleted by request (manual) |
| Activity log, incl. IP addresses of sign-ins and website requests | `audit_log` | **No limit yet** — decision H-7 |
| Sign-in sessions (IP address, browser name) | `session` | Expire after 7 days; our clean-up job doesn't delete old rows |

## 5. Known limitations

1. Windows run, npm and Prisma downloads from inside Iran: **untested**.
2. No SMS or email is sent; codes and links are test messages (development mode).
3. Document review is **not** an official identity check; only synthetic sample documents were used.
4. Policy texts are **drafts**; there is no customer privacy notice beyond the line under the forms.
5. No account lock after many wrong passwords beyond rate limits.
6. PDF metadata is not removed (photos are cleaned).
7. Behind the local preview server, all website visitors share one rate-limit address; allowed origins are hard-wired to the local addresses (both listed in the hosting plan).
8. The activity log keeps IP addresses with no time limit; expired session rows are not deleted by our clean-up job.
9. Open requests are never erased automatically.
10. The website's AI troubleshooter is still the old local engine; the optional Gemini path sends text/images to Google if a user enters their own key.
11. Hidden features (plans, wallet/credits simulator, messenger row) remain in the code, switched off.
12. Two audit checks are timing-sensitive (F-11, S4-03).
13. Portal date and file pickers show the browser's language.
14. No load test, no independent security review, no testing with screen-reader users.

## 6. Your open decisions

| # | Decision | Where |
|---|---|---|
| D-1 | Run the manual test checklist and tell me which steps failed | `guides/manual-test.fa.md` |
| D-2 | Approve or change the policy drafts (terms, privacy, code of conduct), after legal review | `policies/`, project doc «Policy Drafts» |
| D-3 | How long to keep the activity log and its IP addresses | H-7 in the hosting plan |
| D-4 | Hosting decisions H-1 … H-7, only when you want to go online | `guides/future-hosting.fa.md` |
| D-5 | Start A-41 (real AI troubleshooter) | separate stage, plan in `docs/AI_model_evaluation_plan.md` |

## 7. Where A-41 (real AI) would start

The website already calls the AI through a provider-neutral contract with tested mocks (`assets/js/ai/`), and the evaluation tools and 25-case pilot exist (`tools/ai_eval`, `docs/AI_model_evaluation_plan.md`). A-41 would add a server-side AI endpoint in the API (key on the server only), run the benchmark on the candidate models, and replace the local engine after your approval of the results and any costs.
