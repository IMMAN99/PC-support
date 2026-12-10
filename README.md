# پشتیبان پی‌سی · Poshtiban PC

Persian-language, right-to-left single-page front end for general PC guidance, with a local API (`backend/`) and a technician/admin portal (`portal/`). Everything runs on `127.0.0.1` only: **nothing is deployed, and there is no payment processor or remote-support connection** (technicians connect with AnyDesk or DorsanDesk themselves).

Poshtiban PC is planned as an "Uber for computer help": a customer tries the free AI troubleshooter first, then gets a fixed-price remote fix from a vetted technician (mostly freelancers paid per job), then in-person help in Tehran if needed. The service runs inside شرکت فنی مهندسی پویندگان فرانگر (Pioneer of Future Network Engineering Co.). Status: **prototype, not launched**.

## Repository map

| Path | What it holds |
| --- | --- |
| `پشتیبان_رایانه.html`, `assets/` | The public website (Persian RTL, English toggle): page source, styles, scripts, fonts, images |
| `backend/` | API: NestJS + Prisma 7 + PostgreSQL + Better Auth |
| `portal/` | Customer, technician and admin portal: React 19 + Vite |
| `policies/` | Legal texts (customer texts lawyer-reviewed; technician texts are drafts) |
| `guides/` | Setup (Windows, macOS, Linux), portal walk-through, operations, manual tests, hosting and launch runbooks (English and Persian) |
| `deploy/` | Caddy config, systemd unit, backup and restore scripts |
| `tools/` | Build script for the site, browser audit, AI guide tests, smoke tests |
| `plans/` | Open motion-polish plans for the website |
| `reports/` | The December 2026 security audit |
| `DESIGN.md` | Locked design rules; read before any UI change |

## Documentation

- Contributing: [`CONTRIBUTING.md`](CONTRIBUTING.md) · Security and reporting a problem: [`SECURITY.md`](SECURITY.md) · Code of conduct: [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)
- Setup: [`guides/setup-windows.md`](guides/setup-windows.md), [`guides/setup-macos.md`](guides/setup-macos.md), [`guides/setup-linux.md`](guides/setup-linux.md)
- Launch: [`guides/launch.md`](guides/launch.md) / [`launch.fa.md`](guides/launch.fa.md)

## Source and generated files

- **`پشتیبان_رایانه.html`** — editable page markup and source of truth. Since QA-1 its script lives in **`assets/js/site/`** (`app.js` the page, `actions.js` runs the `data-on…="…"` event attributes without eval, `consent.js` the cookie choice, `motion.js` reveal and counters); there are no inline event handlers.
- **`پیش‌نمایش_آفلاین.html`** — generated single-file offline-oriented build (everything inlined). It is intentionally ignored by Git and can be rebuilt at any time. The production build (`POSHTIBAN_BUILD_MODE=production`) instead writes `dist/site/`: `index.html`, content-hashed scripts, fonts and share image under `assets/`, `robots.txt`, `sitemap.xml`, `404.html`, `50x.html` and `apple-touch-icon.png`.
- **`policies/customer-*.fa.md`, `policies/cookies.fa.md`** — customer privacy notice, terms and cookie policy (lawyer-reviewed 2026-10-30; publish only after the blockers in `guides/legal-pre-publication-checklist.fa.md` are closed); the build renders them into the page's legal dialog (`#privacy`, `#terms`, `#cookies`).
- **`assets/site.css`** — the site's own styles since the R1 redesign: light/navy-dark colour tokens, sections, windows and motion (all motion stops with the system "reduce motion" setting). The build inlines it after the frozen Tailwind CSS.
- **`assets/`** — frozen Tailwind CSS, embedded Vazirmatn font CSS, and the WebP/PNG images (since R1 the page uses no photos; the files are kept). The original PNG sources were removed in December 2026 and remain in Git history.
- **`tools/ops/assemble_offline.py`** — packages the source into the generated preview and checks Tailwind class coverage.
- **`tools/audit.py`** — optional Playwright/Chromium regression audit for the generated preview.
- **`tools/site_smoke.py`** — W2 website-redesign browser smoke checks; what only a person can check is the new section I of [`guides/manual-test.md`](guides/manual-test.md) / [`manual-test.fa.md`](guides/manual-test.fa.md).

