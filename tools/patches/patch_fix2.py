"""Follow-ups after the workspace cleanup (owner: "fix these problems", 2026-10-24):
1. Booking calendar previous/next month buttons are 44 px (were 32 px) — assets/site.css. So the "2 months ahead"
   hint keeps its width on narrow phones, the month name and the hint may wrap onto two rows.
2. The slow-PC speed numbers no longer flash their final value before counting up: while motion is allowed and the
   browser has IntersectionObserver, they start at zero and count up the first time the section is seen. With
   "reduce motion", without IntersectionObserver or without JavaScript the real numbers show as before.
Applies to the source at 132ec51; not idempotent.
Usage (repo root): python3 tools/patches/patch_fix2.py پشتیبان_رایانه.html assets/site.css"""
import sys
from pathlib import Path

SRC, CSS = Path(sys.argv[1]), Path(sys.argv[2])
s = SRC.read_text(encoding="utf-8")
css = CSS.read_text(encoding="utf-8")


def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n:
        raise SystemExit(f"expected {n} match(es), found {c}: {old[:90]!r}")
    s = s.replace(old, new)


# alCount reads the real value from data-al-target when the number was zeroed at start
rep("""      if (!el) return;
      const m = el.textContent.trim().match(/^([\\d\\u06F0-\\u06F9,٬٫.]+)\\s*(.*)$/);""",
    """      if (!el) return;
      const m = (el.dataset.alTarget || el.textContent).trim().match(/^([\\d\\u06F0-\\u06F9,٬٫.]+)\\s*(.*)$/);
      delete el.dataset.alTarget;""")

# a new disk choice writes fresh values: drop any stored start value first
rep("""      window.setStorageBenchmark = function (t) { alOrigBench(t); alCountAll(); };""",
    """      window.setStorageBenchmark = function (t) {
        alOrigBench(t);
        AL_NUMS.forEach(id => { const n = document.getElementById(id); if (n) delete n.dataset.alTarget; });
        alCountAll();
      };""")

# start at zero (only when the count-up will really run), so the final value never shows first
rep("""    if (benchSec && 'IntersectionObserver' in window) {
      const io = new IntersectionObserver(es => {""",
    """    if (benchSec && 'IntersectionObserver' in window) {
      if (!reduced()) AL_NUMS.forEach(id => {
        const n = document.getElementById(id); if (!n) return;
        const t = n.textContent.trim(); n.dataset.alTarget = t;
        n.textContent = t.replace(/^[\\d\\u06F0-\\u06F9,٬٫.]+/, v => /[٫.]/.test(v) ? '۰٫۰' : '۰');
      });
      const io = new IntersectionObserver(es => {""")

# the larger buttons leave less room: the month name and the "2 months ahead" hint may wrap onto two rows
rep('''            <div class="flex items-center gap-2">
              <span id="calCurrentMonthYear"''',
    '''            <div class="cal-head-meta flex items-center gap-2">
              <span id="calCurrentMonthYear"''')

CSS_ADD = """
/* ---------- cleanup follow-up: booking calendar month buttons are 44 px touch targets ---------- */
#calPrevMonthBtn, #calNextMonthBtn { width: 44px; height: 44px; }
.cal-head-meta { flex-wrap: wrap; row-gap: 4px; min-width: 0; }
"""
if "#calPrevMonthBtn, #calNextMonthBtn" in css:
    raise SystemExit("CSS already applied")

SRC.write_text(s, encoding="utf-8")
CSS.write_text(css.rstrip("\n") + "\n" + CSS_ADD, encoding="utf-8")
print("patched", SRC, CSS)
