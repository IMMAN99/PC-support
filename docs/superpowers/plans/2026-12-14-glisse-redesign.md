# Glisse Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign portal and public site with Glisse, keeping brand, behaviour and copy.
**Architecture:** Shared tokens in `assets/glisse-tokens.css`; portal converted in place; public site rebuilt as React app in `site/`, inlined by `assemble_offline.py`, keeping IDs/globals used by the checks.
**Tech Stack:** React 19, TypeScript, Vite 8, glisse 1.0.2, vitest, Playwright (existing tools).
**Spec:** `docs/glisse-redesign-design.md`

## Global Constraints
- Branch `redesign/glisse`; never push/merge/deploy without owner's yes; no backend/API/DB change; never delete files.
- Dependencies: only those listed in the spec.
- Glisse rules win over owner rules; no override of Glisse CSS, no z-index on overlays, no `Glass` around controls, `onValueChange/onCheckedChange/onOpenChange`, `aria-label` on text-less controls, theme only via `--lg-*` and `data-theme`.
- Persian copy unchanged; keep element IDs used by `tools/audit.py`/`site_smoke.py`; English sentences in Persian text on own LTR line.
- Each task: own commit, only its listed files, runs its acceptance check.

## Review Focus
1. Switch drag / Slider fill / SegmentedControl order in RTL → mirrored correctly (test at `dir=rtl`).
2. `<dialog>` in jsdom (`showModal` missing) → test setup polyfill so existing portal tests pass.
3. Theme: saved choice wins, first visit follows system, no flash (theme boot inline script hash stays valid, `tools/test_production_build.py`).
4. Text on glass over light/dark backdrops → ≥ 4.5:1 measured.
5. 320px width → no horizontal scroll in header Toolbar with 6 links.

---
Ordering: T1 → T2 → then parallel groups. Max 3 Sonnet subagents at once, each in its own git worktree.

### Task 1 (main session): shared tokens + portal dependency + theme
**Files:** Create `assets/glisse-tokens.css`; Modify `portal/package.json` (+`glisse`), `portal/src/main.tsx`, `portal/src/styles.css`.
**Produces:** `--lg-*` tokens for light/dark; `data-theme` always set (saved choice, else system once).
- [ ] Write failing vitest: after boot `document.documentElement` has `data-theme`; saved `light|dark` wins.
- [ ] `npm install glisse` in `portal/`; add tokens; import in main; remove system-only media fallback from styles.css.
- [ ] Acceptance: `npm test` + `npm run build` in `portal/` pass.

### Task 2 (main session): `site/` scaffold + legacy bridge
**Files:** Create `site/package.json`, `site/vite.config.ts`, `site/tsconfig.json`, `site/index.html`, `site/src/main.tsx`, `site/src/legacy.ts` (loads `assets/i18n/*`, `assets/js/ai/*`, exposes the globals/ids the checks use).
**Produces:** buildable empty shell with theme boot + `data-theme`, `lang/dir` switching.
- [ ] Failing test: shell renders `#mainHeader`; `window.PoshtibanI18n.t` exists.
- [ ] Acceptance: `npm test && npm run build` in `site/`.

### Task 3: assembler + production integration (depends T2)
**Files:** Modify `tools/ops/assemble_offline.py`, `tools/test_production_build.py`.
- [ ] Acceptance: `python3 tools/ops/assemble_offline.py` produces offline page from the site build; `python3 tools/test_production_build.py` passes (hash of theme boot matches Caddyfile).

## Parallel group A — portal (after T1; independent of each other)
### Task 4: portal shell and shared UI
**Files:** Modify `portal/src/App.tsx`, `portal/src/components/ui.tsx`, `portal/src/styles.css`. Sidebar, Toolbar, Button/Input/Select/Switch wrappers, backdrop. Acceptance: `npm test` (portal) green; `tools/portal_smoke.py --check` if servers available. **Others depend on ui.tsx exports: keep names/props stable.**
### Task 5: portal auth pages
**Files:** `portal/src/pages/{SignIn,CustomerSignIn,SignUp,Verify,Password}.tsx` (split 5a: SignIn, CustomerSignIn, Verify; 5b: SignUp, Password) — Glisse Input/Button; TOTP flow unchanged. Acceptance: related vitest files pass.
### Task 6: technician + admin pages (6a TechnicianHome, RequestDetail; 6b Admin* pages in 3-file chunks; 6c Account, Apply, Leave)
Presence badge, request claim unchanged. Acceptance: matching vitest files pass.
### Task 7: customer pages
**Files:** `portal/src/pages/Customer{Home,Info,NewRequest,Request}.tsx`. Acceptance: `customer.test.tsx` passes.

## Parallel group B — public site (after T2, T3)
### Task 8: header + hero + theme/language controls
**Files:** `site/src/components/{Header,Hero}.tsx`, `site/src/styles/site.css`. Toolbar, filled Button, chips, ask box (`#heroAskInput`). Acceptance: smoke checks for header/hero/theme/lang; DESIGN.md mobile hero order kept.
### Task 9: content sections (overview, plans, FAQ with SegmentedControl, office, footer)
**Files:** `site/src/components/{Sections,Faq,Footer}.tsx`. Acceptance: FAQ filter/search checks pass.
### Task 10: AI troubleshooter (Sheet + ScrollArea) 
**Files:** `site/src/components/Ai.tsx`, `site/src/ai/bridge.ts`. Acceptance: `python3 tools/test_ai_guide.py`, AI parts of site_smoke.
### Task 11: remote request modal + tracking + human check
**Files:** `site/src/components/{RemoteModal,Tracking}.tsx`. Same API endpoints. Acceptance: remote-form and tracking checks.
### Task 12: consent banner + mobile drawer
**Files:** `site/src/components/{Consent,MobileMenu}.tsx`. Acceptance: consent checks, `#mobileDrawer` open/close by keyboard.

## Task 13 (main session): checks adaptation
**Files:** `tools/site_smoke.py`, `tools/audit.py` — only deliberate edits for the listed Glisse conflicts (44px, dialogs); log each in `docs/glisse-conflicts.md`.

## Task 14 (main session): Phase 5 verification
Screenshots (light/dark × fa/en × 375/1440), contrast, keyboard/focus, no horizontal scroll 320–1440, reduced motion, Chromium + Firefox, every behaviour, final conflicts report.

**Parallelism:** T1→T2→T3 sequential (main). Then A (4 first, since 5–7 import ui.tsx) and B (8–12 after T2/T3) — at most 3 subagents at once: e.g. {4, 8, 9}, then {5, 6, 10}, then {7, 11, 12}. T13/T14 last, main session.
