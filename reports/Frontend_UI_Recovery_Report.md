# Frontend & UI Recovery — Verification Report

**Date:** 11 October 2026  
**Scope:** Existing Persian RTL single-page site; recovery and verification only, not a redesign.

## Result

- **Automated Playwright audit:** PASS **109**, FAIL **0**, INFO **1**.
- **Independent browser sweep:** HTTP 200; **38 states** (19 viewport widths × light/dark); zero layout failures.
- **Browser runtime/network capture:** 0 console errors, 0 uncaught page errors, 0 failed requests, and 0 external request attempts.
- **Build and source checks:** offline build/CSS coverage passed; Python compilation passed; all 6 inline JavaScript blocks passed `node --check`.

The single informational note is the optional messaging handoff: WhatsApp/Telegram links appear only if approved `SITE_CONTACT.whatsapp/telegram` values are configured. There is no connected backend.

## Fixes completed

1. **Responsive header and mobile launcher** — retained the existing header and branding. The remote-help CTA uses its compact visible label below 430px while retaining its full accessible name; the theme control remains on-screen. The floating AI launcher is compact at narrow widths and no longer covers readable text at the top of the page.
2. **Service-plan price disclosures** — an independent section-width check exposed `white-space: nowrap` making the three plan-card disclosures spill outside their cards, including at 320px and in the desktop three-column layout. Replaced that rule with a scoped wrapping layout (`.plan-price-disclosure`). Text now stays inside all three cards; no prices or service terms were invented or removed.
3. **Wallet label** — the configured `p.hint` is rendered (“واحد محلی”), clarifying that the units are local without changing the wallet behavior.
4. **Booking markup** — explicit closing tags are present on the affected booking buttons; the booking modal and its disclaimer render correctly.
5. **Documentation/local evidence** — README run commands now use `bash run-preview.sh` in English and Persian. Stale wording about the deleted `uploads/` and `screenshots/` directories was corrected. `.gitignore` now also keeps the newly captured local audit evidence out of a future repository.

The site’s section order, brand, copy scope, synthetic `DEMO_TICKETS`, local-only simulation rules, theme semantics, and existing features were preserved. No backend success, business availability, payment, or external service was fabricated; no dependency manifest was changed.

## Verification coverage

### Build and code

- `python3 tools/ops/assemble_offline.py` — passed, including CSS class coverage. Generated bundle: **999,446 characters / 1,036,944 bytes**.
- `python3 -m compileall -q tools/audit.py tools/ops` — passed.
- `node --check` — passed for all **6** inline JavaScript blocks.

### Responsive layout and themes

Viewport widths tested in both light and dark themes: **320, 360, 375, 390, 414, 430, 480, 640, 768, 834, 960, 1024, 1100, 1180, 1280, 1366, 1440, 1600, 1920px**.

Across all 38 independent states: no document/header horizontal overflow; the theme control and responsive CTA stayed in bounds; no visible launcher/text overlap; all three plan cards and their disclosure text stayed inside their cards; no visible unnamed buttons were found.

The main regression audit also covers Light/Dark/Auto selection, persistence and manual-over-auto precedence, automatic local-time sunrise/sunset behavior, reduced motion, ambient lighting/glass, focus styling, disabled-date contrast, responsive navigation, and mobile launcher hide/show behavior. Automatic-theme tests use controlled browser time/location inputs and denial cases; no real geolocation permission was requested and no coordinates were stored.

### Interaction and accessibility-oriented checks

- Keyboard-focusable service cards and image drop zone; skip link and main landmark; form labels; visible focus styling; FAQ `aria-expanded`/`aria-controls`; live chat region; booking calendar state; remote form validation and local-only state transitions.
- Independent smoke check: theme menu opens; Escape closes it and returns focus to the theme button; FAQ toggles; booking step 2 opens and shows its non-confirmation disclaimer.
- Contrast checks reported **4.58:1** for disabled dates and **5.44:1** for off dates.
- No AI prompt, support request, payment, or external side-effect action was submitted.

### Console and network

The final browser pass loaded the generated offline preview from the local preview server. Requests to any non-local origin were intercepted; **none were attempted**. Console/page errors and failed requests were all zero.

## Screenshot evidence

All screenshots below were captured from the rendered Chromium page; the “before” plan-card images show the clipping that prompted the fix. They are stored under the local-only `audit-evidence/` directory.

- `audit-evidence/before-mobile-320.png` → `audit-evidence/after-mobile-320.png`
- `audit-evidence/before-plans-320.png` → `audit-evidence/after-plans-320.png`
- `audit-evidence/before-plans-1440.png` → `audit-evidence/after-plans-1440.png`
- `audit-evidence/after-mobile-390.png`
- `audit-evidence/after-desktop-light.png` and `audit-evidence/after-desktop-dark.png`
- `audit-evidence/after-booking-390.png`
- `audit-evidence/after-plans-390.png`

The screenshots reviewed visually include the mobile header/hero, desktop light/dark hero, plan cards on mobile and desktop, and the booking calendar modal.

## Remaining limitations

- Browser automation used Chromium only; Firefox, Safari, physical mobile devices, and assistive-technology/screen-reader sessions were not tested.
- This is still a static front end. Booking, support, wallet, and tracking state remain browser-local; no backend delivery, payment, or confirmed appointment is provided. The optional Gemini feature was not invoked.
- Automatic-theme location/time behavior was tested with controlled browser data rather than a real device location.

## Evidence files

- Full regression output: `reports/playwright-audit-final.txt` (removed from the repository on 2026-10-24 as superseded; still in Git history, like the file below)
- Independent 38-state console/network/layout result: `reports/independent-browser-final.json`
- Screenshots: `audit-evidence/`
- Generated preview: `پیش‌نمایش_آفلاین.html`

A live local preview is currently running as **Website preview** on port 8899. To rebuild and run it later:

```bash
python3 tools/ops/assemble_offline.py
bash run-preview.sh
```
