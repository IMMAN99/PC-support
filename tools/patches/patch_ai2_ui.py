"""AI2 Task 7 (approved 2026-10-25): readable answers and conversation controls for the built-in guide.
- formatMarkdownToHtml escapes first, then builds paragraphs, numbered lists (<ol>), bullet lists, `code` and fenced
  code blocks (left-to-right), and links only for https:// addresses (opened in a new tab, noopener noreferrer).
- Chat drawer: a row under the header with «گفتگوی تازه» (starts the conversation again, the greeting stays) and a
  language switch «فا / EN» (default automatic; tapping the active one returns to automatic).
- Every guide answer with steps has «کپی مراحل» / "Copy steps" (numbered plain text to the clipboard).
- Answers about a known problem have «درخواست ریموت با همین خلاصه» / "Ask a technician with this summary": it opens
  the remote form with the conversation's summary (problem, device, Windows version, codes, steps tried) in the
  problem field. The main troubleshooter has the same two buttons under its answer.
- The drawer title no longer says «مشاور هوشمند» (AI2 spec, D9).
Applies to the source at d88d14f; not idempotent.
Usage (repo root): python3 tools/patches/patch_ai2_ui.py پشتیبان_رایانه.html assets/site.css"""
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


# ---------- renderer ----------
rep("""    function formatMarkdownToHtml(markdownText) {
      if (!markdownText) return "";
      let html = markdownText
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");

      html = html.replace(/^### (.*$)/gim, '<h4 class="font-bold text-brand-dark dark:text-white mt-3 mb-1 text-sm">$1</h4>');
      html = html.replace(/^## (.*$)/gim, '<h3 class="font-black text-brand-dark dark:text-white mt-3 mb-1 text-sm">$1</h3>');
      html = html.replace(/\\*\\*(.*?)\\*\\*/gim, '<strong class="font-bold text-brand-dark dark:text-white">$1</strong>');
      html = html.replace(/^\\* (.*$)/gim, '<div class="flex items-start gap-1.5 my-1 mr-2"><span class="text-purple-500">•</span><span>$1</span></div>');
      html = html.replace(/^- (.*$)/gim, '<div class="flex items-start gap-1.5 my-1 mr-2"><span class="text-brand-blue">•</span><span>$1</span></div>');

      return html;
    }""",
    """    /* AI2: answers from the guide or a visitor's AI service. Everything is escaped first; then paragraphs, lists,
       `code`, fenced code and https:// links (no other scheme becomes a link). */
    const mdEscape = t => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    function mdInline(t) {
      const parts = String(t).split('`');
      if (parts.length % 2 === 0) { const last = parts.pop(); parts.push(parts.pop() + '`' + last); }   // an unpaired ` stays text
      return parts.map((p, i) => i % 2 ? `<code dir="ltr" class="pp-md-code">${mdEscape(p)}</code>` : mdEscape(p)
        .replace(/\\*\\*(.+?)\\*\\*/g, '<strong class="font-bold text-brand-dark dark:text-white">$1</strong>')
        .replace(/https:\\/\\/(?:(?!&lt;|&gt;|&quot;|&#39;)[^\\s«»()\\[\\]])+/g, u => {
          const [, url, tail] = u.match(/^(.*?)([.,،؛:!?؟]*)$/);
          return `<a href="${url}" target="_blank" rel="noopener noreferrer" dir="ltr" class="pp-md-a">${url}</a>${tail}`;
        })).join('');
    }
    function formatMarkdownToHtml(markdownText) {
      if (!markdownText) return "";
      const lines = String(markdownText).replace(/\\r\\n?/g, '\\n').split('\\n');
      const out = [];
      let para = [], list = null;
      const flushPara = () => { if (para.length) out.push(`<p class="pp-md-p">${para.join('<br>')}</p>`); para = []; };
      const flushList = () => { if (list) out.push(`<${list.tag}${list.start > 1 ? ` start="${list.start}"` : ''} class="pp-md-${list.tag}">${list.items.join('')}</${list.tag}>`); list = null; };
      const item = (tag, start, html) => {
        flushPara();
        if (!list || list.tag !== tag) { flushList(); list = { tag, start, items: [] }; }
        list.items.push(`<li>${html}</li>`);
      };
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let m;
        if (/^\\s*```/.test(line)) {
          flushPara(); flushList();
          const code = [];
          for (i++; i < lines.length && !/^\\s*```/.test(lines[i]); i++) code.push(lines[i]);
          out.push(`<pre dir="ltr" class="pp-md-pre"><code>${mdEscape(code.join('\\n'))}</code></pre>`);
        } else if (!line.trim()) {
          flushPara(); flushList();
        } else if ((m = line.match(/^(#{2,3}) (.*)$/))) {
          flushPara(); flushList();
          out.push(m[1].length === 3
            ? `<h4 class="font-bold text-brand-dark dark:text-white mt-3 mb-1 text-sm">${mdInline(m[2])}</h4>`
            : `<h3 class="font-black text-brand-dark dark:text-white mt-3 mb-1 text-sm">${mdInline(m[2])}</h3>`);
        } else if ((m = line.match(/^\\s*([0-9۰-۹]+)[.)] (.*)$/))) {
          item('ol', Number(m[1].replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))), mdInline(m[2]));
        } else if ((m = line.match(/^\\s*[-*•] (.*)$/))) {
          item('ul', 1, mdInline(m[1]));
        } else {
          flushList();
          para.push(mdInline(line));
        }
      }
      flushPara(); flushList();
      return out.join('');
    }""")

