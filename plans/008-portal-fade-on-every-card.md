# 008 — Portal: stop fading every card on every mount

- **Status**: DONE (87fded4)
- **Commit**: 9dc01af
- **Severity**: LOW
- **Category**: Purpose & frequency
- **Estimated scope**: 1 file, 2 lines

## Problem

Every `.card`, `.note` and `.strip` plays a 250ms fade each time it mounts (about 90 JSX uses in portal/src). Staff and technician panels are used all day and results re-mount on search; nested cards stack their fades. The file's own header (portal/src/styles.css:3) says "short fades only", so the fix is shorter and calmer, not removal.

```css
/* portal/src/styles.css:288-290 — current */
@keyframes p-fade { from { opacity: 0; } to { opacity: 1; } }
.card, .note, .strip { animation: p-fade .25s ease-out; }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
```
Keep the comment at line 287 (opacity only, so fixed action bars keep their containing block).

## Target

```css
.card, .note, .strip { animation: p-fade 150ms cubic-bezier(0.23, 1, 0.32, 1); }
.card .card, .card .note, .card .strip { animation: none; }   /* only the outermost block fades */
```
Leave the reduced-motion rule as is: it is a deliberate portal choice (portal/src/styles.css:3, "none with reduced motion") and not a finding.

## Repo conventions to follow

- Keep the tokens-in-CSS style of portal/src/styles.css; there is no token file for motion, so inline the curve.

## Steps

1. Replace line 289 with the two lines above.

## Boundaries

- Do NOT add transform to the keyframe (comment at line 287). Do NOT touch `.dim` (line 298, a 150ms opacity transition that is correct).
- Do NOT change React components.

## Verification

- **Mechanical**: `cd portal && npm run build` expected to pass (the executor may run it; this plan itself installs nothing).
- **Feel check**: switch between panels: content appears quickly, nested panels do not double-fade. Reduce emulation: no animation.
- **Done when**: line 289 matches Target.
