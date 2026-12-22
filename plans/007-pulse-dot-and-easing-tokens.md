# 007 — Shared easing tokens and a cheaper online-dot pulse

- **Status**: DONE (7ee6e52, 5d20d94)
- **Commit**: 9dc01af
- **Severity**: LOW
- **Category**: Cohesion & tokens / Performance
- **Estimated scope**: 3 files, about 20 lines

## Problem

A. There are no easing tokens. Near-identical strong curves are typed by hand in four places and weak keywords elsewhere:
- `cubic-bezier(.23, 1, .32, 1)`: assets/site.css:614, assets/js/site/motion.js:56
- `cubic-bezier(.16,1,.3,1)`: پشتیبان_رایانه.html:622-662 (many)
- `cubic-bezier(.2,.7,.2,1)`: پشتیبان_رایانه.html:679 (theme change)
- bare `ease-out`: assets/site.css:314, :717, :718, :723, :1181

B. The online presence dot animates `box-shadow` forever, repainting every frame on every page, in the fixed header:
```css
/* assets/site.css:84 — current */
.pp-dot[data-state="online"] { background: #3DDC97; animation: pp-pulse 1.8s infinite; }
/* assets/site.css:704 */
@keyframes pp-pulse { 0% { box-shadow: 0 0 0 0 rgba(61,220,151,.55) } 70% { box-shadow: 0 0 0 10px rgba(61,220,151,0) } 100% { box-shadow: 0 0 0 0 rgba(61,220,151,0) } }
```
(Reduced motion already drops it: assets/site.css:733.)

## Target

```css
/* assets/site.css :root (line 7) — add */
--ease-out: cubic-bezier(0.23, 1, 0.32, 1);
```
Replace `ease-out` in the five site.css declarations above with `var(--ease-out)`, and `.pp-bar .bench-bar`'s literal at :614 with `var(--ease-out)`. In the HTML inline CSS replace `cubic-bezier(.16,1,.3,1)` with `var(--ease-out)` (site.css loads after the inline style but custom properties resolve at use time, so order is safe). In motion.js:56 leave `EASE` as the literal (WAAPI cannot read a var in a keyframe string reliably) and add a comment pointing to `--ease-out`. Leave `.pp-think` and `.pp-step-count` (linear) alone.

For B, cap the repeats and keep the same look:
```css
.pp-dot[data-state="online"] { background: #3DDC97; animation: pp-pulse 1.8s 3; }
```
Three pulses then rest, matching how the repo already caps `.pp-bob` at assets/site.css:722.

## Repo conventions to follow

- Iteration cap pattern: assets/site.css:722. Tokens belong in the existing `:root` at assets/site.css:7.

## Steps

1. Add the token; swap the site.css keywords (lines above).
2. Edit the HTML inline curves (visual result differs by less than 2% on the curve; confirm by eye).
3. Edit line 84 as above.

## Boundaries

- Do NOT touch colors, fonts, gradients. Do NOT change any duration. Do NOT touch the get-help, remote-steps or #slow-pc rules (the bench bar at :614 belongs to #slow-pc: SKIP that one line).
- If a line drifted, STOP and report.

## Verification

- **Feel check**: hover cards, scroll reveals and the theme toggle should feel the same. Header dot pulses three times then stays solid. Reduce emulation: no pulse.
- **Done when**: `grep -c "cubic-bezier" assets/site.css` drops and `--ease-out` is defined once.