# ---------- copy steps, hand-off, language, reset ----------
rep("""    const aiDigit = (n, lang) => lang === 'fa' ? faNum(n) : String(n);
""", """    const aiDigit = (n, lang) => lang === 'fa' ? faNum(n) : String(n);

    // the answer's steps as numbered plain text (the guide shows steps in chunks: kase.step is where this chunk starts)
    const aiStepsText = (reply, kase) => reply.steps.map((st, i) => `${aiDigit((kase.step || 0) + i + 1, reply.lang)}. ${st}`).join('\\n');
    function aiActionsHtml(reply, kase, where) {
      const en = reply.lang === 'en', out = [];
      if (reply.steps.length) out.push(`<button type="button" data-ai-copy onclick="copyAiSteps(this)" class="pp-ai-ctl">${en ? 'Copy steps' : 'کپی مراحل'}</button>`);
      if (reply.route === 'answer' && kase.cardId) out.push(`<button type="button" data-ai-handoff onclick="handoffAiCase('${where}')" class="pp-ai-ctl">${en ? 'Ask a technician with this summary' : 'درخواست ریموت با همین خلاصه'}</button>`);
      return out.join('');
    }
    async function copyAiSteps(btn) {
      const host = btn.closest('[data-ai-steps]');
      try {
        await navigator.clipboard.writeText(host ? host.dataset.aiSteps : '');
        showToast("مراحل کپی شد ✓");
      } catch (e) {
        showToast("کپی نشد؛ مراحل را دستی انتخاب کن");
      }
    }
    // opens the remote form with the conversation's summary (no passwords or keys: caseSummary keeps only facts and codes)
    function handoffAiCase(where) {
      const kase = where === 'main' ? aiMainCase : aiDrawerCase;
      const summary = PoshtibanGuide.caseSummary(kase, 'fa');
      if (where !== 'main') toggleAiDrawer(false);
      openRemoteModal();
      const field = document.getElementById('remoteProblemInput');
      if (field) field.value = summary.slice(0, field.maxLength > 0 ? field.maxLength : 1000);
    }
    function setAiLang(lang) {
      aiLangChoice = aiLangChoice === lang ? 'auto' : lang;
      ['fa', 'en'].forEach(l => {
        const b = document.getElementById(l === 'fa' ? 'aiLangFa' : 'aiLangEn');
        if (b) b.setAttribute('aria-pressed', String(aiLangChoice === l));
      });
    }
    function resetAiDrawerConversation() {
      aiDrawerCase = PoshtibanGuide.createCase();
      aiChatHistory = [];
      aiDrawerNextOpts = null;
      const H = document.getElementById('aiChatHistoryContainer');
      if (H) while (H.children.length > 1) H.lastElementChild.remove();   // the greeting stays
      const input = document.getElementById('aiChatDrawerInput');
      if (input) input.focus();
    }
""")

# main troubleshooter: the actions row under the answer
rep("""          fallbackReport, false, { service: aiLastLocalIntent, source: AI_SOURCE_LOCAL[lang], lang });""",
    """          fallbackReport, false, { service: aiLastLocalIntent, source: AI_SOURCE_LOCAL[lang], lang,
            actionsHtml: aiActionsHtml(aiLastReply, aiMainCase, 'main'), stepsText: aiStepsText(aiLastReply, aiMainCase) });""")
rep("""      if (reportDesc) {
        reportDesc.innerHTML = formatMarkdownToHtml(aiRawText);
        reportDesc.setAttribute('dir', options.lang === 'en' ? 'ltr' : 'rtl');
      }
""", """      if (reportDesc) {
        reportDesc.innerHTML = formatMarkdownToHtml(aiRawText);
        reportDesc.setAttribute('dir', options.lang === 'en' ? 'ltr' : 'rtl');
      }
      const reportActions = document.getElementById("aiReportActions");
      if (reportActions) {
        reportActions.innerHTML = options.actionsHtml || '';
        reportActions.dataset.aiSteps = options.stepsText || '';
        reportActions.setAttribute('dir', options.lang === 'en' ? 'ltr' : 'rtl');
        reportActions.classList.toggle('hidden', !options.actionsHtml);
      }
""")
rep("""            <div id="diagReportDesc" class="text-xs text-brand-gray mt-2 leading-relaxed whitespace-pre-line">
              داغ‌شدن یا افت کارایی می‌تواند علت‌های مختلفی داشته باشد؛ از این نشانه به‌تنهایی علت قطعی مشخص نمی‌شود.
            </div>""", """            <div id="diagReportDesc" class="text-xs text-brand-gray mt-2 leading-relaxed whitespace-pre-line">
              داغ‌شدن یا افت کارایی می‌تواند علت‌های مختلفی داشته باشد؛ از این نشانه به‌تنهایی علت قطعی مشخص نمی‌شود.
            </div>
            <!-- AI2: «کپی مراحل» and «درخواست ریموت با همین خلاصه» for the guide's answer -->
            <div id="aiReportActions" class="hidden mt-3 flex flex-wrap gap-2"></div>""")

