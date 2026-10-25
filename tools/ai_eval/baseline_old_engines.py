#!/usr/bin/env python3
"""AI2 Stage 0: scores the two OLD built-in engines (before AI2) on tools/ai_eval/guide_cases.json, with the same
scorer as tools/test_ai_guide.py. Old answers are mapped to card ids by their heading (table below; unmapped → no card).
Needs a page that still has runLocalIntelligentEngine / generateSmartHardwareAdvisorReply (commit ddf5928 or earlier).
Usage (repo root): python3 tools/ai_eval/baseline_old_engines.py PAGE.html OUT.md [CASES.json]  (default: guide_cases.json)"""
import asyncio, json, sys
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
from guide_score import score, report  # noqa: E402

CASES_FILE = Path(sys.argv[3]) if len(sys.argv) > 3 else ROOT / "tools/ai_eval/guide_cases.json"
CASES = json.loads(CASES_FILE.read_text(encoding="utf-8"))["cases"]
# heading fragment of an old answer → (route, card)
MAP = [
    ("برای تشخیص دقیق‌تر، یک نشانه بگو", ("clarify", None)),
    ("صفحهٔ آبی", ("answer", "err.bsod")), ("MEMORY_MANAGEMENT", ("answer", "err.bsod")),
    ("CRITICAL_PROCESS_DIED", ("answer", "err.bsod")), ("WHEA", ("answer", "err.bsod")),
    ("نفوذ مایعات", ("answer", "safety.liquid")), ("بوی سوختگی", ("answer", "safety.smoke")),
    ("دمای دستگاه", ("answer", "hw.overheat")), ("کندی حافظه", ("answer", "perf.slow_pc")),
    ("روشن‌نشدن یا نداشتن تصویر", ("answer", "hw.no_power")), ("بوق‌های راه‌اندازی", ("answer", "hw.no_power")),
    ("ارتقا به SSD", ("answer", "upg.ram_ssd")), ("قیمت و گارانتی", ("answer", "site.price")),
    ("اختلال تصویر", ("answer", "hw.display_artifacts")), ("افت فریم یا لگ", ("answer", "upg.gaming_specs")),
    ("برآورد این بخش", ("answer", "upg.bottleneck")), ("نوع حافظه می‌تواند", ("answer", "upg.bottleneck")),
    ("ظرفیت RAM", ("answer", "upg.bottleneck")), ("امتیاز نمایش‌داده‌شده", ("answer", "upg.bottleneck")),
]


def classify_old(text):
    head = text.strip().split("\n")[0]
    for frag, val in MAP:
        if frag in head:
            return val
    return ("unknown", None)


JS = """turns => { aiPendingTriage = null; aiPendingGuess = null; let main = '';
  for (const t of turns) main = runLocalIntelligentEngine('text', t);
  return { main, drawer: generateSmartHardwareAdvisorReply(turns[turns.length - 1]) }; }"""


async def collect(page_path):
    async with async_playwright() as p:
        b = await p.chromium.launch(); pg = await b.new_page()
        await pg.goto(Path(page_path).resolve().as_uri()); await pg.wait_for_timeout(500)
        res = {"main": [], "drawer": []}
        for c in CASES:
            r = await pg.evaluate(JS, c["turns"])
            for eng in ("main", "drawer"):
                route, card = classify_old(r[eng])
                res[eng].append({"id": c["id"], "route": route, "card": card, "candidates": [], "lang": "fa", "markdown": r[eng]})
        await b.close()
    return res


def main():
    page, out = sys.argv[1], Path(sys.argv[2])
    res = asyncio.run(collect(page))
    text = ["# AI2 baseline — the old built-in engines (before AI2)", "",
            f"Cases: {len(CASES)} from `{CASES_FILE.relative_to(ROOT) if CASES_FILE.is_relative_to(ROOT) else CASES_FILE.name}`. Old answers mapped to cards by heading; "
            "every old answer is Persian. Same scorer and targets as `tools/test_ai_guide.py`.", ""]
    for eng, title in (("main", "Main troubleshooter (runLocalIntelligentEngine)"), ("drawer", "Chat drawer (generateSmartHardwareAdvisorReply)")):
        m, rows, below = score(CASES, res[eng], {})
        text.append(report(m, rows, below, title))
    out.write_text("\n".join(text), encoding="utf-8")
    print("\n".join(text)[:3000])


if __name__ == "__main__":
    main()
