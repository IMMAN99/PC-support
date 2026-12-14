# Glisse redesign — approved design (2026-12-14)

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
