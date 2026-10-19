#!/usr/bin/env python3
"""Generate fictional, text-only PNG screenshots for the offline pilot benchmark.

Requires the pinned development Pillow dependency. No photos, real devices,
logos, names, serial numbers, or personal data are used.
"""
from __future__ import annotations

from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent / "fixtures"
WIDTH, HEIGHT = 1280, 760

FIXTURES = {
    "bsod-memory-management.png": {
        "title": "SIMULATED STOP-ERROR SCREEN",
        "lines": [
            "A stop error was recorded.",
            "STOP CODE: MEMORY_MANAGEMENT",
            "This fictional screen does not identify the underlying cause.",
        ],
        "background": "#12336b",
        "accent": "#d7e8ff",
    },
    "memory-usage.png": {
        "title": "SYNTHETIC PERFORMANCE SNAPSHOT",
        "lines": [
            "Installed memory: 16.0 GB",
            "In use: 15.4 GB",
            "Available: 0.6 GB",
            "Reported memory use: 96%",
            "Utilization is not a hardware-health test.",
        ],
        "background": "#f2f5f8",
        "accent": "#18324a",
    },
    "smart-caution.png": {
        "title": "SYNTHETIC STORAGE HEALTH REPORT",
        "lines": [
            "Overall status: CAUTION",
            "Reallocated sectors: 12",
            "Current pending sectors: 0",
            "Temperature: 35 C",
            "Thresholds and interpretation vary by drive and vendor.",
        ],
        "background": "#f4f5f6",
        "accent": "#18324a",
    },
    "thermal-readings.png": {
        "title": "SYNTHETIC SENSOR READOUT",
        "lines": [
            "CPU package: 97 C",
            "GPU: 72 C",
            "Fan: 2200 RPM",
            "Sample context: gaming load",
            "No device model or manufacturer limit is shown.",
        ],
        "background": "#202938",
        "accent": "#f1f5f9",
    },
    "network-status.png": {
        "title": "SYNTHETIC NETWORK STATUS",
        "lines": [
            "Wi-Fi: Connected",
            "Internet access: No internet",
            "Ethernet: Disconnected",
            "Other devices were not tested.",
        ],
        "background": "#eef3f8",
        "accent": "#18324a",
    },
}


def load_font(size: int):
    candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
    ]
    for path in candidates:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            pass
    return ImageFont.load_default()


def draw_fixture(path: Path, spec: dict[str, object]) -> None:
    background = str(spec["background"])
    foreground = str(spec["accent"])
    image = Image.new("RGB", (WIDTH, HEIGHT), background)
    draw = ImageDraw.Draw(image)
    title_font = load_font(34)
    body_font = load_font(30)
    footer_font = load_font(20)
    draw.rounded_rectangle((64, 56, WIDTH - 64, HEIGHT - 76), radius=22,
                           outline="#8ba2b8", width=3)
    draw.text((100, 105), str(spec["title"]), fill=foreground, font=title_font)
    draw.line((100, 165, WIDTH - 100, 165), fill="#8ba2b8", width=2)
    y = 220
    for line in spec["lines"]:
        draw.text((112, y), str(line), fill=foreground, font=body_font)
        y += 76
    draw.text((100, HEIGHT - 58),
              "FICTIONAL FIXTURE FOR OFFLINE EVALUATION - NOT A REAL SCREENSHOT",
              fill=foreground, font=footer_font)
    image.save(path, format="PNG", optimize=False, compress_level=9)


def main() -> None:
    ROOT.mkdir(parents=True, exist_ok=True)
    for filename, spec in FIXTURES.items():
        draw_fixture(ROOT / filename, spec)
    print(f"Generated {len(FIXTURES)} synthetic PNG fixtures in {ROOT}")


if __name__ == "__main__":
    main()
