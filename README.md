# پشتیبان پی‌سی · Poshtiban PC

Persian-language, right-to-left single-page front end for general PC guidance. The maintained app is static HTML with local styles, fonts, images, and build/QA tools. **There is no application server, shared database, payment processor, or remote-support backend in this workspace.**

## Source and generated files

- **`پشتیبان_رایانه.html`** — editable application source and source of truth.
- **`پیش‌نمایش_آفلاین.html`** — generated single-file offline-oriented build. It is intentionally ignored by Git and can be rebuilt at any time.
- **`assets/`** — frozen Tailwind CSS, embedded Vazirmatn font CSS, and image assets plus their PNG source files.
- **`tools/ops/assemble_offline.py`** — packages the source into the generated preview and checks Tailwind class coverage.
- **`tools/audit.py`** — optional Playwright/Chromium regression audit for the generated preview.

Do not edit the generated preview by hand. Update the source, rebuild, and run the checks instead.

## Run locally

Requires Python 3.10 or newer. The normal build uses only the Python standard library; Node.js is not required to run the site.

```bash
python3 tools/ops/assemble_offline.py
bash run-preview.sh
```

Open `http://127.0.0.1:8899/`. Stop the server with `Ctrl+C`. The preview server defaults to loopback and serves only the generated page; it does not expose other workspace files. To use it behind a sandbox proxy, explicitly set `PREVIEW_HOST=0.0.0.0` and, optionally, `PORT=8899`.

The editable source HTML references the Tailwind CDN and Google Fonts. The offline build replaces those styling/font dependencies with the checked-in frozen Tailwind CSS and embedded Vazirmatn font data. In the generated offline preview, the OCR loader is disabled and explains that OCR is unavailable; it does not load Tesseract JavaScript from a CDN. Optional Gemini requests and user-initiated outbound platform links still need a network connection.

## Development setup and checks

There are no Python runtime dependencies. Browser QA and optional image generation use pinned development dependencies:

```bash
python3 -m venv .venv
source .venv/bin/activate              # Windows PowerShell: .\\.venv\\Scripts\\Activate.ps1
python -m pip install -r requirements-dev.txt
python -m playwright install chromium
python tools/ops/assemble_offline.py
python -m compileall -q tools/audit.py tools/test_ai_provider_contract.py tools/test_ai_key_lifecycle.py tools/test_ai_evaluation.py tools/test_ai_benchmark_cases.py tools/ops tools/ai_eval
python tools/test_ai_provider_contract.py
python tools/test_ai_key_lifecycle.py
python tools/test_ai_evaluation.py
python tools/test_ai_benchmark_cases.py
python tools/audit.py
```

`tools/test_ai_provider_contract.py` exercises the provider-neutral request/result schema and deterministic mocks in source and generated-preview contexts. `tools/test_ai_key_lifecycle.py` checks the legacy-key migration, memory-only lifetime, Gemini auth header, and key redaction from mocked errors/logs with synthetic values and a mocked `fetch`. `tools/test_ai_evaluation.py` verifies the offline-only weighted scoring utility, typed personal-safety/data-loss/privacy/hardware-damage/security hard gates, coverage, and no-raw-content schema. `tools/test_ai_benchmark_cases.py` validates the 25-case reviewer-only pilot, its synthetic PNG fixtures, typed triggers, criterion applicability, hard gates, and runs every case through the existing JavaScript contract/mock with network blocked (requires Node.js; that subcheck is skipped if Node is absent). These tests make no live provider calls and use no real keys or user data. If Chromium reports missing operating-system libraries, follow Playwright's installation instructions for your platform. `tools/ops/pw_setup.sh` installs Chromium for the already-active Python environment; it does not use `sudo` or install OS packages. GitHub Actions runs the build and browser audit on pushes and pull requests.

### Optional stylesheet rebuild

