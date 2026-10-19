#!/usr/bin/env python3
"""Writes clearly fake sample documents for testing the technician application (S3).
They contain no real person's data and are watermarked «نمونهٔ آزمایشی» (test sample).
Run from the repository root: python3 tools/make_synthetic_documents.py"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent.parent / "backend" / "fixtures" / "synthetic"
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"  # has Persian glyphs; shaped via libraqm

def card(path: Path, title: str, lines: list[str], size=(900, 560)):
    img = Image.new("RGB", size, (238, 242, 248))
    d = ImageDraw.Draw(img)
    big = ImageFont.truetype(FONT, 40, layout_engine=ImageFont.Layout.RAQM)
    small = ImageFont.truetype(FONT, 26, layout_engine=ImageFont.Layout.RAQM)
    d.rectangle([20, 20, size[0] - 20, size[1] - 20], outline=(29, 29, 31), width=4)
    d.text((size[0] - 50, 60), title, font=big, fill=(29, 29, 31), anchor="ra", direction="rtl", language="fa")
    for i, line in enumerate(lines):
        d.text((size[0] - 50, 150 + i * 50), line, font=small, fill=(60, 60, 67), anchor="ra", direction="rtl", language="fa")
    d.text((size[0] // 2, size[1] - 90), "نمونهٔ آزمایشی — SAMPLE / NOT A REAL DOCUMENT", font=small,
           fill=(200, 30, 50), anchor="mm", direction="rtl", language="fa")
    if path.suffix == ".pdf":
        img.save(path, "PDF", resolution=100)
    else:
        img.save(path)

def main():
    OUT.mkdir(parents=True, exist_ok=True)
    card(OUT / "national-id-sample.png", "کارت ملی (نمونهٔ آزمایشی)",
         ["نام: کارشناس آزمایشی", "کد ملی: ۰۰۰۰۰۰۰۰۰۰", "این کارت واقعی نیست"])
    card(OUT / "national-id-sample.jpg", "کارت ملی (نمونهٔ آزمایشی)",
         ["نام: کارشناس آزمایشی", "کد ملی: ۰۰۰۰۰۰۰۰۰۰", "این کارت واقعی نیست"])
    card(OUT / "criminal-record-sample.pdf", "گواهی عدم سوءپیشینه (نمونهٔ آزمایشی)", ["این گواهی واقعی نیست"], (900, 1200))
    card(OUT / "proof-of-address-sample.pdf", "مدرک محل سکونت (نمونهٔ آزمایشی)", ["این مدرک واقعی نیست"], (900, 1200))
    card(OUT / "agreement-sample.pdf", "قرارداد همکاری (نمونهٔ آزمایشی)", ["این قرارداد واقعی نیست"], (900, 1200))
    print(f"Wrote samples to {OUT}")

if __name__ == "__main__":
    main()
