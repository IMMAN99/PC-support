# Glisse redesign — approved design (2026-12-14)

> **Status 2026-12-23: the site is connected to the API and has real builds; not merged and not live. Worked on in `redesign/glisse-revision`** (from `redesign/glisse-complete`; review batches G-A, G-B and G-C done). `dev` (`8b577d7`) was merged INTO this branch, one way. This branch is never merged into `dev` or `main` without the owner's word; later changes on `dev` may be merged in here again.
> - **Portal:** every page is converted, with the money, plan, credit, wallet, visit and statistics pages from `dev`. Native on purpose: textareas, file inputs, one-digit code boxes, tables, `<details>`, and links that look like the main button (Glisse's Button cannot be a link).
> - **Public site (`site/`):** the whole home page in Persian and English, light and dark, the legal window (texts from `policies/`), 404 and 50x pages (texts from `assets/pages/`). Copy is read from the live page (`npm run copy`). `npm run build` also writes the ready Persian HTML into `dist/`, so the first paint does not wait for the script. `npm test` checks prices, score, calendar, phone numbers, texts and the build, then the windows, form, languages, theme, cookie choice and what a visitor does before the script is ready (vitest). Forms check their fields, then say nothing is sent. Sign-in opens the portal only when `VITE_PORTAL_URL` is set.
> - **Phone order of the first screen (owner, 2026-12-23):** title, question, lowest price, chips, laptop, example. The live page in `DESIGN.md` puts the laptop first.
> - **Glisse works in effects:** a control listens, and a dialog opens, just after it is drawn. `portal/src/test/setup.ts` makes tests wait for that. In the portal's phone action bar, never move the bar on focus or blur: a tap would hit it.
> - **Licences:** both builds write `licenses.md` with the notices of Glisse and the other packages.
> - **Connected so far (Phase 3):** the remote request (human check, SMS code, urgent choice), booking with the visit fee, tracking, sign-in links and sign-out, technicians online and office hours. Calendar, office and error rules are compared with the live page's own code in the tests. Photo reading runs on the visitor's device from our own files; the visitor's own AI key stays in page memory; the cookie choice uses the live page's `consent.js` and storage names; the buy buttons open the portal.
> - **Real builds (Phase 3, batch D):** `tools/ops/build_glisse_site.py` builds the website for `deploy/Caddyfile` unchanged, and a one-file page that opens from disk. `python3 tools/test_glisse_site_build.py` checks both in Chromium under the real security policy. `site/src/theme.js` chooses theme and language before the first paint. Not replaced: today's page, its builder and its checks. `site/src/api.ts` is the only file that talks to the server; `live.tsx` holds the signed-in customer and the online count; `request.tsx` sends a form. The error rules are compared with `assets/js/site/app.js` in a test. Nothing is merged from `dev` until the owner says so (2026-12-23).
> - **Speed rules:** fonts stay outside the CSS (`portal/vazirmatn-files.ts`, used by both apps). Bending behind the glass is off in the whole portal and, on the site, on phones and small windows (`data-glisse-refraction="off"`). Text, prices and forms sit on plain surfaces, not on glass. Light and dark share one rim shine, so the first theme tap draws no control again.
> - **Glisse 1.0.2 RTL bug:** `SegmentedControl` and `TabBar` highlight the wrong item in RTL. Both apps run them left-to-right with reversed items; `assets/glisse-rtl.ts` gives keys and screen readers the right order back. The undocumented `--lg-*` properties in use are listed with their reasons in `assets/glisse-tokens.css`. Recheck both on a Glisse upgrade.
> - **Glisse wins over our own rules:** 40 px and 32 px controls instead of 44 px; white on `#C2410C` for the main button; radio groups instead of tabs; the "on" knob of a switch is on the right, also in Persian; red only in the confirm step for actions repeated in rows.
> - **Left for a real migration, only if the look is approved:** the site's API calls, SMS code and human check, presence and office status, an online AI service and reading text from photos, offline/production assembly, and the IDs `tools/audit.py` and `site_smoke.py` need (plan tasks 3, 13, 14).
> - **New copy, not approved:** «این یک نمونهٔ طراحی است؛ چیزی فرستاده یا ثبت نمی‌شود.» and «نمونهٔ طراحی با Glisse», «ورود» as the sign-in window title (and their English). The price line `demo.from` is approved in both languages.

**Branch:** `redesign/glisse` (from `dev`). Never merged to main/dev, pushed or deployed without the owner's yes.

## Intent
Improve the look of Poshtiban PC (public site + portal) with Glisse (Apple Liquid Glass for React, 1.0.2, docs https://glisse.kelvinzhang.ca). Keep the brand: navy/orange, Vazirmatn. Persian RTL default, English version + header language toggle, light and dark with the site's own theme switch wired to Glisse through `data-theme`.

## Scope (owner choice: option C, approach 3)
- Portal (`portal/`): Glisse components in place of its own controls.
- Public site: rebuilt as a React app in a new `site/` Vite package. Reuses unchanged: `assets/i18n/*`, `assets/js/ai/*`, human-check, consent logic. All element IDs and the globals that `tools/audit.py` and `tools/site_smoke.py` use are kept. `tools/ops/assemble_offline.py` inlines the build into the offline page and production files; the Caddy CSP stays valid (scripts are files; only the hashed theme-boot inline script).
- Backend, API endpoints, DB schema, data: untouched.

## Dependencies (owner approved)
`portal/`: `glisse`. `site/`: `react`, `react-dom`, `glisse`, `vite`, `@vitejs/plugin-react`, `typescript`, `@types/react`, `@types/react-dom`, `vitest`, `jsdom`, `@testing-library/*` — same pinned versions as `portal/`. Anything else needs approval.

## Owner rules
- Brand colours, font, RTL default, English + toggle, both themes with own switch (`data-theme` on `<html>`; system setting only for the first visit).
- Contrast ≥ 4.5:1 incl. text on glass; visible focus ring; no horizontal scroll 320–1440px; English sentences inside Persian text on their own LTR line; all behaviours and all approved Persian copy unchanged.
- **Where a Glisse rule conflicts with an owner rule, Glisse wins** (owner decision 2026-12-14). Each such case is listed in the final report and the affected check is edited deliberately:
  - Control heights 28/32/40px → the 44px tap-target checks (`touch_targets_44`, `tab_targets_44`) change; surrounding hit area is enlarged where possible, without overriding Glisse CSS.
  - No `overflow:hidden`/clip-path on glass → DESIGN.md card-corner rule is met with matching `border-radius` on inner elements.
  - Overlays are native `<dialog>` → checks that locate `#remoteModal`, `#aiChatDrawer`, `#mobileDrawer` are updated.
  - No Glisse Textarea → site textareas stay native on a `Glass` surface.

## Component map
| Current | Glisse |
|---|---|
| `#mainHeader` + nav | `Toolbar`, `ToolbarTitle` |
| language/theme/search/AI icon buttons | `Button` + `icon` + `aria-label` |
| orange `.pp-btn` | `Button variant="filled"`, `--lg-fill` orange |
| outline buttons | `Button` |
| `.pp-seg` rows, `#faqFilters` | `SegmentedControl` (≥6 items: `TabBar`) |
| `#mobileDrawer` | `Sheet` |
| `#remoteModal` | `Modal` |
| consent banner | `Glass` + `Button`; settings use `Switch` |
| `#aiChatDrawer` | `Sheet` + `ScrollArea` |
| text fields | `Input` |
| cards (plans, FAQ, answer card) | `Glass` over a backdrop |
| portal side menu | `Sidebar` parts |
| portal dialogs/forms | `Dialog` / `Modal` |
| portal tabs, selects, switches, spinners | `SegmentedControl`, `Select`, `Switch`, `Spinner` |

## Backdrops and tokens (`assets/glisse-tokens.css`, shared by site and portal)
- `data-glisse-backdrop` on the navy gradient layer behind the hero, section bands and portal shell (never `overflow:hidden` shaping).
- Light: navy `#0f2a6b`→`#2f6df0` backdrop, `--lg-fill:#ff6a13`, `--lg-glass: rgb(255 255 255 / .28)`; dark: `--lg-glass: rgb(15 27 61 / .45)`, white foreground. Final values tuned until contrast ≥ 4.5:1 is measured.
- Only `--lg-*` properties; no overrides of component CSS, no z-index on overlays, no `Glass` around Glisse controls.

## Non-goals / anti-goals
No new pages or features; no copy changes; no backend change; no behaviour regression.

## Approaches considered
A portal only (rejected by owner); B CSS frost on public site (rejected); C React site: (1) inside portal toolchain, (2) islands in the existing page, **(3) separate `site/` package — chosen**, cleaner separation at the price of new approved dependencies.

## Open risks (to test in the build)
Glisse RTL for Switch drag, Slider fill, TabBar/SegmentedControl [unconfirmed]; glass outside Chromium needs `data-glisse-backdrop`; jsdom and `<dialog>`; Persian/RTL layout inside Glisse controls.
