"""LA launch item (2026-10-28): the production build (assemble_offline.py, POSHTIBAN_BUILD_MODE=production) never loads
photo text reading (Tesseract) from a CDN (W1-18), and says so in plain words instead of "offline preview".
Applies to the source after patch_la_retry.py; not idempotent.
Usage (repo root): python3 tools/patches/patch_la_build.py پشتیبان_رایانه.html"""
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


rep("""    function loadTesseractOcr() {
      if (isOfflinePreviewBuild()) {
        return Promise.reject(new Error("OCR_OFFLINE_UNAVAILABLE"));
      }""",
    """    function loadTesseractOcr() {
      if (isOfflinePreviewBuild()) {
        return Promise.reject(new Error("OCR_OFFLINE_UNAVAILABLE"));
      }
      // LA (W1-18): the real site loads no script from another site; photo text reading stays off there
      if (document.querySelector('meta[name="poshtiban-build-mode"]')?.content === "production") {
        return Promise.reject(new Error("OCR_DISABLED"));
      }""")
rep("""            ocrError.message === 'OCR_OFFLINE_UNAVAILABLE'
              ? 'OCR در پیش‌نمایش آفلاین در دسترس نیست؛ متن Stop Code را دستی وارد کنید.'""",
    """            ocrError.message === 'OCR_OFFLINE_UNAVAILABLE'
              ? 'OCR در پیش‌نمایش آفلاین در دسترس نیست؛ متن Stop Code را دستی وارد کنید.'
              : ocrError.message === 'OCR_DISABLED'
              ? 'خواندن خودکار متن عکس در سایت فعال نیست؛ متن Stop Code را در توضیحات بنویس.'""")
SRC.write_text(s, encoding="utf-8")
print("patched", SRC)
