"""M1 patch (approved 2026-10-24, Poshtiban_PC_M1_Mobile_Fixes_Preview.md): website mobile fixes.
M1-1 the floating AI button is hidden below 1420 px by CSS (assets/site.css, M1 block), so the JS auto-hide and
its .launcher-reading CSS are removed; M1-2 line-height on phone fields; M1-3 the AI tool tabs become the
same segmented tabs as «سیستمت کند است؟» (.pp-seg, tablist/tab, arrow keys); M1-4 the 11 px label and the
pinging dot leave the AI card header.
Applies to the current dev source (after commit 444268c); it is not idempotent.
Usage (repo root): python3 tools/patches/patch_m1.py پشتیبان_رایانه.html
Every replacement asserts its exact match count; nothing is written if any check fails."""
import re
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


def cut(pattern, what):
    """Delete one block found by regex (exactly one match)."""
    global s
    found = re.findall(pattern, s, flags=re.S)
    if len(found) != 1:
        raise SystemExit(f"expected 1 match for {what}, found {len(found)}")
    s = re.sub(pattern, "", s, count=1, flags=re.S)


# ---------------- M1-2: phone fields get a real line height ----------------
rep("""      input, textarea, select {
        font-size: 16px !important;
      }""", """      input, textarea, select {
        font-size: 16px !important;
        line-height: 1.7 !important;   /* !important like font-size: Tailwind's text-xs sets its own line-height */
      }""")

# ---------------- M1-1: the floating button is CSS-hidden below 1420 px; the auto-hide is dead code ----------------
cut(r"    /\* --- F-11: حالت‌های دکمهٔ شناور \(منطق در initLauncherAutoHide\).*?"
    r"@media \(prefers-reduced-motion: reduce\) \{\n      #aiFloatingLauncher \{ transition: none; \}\n    \}\n", "F-11 launcher CSS block")
cut(r"    /\* F-11: دکمهٔ شناور روی صفحه‌های باریک «وقت خواندن» کنار می‌رود\..*?\n      apply\(\);\n    \}\n\n", "initLauncherAutoHide")
rep("      initLauncherAutoHide();\n", "")
rep("""       Below that: it steps aside while the page scrolls and comes back when the visitor scrolls
       up / is near the top / focuses it — see initLauncherAutoHide(). -->""",
    """       Below that it is not shown at all (assets/site.css, M1): the phone menu and the hero have the same way in. -->""")

# ---------------- M1-4: no 11 px label and no pinging dot in the AI card header ----------------
rep('            <span class="w-2.5 h-2.5 rounded-full bg-purple-500 animate-ping"></span>\n', "")
rep('          <span class="text-[11px] text-purple-600 dark:text-purple-400 font-medium">بررسی هوشمند مشکلت</span>\n', "")

# ---------------- M1-3: AI tool tabs → segmented tabs ----------------
cut(r'      <div class="flex justify-center gap-2 mb-8 flex-wrap">\n        <button id="aiTabPromptBtn".*?</button>\n        <button id="aiTabVisionBtn".*?</button>\n'
    r'        <button id="aiTabStandardBtn".*?</button>\n      </div>\n', "AI tabs")
rep("      <!-- Mode Tabs: AI Free-Text / Visual Inspector / Standard Symptoms -->\n",
    """      <!-- Mode Tabs: AI Free-Text / Visual Inspector / Standard Symptoms (M1: same segmented tabs as «سیستمت کند است؟») -->
      <div class="flex justify-center mb-8">
        <div class="pp-seg" role="tablist" aria-labelledby="aiTitle" id="aiTabs">
          <button type="button" role="tab" id="aiTabPromptBtn" aria-controls="aiTextDiagnosticCard" aria-selected="true" tabindex="0" onclick="switchDiagMode('ai-text')">✦ شرح مشکل</button>
          <button type="button" role="tab" id="aiTabVisionBtn" aria-controls="aiVisionDiagnosticCard" aria-selected="false" tabindex="-1" onclick="switchDiagMode('ai-vision')"><span class="inline-flex items-center gap-1.5"><svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#ic-image"/></svg>عکس خطا / صفحهٔ آبی</span></button>
          <button type="button" role="tab" id="aiTabStandardBtn" aria-controls="standardSymptomsCard" aria-selected="false" tabindex="-1" onclick="switchDiagMode('standard')"><span class="inline-flex items-center gap-1.5"><svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#ic-sliders"/></svg>نشانه‌های رایج</span></button>
        </div>
      </div>
""")
rep('<div id="aiTextDiagnosticCard" class="', '<div id="aiTextDiagnosticCard" role="tabpanel" aria-labelledby="aiTabPromptBtn" class="')
rep('<div id="aiVisionDiagnosticCard" class="', '<div id="aiVisionDiagnosticCard" role="tabpanel" aria-labelledby="aiTabVisionBtn" class="')
rep('<div id="standardSymptomsCard" class="', '<div id="standardSymptomsCard" role="tabpanel" aria-labelledby="aiTabStandardBtn" class="')

rep("""      const activeClass = "px-4 py-2 rounded-full text-xs font-bold transition bg-white dark:bg-brand-darkCard text-brand-blue shadow-sm border border-black/[0.08] dark:border-white/[0.08] flex items-center gap-1.5";
      const inactiveClass = "px-4 py-2 rounded-full text-xs font-medium text-brand-gray hover:text-brand-dark dark:hover:text-white transition flex items-center gap-1.5";

      if (btnText) btnText.className = inactiveClass;
      if (btnVision) btnVision.className = inactiveClass;
      if (btnStandard) btnStandard.className = inactiveClass;
""", """      // M1: the look comes from .pp-seg [aria-selected]; here only the state is kept in step.
      const active = mode === 'ai-text' ? btnText : mode === 'ai-vision' ? btnVision : btnStandard;
      [btnText, btnVision, btnStandard].forEach(t => {
        if (!t) return;
        t.setAttribute('aria-selected', String(t === active));
        t.tabIndex = t === active ? 0 : -1;
      });
""")
rep("        if (btnText) btnText.className = activeClass;\n", "")
rep("        if (btnVision) btnVision.className = activeClass;\n", "")
rep("        if (btnStandard) btnStandard.className = activeClass;\n", "")
# arrow keys (RTL: left = next), Home / End. initTabs is not used here: it hides panels with [hidden], these cards use the .hidden class.
rep("      initSteps();\n      setTimeout(() => { if (!heroUserPicked)",
    """      document.getElementById('aiTabs')?.addEventListener('keydown', e => {
        const all = [...e.currentTarget.querySelectorAll('[role="tab"]')];
        const i = all.indexOf(document.activeElement);
        const to = { ArrowLeft: i + 1, ArrowRight: i - 1, Home: 0, End: all.length - 1 }[e.key];
        if (i < 0 || to === undefined) return;
        e.preventDefault();
        const t = all[(to + all.length) % all.length];
        t.click();   // switchDiagMode() keeps aria-selected / tabindex and shows the panel
        t.focus();
      });
      initSteps();
      setTimeout(() => { if (!heroUserPicked)""")

if "launcher-reading" in s or "initLauncherAutoHide" in s:
    raise SystemExit("launcher leftovers")
SRC.write_text(s, encoding="utf-8")
print("M1 patch applied")
