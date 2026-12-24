# Design rules — Poshtiban PC

Rules the owner set for every page (public site and portal). Read before building or changing UI.

## Typography

- **Text always uses Vazirmatn (`assets/vazirmatn-inlined.css`). Any new font must fully support Persian. Never switch to a Latin-only font.**
  Why: the site is Persian.
  <!-- 2026-12-01: "Keep the current Persian font. NEVER switch to a Latin-only font. Any new font MUST fully support Persian." -->

## Color

- **Keep the blue gradient backgrounds and the orange primary-button style (`.pp-btn`). Never remove or flatten them in a redesign or polish pass, and never treat them as a "generic AI look".**
  Why: they are the site's look, chosen by the owner.
  <!-- 2026-12-01: "Keep the blue gradient backgrounds and the orange primary-button style. Do not remove them as a 'generic AI look'." -->

## Spacing & layout

- **Every page is right-to-left (RTL) and shows Persian digits (۰–۹) everywhere; the English page is the only exception.**
  Why: Persian readers.
  <!-- 2026-12-01: "Keep RTL layout and Persian digits everywhere." -->
- **On phones (below 900 px) the home hero runs in this order, top to bottom: the title and its first paragraph, the laptop illustration, the 4 problem chips, the ask box with «شروع عیب‌یابی سیستم», then everything else in its existing order.**
  Why: owner decision; the chips change the laptop picture, so they sit right under it.
  <!-- 2026-12-06: "title and first description; laptop illustration; the 4 chips, which change the laptop view; the input with «شروع عیب‌یابی سیستم»; everything else, in its current order" -->
- **A card's rounded corners clip everything inside it cleanly: a dark strip at the bottom (such as «باز تکرار شد؟ درخواست پشتیبانی ریموت») follows the card's corner radius with no white corner showing outside it, and a progress bar at the top stays inside the card's rounded top corners.**
  Why: owner decision.
  <!-- 2026-12-06: "white rounded corners at the bottom-left and bottom-right outside the dark strip; fix to one clean rounded edge. The orange bar must stay inside the box's top corners." -->

## Interaction

- **Every arrow and chevron points the way its action moves the content or the visitor. In RTL, "previous" / "back" sits on the right and points right; "next" sits on the left and points left; a "go" / "continue" arrow points left. The English (LTR) page mirrors all of them.**
  Draw arrows as SVG with `data-arrow="next"` or `data-arrow="back"` (`html[dir="ltr"] [data-arrow]` flips them); never use the ‹ › « » characters as arrows, because the browser mirrors them in RTL.
  Why: owner decision.
  <!-- 2026-12-06: "Each MUST point in the direction its action moves the content or the visitor. In RTL: 'previous' sits on the right and points right; 'next' sits on the left and points left; a 'go / continue' arrow points left." -->
- **A tab label never wraps onto a second line, and a tab row never wraps or stacks; when the tabs don't fit, the row scrolls sideways (`.pp-seg`).**
  Why: owner decision.
  <!-- 2026-12-06: "A label MUST never wrap; if the tabs don't fit, the row scrolls sideways." Applies to every tab bar. -->
- **An option that holds credits says whether the customer has enough as soon as it is chosen: sign in first, then enough / not enough with the missing number, a buy link in a new tab and the free choice; back from buying it looks again by itself.** Use `creditGate()` on the site and `CreditCheck` in the portal for every new option of this kind. The server's own check when the request is sent always stays.
  Why: nobody should fill in a whole form and only then hear that the credit is short.
  <!-- 2026-12-24: "the site must check and see if the account has at least that amount and then let it accept otherwise must say buy credits, if the customer is not logged in first login and then check ... this should be a routine of our website" -->
