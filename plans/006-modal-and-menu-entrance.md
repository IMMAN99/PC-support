# 006 — Missed opportunity: soft entrance for modals and the mobile menu

- **Status**: DONE (4253a40)
- **Commit**: 9dc01af
- **Severity**: LOW
- **Category**: Missed opportunities
- **Estimated scope**: 1 file, about 8 lines

## Problem

Seven dialogs (booking, tracking, remote, phone code, wallet, legal, AI settings) and the mobile menu appear by removing `hidden`, so they pop in with no motion, while the AI drawer and the help panels do animate. Example:

```js
// assets/js/site/app.js:3206-3207 — current (openBookingModal)
modal.classList.remove("hidden");
modal.classList.add("grid");
```
```css
/* assets/site.css:574 — current */
.modal-glass-blur { background: rgba(11,20,36,.62); }
```
Dialog roots: پشتیبان_رایانه.html:1545, :1869, :1940, :2171, :2212, :2266, :2301. Mobile menu: پشتیبان_رایانه.html:762 (`.pp-menu`, assets/site.css:94-95).

## Target

CSS only, no JS. Animate the inner panel (modals appear centred, so the default centre origin is correct) and NOT the blurred backdrop root (a 16px backdrop blur on an animating layer is expensive):

```css
@keyframes pp-modal-in { from { opacity: 0; transform: scale(0.97); } }
.modal-glass-blur:not(.hidden) > div { animation: pp-modal-in 200ms cubic-bezier(0.23, 1, 0.32, 1) both; }
.pp-menu:not([hidden]):not(.hidden) { animation: pp-in .2s cubic-bezier(0.23, 1, 0.32, 1) both; }   /* existing keyframe assets/site.css:708 (8px rise) */
@media (prefers-reduced-motion: reduce) {
  .modal-glass-blur:not(.hidden) > div { animation-name: pp-ai-fade; animation-duration: 120ms; }   /* opacity only, keyframe at assets/site.css:1184 */
  .pp-menu:not([hidden]):not(.hidden) { animation-name: pp-ai-fade; animation-duration: 120ms; }
}
```
Exit stays instant (no JS change). Keyframes restart per open, which is correct for a one-shot entrance.

## Repo conventions to follow

- Same `:not(.hidden)` animation trick as `.pp-scr:not([hidden])` (assets/site.css:717) and `.pp-ai-scrim:not(.hidden)` (assets/site.css:1183).

## Steps

1. Append the CSS above after assets/site.css:574 (keyframe) and at the end of the file for the reduced block.
2. Confirm each dialog's first child is the panel `<div>` (assets/site.css:604 already styles `.modal-glass-blur > div`).

## Boundaries

- Do NOT edit the HTML or JS. Do NOT animate the dialog root. Do NOT change modal colors.
- A panel with `transform` becomes a containing block for `position: fixed` children: check no dialog panel contains a fixed child; if one does, STOP and report.

## Verification

- **Feel check**: open each dialog: fades and settles from 97%, no flash of blur. 10% playback: backdrop appears at once, panel eases in. Reduce emulation: fade only.
- **Done when**: all seven dialogs and the mobile menu show the entrance and none breaks focus order or scrolling (`overflow-y-auto` roots).
