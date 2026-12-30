# Going online later: hosting plan (S6, planning only)

**Nothing in this document has been bought, registered, connected or deployed.** It lists what putting Poshtiban PC online would need, the choices you will have to make, and the code changes that go with them. Every purchase, account and provider needs your explicit approval first. Persian version: [`future-hosting.fa.md`](future-hosting.fa.md).

Prices, providers and legal rules change. Anything marked **verify** must be checked at the time, with an adviser where it is legal.

## 1. What runs where

```
customer browser ──https──▶ poshtiban-domain        ─┐
technician / admin ─https──▶ portal.poshtiban-domain ─┤  reverse proxy (HTTPS, one machine)
                                                      ├─▶ website file (static)
                                                      ├─▶ portal files (static)
                                                      └─▶ /api ─▶ API (Node, 127.0.0.1:3000) ─▶ PostgreSQL
                                                                         └─▶ private documents folder
```

One server is enough at this size: the API, PostgreSQL and a reverse proxy (Caddy or nginx) that serves the two static sites and forwards `/api` to the API. The API keeps listening on `127.0.0.1` only; only the proxy is reachable from the internet.

## 2. Decisions you will need to make

| # | Decision | Options and trade-offs |
|---|---|---|
| H-1 | Where the server is | **Inside Iran:** usually reachable for customers when international links are slow or cut; payment in rial. **Outside Iran:** some providers refuse Iranian customers or payments; reachability from inside Iran can vary. **Verify** current conditions and data-storage rules before choosing. |
| H-2 | Server type | A small virtual server (VPS) you manage, or a provider with managed PostgreSQL and backups (less work, more cost). |
| H-3 | Domain | A `.ir` domain is registered through the national registry's resellers; a non-`.ir` domain through international registrars. **Verify** requirements and documents. |
| H-4 | SMS for mobile codes | An SMS gateway account (Iranian gateways for Iranian numbers). Costs per message. **Needs your approval and a purchase; none is connected.** Customers (Part B) and technicians both depend on it: every website request and customer sign-in needs an SMS code, so the site cannot take requests online without it. The code has one place to plug it in (the dev outbox is replaced). Budget for the limits: 3 codes per number and 10 per address per hour. |
| H-5 | Email | An SMTP service or the hosting provider's mail. Needed for email verification and password reset. |
| H-6 | AI troubleshooter (A-41) | A separate stage with its own evaluation plan (`docs/AI_model_evaluation_plan.md`). The provider key must stay on the server, never in the website file. |
| H-7 | Legal | Final privacy notice and terms (the drafts in `policies/`), a customer privacy notice, how long the activity log is kept, and any registration or trust badge that applies to Iranian websites. **Verify** with a legal adviser. |

## 3. Code and settings changes needed before going online

**Done (2026-10-28) and tested** — see [`launch.md`](launch.md) for how to set each one on the server; `tools/ops/rehearse_production.py` runs them together on a development computer. The table below is kept for the record.

| Item | Today (local) | Needed online |
|---|---|---|
| Allowed browser origins | Hard-wired to `127.0.0.1:8899` and `:5173` in `backend/src/config.ts` | Read from a setting (e.g. `TRUSTED_ORIGINS`) with the real website and portal addresses |
| Real visitor address for rate limits | The API uses the connection address, so behind a proxy every visitor looks the same | A "trusted proxy" setting so the API reads the visitor address the proxy passes on, only from that proxy |
| `NODE_ENV` | `development` (test messages visible) | `production` (test-message pages switched off; already supported) |
| `BETTER_AUTH_URL` | `http://127.0.0.1:3000` | The real `https://` address. Sign-in cookies then become secure-only. **Verify** after the switch |
| SMS and email | Written to the dev outbox | Sent through the providers from H-4/H-5 |
| Website → API address | Same origin through `preview_server.py` | Same origin through the reverse proxy (preferred), or `POSHTIBAN_API_BASE` at build time |
| Website → portal address (login menu) | Default `http://127.0.0.1:5173` when the site runs on `127.0.0.1`/`localhost` | Set `portalBase` in `window.POSHTIBAN_CONFIG` (the build script writes only `apiBase` today). Without it the login, «داشبورد» and «همکاری با ما» items stay hidden |
| Portal → API address | Vite forwards `/api` | The reverse proxy forwards `/api` |
| One site for sign-in | Website, portal and API on different local ports (cookies are shared between ports on `127.0.0.1`) | Website, portal and `/api` on **one domain** (or sub-domains of one parent domain). The sign-in cookie is not shared between the website and the portal, so staff sign-ins never reach the public site; a customer who is signed in on the website opens the portal through a one-time ticket (`/api/portal-link`, on both addresses; `BETTER_AUTH_URL` must be the website's address) and isn't asked for a second code. Decide the layout in H-3; then test sign-in on the website and the portal together |
| Security headers | API: `nosniff`; local servers only | Proxy adds HTTPS-only (HSTS), frame and content-security headers |
| Secrets | `backend/.env` on your computer | A new `BETTER_AUTH_SECRET` and database password on the server, never copied from development, never in git |

## 4. Before launch (checklist)

- [ ] All S6 checks pass on the server itself (`npm test`, audit, smoke).
- [ ] Customer panel (Part B): a real SMS provider is connected and tried with a real phone; the staff cookie does not reach the public site; a customer signed in on the website opens «داشبورد» and «خرید اعتبار» without a second code, and signing out on the website signs out the portal too; the customer session length is confirmed (built as the same sliding 7 days as staff, not the 30 days *(example)* in the spec).
- [ ] Fresh database with migrations; **no** sample data (`seed:demo` refuses production anyway); first admin created on the server; TOTP on.
- [ ] Automatic daily backup of the database **and** `storage/private`, copied off the server; one restore tested.
- [ ] Uptime check (a free external monitor or the provider's) that alerts you when the site or `/api/health` stops answering.
- [ ] Logs kept on the server for a fixed period (decide how long, H-7).
- [ ] An independent security review (someone who didn't build it) of sign-in, admin pages, uploads and the public forms.
- [ ] Policies approved and published; customer privacy notice linked from the forms.
- [ ] A rollback plan: keep the previous version and the last backup ready.

## 5. Suggested order

1. Decide H-1, H-2, H-3 → I prepare the code changes in §3 (on a branch, tested locally).
2. You buy the server and domain (your approval, your accounts).
3. Set up the server together: PostgreSQL, the API, the reverse proxy with HTTPS, backups, monitoring.
4. H-4/H-5 providers, then H-7 legal texts.
5. Soft launch with your own team as "customers", then open to the public.
