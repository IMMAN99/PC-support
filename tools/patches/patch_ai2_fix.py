"""AI2 final review fix (2026-10-25): with a visitor's AI key, a reply to the built-in guide's own question («۱», «2»,
«بله», or one of its chips) is answered by the guide; it is no longer sent to the AI service as a bare "۱".
Applies to the source at 051837a; not idempotent.
Usage (repo root): python3 tools/patches/patch_ai2_fix.py پشتیبان_رایانه.html"""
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


rep("""    // a live answer that fails PoshtibanGuide.checkLiveAnswer is not shown; the guide answers instead""",
    """    // a reply to the guide's own numbered question goes to the guide, never to the AI service as a bare "۱"
    const aiIsGuidePick = (kase, text) => !!kase.pending && /^([1-9۱-۹]|بله|آره|اره|yes|ok)[.!؟?]*$/i.test(String(text).trim());
    // a live answer that fails PoshtibanGuide.checkLiveAnswer is not shown; the guide answers instead""")
rep("""      if (code === "AUTH_NO_KEY" || !getEffectiveApiKey()) return false;""",
    """      if (code === "AUTH_NO_KEY" || code === "GUIDE_PICK" || !getEffectiveApiKey()) return false;""")
rep("""        const aiResponse = aiCheckedAnswer(await callAiApi(payload), liveLang);
        playHapticSound('success');
        renderAiDiagnosticOutput(liveLang === 'en'""",
    """        if (aiIsGuidePick(aiMainCase, userText)) throw new Error("GUIDE_PICK");
        const aiResponse = aiCheckedAnswer(await callAiApi(payload), liveLang);
        playHapticSound('success');
        renderAiDiagnosticOutput(liveLang === 'en'""")
rep("""        const replyText = aiCheckedAnswer(await callAiApi(payload), liveLang);""",
    """        if (aiIsGuidePick(aiDrawerCase, userMsg)) throw new Error("GUIDE_PICK");
        const replyText = aiCheckedAnswer(await callAiApi(payload), liveLang);""")

SRC.write_text(s, encoding="utf-8")
print("patched", SRC)
