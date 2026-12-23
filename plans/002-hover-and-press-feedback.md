# 002 — Gate hover lifts to real hover devices and add press feedback

- **Status**: DONE (e41bbe3)
- **Commit**: 9dc01af
- **Severity**: MEDIUM
- **Category**: Physicality / Accessibility
- **Estimated scope**: 1 file, about 12 lines

## Problem

Hover lifts are not limited to hover-capable pointers, so on a phone a tap leaves the button or chip stuck raised. None of `.pp-btn`, `.pp-chip`, `.pp-lift` has `:active` press feedback (assets/site.css has no `:active` rule at all). The orange primary button, the hero chips and the status tiles are the most touched things on the page.

```css
/* assets/site.css:47-49 — current */
  transition: transform .15s, box-shadow .15s;
}
.pp-btn:hover { transform: translateY(-2px); box-shadow: 0 12px 28px -12px rgba(255,107,44,.85); color: var(--orange-ink); }
/* assets/site.css:152 */
.pp-chip:hover { transform: translateY(-3px); }
/* assets/site.css:724-725 */
.pp-lift { transition: transform .2s, box-shadow .2s; }
.pp-lift:hover { transform: translateY(-5px); box-shadow: 0 22px 44px -24px var(--shadow); }
```

## Target

Colors, orange, gradients and fonts stay exactly as they are (locked). Only the hover rules move into a media query and a press rule is added:

```css
@media (hover: hover) and (pointer: fine) {
  .pp-btn:hover { transform: translateY(-2px); box-shadow: 0 12px 28px -12px rgba(255,107,44,.85); color: var(--orange-ink); }
  .pp-chip:hover { transform: translateY(-3px); }
  .pp-lift:hover { transform: translateY(-5px); box-shadow: 0 22px 44px -24px var(--shadow); }
}
.pp-btn:active, .pp-chip:active { transform: scale(0.97); transition-duration: 100ms; }
```

The `.pp-btn` and `.pp-chip` base transition stays `transform .15s` (inside the 100–160ms press budget). Because `:active` follows the hover block and `.pp-btn:hover` has equal specificity, keep the `:active` rule AFTER the media query so a pressed hovered button scales down instead of lifting.

## Repo conventions to follow

- Hover gating exemplar: assets/site.css:918 `@media (hover: hover) and (pointer: fine) { .pp-plan:hover, .pp-pack:hover { translate: 0 -4px; } }`.
- The reduced-motion block at assets/site.css:735-736 already sets `transition: none` and `transform: none` on hover for these classes; add `:active` there:
  `.pp-btn:active, .pp-chip:active { transform: none; }`.

## Steps

1. assets/site.css:49, :152, :725: delete the three `:hover` rules and re-add them inside one `@media (hover: hover) and (pointer: fine) { ... }` block placed right after line 725.
2. Directly after that block add `.pp-btn:active, .pp-chip:active { transform: scale(0.97); transition-duration: 100ms; }`.
3. In the reduced-motion block (assets/site.css:735-736) append `.pp-btn:active, .pp-chip:active { transform: none; }` to line 736's selector list or a new line.

## Boundaries

- Do NOT change any color, shadow color, radius or font.
- Do NOT touch `.pp-plan`/`.pp-pack` (already gated) or the Tailwind button rule in the HTML (already gated and has `:active`).
- Do NOT touch get-help cards, remote steps, #slow-pc. If a step does not match, STOP and report.

## Verification

- **Mechanical**: open the page; no CSS parse errors in the console.
- **Feel check**: mouse: hover lifts, press squeezes slightly and springs back. Phone or DevTools touch emulation: tapping a chip or `.pp-btn` squeezes while held and never stays lifted. Slow animations to 10% and confirm the squeeze starts immediately. Reduce emulation: no movement on hover or press.
- **Done when**: `getComputedStyle` of a tapped `.pp-btn` on a touch device shows `transform: none` after release.
