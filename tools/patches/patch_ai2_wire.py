"""AI2 Task 6 (approved 2026-10-25): one built-in guide (assets/js/ai/guide-knowledge.js + local-guide.js) answers in
both the main troubleshooter and the chat drawer, so the same question gets the same card in both places.
- The two old rule engines are removed: AI_INTENTS / aiScore / runLocalKnowledgeEngine (main tool) and
  generateSmartHardwareAdvisorReply (drawer), with their helpers (AI_TERMS, aiHitTerms, aiNormalize, …).
- Each place keeps its own conversation (aiMainCase, aiDrawerCase). The main tool's chip row shows the guide's
  clarifying choices; when the guide does not know, it shows six common topics (the guide's own numbered choices).
- Honest source labels: «راهنمای داخلی سایت (بدون هوش مصنوعی)» / "Site guide (no AI)" for the guide,
  «پاسخ هوش مصنوعی: {name}» for the visitor's own AI service. English answers are shown left-to-right.
- «✦ دربارهٔ ارتقا از مشاور هوشمند بپرس» sends a natural question («برای سیستمی با …، ارتقای کدام قطعه اثر بیشتری
  دارد؟») and passes the simulator's choices to the guide, instead of a hidden model instruction in the user bubble.
- The drawer greeting no longer says «مشاور هوشمند».
Applies to the source at 94ce11e; not idempotent.
Usage (repo root): python3 tools/patches/patch_ai2_wire.py پشتیبان_رایانه.html"""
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


def cut(start, end, new):
    """Replace the text from `start` up to and including `end` (each must occur once)."""
    global s
    for m in (start, end):
        if s.count(m) != 1:
            raise SystemExit(f"expected 1 match, found {s.count(m)}: {m[:90]!r}")
    a = s.index(start)
    b = s.index(end, a) + len(end)
    s = s[:a] + new + s[b:]


# ---------- modules (knowledge first), before the page script that uses them ----------
rep("""  <script>
    /* Selected Diagnostics & Vision State */""",
    """  <script src="assets/js/ai/guide-knowledge.js"></script>
  <script src="assets/js/ai/local-guide.js"></script>
  <script>
    /* Selected Diagnostics & Vision State */""")

# ---------- drawer greeting ----------
rep("""          <span>✦ مشاور هوشمند فنی:</span>
        </div>
        سلام! من مشاور هوشمند پشتیبان پی‌سی هستم. دربارهٔ ارتقا، کندی سیستم، خطاهای ویندوز یا انتخاب قطعهٔ سازگار هر سؤالی داری بپرس. جواب‌هایم راهنمایی‌اند، نه تشخیص قطعی؛ اگر لازم شد، کارشناس‌های ما کمکت می‌کنند.""",
    """          <span>راهنمای داخلی سایت (بدون هوش مصنوعی)</span>
        </div>
        سلام! من راهنمای داخلی پشتیبان پی‌سی هستم. مشکل رایانه‌ات را بنویس تا قدم‌به‌قدم کمکت کنم؛ دربارهٔ ارتقا و خطاهای ویندوز هم می‌توانی بپرسی. جواب‌هایم راهنمایی‌اند، نه تشخیص قطعی؛ اگر لازم شد، کارشناس‌های ما کمکت می‌کنند. You can also write in English.""")

# ---------- the old main-tool engine → the guide ----------
cut("""    /**
     * Local Intelligent Diagnostic & Knowledge Engine""",
    """      return canon ? `${t} ${canon}` : t;
    }
""",
    """    /* AI2: the built-in guide (assets/js/ai/local-guide.js) answers in the main tool and in the chat drawer. Each place
       keeps its own conversation in page memory; nothing is stored or sent anywhere. */
    let aiLangChoice = 'auto';                       // 'auto' | 'fa' | 'en'
    let aiMainCase = PoshtibanGuide.createCase();
    let aiDrawerCase = PoshtibanGuide.createCase();
    let aiMainChipList = [];                         // the main tool's chip row: { label, q }
    let aiLastLocalIntent = null;                    // the answered card's service (null: none, or a question)
    let aiLastReply = null;                          // the guide's last reply in the main tool
    // when the guide doesn't know, the main tool offers these common topics as the guide's own numbered choices
    const AI_STARTER_CARDS = ['hw.no_power', 'err.bsod', 'hw.overheat', 'perf.slow_pc', 'safety.liquid', 'net.no_internet'];
    const AI_SOURCE_LOCAL = { fa: 'راهنمای داخلی سایت (بدون هوش مصنوعی)', en: 'Site guide (no AI)' };
    const aiSourceLive = () => 'پاسخ هوش مصنوعی: ' + (AI_PROVIDERS[aiConfig.provider] || AI_PROVIDERS.openai).name;
    const aiCardTitle = (id, lang) => PoshtibanGuideKB.cards.find(c => c.id === id).body[lang].title;
    const aiDigit = (n, lang) => lang === 'fa' ? faNum(n) : String(n);
""")

