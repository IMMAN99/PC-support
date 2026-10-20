"""R1a patch (approved 2026-10-20): new header, hero, live strip and "where do I start?" section;
theme auto = the device setting with a cycling switch; presence drawn into the new elements;
office open-now from the weekly hours plus an optional holiday list. Styles live in assets/site.css.
Applies to the S6 source (commit 152001a); it is not idempotent.
Usage (repo root): python3 tools/patches/patch_r1a.py پشتیبان_رایانه.html
Every replacement asserts its exact match count; nothing is written if any check fails."""
import sys
from pathlib import Path

SRC = Path(sys.argv[1])
HERE = Path(__file__).parent / "r1a"
s = SRC.read_text(encoding="utf-8")


def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n:
        raise SystemExit(f"expected {n} match(es), found {c}: {old[:90]!r}")
    s = s.replace(old, new)


def cut(start, end, new, keep_end=True):
    """Replace s[start : end) (end marker kept) — both markers must be unique."""
    global s
    for m in (start, end):
        if s.count(m) != 1:
            raise SystemExit(f"marker not unique ({s.count(m)}): {m[:90]!r}")
    a, b = s.index(start), s.index(end)
    if b <= a:
        raise SystemExit(f"markers out of order: {start[:60]!r}")
    s = s[:a] + new + (s[b:] if keep_end else s[b + len(end):])


# ---- head: theme boot follows the device; site stylesheet ----
cut("  <script id=\"designStep4ThemeBoot\">", "  <title>", """  <!-- R1: no theme flash — auto follows the device setting; a saved choice wins -->
  <script id="designStep4ThemeBoot">
    (function () {
      var mode = 'auto';
      try {
        var saved = localStorage.getItem('poshtiban_theme');
        if (saved === 'light' || saved === 'dark' || saved === 'auto') mode = saved;
      } catch (_) {}
      var dark = mode === 'dark' || (mode === 'auto' && !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches));
      document.documentElement.classList.toggle('dark', dark);
      window.__poshtibanThemeMode = mode;
      window.__poshtibanThemeDark = dark;
    })();
  </script>
""")
rep("</head>", '  <link rel="stylesheet" href="assets/site.css">\n</head>')
rep('<body class="bg-brand-canvas dark:bg-brand-darkCanvas text-brand-dark dark:text-white transition-colors duration-300 selection:bg-brand-blue selection:text-white min-h-screen pt-12">',
    '<body class="pp-body transition-colors duration-300 selection:bg-brand-blue selection:text-white min-h-screen">')

# ---- icon for "auto" theme ----
rep('<path d="M12 7.4v4.9l3.2 1.9"/></symbol></svg>',
    '<path d="M12 7.4v4.9l3.2 1.9"/></symbol><symbol id="ic-auto" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor"/></symbol></svg>')

# ---- header + mobile drawer, hero + strip + help ----
cut("  <!-- Modern Frosted Header -->", "  <!-- F-05: main landmark", (HERE / "header.html").read_text(encoding="utf-8"))
cut("  <!-- Hero Section -->", "  <!-- AI Diagnostic Hub — item 4", (HERE / "hero.html").read_text(encoding="utf-8"))

# office target for the header / strip links until R1b builds the office section
rep('  <!-- Verification-status disclosures and generic messaging-platform links -->\n  <section class="py-12',
    '  <!-- Verification-status disclosures and generic messaging-platform links -->\n  <section id="office" class="scroll-mt-20 py-12')

