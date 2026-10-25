"""TH (approved 2026-10-25): the built-in guide answers instantly, which felt mechanical. Its answers now wait a random
1.5–2.5 s (1 s with "reduce motion") while the drawer shows three moving dots and «در حال بررسی…» →
«در حال مقایسهٔ قطعه‌ها…» → «در حال آماده‌کردن جواب…». Answers from a live AI service are never delayed.
The drawer's waiting text no longer says «هوش مصنوعی…», because without a key no AI answers.
Applies to the source at 6d1aafc; not idempotent.
Usage (repo root): python3 tools/patches/patch_think.py پشتیبان_رایانه.html assets/site.css"""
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


# helper, next to the AI client
rep("""    // req = { system, messages: [{ role: "user" | "assistant", text, image?: { mimeType, base64 } }] }; returns the answer text.""",
    """    // TH: the built-in guide answers instantly; a short pause reads as "thinking". Only the fallback paths call this,
    // so a live AI answer is never delayed. window.LOCAL_THINK_MS (a number) fixes the pause for tests.
    function localThinkPause(startedAt) {
      const fixed = window.LOCAL_THINK_MS;
      const ms = typeof fixed === "number" ? fixed
        : matchMedia("(prefers-reduced-motion: reduce)").matches ? 1000 : 1500 + Math.random() * 1000;
      const wait = ms - (performance.now() - startedAt);
      return wait > 0 ? new Promise(res => setTimeout(res, wait)) : Promise.resolve();
    }

    // req = { system, messages: [{ role: "user" | "assistant", text, image?: { mimeType, base64 } }] }; returns the answer text.""")

# main troubleshooter
rep("""      const payload = { system: systemPrompt, messages: [{ role: "user", text: userText }] };
""", """      const payload = { system: systemPrompt, messages: [{ role: "user", text: userText }] };
      const thinkStart = performance.now();
""")
rep("""      } catch (err) {
        const fallbackReport = runLocalIntelligentEngine('text', userText);""", """      } catch (err) {
        await localThinkPause(thinkStart);
        const fallbackReport = runLocalIntelligentEngine('text', userText);""")

# photo report
rep("""        messages: [{ role: "user", text: userContextText, image: { mimeType: imageMimeType, base64: imageBase64 } }]
      };
""", """        messages: [{ role: "user", text: userContextText, image: { mimeType: imageMimeType, base64: imageBase64 } }]
      };
      const thinkStart = performance.now();
""")
rep("""        // Do not pretend the local text rules have analyzed the uploaded image.""",
    """        await localThinkPause(thinkStart);
        // Do not pretend the local text rules have analyzed the uploaded image.""")

# chat drawer: moving dots and changing text while waiting
rep("""      loadingBubble.innerHTML = `
        <span class="w-2 h-2 rounded-full bg-purple-500 animate-ping"></span>
        <span class="ai-gradient-text font-bold">هوش مصنوعی در حال بررسی و تدوین پاسخ...</span>
      `;""", """      loadingBubble.innerHTML = `
        <span class="pp-think text-purple-500" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="ai-gradient-text font-bold" aria-hidden="true" data-think-text>در حال بررسی…</span>
        <span class="sr-only">در حال بررسی…</span>
      `;
      const THINK_STEPS = ["در حال بررسی…", "در حال مقایسهٔ قطعه‌ها…", "در حال آماده‌کردن جواب…"];
      let thinkStep = 0;
      const thinkText = loadingBubble.querySelector("[data-think-text]");
      const thinkTimer = setInterval(() => {
        thinkStep = Math.min(thinkStep + 1, THINK_STEPS.length - 1);
        thinkText.textContent = THINK_STEPS[thinkStep];
      }, 800);""")
rep("""      const payload = { system: drawerSystemPrompt, messages: aiChatHistory };
""", """      const payload = { system: drawerSystemPrompt, messages: aiChatHistory };
      const thinkStart = performance.now();
""")
rep("""      } catch (err) {
        loadingBubble.remove();""", """      } catch (err) {
        await localThinkPause(thinkStart);
        clearInterval(thinkTimer);
        loadingBubble.remove();""")
rep("""        const replyText = await callAiApi(payload);
        loadingBubble.remove();""", """        const replyText = await callAiApi(payload);
        clearInterval(thinkTimer);
        loadingBubble.remove();""")

CSS_ADD = """
/* ---------- TH: three "thinking" dots in the AI drawer (still with reduce motion) ---------- */
.pp-think { display: inline-flex; gap: 4px; align-items: center; }
.pp-think i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; animation: pp-think 1s infinite ease-in-out; }
.pp-think i:nth-child(2) { animation-delay: .15s; }
.pp-think i:nth-child(3) { animation-delay: .3s; }
@keyframes pp-think { 0%, 80%, 100% { transform: translateY(0); opacity: .4; } 40% { transform: translateY(-4px); opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .pp-think i { animation: none; opacity: .7; } }
"""
if ".pp-think" in css:
    raise SystemExit("CSS already applied")

SRC.write_text(s, encoding="utf-8")
CSS.write_text(css.rstrip("\n") + "\n" + CSS_ADD, encoding="utf-8")
print("patched", SRC, CSS)