rep("""      // W1-10: the main tool's own row; the chat drawer's chips (#aiQuickChips) stay as they are""",
    """      // W1-10: the main tool's own row; the chat drawer's chips (#aiQuickChips) stay as they are
      // AI2: c.q is the choice's number, which the guide's open question understands""")

cut("""    /* پاسخ کوتاه مرحلهٔ قبل را به گزینهٔ درست وصل می‌کند («۲»، «بله»، «آره») */""",
    """    const aiHitTerms = (q, terms) => terms.some(t => AI_RX_L(t).test(q));
""",
    """    // The main tool's local answer: one turn of the guide's conversation. Returns the answer's markdown.
    function runLocalIntelligentEngine(type, userQuery) {
      const r = PoshtibanGuide.respond(aiMainCase, userQuery, { lang: aiLangChoice });
      aiLastReply = r;
      aiLastLocalIntent = null;
      if (r.route === 'answer' && r.cardId) {
        const card = PoshtibanGuideKB.cards.find(c => c.id === r.cardId);
        aiLastLocalIntent = (card && card.service) || null;
      }
      let ids = r.route === 'clarify' ? r.candidates : [];
      if (r.route === 'unknown' && !aiMainCase.cardId) {
        ids = AI_STARTER_CARDS;
        aiMainCase.pending = { candidates: ids };   // the guide's own question shape: «۱» picks the first topic
      }
      renderAiQuickChips(ids.length ? ids.map((id, i) => ({ label: aiCardTitle(id, r.lang), q: aiDigit(i + 1, r.lang) })) : null);
      return r.markdown;
    }

    /* F-01 / W1-10: matching on a word's left edge (so «فنش»، «هاردش» still match) with lookaheads for the near
       misses. Used by aiLiveTextService on a live AI answer. */
    const AI_RX_L = (t) => new RegExp('(^|[^\\\\p{L}])' + t, 'u');
""")

cut("""    function runLocalKnowledgeEngine(type, userQuery, notes = "") {
      const q = (userQuery + " " + notes).toLowerCase();""",
    """در صورت تداوم مشکل از متخصص مورد اعتماد کمک بخواهید.`;
      }
    }

""", "")

rep("""        renderAiDiagnosticOutput("گزارش عیب‌یابی بر اساس شرح مشکل شما", aiResponse, true);
        showToast("نتیجهٔ بررسی آماده شد ✓");""",
    """        renderAiDiagnosticOutput("گزارش عیب‌یابی بر اساس شرح مشکل شما", aiResponse, true, { source: aiSourceLive() });
        showToast("نتیجهٔ بررسی آماده شد ✓");""")
rep("""        const fallbackReport = runLocalIntelligentEngine('text', userText);
        playHapticSound('success');
        renderAiDiagnosticOutput("گزارش عیب‌یابی بر اساس شرح مشکل شما", fallbackReport, false, { intent: aiLastLocalIntent });""",
    """        const fallbackReport = runLocalIntelligentEngine('text', userText);
        const lang = aiLastReply.lang;
        playHapticSound('success');
        renderAiDiagnosticOutput(lang === 'en' ? "Guide for the problem you described" : "گزارش عیب‌یابی بر اساس شرح مشکل شما",
          fallbackReport, false, { service: aiLastLocalIntent, source: AI_SOURCE_LOCAL[lang], lang });""")

