# 001 — Close the reduced-motion gaps (smooth scroll, pulsing dots)

- **Status**: DONE (171cbb5)
- **Commit**: 9dc01af
- **Severity**: HIGH
- **Category**: Accessibility
- **Estimated scope**: 2 files, about 8 lines

## Problem

1. `<html>` carries the Tailwind class `scroll-smooth` (`scroll-behavior: smooth`, not gated by reduced motion). Every in-page link jump and every scroll triggered by focus animates for people who asked for less motion.

```html
<!-- پشتیبان_رایانه.html:2 — current -->
<html lang="fa" dir="rtl" class="scroll-smooth">
```

2. One scroll forces `smooth` with no reduced-motion check (the neighbouring ones at assets/js/site/app.js:643 and :3014 already check `ppReduced()`):

```js
// assets/js/site/app.js:1175 — current
reportCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
```

3. Tailwind `animate-pulse` (infinite opacity loop) has no reduced-motion override anywhere. Sites: پشتیبان_رایانه.html:1035, پشتیبان_رایانه.html:2191, assets/js/site/app.js:1123, assets/js/site/app.js:2698. (`animate-spin` loaders are functional state feedback; leave them.)

## Target

```css
/* assets/site.css — append inside a new block near line 735 */
@media (prefers-reduced-motion: reduce) {
  html.scroll-smooth { scroll-behavior: auto !important; }   /* the Tailwind class is (0,1,1); !important makes it certain */
  .animate-pulse { animation: none; }
}
```

```js
// assets/js/site/app.js:1175 — target
reportCard.scrollIntoView({ behavior: ppReduced() ? 'auto' : 'smooth', block: 'nearest' });
```

(`ppReduced` is declared at assets/js/site/app.js:2713 in the same top-level scope and is already used at :643.)

## Repo conventions to follow

- Reduced-motion blocks live next to the motion they cover in assets/site.css (see the block at assets/site.css:730-737).
- JS uses `ppReduced()` (assets/js/site/app.js:2713), not a fresh `matchMedia`.

## Steps

1. In assets/site.css, directly after the closing `}` of the block that ends at line 737, add the CSS block from Target.
2. In assets/js/site/app.js line 1175, replace `'smooth'` with `ppReduced() ? 'auto' : 'smooth'`.

## Boundaries

- Do NOT remove the `scroll-smooth` class from the HTML (no markup change).
- Do NOT touch «از کجا شروع کنم؟», «پشتیبانی ریموت در سه قدم», «سیستمت کند است؟» sections.
- Do NOT touch `animate-spin`.
- No new dependencies. If the lines do not match, STOP and report.

## Verification

- **Mechanical**: `node --check assets/js/site/app.js` exits 0.
- **Feel check**: DevTools, Rendering panel, "Emulate prefers-reduced-motion: reduce". Click a header nav link: the page jumps, no glide. Open the AI diagnosis report: it scrolls into view with no glide. Switch emulation off: both glide as before. The green and purple dots stay still under reduce and pulse otherwise.
- **Done when**: under reduce, `getComputedStyle(document.documentElement).scrollBehavior === 'auto'` and `getComputedStyle(document.querySelector('.animate-pulse')).animationName === 'none'`.
