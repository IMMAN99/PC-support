"""Workspace cleanup (approved 2026-10-24): the page has no share image, so the Twitter card type is "summary"
instead of "summary_large_image". Applies to the source at 3faf7e4; not idempotent.
Usage (repo root): python3 tools/patches/patch_meta.py پشتیبان_رایانه.html"""
import sys
from pathlib import Path

SRC = Path(sys.argv[1])
s = SRC.read_text(encoding="utf-8")
old = '<meta name="twitter:card" content="summary_large_image">'
if s.count(old) != 1:
    raise SystemExit(f"expected 1 match, found {s.count(old)}: {old!r}")
SRC.write_text(s.replace(old, '<meta name="twitter:card" content="summary">'), encoding="utf-8")
print("patched", SRC)
