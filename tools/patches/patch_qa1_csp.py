"""QA-1 (audit 2026-10-28, C-01 + S-01): the page script leaves the HTML and inline event handlers go, so the website can
run under a Content-Security-Policy without 'unsafe-inline' for scripts.
- on(click|change|submit|keydown)="…" attributes, also inside JavaScript template strings, become data-on…="…";
  assets/js/site/actions.js calls the named functions (no eval).
- Three handlers with real code become named functions: aiImageDropKeydown, trackFromRemoteSuccess, phoneCodeKeydown.
- The main script moves to assets/js/site/app.js, the two motion scripts to assets/js/site/motion.js.
- The head keeps one inline script (theme boot + the 'js' class for motion); the Caddyfile allows it by its sha256 hash.
Applies to the source at commit 78c46d1; it is not idempotent. The build (tools/ops/assemble_offline.py), the tests and
assets/js/site/actions.js changed in the same commit; the CSP hash of the theme boot is in deploy/Caddyfile.
Usage (repo root): python3 tools/patches/patch_qa1_csp.py پشتیبان_رایانه.html
Every replacement asserts its exact match count; nothing is written if any check fails."""
import re
import sys
from pathlib import Path

SRC = Path(sys.argv[1])
ROOT = SRC.resolve().parent
s = SRC.read_text(encoding="utf-8")


def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n:
        raise SystemExit(f"expected {n} match(es), found {c}: {old[:90]!r}")
    s = s.replace(old, new)


def cut(start_marker, end_marker):
    """Remove and return the text between start_marker and end_marker (both exclusive)."""
    global s
    a = s.index(start_marker) + len(start_marker)
    b = s.index(end_marker, a)
    body = s[a:b]
    s = s[:a] + s[b:]
    return body


# ---- 1. handlers that hold real code become named functions ----
rep("""onkeydown="if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); document.getElementById('aiImageFileInput').click(); }\"""",
    'onkeydown="aiImageDropKeydown(event)"')
rep("""onclick="var c=document.getElementById('remoteSuccessCode').textContent; closeRemoteModal(); openTrackingModalWithCode(c, lastSubmittedLast4);\"""",
    'onclick="trackFromRemoteSuccess()"')
rep("""onkeydown="if (event.key === 'Escape') { event.stopPropagation(); closePhoneCode(false); }\"""",
    'onkeydown="phoneCodeKeydown(event)"')
NEW_FUNCS = """
    /* QA-1: former inline handlers with code of their own (CSP without 'unsafe-inline'). */
    function aiImageDropKeydown(event) {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); document.getElementById('aiImageFileInput').click(); }
    }
    function trackFromRemoteSuccess() {
      const c = document.getElementById('remoteSuccessCode').textContent;
      closeRemoteModal(); openTrackingModalWithCode(c, lastSubmittedLast4);
    }
    // stopImmediatePropagation: the page's own Escape listener sits on document too (after actions.js's).
    function phoneCodeKeydown(event) {
      if (event.key === 'Escape') { event.stopImmediatePropagation(); closePhoneCode(false); }
    }
"""

# ---- 2. every remaining on*="…" attribute (markup and template strings) becomes data-on*="…" ----
s, n = re.subn(r'(?<=\s)on(click|change|submit|keydown)="', r'data-on\1="', s)
if n != 177:
    raise SystemExit(f"expected 177 inline handlers, found {n}")
# handlers with an if/else or a DOM lookup in their argument become named functions too
rep("""data-onclick="if (selectedBookingServiceIds.size) goToBookingStep(2); else showToast('حداقل یک مورد را انتخاب کن.');\"""",
    'data-onclick="bookingStep1Next()"')
rep("""data-onclick="openTrackingModalWithCode(document.getElementById('bookSuccessCode').textContent, lastSubmittedLast4)\"""",
    'data-onclick="trackFromBookingSuccess()"')
rep("""data-onchange="this.closest('label').classList.toggle('opacity-60', !this.checked)\"""",
    'data-onchange="dimLabelWhenUnchecked(this)"')
