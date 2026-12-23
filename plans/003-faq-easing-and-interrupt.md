# 003 — FAQ accordion: ease-out on close and no jump when toggled mid-motion

- **Status**: DONE (63ca82d)
- **Commit**: 9dc01af
- **Severity**: MEDIUM
- **Category**: Easing & duration / Interruptibility
- **Estimated scope**: 1 file, about 12 lines

## Problem

The FAQ answer closes with `ease-in` (slow start, delays the moment the user watches). If a person re-opens an answer while it is closing, the running animation is cancelled and the open animation restarts from `0px`, so the answer visibly snaps shut and regrows.

```js
// assets/js/site/app.js:4334 — current (cancel throws away the mid-flight height)
if (answer._faqAnim) { answer._faqAnim.cancel(); answer._faqAnim = null; answer.style.overflow = ""; answer.style.height = ""; }
...
// assets/js/site/app.js:4347-4352 — current (open)
answer.style.overflow = "hidden";
const target = answer.scrollHeight;
const anim = answer.animate(
  [{ height: "0px" }, { height: target + "px" }],
  { duration: 220, easing: "ease-out" }
);
// assets/js/site/app.js:4361-4365 — current (close)
const anim = answer.animate(
  [{ height: current + "px" }, { height: "0px" }],
  { duration: 180, easing: "ease-in" }
);
```

Animating `height` on an accordion is the documented exception; keep it.

## Target

```js
// 4334: remember where it was, then cancel
let from = 0;
if (answer._faqAnim) { from = answer.getBoundingClientRect().height; answer._faqAnim.cancel(); answer._faqAnim = null; answer.style.overflow = ""; answer.style.height = ""; }
// open: start from `from` (0 when nothing was running)
[{ height: from + "px" }, { height: target + "px" }], { duration: 220, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }
// close:
[{ height: current + "px" }, { height: "0px" }], { duration: 180, easing: "cubic-bezier(0.23, 1, 0.32, 1)" }
```

Measure `from` BEFORE `cancel()` (cancel resets the rendered height). Reduced motion keeps the existing early return (no animation).

## Repo conventions to follow

- Curve exemplar: `cubic-bezier(.23, 1, .32, 1)` at assets/site.css:614 and assets/js/site/motion.js:56.
- `reduceMotion` is already computed at app.js:4337 and checked at :4345 and :4358.

## Steps

1. app.js:4334: capture `from` before cancel (code above).
2. app.js:4351: change `"0px"` to `from + "px"`; change easing to `"cubic-bezier(0.23, 1, 0.32, 1)"`.
3. app.js:4364: change easing to `"cubic-bezier(0.23, 1, 0.32, 1)"`.

## Boundaries

- Do NOT touch the icon logic, aria attributes or the `hidden` toggling.
- Do NOT change durations. Do NOT add dependencies. If lines do not match, STOP and report.

## Verification

- **Mechanical**: `node --check assets/js/site/app.js`.
- **Feel check**: click a question; close it; click it again halfway through the close. The answer must grow from where it was, with no snap to zero. Spam-click five times: no flicker, final state matches the arrow. Animations panel at 10%: close now starts fast. Reduce emulation: instant open and close.
- **Done when**: no visible jump on mid-close re-open and `grep -n "ease-in" assets/js/site/app.js` finds nothing in the FAQ function.
