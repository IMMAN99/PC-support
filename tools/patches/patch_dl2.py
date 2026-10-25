"""DL follow-up (approved 2026-10-25): DorsanDesk's web version can only connect TO other computers; a customer who is
being helped must install the app. The success-screen line no longer mentions the web version.
Applies to the source at 8acc770; not idempotent.
Usage (repo root): python3 tools/patches/patch_dl2.py پشتیبان_رایانه.html"""
import sys
from pathlib import Path

SRC = Path(sys.argv[1])
s = SRC.read_text(encoding="utf-8")
old = "وقتی کارشناس تماس گرفت، درسان‌دسک را از سایت رسمی‌اش نصب کن یا نسخهٔ وب آن را باز کن."
if s.count(old) != 1:
    raise SystemExit(f"expected 1 match, found {s.count(old)}")
SRC.write_text(s.replace(old, "وقتی کارشناس تماس گرفت، درسان‌دسک را از سایت رسمی‌اش نصب کن."), encoding="utf-8")
print("patched", SRC)
