"""R2 patch (approved 2026-10-21, Poshtiban_PC_R2_Fixes_Preview.md): windows become real dialogs
(role, name, focus in / kept in / returned), help tab 01 no longer repeats the AI section, and the
disk switch buttons get a 44 px height. Colours, window text, field borders, close-button size and
motion limits are in assets/site.css (R2 block).
Applies to the R1b source (commit 30be623); it is not idempotent.
Usage (repo root): python3 tools/patches/patch_r2.py پشتیبان_رایانه.html
Every replacement asserts its exact match count; nothing is written if any check fails."""
import sys
from pathlib import Path

SRC = Path(sys.argv[1])
s = SRC.read_text(encoding="utf-8")


def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n:
        raise SystemExit(f"expected {n} match(es), found {c}: {old[:90]!r}")
    s = s.replace(old, new)


# ---------------- A-1: dialog role and name on every window ----------------
for wid, label in (("remoteModal", "remoteModalTitle"), ("trackingModal", "trackingModalTitle"),
                   ("walletModal", "walletModalTitle"), ("aiSettingsModal", "aiSettingsModalTitle")):
    rep(f'<div id="{wid}" class="fixed inset-0 modal-glass-blur hidden',
        f'<div id="{wid}" role="dialog" aria-modal="true" aria-labelledby="{label}" class="fixed inset-0 modal-glass-blur hidden')
# booking has a title per step, so it carries its own name
rep('<div id="bookingModal" class="fixed inset-0 modal-glass-blur hidden',
    '<div id="bookingModal" role="dialog" aria-modal="true" aria-label="رزرو نوبت حضوری" class="fixed inset-0 modal-glass-blur hidden')
rep('<div id="aiChatDrawer" class="fixed inset-y-0',
    '<div id="aiChatDrawer" role="dialog" aria-modal="true" aria-labelledby="aiChatDrawerTitle" class="fixed inset-y-0')

H3 = '<h3 class="text-xl font-bold mt-1 text-brand-dark dark:text-white">'
rep(H3 + "درخواست پشتیبانی ریموت</h3>", '<h3 id="remoteModalTitle" ' + H3[4:] + "درخواست پشتیبانی ریموت</h3>")
rep(H3 + "پیگیری وضعیت درخواست</h3>", '<h3 id="trackingModalTitle" ' + H3[4:] + "پیگیری وضعیت درخواست</h3>")
rep(H3 + "اعتبار محلی</h3>", '<h3 id="walletModalTitle" ' + H3[4:] + "اعتبار محلی</h3>")
rep('<h3 class="text-lg font-bold mt-1 text-brand-dark dark:text-white">کلید هوش مصنوعی خودت (اختیاری)</h3>',
    '<h3 id="aiSettingsModalTitle" class="text-lg font-bold mt-1 text-brand-dark dark:text-white">کلید هوش مصنوعی خودت (اختیاری)</h3>')
rep('<h3 class="text-xs sm:text-sm font-bold text-brand-dark dark:text-white">مشاور هوشمند پشتیبان پی‌سی</h3>',
    '<h3 id="aiChatDrawerTitle" class="text-xs sm:text-sm font-bold text-brand-dark dark:text-white">مشاور هوشمند پشتیبان پی‌سی</h3>')

# ---------------- A-1: focus moves in, stays in, and returns (one helper for all windows) ----------------
rep("    function initR1Home() {\n", """    /* R2 (A-1): every window is a dialog. Watching the class attribute covers all open/close paths
       (buttons, backdrop, Esc, step changes) without touching each function. */
    const DIALOG_IDS = ['remoteModal', 'bookingModal', 'trackingModal', 'walletModal', 'aiSettingsModal', 'aiChatDrawer'];
    const dialogStack = [];
    let lastFocusOutside = null;   // the AI advisor focuses its own field before the observer runs
    const dialogIsOpen = el => !el.classList.contains('hidden') && !el.classList.contains('translate-x-full');
    const dialogFocusables = el => [...el.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]')]
      .filter(e => e.offsetParent !== null);
    function initDialogs() {
      DIALOG_IDS.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.querySelectorAll('h3').forEach(h => { h.tabIndex = -1; });
        let wasOpen = dialogIsOpen(el);
        new MutationObserver(() => {
          const open = dialogIsOpen(el);
          if (open === wasOpen) return;
          wasOpen = open;
          if (open) {
            dialogStack.push({ el, back: el.contains(document.activeElement) ? lastFocusOutside : document.activeElement });
            requestAnimationFrame(() => {
              if (el.contains(document.activeElement)) return;
              const title = [...el.querySelectorAll('h3')].find(h => h.offsetParent !== null);
              (title || dialogFocusables(el)[0])?.focus({ preventScroll: true });
            });
          } else {
            const i = dialogStack.findIndex(d => d.el === el);
            if (i < 0) return;
            const back = dialogStack.splice(i, 1)[0].back;
            if (back && back.isConnected && back.offsetParent !== null) back.focus({ preventScroll: true });
          }
        }).observe(el, { attributes: true, attributeFilter: ['class'] });
      });
      document.addEventListener('focusin', e => { if (!e.target.closest('[role="dialog"]')) lastFocusOutside = e.target; });
      document.addEventListener('keydown', e => {
        if (e.key !== 'Tab' || !dialogStack.length) return;
        const top = dialogStack[dialogStack.length - 1].el;
        const items = dialogFocusables(top);
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1], at = document.activeElement;
        if (!top.contains(at)) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
      });
    }

    function initR1Home() {
      initDialogs();
""")

# ---------------- D-1: help tab 01 keeps its list and button; the AI section below has the title and text ----------------
TAB1_OLD_HEAD = ('<div class="pp-panel-main"><b>عیب‌یاب هوشمند رایانه</b><p>مشکل سیستمت را بنویس یا عکس صفحهٔ آبی یا پیام خطا را بفرست '
                 'تا علت‌های احتمالی و راه‌حل‌های پیشنهادی را ببینی.</p><a href="#ai-diagnostic" class="pp-btn">شروع عیب‌یابی سیستم</a></div>')
a = s.index('id="helpPanel-ai"')
u0 = s.index('<ul class="pp-ticks">', a)
u1 = s.index('</ul>', u0) + len('</ul>')
TICKS = s[u0:u1]
rep(TAB1_OLD_HEAD + "\n      " + TICKS,
    '<div class="pp-panel-main">' + TICKS + '<a href="#ai-diagnostic" class="pp-btn">شروع عیب‌یابی سیستم</a></div>')

# ---------------- D-4: disk switch — 44 px buttons; stacked on phones (assets/site.css .pp-diskswitch) ----------------
rep('<div class="inline-flex p-1 rounded-full bg-brand-lightGray dark:bg-neutral-800 border border-black/[0.06] dark:border-white/[0.06]">\n          <button onclick="setStorageBenchmark(\'hdd\')"',
    '<div class="pp-diskswitch inline-flex p-1 rounded-full bg-brand-lightGray dark:bg-neutral-800 border border-black/[0.06] dark:border-white/[0.06]">\n          <button onclick="setStorageBenchmark(\'hdd\')"')

SRC.write_text(s, encoding="utf-8")
print("R2 patch applied:", SRC)
