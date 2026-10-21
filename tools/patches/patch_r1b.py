"""R1b patch (approved 2026-10-20): AI troubleshooter head, remote steps, «سیستمت کند است؟» (speed +
bottleneck as two tabs), office, FAQ and footer rebuilt; photos removed; the old glass/halo/photo
styles removed; windows and the remaining tool markup take the new colours from assets/site.css.
Applies to the R1a source (commit d1dda99); it is not idempotent.
Usage (repo root): python3 tools/patches/patch_r1b.py پشتیبان_رایانه.html
Every replacement asserts its exact match count; nothing is written if any check fails."""
import re
import sys
from pathlib import Path

SRC = Path(sys.argv[1])
HERE = Path(__file__).parent / "r1b"
s = SRC.read_text(encoding="utf-8")


def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n:
        raise SystemExit(f"expected {n} match(es), found {c}: {old[:90]!r}")
    s = s.replace(old, new)


def between(start, end):
    for m in (start, end):
        if s.count(m) != 1:
            raise SystemExit(f"marker not unique ({s.count(m)}): {m[:90]!r}")
    a, b = s.index(start), s.index(end)
    if b <= a:
        raise SystemExit(f"markers out of order: {start[:60]!r}")
    return a, b


def cut(start, end, new):
    """Replace s[start : end) — the end marker is kept."""
    global s
    a, b = between(start, end)
    s = s[:a] + new + s[b:]


def grab(start, end):
    a, b = between(start, end)
    return s[a:b]


frag = lambda name: (HERE / name).read_text(encoding="utf-8")
TICK = ('<li><span class="pp-tick" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" '
        'stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"></path></svg></span>{}</li>')

# ---------------- styles: old photo / halo / glass layers out, focus ring in the new accent ----------------
rep("""    section[class*="bg-brand-lightGray"] { position: relative; }
    section[class*="bg-brand-lightGray"]::before,
    section[class*="bg-brand-lightGray"]::after { content: ""; position: absolute; left: 0; right: 0; height: 48px; pointer-events: none; }
    section[class*="bg-brand-lightGray"]::before { top: 0; background: linear-gradient(to bottom, rgba(0,113,227,.035) 0%, rgba(0,113,227,0) 100%); }
    #ai-diagnostic::after, #bottleneck::after { bottom: 0; background: linear-gradient(to top, rgba(168,85,247,.025) 0%, rgba(168,85,247,0) 100%); }
    .dark section[class*="bg-brand-lightGray"]::before { background: linear-gradient(to bottom, rgba(0,113,227,.055) 0%, rgba(0,113,227,0) 100%); }
    .dark #ai-diagnostic::after, .dark #bottleneck::after { background: linear-gradient(to top, rgba(168,85,247,.040) 0%, rgba(168,85,247,0) 100%); }
""", "")
cut("    /* D-04 — هالهٔ گوشه:", "    /* D-08 — نوارهای سنجش:", "")
rep(" halo-corner halo-br", "", 1)
rep(" halo-corner halo-tr", "", 1)
assert "halo-" not in s.split("</style>", 1)[1], "halo class still used"
cut("    /* ===== DESIGN-STEP3A — «زنده‌شدن» صفحه", "    /* ===== DESIGN-STEP4D", """    /* T-17: red "0 online" state (text, not colour alone, carries the meaning) */
    .pres-off { background-color: rgba(225,29,72,.10); color: #be123c; border-color: rgba(225,29,72,.25); }
    .dark .pres-off { background-color: rgba(244,63,94,.16); color: #fda4af; border-color: rgba(244,63,94,.3); }

""")
cut("    /* The existing header glass is the shared material reference. */", "    /* A one-shot color/surface transition; never animates layout. */",
    "    /* R1: cards, windows and drawers take their surfaces from assets/site.css (old glass layer removed). */\n")
rep("      outline: 2px solid #0071e3 !important;", "      outline: 2px solid var(--accent) !important;")
rep("      outline-color: #4da3ff !important;", "      outline-color: var(--accent) !important;")

# ---------------- hero: no comma in the H1 (owner decision R2-01) ----------------
rep('هر ساعت شبانه‌روز،<br>', 'هر ساعت شبانه‌روز<br>')

# ---------------- help tabs: the full approved problem lists ----------------
rep(TICK.format("ویروس، پنجره‌های ناخواسته و کندی برنامه‌ها") + "</ul>",
    TICK.format("ویروس، پنجره‌های ناخواسته و کندی برنامه‌ها") + TICK.format("نسخهٔ پشتیبان و بازیابی فایل‌ها (بازیابی همیشه ممکن نیست)")
    + TICK.format("تنظیمات ویندوز و پارتیشن‌بندی") + "</ul>")
