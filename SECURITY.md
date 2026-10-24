# Security and privacy notes

This repository contains a browser-side website, a local API (`backend/`, NestJS + PostgreSQL + Better Auth) and a portal (`portal/`). Nothing is deployed; everything runs on `127.0.0.1`. HTML and JavaScript delivered to a browser are public to that browser's user; they cannot keep embedded credentials confidential.

## Important limitations

- A visitor's AI key (for the service they pick in the AI settings) is held only in page memory. It is not written to `localStorage`, `sessionStorage`, IndexedDB, or another persistent store, and is cleared when the page reloads. The page sends it only to the chosen service's `https` address, in a header (`Authorization: Bearer`, or `x-api-key` for Claude) rather than the URL; this reduces URL leakage but does not make a browser-held key secret. Same-origin scripts (including third-party scripts the source page loads from CDNs), browser extensions, and a compromised page may access it; before going online, serve only the offline build or pin and self-host those scripts. Never commit a real key or use a privileged production key in this front end.
- For a legacy key from an earlier version, the page checks only whether the storage key name exists. It never reads or uses the saved value. The user is asked before it is removed; declining leaves it stored but ignored. Deletion occurs only after the explicit removal choice.
- When a visitor's own AI key is used, diagnostic text or image content is sent from the browser to the service they chose (OpenAI, Anthropic, OpenRouter, Google or an address they typed). Because any `https` address can be chosen, the page's future Content-Security-Policy must allow `connect-src https:`. Do not submit sensitive personal, customer, or confidential data unless the data owner and applicable privacy requirements permit it.
- Booking and remote-support requests are stored by the local API, not in the browser; the page keeps only the theme choice in `localStorage` and removes older request and credit keys at start. Customer name, mobile, address and free text are erased 12 months after a request closes; inactive customer accounts after 12 months.
- Customers sign in with a 6-digit SMS code (Better Auth phone-number plugin). Numbers that belong to technicians or admins can never sign in this way (they need password + TOTP); codes are limited to 3 per number and 10 per address per hour. No SMS provider is connected: codes are written to a development outbox.
- **Never run the API with `NODE_ENV=development` on a public server.** Development mode exposes the test-message pages (`/api/dev/outbox`), which can reveal sign-in codes. Production mode switches them off.
- Admin access needs the admin role and TOTP, enforced on the server; technician work needs an approved application. Every view of a customer's contact details and every admin action is written to an append-only audit log.
- `backend/.env` holds the database password and `BETTER_AUTH_SECRET`; it is ignored by Git. Use new secrets on any server; never copy development secrets.

## Reporting a vulnerability

Do not post credentials, personal data, or an exploitable vulnerability in a public issue. After the repository is created, the owner should enable GitHub private vulnerability reporting or provide another private contact route. If a credential is ever exposed, revoke/rotate it immediately; deleting the current file does not remove it from Git history.
