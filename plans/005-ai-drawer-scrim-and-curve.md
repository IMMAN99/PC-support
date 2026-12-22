# 005 — AI chat drawer: fade the scrim out with the slide and use the drawer curve

- **Status**: DONE (809e3ee)
- **Commit**: 9dc01af
- **Severity**: MEDIUM
- **Category**: Choreography / Easing
- **Estimated scope**: 2 files, about 10 lines

## Problem

On close the drawer slides off for 220ms but the dimming scrim is hidden at once, so the page flashes bright while the panel is still on screen. The scrim only has an enter keyframe. The slide uses plain `ease-out` rather than the repo's strong curve.

```js
// assets/js/site/app.js:1241-1248 — current
toggleAiDrawerMenu(false);
drawer.classList.add("pp-drawer-closed");
scrim?.classList.add("hidden");
...
const done = () => { drawer.classList.add("hidden"); unlockBodyScroll(); };
if (ppReduced()) done(); else drawerTimer = setTimeout(done, 230);
```
```css
/* assets/site.css:1181 — current */
background: var(--surface); color: var(--ink); font-size: 16px; transition: transform .22s ease-out; box-shadow: 0 0 48px -12px var(--shadow); }
/* assets/site.css:1183-1184 — current */
.pp-ai-scrim:not(.hidden) { position: fixed; inset: 0; z-index: 49; background: rgba(11,20,36,.55); animation: pp-ai-fade .2s both; }
@keyframes pp-ai-fade { from { opacity: 0; } }
```

## Target

Drawer: `transition: transform 300ms cubic-bezier(0.32, 0.72, 0, 1);` and change the JS `230` to `310`. Scrim fade-out: add

```css
.pp-ai-scrim.pp-ai-scrim-out { animation: pp-ai-fade-out .2s ease-out both; }
@keyframes pp-ai-fade-out { to { opacity: 0; } }
```
and in the reduced-motion line at assets/site.css:1234 add `.pp-ai-scrim-out { animation: none; }`.

JS: replace `scrim?.classList.add("hidden");` with `scrim?.classList.add("pp-ai-scrim-out");` and inside `done` add `scrim?.classList.add("hidden"); scrim?.classList.remove("pp-ai-scrim-out");`. On open (line 1234 area) add `scrim?.classList.remove("pp-ai-scrim-out");` before removing `hidden`. For reduced motion `done()` runs at once, so the scrim hides at once (existing behaviour).

## Repo conventions to follow

- Reduced-motion line for this drawer: assets/site.css:1234. Drawer curve value comes from the iOS-like drawer curve `cubic-bezier(0.32, 0.72, 0, 1)`.

## Steps

1. site.css:1181: replace `.22s ease-out` with `300ms cubic-bezier(0.32, 0.72, 0, 1)`.
2. site.css: add the two scrim-out rules after line 1184; extend line 1234.
3. app.js:1230-1250 as in Target; timer 230 becomes 310.

## Boundaries

- Do NOT change the drawer width, side (inline-start) or `pp-drawer-closed` rules (assets/site.css:544-545).
- Do NOT touch `layerOpen/layerClose` focus logic. If code drifted, STOP and report.

## Verification

- **Mechanical**: `node --check assets/js/site/app.js`.
- **Feel check**: open and close the drawer at 10% playback: scrim and panel leave together. Open, close and re-open quickly: no stuck scrim, no stuck `hidden` drawer. Reduce emulation: no slide, no fade.
- **Done when**: after closing, `#aiDrawerScrim` has `hidden` and not `pp-ai-scrim-out`.
