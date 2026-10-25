"""AI2 Task 9 (approved 2026-10-25): sharper screenshots for the visitor's AI, and an honest photo answer without one.
- H1 measured (AI2-14): 11 px text on a 1600 px screenshot, scaled to 1200 px — mean absolute error against a
  nearest-neighbour reference: JPEG 0.82 = 8.18, PNG = 5.94 (0–255). So a PNG upload stays PNG (≤ 1200 px) when it
  is at most 1.5 MB after scaling; otherwise, and for JPG/WebP, JPEG 0.82 as before.
- When no text could be read from the photo (no AI key or the service failed, and OCR unavailable or failed), the
  report says so plainly — «بدون کلید هوش مصنوعی، سایت نمی‌تواند عکس را بخواند. متن دقیق خطا را بنویس تا راهنمای
  داخلی کمکت کند.» — and, when the notes name a problem or a code, shows the built-in guide's card for them. When OCR
  did read text, its labelled report stays and the guide's card for that text is added.
Applies to the source at 89f8a96; not idempotent.
Usage (repo root): python3 tools/patches/patch_ai2_image.py پشتیبان_رایانه.html"""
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


# ---------- upload: keep small PNG screenshots as PNG ----------
rep("""          // Compress to JPEG with 0.82 quality
          const compressedDataUrl = canvas.toDataURL("image/jpeg", 0.82);
          selectedVisionBase64 = compressedDataUrl.split(',')[1];
          selectedVisionMimeType = "image/jpeg";""",
    """          // AI2 (H1): JPEG 0.82 blurs small screenshot text, so a PNG stays PNG when it is ≤ 1.5 MB after scaling
          let compressedDataUrl = null, mimeType = "image/jpeg";
          if (file.type === "image/png") {
            const png = canvas.toDataURL("image/png");
            if (png.length * 0.75 <= VISION_PNG_MAX_BYTES) { compressedDataUrl = png; mimeType = "image/png"; }
          }
          if (!compressedDataUrl) compressedDataUrl = canvas.toDataURL("image/jpeg", 0.82);
          selectedVisionBase64 = compressedDataUrl.split(',')[1];
          selectedVisionMimeType = mimeType;""")
rep("""    const VISION_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
""", """    const VISION_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
    const VISION_PNG_MAX_BYTES = 1.5 * 1024 * 1024;
    // AI2: without a model the site cannot read a photo; the guide answers from the visitor's own words
    const AI_PHOTO_NO_KEY = "بدون کلید هوش مصنوعی، سایت نمی‌تواند عکس را بخواند. متن دقیق خطا را بنویس تا راهنمای داخلی کمکت کند.";
    const AI_PHOTO_NO_SERVICE = "سرویس هوش مصنوعی جواب قابل استفاده‌ای نداد و سایت خودش نمی‌تواند عکس را بخواند. متن دقیق خطا را بنویس تا راهنمای داخلی کمکت کند.";
    // the guide's card for text the visitor typed (or OCR read); '' when the guide has no answer for it
    function aiPhotoGuide(text) {
      const t = String(text || '').trim();
      if (!t) return '';
      const r = PoshtibanGuide.respond(aiMainCase, t, { lang: aiLangChoice });
      return r.route === 'answer' ? r.markdown : '';
    }
""")

# ---------- report without readable text ----------
rep("""          renderAiDiagnosticOutput(
            "نتیجهٔ جایگزین؛ تحلیل کامل تصویر انجام نشد",
            `${fallbackReport}\\n\\n**وضعیت OCR:** ${detail}`,
            false,
            { hideGeneratedBadge: true, neutralFallback: true }
          );""",
    """          const noKey = !getEffectiveApiKey() || String((err && err.message) || "") === "AUTH_NO_KEY";
          renderAiDiagnosticOutput(
            "نتیجهٔ جایگزین؛ تحلیل کامل تصویر انجام نشد",
            [noKey ? AI_PHOTO_NO_KEY : AI_PHOTO_NO_SERVICE, aiPhotoGuide(userNotes), `**وضعیت OCR:** ${detail}`].filter(Boolean).join('\\n\\n'),
            false,
            { hideGeneratedBadge: true, neutralFallback: true }
          );""")
rep("""          renderAiDiagnosticOutput(
            "نتیجهٔ جایگزین مبتنی بر OCR؛ نه تحلیل کامل تصویر",
            fallbackReport,
            false,""",
    """          renderAiDiagnosticOutput(
            "نتیجهٔ جایگزین مبتنی بر OCR؛ نه تحلیل کامل تصویر",
            [fallbackReport, aiPhotoGuide(`${ocrText} ${userNotes}`)].filter(Boolean).join('\\n\\n'),
            false,""")

SRC.write_text(s, encoding="utf-8")
print("patched", SRC)