# ---- theme JS: replaces the sunrise/sunset + location logic ----
cut("    /* DESIGN-STEP4 — تم خودکارِ طلوع/غروب محلی + انتخاب دستیِ پایدار */", "    function toggleMobileMenu() {", """    /* R1 — theme: auto follows the device setting; the switch cycles auto → light → dark
       and the choice is remembered in this browser (localStorage 'poshtiban_theme'). */
    let themeTransitionTimer = null;
    const THEME_NAMES = { auto: 'خودکار', light: 'روشن', dark: 'تیره' };
    const THEME_NEXT = { auto: 'light', light: 'dark', dark: 'auto' };
    const THEME_ICON = { auto: 'ic-auto', light: 'ic-sun', dark: 'ic-moon' };

    function getThemeMode() {
      try {
        const saved = localStorage.getItem('poshtiban_theme');
        return (saved === 'light' || saved === 'dark' || saved === 'auto') ? saved : 'auto';
      } catch (_) { return window.__poshtibanThemeMode || 'auto'; }
    }
    function deviceIsDark() { return !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches); }
    function isNightByThemeRule(mode = getThemeMode()) { return mode === 'dark' || (mode === 'auto' && deviceIsDark()); }

    function updateThemeUI() {
      const mode = getThemeMode();
      const label = 'حالت نمایش: ' + THEME_NAMES[mode];
      document.querySelectorAll('[data-theme-cycle]').forEach(btn => {
        btn.dataset.mode = mode;
        btn.setAttribute('aria-label', label);
        btn.title = label;
        const use = btn.querySelector('use');
        if (use) use.setAttribute('href', '#' + THEME_ICON[mode]);
        const text = btn.querySelector('[data-theme-label]');
        if (text) text.textContent = label;
      });
    }

    function applyThemePreference(animate = true) {
      const root = document.documentElement;
      const dark = isNightByThemeRule();
      const changed = root.classList.contains('dark') !== dark;
      window.__poshtibanThemeDark = dark;
      const commit = () => { root.classList.toggle('dark', dark); updateThemeUI(); };
      if (changed && animate && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
        root.classList.add('theme-transitioning');
        requestAnimationFrame(() => requestAnimationFrame(commit));
        if (themeTransitionTimer) clearTimeout(themeTransitionTimer);
        themeTransitionTimer = setTimeout(() => root.classList.remove('theme-transitioning'), 650);
      } else {
        commit();
      }
    }

    function initializeTheme() {
      window.__poshtibanThemeMode = getThemeMode();
      applyThemePreference(false);
      const mq = window.matchMedia && matchMedia('(prefers-color-scheme: dark)');
      if (mq && mq.addEventListener) mq.addEventListener('change', () => { if (getThemeMode() === 'auto') applyThemePreference(true); });
    }

    function setThemeMode(mode) {
      if (!['auto', 'light', 'dark'].includes(mode)) return;
      try { localStorage.setItem('poshtiban_theme', mode); } catch (_) {}
      window.__poshtibanThemeMode = mode;
      applyThemePreference(true);
      if (typeof playHapticSound === 'function') playHapticSound('click');
      if (typeof showToast === 'function') {
        const title = mode === 'auto' ? 'حالت خودکار روشن شد.' : (mode === 'dark' ? 'حالت تیره فعال شد.' : 'حالت روشن فعال شد.');
        showToast(title);
      }
    }
    function cycleThemeMode() { setThemeMode(THEME_NEXT[getThemeMode()]); }

""")

# ---- mobile menu: aria-expanded, explicit close ----
rep("""    function toggleMobileMenu() {
      playHapticSound('click');
      const drawer = document.getElementById("mobileDrawer");
      if (!drawer) return;
      const willOpen = drawer.classList.contains("hidden");
      drawer.classList.toggle("hidden");
      if (willOpen) {
        lockBodyScroll();
      } else {
        unlockBodyScroll();
      }
    }
""", """    function toggleMobileMenu() {
      const drawer = document.getElementById("mobileDrawer");
      if (!drawer) return;
      if (!drawer.classList.contains("hidden")) return closeMobileMenu();
      playHapticSound('click');
      drawer.classList.remove("hidden");
      document.getElementById('mobileMenuBtn')?.setAttribute('aria-expanded', 'true');
      lockBodyScroll();
    }
    function closeMobileMenu() {
      const drawer = document.getElementById("mobileDrawer");
      if (!drawer || drawer.classList.contains("hidden")) return;
      drawer.classList.add("hidden");
      document.getElementById('mobileMenuBtn')?.setAttribute('aria-expanded', 'false');
      unlockBodyScroll();
    }
""")

# ---- the old "more" menu is gone ----
cut("    function toggleHeaderMore(e) {", "    function sendQuickAiQuery(query) {", "")
rep("          closeHeaderMore();\n          closeWalletModal();", "          closeMobileMenu();\n          closeWalletModal();")
rep("""        const moreBtn = document.getElementById('headerMoreBtn');
        if (moreBtn && !moreBtn.parentElement.contains(e.target)) closeHeaderMore();
""", "")