NEW_FUNCS = NEW_FUNCS.replace("    // stopImmediatePropagation", """    function trackFromBookingSuccess() {
      openTrackingModalWithCode(document.getElementById('bookSuccessCode').textContent, lastSubmittedLast4);
    }
    function bookingStep1Next() {
      if (selectedBookingServiceIds.size) goToBookingStep(2); else showToast('حداقل یک مورد را انتخاب کن.');
    }
    function dimLabelWhenUnchecked(input) {
      input.closest('label').classList.toggle('opacity-60', !input.checked);
    }
    // stopImmediatePropagation""")
if re.search(r'(?<=\s)on[a-z]+=["\']', s):
    raise SystemExit("an inline handler is left: " + re.search(r'(?<=\s)on[a-z]+=["\'][^"\']*', s).group(0))

# ---- 3. scripts out of the HTML ----
# 3a. the body's 'js' class script joins the head's theme boot (one inline script, allowed by hash)
JS_CLASS = """  <script>
    (function () { try {
      var ok = ('IntersectionObserver' in window) &&
               !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      if (ok) document.documentElement.classList.add('js');
    } catch (e) {} })();
  </script>
"""
rep(JS_CLASS, "")
rep("""      window.__poshtibanThemeDark = dark;
    })();
  </script>""", """      window.__poshtibanThemeDark = dark;
      // DESIGN-STEP1: soft reveal only when motion is allowed and IntersectionObserver exists
      try {
        if (('IntersectionObserver' in window) && !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) {
          document.documentElement.classList.add('js');
        }
      } catch (_) {}
    })();
  </script>""")

rep("""    (function () {
      var mode = 'auto';""", """    (function () {
      // QA-1: the production build puts its settings in a JSON block (no inline script but this one is allowed)
      try {
        var cfg = document.getElementById('poshtiban-config');
        if (cfg) window.POSHTIBAN_CONFIG = JSON.parse(cfg.textContent);
      } catch (_) {}
      var mode = 'auto';""")

# 3b. main script
MAIN_START = '<script src="assets/js/ai/local-guide.js"></script>\n  <script>\n'
main_js = cut(MAIN_START, "  </script>\n")
rep(MAIN_START + "  </script>\n",
    '<script src="assets/js/ai/local-guide.js"></script>\n'
    '  <script src="assets/js/site/actions.js"></script>\n'
    '  <script src="assets/js/site/app.js"></script>\n')

# 3c. the two motion scripts after the main script
m = re.search(r'\n  <script>\n(    /\* DESIGN-STEP1 — ناظر ورود نرم.*?)  </script>\n(.*?)  <script>\n(.*?)  </script>\n', s, re.S)
if not m:
    raise SystemExit("motion scripts not found")
motion_js = m.group(1) + "\n" + m.group(3)
s = s[:m.start()] + "\n" + m.group(2) + '  <script src="assets/js/site/motion.js"></script>\n' + s[m.end():]

if s.count("<script>") != 1:  # the theme boot; JSON-LD and the dev-only Tailwind config are checked below
    left = [x.start() for x in re.finditer(r"<script>", s)]
    if len(left) != 2 or "tailwind.config" not in s[left[1]:left[1] + 80]:
        raise SystemExit(f"unexpected inline scripts left: {len(left)}")


out = ROOT / "assets/js/site"
out.mkdir(parents=True, exist_ok=True)
(out / "app.js").write_text(
    "/* Poshtiban PC — page script (moved out of پشتیبان_رایانه.html in QA-1). Event handlers are data-on*=\"…\" attributes\n"
    "   run by actions.js. Classic script: top-level functions are globals the attributes and the tests call. */\n"
    + main_js + NEW_FUNCS, encoding="utf-8")
(out / "motion.js").write_text(
    "/* Poshtiban PC — reveal-on-scroll and number counters (moved out of the HTML in QA-1). */\n" + motion_js,
    encoding="utf-8")
SRC.write_text(s, encoding="utf-8")
print("QA-1 applied:", n, "handlers;", len(main_js.splitlines()), "+", len(motion_js.splitlines()), "script lines moved")