# vision answers from a live AI service are labelled too
rep("""        renderAiDiagnosticOutput("راهنمایی دربارهٔ نشانه‌های تصویر", aiResponse, true);""",
    """        renderAiDiagnosticOutput("راهنمایی دربارهٔ نشانه‌های تصویر", aiResponse, true, { source: aiSourceLive() });""")

# ---------- report card: service from the guide's card, honest label, direction ----------
rep("""    const AI_INTENT_SERVICE = { liquid: 'mobo', burned: 'mobo', disk: 'ssd', thermal: 'thermal' };
""", "")
rep("""      if (isLiveAi) { aiPendingTriage = null; aiPendingGuess = null; renderAiQuickChips(null); }   // a live answer ends the local guide's question""",
    """      if (isLiveAi) { aiMainCase.pending = null; renderAiQuickChips(null); }   // a live answer ends the local guide's question""")
rep("""            <span>${isLiveAi ? 'تحلیل زنده توسط مدل هوش مصنوعی' : 'تحلیل هوشمند موتور عیب‌یابی'}</span>""",
    """            <span>${options.source || (isLiveAi ? aiSourceLive() : AI_SOURCE_LOCAL.fa)}</span>""")
rep("""      if (reportDesc) reportDesc.innerHTML = formatMarkdownToHtml(aiRawText);
""", """      if (reportDesc) {
        reportDesc.innerHTML = formatMarkdownToHtml(aiRawText);
        reportDesc.setAttribute('dir', options.lang === 'en' ? 'ltr' : 'rtl');
      }
""")
rep("""      // W1-9: a local answer carries the engine's own match (options.intent); live model text is matched on whole
      // words (`includes("رم")` matched «نرم‌افزار» and «گرما»). OCR alone cannot support a recommendation.
      const service = options.neutralFallback ? null : isLiveAi ? aiLiveTextService(aiRawText) : (AI_INTENT_SERVICE[options.intent] || null);""",
    """      // W1-9: a local answer carries its card's service (options.service); live model text is matched on whole
      // words (`includes("رم")` matched «نرم‌افزار» and «گرما»). OCR alone cannot support a recommendation.
      const service = options.neutralFallback ? null : isLiveAi ? aiLiveTextService(aiRawText) : (options.service || null);""")

# ---------- chat drawer ----------
rep("""      if (!userMsg) return;

      playHapticSound('click');
      input.value = "";""",
    """      if (!userMsg) return;
      const guideOpts = aiDrawerNextOpts || { lang: aiLangChoice };   // the bottleneck button passes the simulator's choices
      aiDrawerNextOpts = null;

      playHapticSound('click');
      input.value = "";""")
rep("""    async function handleAiChatSubmit(e) {""",
    """    let aiDrawerNextOpts = null;
    async function handleAiChatSubmit(e) {""")
rep("""              <span>مشاور هوشمند فنی</span>
            </div>
            <span class="text-[9px] px-2 py-0.5 rounded-full bg-purple-500/10 text-purple-600 dark:text-purple-400 font-mono font-medium">پاسخ زنده</span>
          </div>""",
    """              <span>${aiSourceLive()}</span>
            </div>
          </div>""")