rep(TICK.format("صفحه‌نمایش، صفحه‌کلید، لولا و درگاه‌ها"), TICK.format("صفحه‌نمایش، صفحه‌کلید، لولا و درگاه‌ها (بعضی آسیب‌ها قابل تعمیر نیستند)"))
rep(TICK.format("ارتقای SSD و رم"), TICK.format("ارتقای SSD و رم (انتقال اطلاعات همیشه ممکن نیست)"))
rep(TICK.format("دما، خمیر حرارتی و فن") + "</ul>",
    TICK.format("دما، خمیر حرارتی و فن") + TICK.format("سلامت هارد و حافظه (بازیابی اطلاعات همیشه ممکن نیست)") + "</ul>")

# ---------------- AI troubleshooter: new head, same tool ----------------
cut('  <section id="ai-diagnostic" class="py-20 bg-brand-lightGray dark:bg-[#111112] transition-colors">', "      <!-- Mode Tabs:", """  <section id="ai-diagnostic" class="pp-ai pp-rv" aria-labelledby="aiTitle">
    <div class="max-w-4xl mx-auto px-4 sm:px-6">
      <div class="pp-ai-head">
        <span class="pp-eyebrow">ابزار هوشمند عیب‌یابی</span>
        <h2 id="aiTitle" class="pp-h2">عیب‌یاب هوشمند رایانه</h2>
        <p class="pp-sec-lead">مشکل سیستمت را بنویس یا عکس صفحهٔ آبی یا پیام خطا را بفرست تا علت‌های احتمالی و راه‌حل‌های پیشنهادی را ببینی.</p>
      </div>

""")

# ---------------- remote support ----------------
cut('  <section id="remote-support"', "\n\n  \n\n  <!-- SSD Speed Booster Section -->", frag("remote.html").rstrip("\n"))
rep("  </section>\n\n  \n\n  <!-- SSD Speed Booster Section -->", "  </section>\n\n  <!-- SSD Speed Booster Section -->")

# ---------------- «سیستمت کند است؟»: speed + bottleneck as two tabs ----------------
speed_head = grab('  <section id="speed-booster"', "    <!-- SSD Comparison Controls -->")
speed_p = re.search(r'<p class="[^"]*">(.*?)</p>', speed_head, re.S).group(1).strip()
cut("  <!-- SSD Speed Booster Section -->", "    <!-- SSD Comparison Controls -->", f"""  <!-- R1 «سیستمت کند است؟»: disk speed comparison and bottleneck estimate, one section with two tabs -->
  <section id="slow-pc" class="pp-wrap pp-sec pp-rv" aria-labelledby="slowTitle">
    <div class="pp-sec-head"><h2 id="slowTitle" class="pp-h2">سیستمت کند است؟</h2></div>
    <div class="pp-seg" role="tablist" aria-label="سیستمت کند است؟" id="slowTabs">
      <button type="button" role="tab" id="slowTab-speed" aria-controls="speed-booster" aria-selected="true" tabindex="0">مقایسهٔ سرعت هارد</button>
      <button type="button" role="tab" id="slowTab-bottleneck" aria-controls="bottleneck" aria-selected="false" tabindex="-1">تحلیل گلوگاه</button>
    </div>
  <div id="speed-booster" class="pp-tabpanel" role="tabpanel" aria-labelledby="slowTab-speed">
    <div class="pp-tabpanel-head"><b>هارد معمولی، SSD یا NVMe؛ چقدر فرق دارند؟</b><p>{speed_p}</p></div>

""")
cut('      <div class="al-band al-band--cap" style="margin-bottom:1.75rem">', '      <div class="flex justify-center mb-8">', "")
bott_head = grab("  <!-- Bottleneck Simulator Section -->", "      <!-- DESIGN-STEP3B: باند تصویری تست گلوگاه -->")
bott_p = re.search(r'<p class="[^"]*">(.*?)</p>', bott_head, re.S).group(1).strip()
rep("""      </div>
    </div>
  </section>

  <!-- Bottleneck Simulator Section -->""", """      </div>
    </div>
  </div>

  <!-- Bottleneck Simulator Section -->""")