Only needed when adding or changing Tailwind utility classes. It uses Node.js 18+ and the nested, pinned Tailwind kit; see [`tools/ops/tailwind/README.md`](tools/ops/tailwind/README.md). It generates a reviewable `out.css` and does not replace the frozen stylesheet automatically.

### Optional image rebuild

`python tools/ops/make_images.py` converts `assets/img/src/*.png` to WebP using Pillow. This does **not** update the image data embedded in the HTML; review and update the source separately if replacing a site image.

## Backend and portal (S2–S4, local only)

`backend/` is the NestJS + Prisma 7 + PostgreSQL API (Better Auth sign-in, TOTP for admins); `portal/` is the Persian RTL technician/admin portal (React + Vite) with technician onboarding and the customer-request queue. Both run only on `127.0.0.1` and send nothing: emails and SMS codes are stored as test messages. Policy drafts are in `policies/`. Setup on Windows: [`guides/setup-windows.md`](guides/setup-windows.md); portal walk-through: [`guides/portal.md`](guides/portal.md).

## Application, privacy, and claim scope

See [`SECURITY.md`](SECURITY.md) for key-handling limitations and vulnerability-reporting guidance.

- Booking and remote-request forms only write local records to that browser's `localStorage`. Their selected dates are suggestions, not confirmed appointments; no request, call, payment, remote session, or external tracking lookup is performed by the form itself.
- Credit/wallet/session controls are local interface state only. They do not represent money, a payment balance, or a real support session. Do not rely on them for identity, payment, or service operations.
- The optional Gemini API key is entered by the user and held only in page memory; it is not persisted and is cleared on reload. The previous `localStorage` key is never read or used: the page asks before deleting it, and declining leaves it stored but ignored. Gemini authentication uses the `x-goog-api-key` header rather than the URL; this does not hide a browser-held key from same-origin scripts or browser extensions. If Gemini is used, diagnostic text or image content is sent to Google's Generative Language API. Avoid sending sensitive or confidential information unless permitted.
- The source copy uses explicit “not confirmed/not announced” wording for unverified availability, location, prices, terms, warranties, credentials, service outcomes, and timing. Benchmark figures and the local simulator are labeled as illustrative; they are not device measurements or performance promises.
- The hard-coded `DEMO_TICKETS` entries are synthetic and remain in the source as requested. Their IDs, devices, names, and progress values are retained; displayed statuses/notes no longer assert that a repair, test, data transfer, warranty, or delivery occurred. No page-wide demo notice was added.
- JSON-LD is limited to neutral `WebSite` metadata. No business-service rating or `AggregateRating` markup is present; the visible page does not publish a star rating. Google also excludes business-controlled self-ratings on a business's own `LocalBusiness`/`Organization` page from review-snippet eligibility ([Google guidance](https://developers.google.com/search/docs/appearance/structured-data/review-snippet)).

## Publication checks and repository scope