rep("""        const fallbackReply = generateSmartHardwareAdvisorReply(userMsg);
        noteAiFailure(err);

        aiChatHistory.push({ role: "assistant", text: fallbackReply });

        const aiBubble = document.createElement("div");
        aiBubble.className = "p-3.5 rounded-2xl bg-brand-lightGray dark:bg-[#1a1a1c] border border-black/[0.06] dark:border-white/[0.06] text-brand-dark dark:text-white leading-relaxed";
        aiBubble.innerHTML = `
          <div class="flex items-center gap-1.5 text-purple-600 dark:text-purple-400 font-bold mb-1.5 text-[11px]">
            <span>✦ مشاور فنی هوشمند:</span>
          </div>
          ${formatMarkdownToHtml(fallbackReply)}
          <div class="mt-3 pt-2 border-t border-black/[0.04] dark:border-white/[0.04] flex justify-between items-center">
            <button onclick="openBookingModal(); toggleAiDrawer(false);" class="text-[10px] text-brand-blue font-bold hover:underline">
              رزرو نوبت حضوری ←
            </button>
          </div>
        `;""",
    """        const guide = PoshtibanGuide.respond(aiDrawerCase, userMsg, guideOpts);
        const fallbackReply = guide.markdown, en = guide.lang === 'en';
        noteAiFailure(err);

        aiChatHistory.push({ role: "assistant", text: fallbackReply });

        const aiBubble = document.createElement("div");
        aiBubble.className = "p-3.5 rounded-2xl bg-brand-lightGray dark:bg-[#1a1a1c] border border-black/[0.06] dark:border-white/[0.06] text-brand-dark dark:text-white leading-relaxed";
        aiBubble.setAttribute('dir', en ? 'ltr' : 'rtl');
        aiBubble.innerHTML = `
          <div class="flex items-center gap-1.5 text-brand-blue font-bold mb-1.5 text-[11px]">
            <span>${AI_SOURCE_LOCAL[guide.lang]}</span>
          </div>
          ${formatMarkdownToHtml(fallbackReply)}
          <div class="mt-3 pt-2 border-t border-black/[0.04] dark:border-white/[0.04] flex justify-between items-center">
            <button onclick="openBookingModal(); toggleAiDrawer(false);" class="text-[10px] text-brand-blue font-bold hover:underline">
              ${en ? 'Book an in-person visit →' : 'رزرو نوبت حضوری ←'}
            </button>
          </div>
        `;""")

cut("""    /**
     * Multi-Dimensional Local Hardware Expert System""",
    """آن اطلاعات باید مستقیماً از ارائه‌دهنده تأیید شود.`;
    }

""", "")

# TH follow-up: the pause is 1.5–2.5 s, so the three waiting texts step every 0.7 s (at 0.8 s the third one could miss)
rep("""        thinkText.textContent = THINK_STEPS[thinkStep];
      }, 800);""", """        thinkText.textContent = THINK_STEPS[thinkStep];
      }, 700);""")

# ---------- bottleneck: a natural question + the simulator's choices ----------
cut("""      let score = 90;
      if (storageVal === "hdd") score -= 45;
      else if (storageVal === "sata") score -= 15;
      if (ramVal === "4") score -= 30;
      else if (ramVal === "8") score -= 10;
      if (cpuVal === "old") score -= 20;
      else if (cpuVal === "mid") score -= 5;
      score = Math.max(25, Math.min(98, score));

      let contextualQuery = "";""",
    """      toggleAiDrawer(true);
      sendQuickAiQuery(contextualQuery);
    }""",
    """      const context = { cpu: cpuLabel, ram: ramLabel, storage: storageLabel };
      const en = aiLangChoice === 'en' || (aiLangChoice === 'auto' && aiDrawerCase.lang === 'en');
      const question = en
        ? `For a PC with ${cpuLabel}, ${ramLabel} and ${storageLabel}, which upgrade would help the most?`
        : `برای سیستمی با ${cpuLabel}، ${ramLabel} و ${storageLabel}، ارتقای کدام قطعه اثر بیشتری دارد؟`;
      aiDrawerNextOpts = { lang: en ? 'en' : aiLangChoice, context };
      toggleAiDrawer(true);
      sendQuickAiQuery(question);
    }""")
rep("""    function askAiAboutBottleneck() {
      playHapticSound('click');
      const cpuVal = document.getElementById("simCpu")?.value || "mid";
      const ramVal = document.getElementById("simRam")?.value || "8";
      const storageVal = document.getElementById("simStorage")?.value || "hdd";
      const cpuLabel""", """    function askAiAboutBottleneck() {
      playHapticSound('click');
      const cpuLabel""")

for gone in ("generateSmartHardwareAdvisorReply", "runLocalKnowledgeEngine", "AI_INTENTS", "AI_TERMS", "aiHitTerms", "aiScore",
             "aiPendingTriage", "aiPendingGuess", "aiNormalize", "AI_TRIAGE_CHIPS", "AI_INTENT_SERVICE", "aiTriageAnswer"):
    if gone in s:
        raise SystemExit(f"still referenced: {gone}")
SRC.write_text(s, encoding="utf-8")
print("patched", SRC)