cut("  <!-- Bottleneck Simulator Section -->", "      <!-- DESIGN-STEP3B: باند تصویری تست گلوگاه -->", f"""  <!-- Bottleneck Simulator (tab 2) -->
  <div id="bottleneck" class="pp-tabpanel" role="tabpanel" aria-labelledby="slowTab-bottleneck" hidden>
    <div>
      <div class="pp-tabpanel-head"><b>کدام قطعه سیستمت را کند کرده؟</b><p>{bott_p}</p></div>

""")
cut("      <!-- DESIGN-STEP3B: باند تصویری تست گلوگاه -->", '      <div class="bg-white dark:bg-brand-darkCard rounded-[28px] p-6 sm:p-8 border border-black/[0.08] dark:border-white/[0.08] shadow-sm rise">\n        \n        <!-- Selectors',
    """      <div class="pp-facts">
        <div class="pp-fact"><span class="pp-fact-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><use href="#ic-sliders"/></svg></span><div><b>تخمین بر اساس انتخاب تو</b><span>برای نتیجهٔ دقیق، سیستم باید تست شود.</span></div></div>
        <div class="pp-fact"><span class="pp-fact-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><use href="#ic-alert"/></svg></span><div><b>یک قطعهٔ ضعیف کل سیستم را کند می‌کند</b><span>سازگاری قطعه با سیستمت را کارشناس بعد از بررسی می‌گوید.</span></div></div>
      </div>

""")
rep("""      </div>
    </div>
  </section>

  <!-- Care Plans Section -->""", """      </div>
    </div>
  </div>
  </section>

  <!-- Care Plans Section -->""")

# ---------------- FAQ (built from the approved questions already on the page) ----------------
faq_old = grab("  <!-- FAQ Section with Generous Padding -->", "  <!-- Verification-status disclosures")
QA = {}
for i in range(1, 7):
    m = re.search(r'aria-controls="faqAnswer%d"[^>]*>\s*<span>([^<]*)</span>.*?id="faqAnswer%d"[^>]*>\s*(.*?)\s*</div>' % (i, i), faq_old, re.S)
    QA[i] = (m.group(1).strip(), m.group(2).strip())
# AI question first (R2-04), then the canvas order
ORDER = [(1, "ai"), (5, "remote"), (6, "remote"), (2, "repair"), (3, "repair"), (4, "repair")]
items = "\n".join(f"""        <div class="pp-faq-item" data-cat="{cat}">
          <button type="button" class="pp-faq-q" onclick="toggleFaq(this)" aria-expanded="false" aria-controls="faqAnswer{i}"><span class="pp-faq-num">{'۱۲۳۴۵۶'[k]}</span><span>{QA[i][0]}</span><span class="faq-icon" aria-hidden="true">+</span></button>
          <div id="faqAnswer{i}" class="faq-answer pp-faq-a hidden">{QA[i][1]}</div>
        </div>""" for k, (i, cat) in enumerate(ORDER))
cut("  <!-- FAQ Section with Generous Padding -->", "  <!-- Verification-status disclosures", frag("office.html") + f"""
  <!-- R1 FAQ (blend): the 6 approved questions, two columns, category filters, numbered items -->
  <section id="faq" class="pp-wrap pp-sec pp-rv" aria-labelledby="faqTitle">
    <div class="pp-faq">
      <div class="pp-faq-side">
        <h2 id="faqTitle" class="pp-h2">پرسش‌های متداول</h2>
        <p class="pp-sec-lead">جواب سؤال‌هایی که بیشتر از ما می‌پرسند.</p>
        <div class="pp-filters" role="group" aria-label="دسته‌بندی پرسش‌ها" id="faqFilters">
          <button type="button" class="pp-filter" data-cat="all" aria-pressed="true" onclick="faqFilter('all')">همه <span>۶</span></button>
          <button type="button" class="pp-filter" data-cat="remote" aria-pressed="false" onclick="faqFilter('remote')">ریموت <span>۲</span></button>
          <button type="button" class="pp-filter" data-cat="ai" aria-pressed="false" onclick="faqFilter('ai')">عیب‌یاب هوشمند <span>۱</span></button>
          <button type="button" class="pp-filter" data-cat="repair" aria-pressed="false" onclick="faqFilter('repair')">تعمیر و قطعه <span>۳</span></button>
        </div>
        <div class="pp-ask-card">
          <b>سؤالت اینجا نیست؟</b>
          <span>از مشاور هوشمند بپرس، یا در ساعت کاری به دفتر زنگ بزن.</span>
          <div class="pp-ask-row"><button type="button" class="pp-btn" onclick="toggleAiDrawer(true)">از مشاور هوشمند بپرس</button><a href="tel:+982188972211" class="pp-tel-dark" dir="ltr">۰۲۱-۸۸۹۷۲۲۱۱</a></div>
        </div>
      </div>
      <div class="pp-faq-list" id="faqList">
{items}
      </div>
    </div>
  </section>

""")

# ---------------- office + footer ----------------
office_old = grab("  <!-- Verification-status disclosures", "  </main>")
msg = re.search(r'\n(      <!-- Domestic & Global Messengers Direct Channels -->\n      <div data-feature="messengers".*?\n      </div>\n)', office_old, re.S).group(1)
cut("  <!-- Verification-status disclosures", "  </main>", "")
cut("  <!-- Footer with Overflow-Safe Flex-Wrap -->", "  <!-- Floating AI-assistant launcher", frag("footer.html").replace("    <!--MESSENGERS-->\n", msg.replace("      ", "    ", 1)) + "\n")

