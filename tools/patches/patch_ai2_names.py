"""AI2 launch follow-up (2026-10-28, owner: "do everything recommended"): the site no longer calls the built-in guide
«مشاور هوشمند» (it is rule-based, not AI). The floating button, phone menu, help card, drawer field and the upgrade
button say «راهنمای رایانه» / «راهنما»; the AI settings title says «تنظیمات هوش مصنوعی»; the «AI» chip is removed.
Applies to the source at 943fcd9; not idempotent.
Usage (repo root): python3 tools/patches/patch_ai2_names.py پشتیبان_رایانه.html"""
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


rep("""    /* «AI» فقط جایی که برچسب جمع می‌شود (≥۱۴۲۰px) دیده می‌شود تا دکمه در گاتر جا شود */
    .launcher-ai-chip { display: none; }
    @media (min-width: 1420px) { .launcher-ai-chip { display: inline; } }
""", "")
rep("""      <span class="launcher-ai-chip text-[10px] px-2 py-0.5 rounded-full bg-white/15 shrink-0">AI</span>
""", "")
rep("مشاور هوشمند فنی پشتیبان پی‌سی", "راهنمای رایانهٔ پشتیبان پی‌سی")
rep("دربارهٔ ارتقا از مشاور هوشمند بپرس", "دربارهٔ ارتقا از راهنما بپرس")
rep("از مشاور هوشمند بپرس", "از راهنمای رایانه بپرس", 2)
rep("متن پیام به مشاور هوشمند", "متن پیام به راهنما")
rep("تنظیمات مشاور هوشمند", "تنظیمات هوش مصنوعی")
rep("مشاور هوشمند فنی", "راهنمای رایانه", 3)
if "مشاور هوشمند" in s:
    raise SystemExit("still present: مشاور هوشمند")
SRC.write_text(s, encoding="utf-8")
print("patched", SRC)
