import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// GR-01: jsdom has no layout, so this guards the two rules. The bar must not move when a field gains or loses focus: it came back under the finger and the tap on «فرستادن قیمت» was lost.
const css = readFileSync(join(__dirname, "../styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

it("the phone's bottom action bar does not depend on focus", () => {
  expect(css.match(/[^{}]*:focus[^{}]*\.actions[^{}]*\{/g)).toBeNull();
});
it("a focused control stops above the bar", () => {
  expect(css).toMatch(/main\.has-actions :is\(input, textarea, select, button, a\) \{ scroll-margin-bottom: calc\(var\(--actions-h, 150px\) \+ 12px\); \}/);
});