# ---------------- scripts ----------------
rep("    function helpSelect(id, focus) {", "    function helpSelectR1a(id, focus) {")
cut("    function helpSelectR1a(id, focus) {", "    function initR1Home() {", frag("home.js"))
rep("      initHelpTabs();\n", "      ['helpTabs', 'slowTabs', 'officeTabs'].forEach(id => initTabs(document.getElementById(id)));\n"
    "      document.getElementById('officeTabs')?.addEventListener('pp-tab', e => { document.getElementById('officeMap').dataset.mode = e.detail.id === 'officeTab-visit' ? 'visit' : 'office'; });\n"
    "      initSteps();\n")
cut("      const secDot = document.getElementById('remoteSectionDot');", "      const modalPresence = document.getElementById('remoteModalPresence');", """      const footDot = document.getElementById('footerPresenceDot');
      if (footDot) {
        footDot.dataset.state = state;
        footDot.parentElement.dataset.state = state;
        document.getElementById('footerPresenceLine').textContent = longText;
      }

""")
rep("""      // shared Tailwind tones for the parts not restyled yet (remote section counter)
      const TONE = {
        online: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20",
        offline: "pres-off border",
        unknown: "bg-black/5 dark:bg-white/10 text-brand-gray border border-black/10 dark:border-white/10"
      }[state];
      const DOT = {
        online: "rounded-full bg-emerald-500 animate-pulse shrink-0",
        offline: "rounded-full bg-rose-500 shrink-0",
        unknown: "rounded-full bg-neutral-400 shrink-0"
      }[state];
""", "")

# ---------------- header between 901 and 1100 px: tracking as an icon, badge as the count ----------------
rep("""      <button type="button" class="pp-hdr-link pp-desk" onclick="openTrackingModal()">""",
    """      <button type="button" class="pp-hdr-link pp-desk" onclick="openTrackingModal()" aria-label="پیگیری درخواست">""")
rep("""<path d="M20 20l-4.5-4.5"></path></svg>پیگیری\n      </button>""",
    """<path d="M20 20l-4.5-4.5"></path></svg><span class="pp-hdr-label">پیگیری</span>\n      </button>""")

# ---------------- calendar: closed days stay ≥ 4.5:1 on the navy dark surface ----------------
rep("      color: rgba(248, 113, 113, 0.92) !important;   /* F-10: خوانا روی پس‌زمینهٔ تیره */",
    "      color: #fca5a5 !important;   /* F-10 (R1): ≥ 4.5:1 on the navy card */")

# ---------------- floating AI button on phones/tablets: only at the top of the page (never over text);
#                  the menu gets the advisor so it is reachable from anywhere ----------------
rep("""      let lastY = window.scrollY;
      let upward = false;          // last movement was toward the top
""", "")
rep("""        if (pinned || hasGutter() || window.scrollY < 120 || upward) show();""",
    """        if (pinned || hasGutter() || window.scrollY < 120) show();""")
rep("""      window.addEventListener("scroll", () => {
        const y = window.scrollY;
        const dy = y - lastY;
        lastY = y;
        if (Math.abs(dy) > 1) upward = dy < 0;
        apply();
      }, { passive: true });""", """      window.addEventListener("scroll", apply, { passive: true });""")
rep("""      <button type="button" class="pp-menu-link" onclick="closeMobileMenu(); openTrackingModal();">پیگیری درخواست<span aria-hidden="true">←</span></button>""",
    """      <button type="button" class="pp-menu-link" onclick="closeMobileMenu(); openTrackingModal();">پیگیری درخواست<span aria-hidden="true">←</span></button>
      <button type="button" class="pp-menu-link" onclick="closeMobileMenu(); toggleAiDrawer(true);">مشاور هوشمند فنی<span aria-hidden="true">←</span></button>""")

# ---------------- AI tool: on phones the analyse button wraps under its hint instead of squeezing ----------------
rep('<div class="mt-5 flex items-center justify-between pt-4 border-t border-black/[0.06] dark:border-white/[0.06]">\n'
    '          <span class="text-[11px] text-brand-gray">علت‌های احتمالی، خطرهای سخت‌افزاری',
    '<div class="mt-5 flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-black/[0.06] dark:border-white/[0.06]">\n'
    '          <span class="text-[11px] text-brand-gray">علت‌های احتمالی، خطرهای سخت‌افزاری')
rep('<button id="aiAnalyzeBtn" onclick="runAiTextDiagnosis()" class="',
    '<button id="aiAnalyzeBtn" onclick="runAiTextDiagnosis()" class="shrink-0 whitespace-nowrap ')

SRC.write_text(s, encoding="utf-8")
print("R1b patch applied:", SRC)