# ---- presence drawn into the new header badge, menu line and strip tile ----
cut("      // NB: base string mirrors the layout classes of #liveWorkStatusBadge", "      const secDot = document.getElementById('remoteSectionDot');", """      // shared Tailwind tones for the parts not restyled yet (remote section counter)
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
      const shortText = { online: `${faNum(n)} آنلاین`, offline: '۰ آنلاین', unknown: 'وضعیت در دسترس نیست' }[state];
      const longText = {
        online: `${faNum(n)} کارشناس الان آنلاین است`,
        offline: 'الان کارشناسی آنلاین نیست؛ درخواستت در صف می‌ماند',
        unknown: 'وضعیت کارشناس‌ها فعلاً معلوم نیست'
      }[state];

      const badge = document.getElementById('liveWorkStatusBadge');
      if (badge) {
        document.getElementById('shopHoursStatusText').textContent = shortText;
        document.getElementById('shopHoursStatusCount').textContent = state === 'unknown' ? '—' : faNum(n);
        document.getElementById('shopHoursStatusDot').dataset.state = state;
        // the pill is compact on phones, so the full sentence lives on the control itself
        badge.setAttribute('title', longText);
        badge.setAttribute('aria-label', `${shortText} — ${longText}`);
        badge.dataset.state = state;
      }
      const drawerDot = document.getElementById('drawerPresenceDot');
      if (drawerDot) {
        drawerDot.dataset.state = state;
        document.getElementById('drawerPresenceLine').textContent = longText;
      }
      const tile = document.getElementById('stripPresenceIc');
      if (tile) {
        tile.dataset.state = state;
        document.getElementById('stripPresenceDot').dataset.state = state;
        document.getElementById('stripPresenceTitle').textContent = { online: `${faNum(n)} کارشناس آنلاین`, offline: 'الان کارشناسی آنلاین نیست', unknown: 'وضعیت کارشناس‌ها فعلاً معلوم نیست' }[state];
        document.getElementById('stripPresenceSub').textContent = { online: 'هر وقت کارشناس آنلاین باشد، درخواستت را برمی‌دارد', offline: 'درخواستت در صف می‌ماند', unknown: 'هر ساعت می‌توانی درخواست بدهی' }[state];
        if (typeof ppCountTo === 'function') ppCountTo(document.getElementById('stripPresenceCount'), state === 'unknown' ? null : n);
      }

""")
rep("""      const drawerDot = document.getElementById('drawerPresenceDot');
      if (drawerDot) drawerDot.className = 'w-1.5 h-1.5 ' + DOT;

      if (window.alRenderLive) alRenderLive(state, n);

""", "")

# ---- homepage behaviour + init ----
rep("    function unusedLegacyHoursPlaceholder() { /* حذف شد — جای آن را renderPresence گرفته است */ }\n",
    (HERE / "home.js").read_text(encoding="utf-8"))
rep("      initShopHours();\n      renderPresence();\n", "      initShopHours();\n      initR1Home();\n      renderPresence();\n")
rep("      // DESIGN-STEP4: حالت ذخیره‌شده یا خودکارِ طلوع/غروب محلی\n", "      // R1: saved theme, or auto = the device setting\n")

# ---- DESIGN-STEP3A script: hero clock, hero status panel and parallax had no element left ----
cut("    /* ---------- ساعت تهران (زنده، بدون منبع بیرونی) ---------- */", "    /* ---------- شمارندهٔ اعداد (فقط حرکت مجاز) ---------- */", "")
cut("    /* ---------- پارالاکس ملایم محیطی (D-07)", "  })();\n  </script>\n\n  <script src=\"assets/js/ai/provider-contract.js\"></script>", "")
rep("  <!-- DESIGN-STEP3A — حرکت ملایم صفحه: ساعت محلی نمایشی، نشانگر محلی، شمارندهٔ اعداد و پارالاکس -->",
    "  <!-- DESIGN-STEP3A — شمارندهٔ اعداد مقایسهٔ سرعت و گلوگاه (R1: ساعت، نشانگر و پارالاکس هیرو حذف شد) -->")

# ---- old ambient light washes (blue/violet gradients) are gone: the new look has none ----
cut("    /* D-01 — پرتو محیطی: گرادیانِ نرم، بدون filter: blur و بدون انیمیشن دائمی */", "    /* یادداشتِ قیمتِ اعلام‌نشده", "")
cut("    html { background-color: #fbfbfd; }", "    /* The existing header glass is the shared material reference. */",
    "    html, body { background-color: var(--bg); }\n\n")

SRC.write_text(s, encoding="utf-8")
print("R1a patch applied:", SRC)