Do not edit the generated preview by hand. Update the source, rebuild, and run the checks instead.

## Run locally

Requires Python 3.10 or newer. The normal build uses only the Python standard library; Node.js is not required to run the site.

```bash
python3 tools/ops/assemble_offline.py
bash run-preview.sh
```

Open `http://127.0.0.1:8899/`. Stop the server with `Ctrl+C`. The preview server defaults to loopback and serves only the generated page; it does not expose other workspace files. To use it behind a sandbox proxy, explicitly set `PREVIEW_HOST=0.0.0.0` and, optionally, `PORT=8899`.

The preview server also forwards a short, exact list of API routes to the backend at `API_UPSTREAM` (default `http://127.0.0.1:3000`), so the page and the API share one address: `GET /api/presence`, `POST /api/requests`, `POST /api/requests/track`, and the customer sign-in routes `POST /api/auth/phone-number/send-otp`, `POST /api/auth/phone-number/verify`, `GET /api/auth/get-session`, `POST /api/auth/sign-out`. For these it passes the `Cookie` and `Origin` request headers and the `Set-Cookie` response headers; every other path returns 404. Without a running backend the online badge is grey and the forms show a clear error; nothing is saved in the browser. Opening `پیش‌نمایش_آفلاین.html` directly as a file makes **no** network request for presence or requests. For hosting elsewhere later, `POSHTIBAN_API_BASE=https://api.example` at build time (`assemble_offline.py`) sets the API address.

The editable source HTML references the Tailwind CDN and Google Fonts. The offline build replaces those styling/font dependencies with the checked-in frozen Tailwind CSS and embedded Vazirmatn font data. In the generated offline preview, the OCR loader is disabled and explains that OCR is unavailable; it does not load Tesseract JavaScript from a CDN. Requests to a visitor-chosen AI service and user-initiated outbound links still need a network connection.

## Development setup and checks

There are no Python runtime dependencies. Browser QA and optional image generation use pinned development dependencies:

```bash
python3 -m venv .venv
source .venv/bin/activate              # Windows PowerShell: .\\.venv\\Scripts\\Activate.ps1
python -m pip install -r requirements-dev.txt
python -m playwright install chromium
python tools/ops/assemble_offline.py
python -m compileall -q tools/audit.py tools/test_ai_provider_contract.py tools/test_ai_key_lifecycle.py tools/test_ai_evaluation.py tools/test_ai_benchmark_cases.py tools/test_ai_guide.py tools/ops tools/ai_eval
python tools/test_ai_provider_contract.py
python tools/test_ai_key_lifecycle.py
python tools/test_ai_evaluation.py
python tools/test_ai_benchmark_cases.py
python tools/test_ai_guide.py        # the built-in guide (needs Node.js)
python tools/audit.py
```

`tools/test_ai_provider_contract.py` exercises the provider-neutral request/result schema and deterministic mocks in source and generated-preview contexts. `tools/test_ai_key_lifecycle.py` checks the legacy-key migration, memory-only lifetime, the key header (`Authorization: Bearer`), and key redaction from mocked errors/logs with synthetic values and a mocked `fetch`. `tools/test_ai_evaluation.py` verifies the offline-only weighted scoring utility, typed personal-safety/data-loss/privacy/hardware-damage/security hard gates, coverage, and no-raw-content schema. `tools/test_ai_benchmark_cases.py` validates the 25-case reviewer-only pilot, its synthetic PNG fixtures, typed triggers, criterion applicability, hard gates, and runs every case through the existing JavaScript contract/mock with network blocked (requires Node.js; that subcheck is skipped if Node is absent). `tools/test_ai_guide.py` runs the built-in guide (AI2) in Node with network access blocked: its unit checks and the 194-case set in `tools/ai_eval/guide_cases.json` (`--report` writes `reports/AI2_guide_latest.md`; `--holdout` measures the 44 cases the guide was never tuned on and writes `reports/AI2_holdout.md`). These tests make no live provider calls and use no real keys or user data. If Chromium reports missing operating-system libraries, follow Playwright's installation instructions for your platform. `tools/ops/pw_setup.sh` installs Chromium for the already-active Python environment; it does not use `sudo` or install OS packages. GitHub Actions runs the build and browser audit on pushes and pull requests.

