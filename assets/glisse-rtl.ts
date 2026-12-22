/* Shared by portal/ and site/. Glisse 1.0.2 counts the highlight of SegmentedControl and TabBar from the left, so in RTL it lands on
   the wrong item. Both apps therefore run them left-to-right with their items reversed. These two helpers give the reversed row its
   logical order back. Remove all of it when Glisse follows the writing direction there. */
interface Key { key: string; currentTarget: HTMLElement; preventDefault(): void; stopPropagation(): void }
const rowOf = (el: Element) => [...el.querySelectorAll<HTMLElement>("button.lg-tab")];

/** Use as onKeyDownCapture. Down is next and Up is previous (Glisse ignores both); Home and End are the first and last option as read. */
export const rowKeys = (reversed: boolean) => (e: Key) => {
  const row = rowOf(e.currentTarget), at = row.indexOf(document.activeElement as HTMLElement), next = reversed ? -1 : 1;
  const to = e.key === "ArrowDown" ? at + next : e.key === "ArrowUp" ? at - next : e.key === "Home" ? (reversed ? -1 : 0) : e.key === "End" ? (reversed ? 0 : -1) : null;
  if (to === null || at < 0) return;
  e.preventDefault(); e.stopPropagation();
  const tab = row.at(to % row.length)!;
  tab.click(); tab.focus();
};

/** Tells screen readers «1 of 3» in reading order; glisse-tokens.css sets the same order for browsers that support reading-order. */
export function markOrder(el: Element | null, reversed: boolean) {
  if (!el) return;
  rowOf(el).forEach((tab, i, row) => {
    tab.setAttribute("aria-posinset", String(reversed ? row.length - i : i + 1));
    tab.setAttribute("aria-setsize", String(row.length));
    tab.style.setProperty("--row-order", String(reversed ? row.length - i : i + 1));
  });
}
