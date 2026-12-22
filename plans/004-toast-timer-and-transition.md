# 004 — Toast: stop the early hide on back-to-back toasts and drop `transition: all`

- **Status**: DONE (ed14e80, d212378)
- **Commit**: 9dc01af
- **Severity**: MEDIUM
- **Category**: Interruptibility / Performance
- **Estimated scope**: 2 files, about 6 lines

## Problem

`showToast` starts a new 3200ms hide timer on every call and never clears the old one. A second toast shown 1s after the first is hidden 2.2s too early by the first timer. The toast element also uses Tailwind `transition-all` (a `transition: all` finding) for a pure opacity change; and under reduced motion the toast gets `transition: none`, so it pops with no fade at all (reduced motion should keep opacity feedback). The same `transition-all duration-500` sits on the tracking modal's progress bar, which animates `width`.

```js
// assets/js/site/app.js:262-269 — current
toast.classList.remove("opacity-0", "pointer-events-none");
...
setTimeout(() => {
  toast.classList.add("opacity-0", "pointer-events-none");
  if (said && said.textContent === msg) said.textContent = '';
}, 3200);
```
```html
<!-- پشتیبان_رایانه.html:1411 — current (class list shortened) -->
<div id="toastBox" ... opacity-0 pointer-events-none transition-all duration-300">
<!-- پشتیبان_رایانه.html:1924 -->
<div id="trackProgressBar" class="h-full bg-brand-blue rounded-full transition-all duration-500" style="width: 0%"></div>
```
```css
/* assets/site.css:735 — current, includes #toastBox */
.pp-lift, .pp-btn, .pp-chip, .pp-step, .pp-steps-fill, .pp-faq-q .faq-icon, .pp-screen, #toastBox { transition: none; }
```

## Target

```js
let toastTimer = 0;               // declared once, above showToast
...
clearTimeout(toastTimer);
toastTimer = setTimeout(() => { ...same body... }, 3200);
```
HTML: `#toastBox` class `transition-all duration-300` becomes `transition-opacity duration-200`. `#trackProgressBar` class `transition-all duration-500` becomes `transition-[width] duration-300` (still a layout property on a 4px bar: acceptable, rare). CSS: remove `#toastBox` from the `transition: none` list at site.css:735 and add `@media (prefers-reduced-motion: reduce) { #toastBox { transition-duration: 120ms; } }` so the fade stays.

## Repo conventions to follow

- Timer handles are plain module-scope `let` variables, see `drawerTimer` (app.js:1231) and `themeTransitionTimer` (app.js:2244).

## Steps

1. app.js: add `let toastTimer = 0;` immediately before `function showToast` (line 257); `clearTimeout(toastTimer);` before the `setTimeout`; assign its result to `toastTimer`.
2. HTML:1411 and :1924: class swaps above.
3. assets/site.css:735: delete `, #toastBox`; add the reduced-motion rule on a new line below the block.

## Boundaries

- Do NOT change the 3200ms duration, toast position, copy, or `role="status"`.
- No new dependencies. If lines drift, STOP and report.

## Verification

- **Mechanical**: `node --check assets/js/site/app.js`.
- **Feel check**: trigger a toast, trigger another after 1s: the second stays a full 3.2s. Slow animation 10%: it fades, no slide. Reduce emulation: still fades (short), no movement.
- **Done when**: `grep -n "transition-all" پشتیبان_رایانه.html` no longer lists lines 1411 and 1924.
