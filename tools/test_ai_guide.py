#!/usr/bin/env python3
"""AI2: deterministic tests for the built-in guide (no browser, no network).
Unit checks run small expressions in the guide sandbox; the case run scores tools/ai_eval/guide_cases.json.
Exit 1 when a unit check fails, the guide can't load, or a metric is below target (individual case failures are listed).
Usage: python3 tools/test_ai_guide.py [--report]"""
import json, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools" / "ai_eval"))
from guide_score import score, report  # noqa: E402

RUNNER = ROOT / "tools" / "ai_eval" / "guide_runner.js"
CASES = json.loads((ROOT / "tools" / "ai_eval" / "guide_cases.json").read_text(encoding="utf-8"))["cases"]

# (name, JS expression with G = PoshtibanGuide and KB = PoshtibanGuideKB, expected JSON value)
UNITS = []


def run(payload):
    p = subprocess.run(["node", str(RUNNER)], input=json.dumps(payload), capture_output=True, text=True, timeout=120)
    if p.returncode != 0:
        raise SystemExit(f"runner crashed: {p.stderr[-2000:]}")
    out = json.loads(p.stdout)
    if isinstance(out, dict) and out.get("fatal"):
        raise SystemExit(f"FAIL: {out['fatal']}")
    return out


def main():
    bad = 0
    if UNITS:
        got = run({"eval": [u[1] for u in UNITS]})
        for (name, _, want), value in zip(UNITS, got):
            ok = value == want
            bad += not ok
            print(("  ✓ " if ok else "  ✗ ") + name + ("" if ok else f" — got {json.dumps(value, ensure_ascii=False)}, want {json.dumps(want, ensure_ascii=False)}"))
    out = run({"cases": CASES})
    m, rows, below = score(CASES, out["results"], out["strings"])
    text = report(m, rows, below, "AI2 guide — case run")
    print(text)
    if "--report" in sys.argv:
        (ROOT / "reports" / "AI2_guide_latest.md").write_text(text, encoding="utf-8")
    if bad or below:
        print(f"FAIL: {bad} unit check(s) failed; below target: {below}")
        sys.exit(1)
    print("PASS")


if __name__ == "__main__":
    main()