# drawer bubble: copy / hand-off next to the booking link
rep("""        aiBubble.setAttribute('dir', en ? 'ltr' : 'rtl');""",
    """        aiBubble.setAttribute('dir', en ? 'ltr' : 'rtl');
        aiBubble.dataset.aiSteps = aiStepsText(guide, aiDrawerCase);""")
rep("""          <div class="mt-3 pt-2 border-t border-black/[0.04] dark:border-white/[0.04] flex justify-between items-center">
            <button onclick="openBookingModal(); toggleAiDrawer(false);" class="text-[10px] text-brand-blue font-bold hover:underline">
              ${en ? 'Book an in-person visit →' : 'رزرو نوبت حضوری ←'}
            </button>
          </div>""", """          <div class="mt-3 pt-2 border-t border-black/[0.04] dark:border-white/[0.04] flex flex-wrap gap-2 justify-between items-center">
            <button onclick="openBookingModal(); toggleAiDrawer(false);" class="text-[10px] text-brand-blue font-bold hover:underline">
              ${en ? 'Book an in-person visit →' : 'رزرو نوبت حضوری ←'}
            </button>
            ${aiActionsHtml(guide, aiDrawerCase, 'drawer')}
          </div>""")

# ---------- drawer title and the controls row ----------
rep("""          <h3 id="aiChatDrawerTitle" class="text-xs sm:text-sm font-bold text-brand-dark dark:text-white">مشاور هوشمند پشتیبان پی‌سی</h3>
          <span class="text-[10px] text-purple-600 dark:text-purple-400 font-medium">سؤال‌های رایانه و سخت‌افزارت را بپرس</span>""",
    """          <h3 id="aiChatDrawerTitle" class="text-xs sm:text-sm font-bold text-brand-dark dark:text-white">راهنمای پشتیبان پی‌سی</h3>
          <span class="text-[10px] text-purple-600 dark:text-purple-400 font-medium">بدون کلید، راهنمای داخلی سایت جواب می‌دهد</span>""")
rep("""    <!-- Drawer Chat History -->""", """    <!-- AI2: start again, and the answer language (automatic by default) -->
    <div class="px-4 py-2 border-b border-black/[0.08] dark:border-white/[0.08] flex items-center justify-between gap-2">
      <button type="button" id="aiDrawerResetBtn" onclick="resetAiDrawerConversation()" class="pp-ai-ctl">گفتگوی تازه</button>
      <div role="group" aria-label="زبان جواب راهنما" class="flex items-center gap-1.5">
        <button type="button" id="aiLangFa" lang="fa" aria-pressed="false" onclick="setAiLang('fa')" class="pp-ai-ctl">فا</button>
        <button type="button" id="aiLangEn" lang="en" aria-pressed="false" onclick="setAiLang('en')" class="pp-ai-ctl">EN</button>
      </div>
    </div>

    <!-- Drawer Chat History -->""")

# ---------- CSS ----------
css += """
/* AI2: answers from the guide or an AI service (formatMarkdownToHtml) and the drawer/answer controls */
.pp-md-p { margin: .35rem 0; }
.pp-md-ol, .pp-md-ul { margin: .35rem 0; padding-inline-start: 1.4em; }
.pp-md-ol { list-style: decimal; }
[dir="rtl"] .pp-md-ol { list-style-type: persian; }
[dir="ltr"] .pp-md-ol { list-style-type: decimal; }
.pp-md-ul { list-style: disc; }
.pp-md-ol > li, .pp-md-ul > li { margin: .2rem 0; }
.pp-md-code, .pp-md-pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--blue2); color: var(--ink); }
.pp-md-code { font-size: .95em; padding: 0 .3em; border-radius: 4px; unicode-bidi: isolate; }
.pp-md-pre { margin: .4rem 0; padding: .6rem .75rem; border-radius: 8px; overflow-x: auto; white-space: pre; text-align: left; }
.pp-md-a { color: var(--accent); text-decoration: underline; overflow-wrap: anywhere; }
.pp-ai-ctl { min-height: 44px; min-width: 44px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--line);
  background: var(--surface); color: var(--ink); font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; }
.pp-ai-ctl:hover { border-color: var(--accent); }
.pp-ai-ctl[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: var(--on-ink); }
"""

for gone in ("مشاور هوشمند پشتیبان پی‌سی",):
    if gone in s:
        raise SystemExit(f"still present: {gone}")
SRC.write_text(s, encoding="utf-8")
CSS.write_text(css, encoding="utf-8")
print("patched", SRC, CSS)