### Optional stylesheet rebuild

Only needed when adding or changing Tailwind utility classes. It uses Node.js 18+ and the nested, pinned Tailwind kit; see [`tools/ops/tailwind/README.md`](tools/ops/tailwind/README.md). It generates a reviewable `out.css` and does not replace the frozen stylesheet automatically.

## Backend and portal (S2–S5, local only)

`backend/` is the NestJS + Prisma 7 + PostgreSQL API (Better Auth sign-in, TOTP for admins); `portal/` is the Persian RTL portal (React + Vite) for technicians (onboarding, the request queue, the available/away switch behind the website's online badge), admins, and customers (Part B: SMS-code sign-in, their requests, notes, cancelling new requests, profile and devices, deleting the account). Both run only on `127.0.0.1` and send nothing: emails and SMS codes are stored as test messages. End-to-end check of website + portal + API: `python tools/portal_smoke.py`; add `--check` to also scan every portal screen (axe-core accessibility in light and dark, no sideways scroll at 390/320 px, 44 px controls, the phone action bar covering nothing — needs `npm ci` in `portal/` for the test-only `axe-core`) and `--shots DIR` for screenshots. Since Part T technicians and admins have usernames (sign-in by email or username), an «اطلاعات من» page (username, email and mobile by code, password, work profile), change requests for name and documents decided by an admin, and hourly leave (1–10 hours, Tehran time) approved by an admin; the top bar reads «پشتیبان پی‌سی · پرتال · {name}». Since Part S the admin lists (requests, applications, activity log) have server-side search (Persian/Arabic letters and digits, part of a word, several words, near-match for typos; query text only in the browser tab, never in the address or the logs; `search.metrics` log lines and process-local `GET /api/admin/search-stats`, see [`guides/operations.md`](guides/operations.md) §7b), and the customer, technician, change-request and leave lists have in-page filters. Since P1 the portal uses the website's look (navy bar, orange actions, navy dark mode) with a phone menu for admins, an availability switch on top of the technician queue, a fixed action bar on phone request pages, and admin tables shown as cards on phones. The technician texts in `policies/` (`privacy`, `terms`, `code-of-conduct`) are still drafts; the customer texts are lawyer-reviewed (see above). Setup on Windows: [`guides/setup-windows.md`](guides/setup-windows.md); on macOS: [`guides/setup-macos.md`](guides/setup-macos.md); on Linux: [`guides/setup-linux.md`](guides/setup-linux.md); portal walk-through: [`guides/portal.md`](guides/portal.md). Handover (S6), each in English and Persian: day-to-day operations and backups [`guides/operations.md`](guides/operations.md) / [`operations.fa.md`](guides/operations.fa.md), manual test checklist [`guides/manual-test.md`](guides/manual-test.md) / [`manual-test.fa.md`](guides/manual-test.fa.md), hosting plan [`guides/future-hosting.md`](guides/future-hosting.md) / [`future-hosting.fa.md`](guides/future-hosting.fa.md), **launch runbook** [`guides/launch.md`](guides/launch.md) / [`launch.fa.md`](guides/launch.fa.md) (deploy files in `deploy/`; local production rehearsal: `python3 tools/ops/rehearse_production.py`; production website build: `POSHTIBAN_BUILD_MODE=production POSHTIBAN_PORTAL_BASE=https://portal.<domain> python3 tools/ops/assemble_offline.py`).

## Application, privacy, and claim scope

See [`SECURITY.md`](SECURITY.md) for key-handling limitations and vulnerability-reporting guidance.

- Booking and remote-request forms send the request to the local API (S5); tracking asks the API with the tracking code and the last 4 mobile digits. Nothing about a request is stored in the browser, and requests left by older versions of the page (`poshtiban_tickets`) are removed at start. Selected dates are suggestions, not confirmed appointments; a technician calls to confirm. Customer name, mobile and address are erased 12 months after a request is closed.
- Every request needs a confirmed mobile number: a visitor who is not signed in gets a 6-digit SMS code after pressing send (locally the code goes to the admin page «پیام‌های آزمایشی»; no SMS is sent). The code creates a customer account; the customer panel is in the portal at `/customer`. The header's «ورود» menu links to customer and technician sign-in and «همکاری با ما»; a signed-in customer sees their name with «پنل من» and «خروج». Portal links need `portalBase` (local default `http://127.0.0.1:5173`; otherwise hidden).
- Prices are public since QA-4: `PRICING` in `assets/js/site/app.js` holds the value of one credit in Toman (7,000) and every price on the page is computed from it (sample jobs, packs with volume discount, a 30–3000 credit calculator, three monthly plans). Online purchase waits for a payment gateway. The old browser-only credit/wallet simulator was deleted (S-15); the browser stores it used (`poshtiban_credits`, `poshtiban_tickets`, `poshtiban_last_phone`) are removed at start.
- Cookies (QA-3): only the sign-in cookie and the consent record are necessary; remembering the theme needs consent. The region comes from the device time zone: EU/EEA, UK, Switzerland, Brazil, Canada and everywhere else are opt-in; the US is opt-out and Global Privacy Control is honoured. «تنظیمات کوکی» in the footer reopens the choice. No analytics, ads or tracking.
- The optional AI key is the visitor's own: in the AI settings they pick the service (OpenAI, Claude, OpenRouter, Gemini, or any OpenAI-compatible `https` address), the model and the key. Service, model and key are held only in page memory; nothing is persisted and everything is cleared on reload. The previous `localStorage` key is never read or used: the page asks before deleting it, and declining leaves it stored but ignored. The key is sent in a header (`Authorization: Bearer`, or `x-api-key` for Claude), never in the URL; this does not hide a browser-held key from same-origin scripts or browser extensions. With a key, diagnostic text or image content goes to the service the visitor chose. Requests give up after 12 seconds (a filtered connection can stall), and the built-in guide answers. Avoid sending sensitive or confidential information unless permitted. The request (AI2) carries one English instruction with the site's safety rules, the answer language, the matching guide card as a reference and the facts the visitor gave; the chat drawer sends only the visitor's questions and earlier AI answers, never the built-in guide's text. An empty, too long or wrong-language answer, or one that asks for a password, code or key, is not shown; the built-in guide answers instead.
- The office address, phone, hours and public prices are owner-confirmed. Anything still unverified (warranties, credentials, service outcomes, timing) uses explicit “not confirmed/not announced” wording. Benchmark figures are labeled as illustrative; they are not device measurements or performance promises.
- The hard-coded `DEMO_TICKETS` sample tickets and the sample-code buttons were removed in S5 (A-23). Sample data now comes only from `npm run seed:demo` in the backend, labelled «نمونهٔ آزمایشی».
- JSON-LD: neutral `WebSite` metadata plus a `LocalBusiness` block with the confirmed address, phone, fax and Sat–Wed 10–17 hours; production adds `url` and `image`. No business-service rating or `AggregateRating` markup is present; the visible page does not publish a star rating. Google also excludes business-controlled self-ratings on a business's own `LocalBusiness`/`Organization` page from review-snippet eligibility ([Google guidance](https://developers.google.com/search/docs/appearance/structured-data/review-snippet)).

## Publication checks and repository scope

- The production build adds the canonical link, `og:url`, `og:image` (1200×630, `assets/img/share.png`, rendered by `tools/ops/make_brand_images.py` with the apple-touch-icon) and `twitter:image` from the portal address: `https://portal.<domain>` means the website is `https://<domain>/`.
- The messaging-platform links are hidden until verified business accounts exist (A-36). The optional `SITE_CONTACT` WhatsApp/Telegram values are empty; configure only approved account destinations.
- The site has no AI of its own yet: only a visitor's own key for a service they choose (AI1). Without a key, answers come from the built-in rule-based guide (AI2: `assets/js/ai/guide-knowledge.js` and `local-guide.js`), labelled «راهنمای داخلی سایت (بدون هوش مصنوعی)». Its 38 knowledge cards are drafts the owner reviews before go-live; measured accuracy, including the known limitations, is in `reports/AI2_baseline.md`. A built-in AI is still to be decided; the provider-neutral evaluation plan is in `docs/AI_model_evaluation_plan.md` (a local workspace document; `docs/` is not published). Confirm model availability and benchmark results before relying on any provider.
- `.gitignore` keeps workspace-only material out of the proposed repository: internal documents under `docs/`, screenshots and audit evidence, reports (except the security audit), older one-off patch and screenshot scripts (the replayable ones from R1 onward are published; see `tools/patches/README.md`), and the generated offline HTML. Local-only folders such as `uploads/` and `docs/` are not part of the repository and are not required to build the application.
- The owner confirms that all bundled PNG/WebP images may be redistributed. Since the R1 redesign the page uses none of the six photos in `assets/img/`; they are kept by the owner's decision (only `share.png` and `apple-touch-icon.png` are used, by the production build). Preserve any attribution requirements that apply.
- The six embedded Vazirmatn WOFF2 faces report version 33.003, matching the upstream [v33.003 release](https://github.com/rastikerdar/vazirmatn/releases/tag/v33.003). Its OFL 1.1 notice and Tailwind CSS 3.4.17's MIT notice are recorded in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). The font files have not been byte-compared against the upstream archive.
- **License: all rights reserved** (see [`LICENSE`](LICENSE)). The repository is public for viewing only; no permission to copy, change or reuse the code or content is given. Third-party parts keep their own licenses ([`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)). This source is not configured for GitHub Pages deployment (`index.html` and a deployment workflow are not included).

## فارسی

این پروژه یک رابط تک‌صفحه‌ای فارسی و راست‌به‌چپ برای راهنمایی عمومی رایانه است. فایل اصلی و مرجع ویرایش `پشتیبان_رایانه.html` است؛ پیش‌نمایش تک‌فایلی با دستور `python3 tools/ops/assemble_offline.py` ساخته می‌شود و فایل تولیدی را نباید دستی ویرایش کرد.

برای اجرا، پیش‌نمایش را بسازید و سپس `bash run-preview.sh` را اجرا کنید. از S5، فرم‌های درخواست ریموت و نوبت حضوری درخواست را به سرور محلی (`backend/`) می‌فرستند و صفحهٔ پیگیری وضعیت را از همان سرور می‌گیرد؛ چیزی از درخواست در مرورگر ذخیره نمی‌شود. بدون سرور، نشان آنلاین خاکستری است و فرم خطای روشن نشان می‌دهد. هر درخواست به شمارهٔ موبایل تأییدشده نیاز دارد: بازدیدکننده‌ای که وارد نشده، بعد از زدن ارسال یک کد ۶ رقمی پیامکی می‌گیرد (به‌صورت محلی کد در صفحهٔ «پیام‌های آزمایشی» مدیر دیده می‌شود و پیامکی فرستاده نمی‌شود) و با همین کد حساب مشتری ساخته می‌شود؛ پنل مشتری در پورتال در `/customer` است. منوی «ورود» هدر به ورود مشتری، ورود کارشناس و «همکاری با ما» می‌رود و مشتریِ واردشده نام خودش را با «پنل من» و «خروج» می‌بیند. کنترل‌های قدیمی اعتبار پنهان‌اند و دیگر به جایی وصل نیستند؛ رزرو قطعی، اتصال از راه دور یا پرداخت از این صفحه انجام نمی‌شود. در پیش‌نمایش آفلاین، OCR غیرفعال است و متن خطا باید دستی وارد شود. بازدیدکننده در تنظیمات هوش مصنوعی سرویس (OpenAI، Claude، OpenRouter، Gemini یا هر نشانی https سازگار با OpenAI)، مدل و کلید خودش را انتخاب می‌کند؛ این‌ها فقط در حافظهٔ صفحه می‌مانند و با بارگذاری دوباره پاک می‌شوند. درخواست بعد از ۱۲ ثانیه رها می‌شود و راهنمای داخلی جواب می‌دهد. کلید قدیمیِ ذخیره‌شده هرگز خوانده یا استفاده نمی‌شود: برای حذف آن تأیید می‌خواهیم؛ در صورت رد، باقی می‌ماند اما نادیده گرفته می‌شود. کلید فقط در سرآیند (`Authorization: Bearer` یا برای Claude `x-api-key`) به همان سرویس فرستاده می‌شود، ولی کلید مرورگری از اسکریپت‌های هم‌مبدأ یا افزونه‌ها پنهان نیست. در صورت استفاده، متن یا تصویر عیب‌یابی به سرویسی که بازدیدکننده انتخاب کرده فرستاده می‌شود؛ اطلاعات حساس را ارسال نکنید. بدون کلید، «راهنمای داخلی سایت (بدون هوش مصنوعی)» جواب می‌دهد (AI2، در `assets/js/ai/`): ۳۸ کارت پیش‌نویس که مالک پیش از راه‌اندازی بازبینی می‌کند؛ دقت اندازه‌گیری‌شده و محدودیت‌ها در `reports/AI2_baseline.md` است و آزمونش `python tools/test_ai_guide.py` است. ارائه‌دهندهٔ هوش مصنوعی داخلی سایت هنوز انتخاب نشده؛ برنامهٔ ارزیابی چندمدلی در `docs/AI_model_evaluation_plan.md` آمده است.

نشانی، تلفن، ساعات کاری و قیمت‌های عمومی را مالک تأیید کرده است؛ اطلاعات هنوز تأییدنشده (ضمانت، مجوزها، نتیجه و زمان خدمات) در متن صفحه به‌عنوان اعلام‌نشده مشخص شده‌اند. متن‌های حقوقی مشتری (حریم خصوصی، شرایط استفاده، کوکی‌ها) را وکیل بررسی کرده و ارائه‌دهندهٔ خدمات «شرکت فنی مهندسی پویندگان فرانگر» است؛ پیش از انتشار عمومی، موارد مسدودکنندهٔ `guides/legal-pre-publication-checklist.fa.md` باید بسته شوند. رکوردهای ساختگی `DEMO_TICKETS` در S5 حذف شدند؛ دادهٔ نمونه فقط با `npm run seed:demo` در بک‌اند و با برچسب «نمونهٔ آزمایشی» ساخته می‌شود. هیچ اعلان سراسریِ نمایشی افزوده نشده است.

مالک تأیید کرده است که تصاویر PNG و WebP بسته‌شده قابل بازتوزیع‌اند؛ الزام انتساب احتمالی را حفظ کنید. `.gitignore` یادداشت‌های داخلی، شواهد آزمون، گزارش‌ها، اسکریپت‌های موقت و پیش‌نمایش تولیدی را از مخزن پیشنهادی کنار می‌گذارد. پوشه‌های محلی مثل `uploads/` و `docs/` جزو مخزن نیستند و برای ساخت لازم نیستند؛ از پچ‌های سایت فقط نسخه‌های قابل بازپخش از R1 به بعد در مخزن‌اند. همهٔ حقوق کد و محتوای پروژه محفوظ است (فایل `LICENSE`): مخزن فقط برای دیدن عمومی است و اجازهٔ کپی، تغییر یا استفادهٔ دوباره داده نمی‌شود.