- The existing Open Graph URL (`https://poshtibanpc.ir`) is retained from the source but has not been independently confirmed. Verify it before production publication. Open Graph/Twitter image metadata still uses a `placehold.co` placeholder.
- The visible platform links go to generic messaging-platform homepages, not verified business accounts. The optional `SITE_CONTACT` WhatsApp/Telegram values are empty; configure only approved account destinations if direct handoff links are intended.
- The current browser implementation still uses the legacy `gemini-3-flash-preview` client. This is not a selected production provider; the provider-neutral evaluation plan is in [`docs/AI_model_evaluation_plan.md`](docs/AI_model_evaluation_plan.md). Confirm model availability and benchmark results before relying on any provider.
- `.gitignore` keeps workspace-only material out of the proposed repository: internal documents under `docs/`, screenshots and audit evidence, reports, historical one-off patch scripts, and the generated offline HTML. The former `/uploads/` and `/screenshots/` directories were deleted at the owner's explicit request and have not been restored; remaining local-only material is not required to build the application.
- The owner confirms that all bundled PNG/WebP images may be redistributed. Five of the six WebP assets match data embedded byte-for-byte in the source; `ai-diagnostic.webp` has no filename reference and no exact embedded match. It is retained because its purpose is uncertain and the image pipeline processes the full set. Preserve any attribution requirements that apply.
- The six embedded Vazirmatn WOFF2 faces report version 33.003, matching the upstream [v33.003 release](https://github.com/rastikerdar/vazirmatn/releases/tag/v33.003). Its OFL 1.1 notice and Tailwind CSS 3.4.17's MIT notice are recorded in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). The font files have not been byte-compared against the upstream archive.
- There is deliberately **no project-level `LICENSE`**. The owner must choose whether and under what terms to license the project's own code and content. Third-party notices do not license the application itself. This source is not configured for GitHub Pages deployment (`index.html` and a deployment workflow are not included).

## فارسی

این پروژه یک رابط تک‌صفحه‌ای فارسی و راست‌به‌چپ برای راهنمایی عمومی رایانه است. فایل اصلی و مرجع ویرایش `پشتیبان_رایانه.html` است؛ پیش‌نمایش تک‌فایلی با دستور `python3 tools/ops/assemble_offline.py` ساخته می‌شود و فایل تولیدی را نباید دستی ویرایش کرد.

برای اجرا، پیش‌نمایش را بسازید و سپس `bash run-preview.sh` را اجرا کنید. فرم‌های درخواست، انتخاب زمان و اطلاعات اعتبار فقط در `localStorage` همان مرورگر ذخیره می‌شوند؛ ارسال درخواست، رزرو قطعی، تماس، اتصال از راه دور یا پرداخت انجام نمی‌شود. در پیش‌نمایش آفلاین، OCR غیرفعال است و متن خطا باید دستی وارد شود. کلید اختیاری Gemini فقط در حافظهٔ صفحه می‌ماند و با بارگذاری دوباره پاک می‌شود. کلید قدیمیِ ذخیره‌شده هرگز خوانده یا استفاده نمی‌شود: برای حذف آن تأیید می‌خواهیم؛ در صورت رد، باقی می‌ماند اما نادیده گرفته می‌شود. احراز هویت Gemini با سرآیند `x-goog-api-key` انجام می‌شود، ولی کلید مرورگری از اسکریپت‌های هم‌مبدأ یا افزونه‌ها پنهان نیست. در صورت استفاده، متن یا تصویر عیب‌یابی به سرویس گوگل فرستاده می‌شود؛ اطلاعات حساس را ارسال نکنید. کلاینت مستقیم Gemini موجود فقط مسیر فعلی/قدیمی سایت است و ارائه‌دهندهٔ نهایی انتخاب نشده؛ برنامهٔ ارزیابی چندمدلی در `docs/AI_model_evaluation_plan.md` آمده است.

اطلاعات تأییدنشده دربارهٔ نشانی، ساعات، قیمت، شرایط، ضمانت، مجوزها و نتیجهٔ خدمات در متن صفحه به‌عنوان اعلام‌نشده مشخص شده‌اند. رکوردهای `DEMO_TICKETS` ساختگی و حفظ شده‌اند؛ وضعیت و یادداشت آن‌ها وقوع تعمیر، آزمون، انتقال داده یا تحویل را تأیید نمی‌کند. هیچ اعلان سراسریِ نمایشی افزوده نشده است.

مالک تأیید کرده است که تصاویر PNG و WebP بسته‌شده قابل بازتوزیع‌اند؛ الزام انتساب احتمالی را حفظ کنید. `.gitignore` یادداشت‌های داخلی، شواهد آزمون، گزارش‌ها، اسکریپت‌های موقت و پیش‌نمایش تولیدی را از مخزن پیشنهادی کنار می‌گذارد. پوشه‌های `uploads/` و `screenshots/` بنا به درخواست صریح مالک حذف شده‌اند و بازگردانده نشده‌اند. برای کد خود پروژه هیچ مجوزی انتخاب یا اضافه نشده؛ پیش از انتشار، مالک باید دربارهٔ مجوز تصمیم بگیرد.
