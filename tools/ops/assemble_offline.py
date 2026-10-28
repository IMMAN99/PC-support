# -*- coding: utf-8 -*-
"""
Assemble the single-file offline preview bundle from پشتیبان_رایانه.html,
inlining the frozen Tailwind CSS stylesheet and local Vazirmatn fonts.

Inputs :  پشتیبان_رایانه.html          (source of truth, edit this one; workspace root)
          assets/vazirmatn-inlined.css (6 × woff2, base64)
          assets/tailwind-frozen.css   (complete frozen Tailwind 3.4.17 build + gap-fill patch)
          assets/site.css              (R1 site styles: tokens + components; inlined after Tailwind)
Output :  پیش‌نمایش_آفلاین.html          (generated — never edit by hand)

Production (LA): POSHTIBAN_BUILD_MODE=production POSHTIBAN_PORTAL_BASE=https://portal.<domain> [POSHTIBAN_OUT=dist/site/index.html]
          The same single file for the real site: the site's own title, the API on the same origin, the portal address,
          no script or stylesheet from another site, photo text reading (CDN OCR) switched off.
"""
import json
import os
import re

# workspace root = two levels up from tools/ops/  (the bundle lives at the root,
# next to the source of truth, so both stay easy to find)
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MAIN_HTML_PATH = os.path.join(ROOT, "پشتیبان_رایانه.html")
PRODUCTION = os.environ.get("POSHTIBAN_BUILD_MODE") == "production"
OFFLINE_HTML_PATH = os.environ.get("POSHTIBAN_OUT") or os.path.join(ROOT, "dist/site/index.html" if PRODUCTION else "پیش‌نمایش_آفلاین.html")
FONTS_CSS_PATH = os.path.join(ROOT, "assets/vazirmatn-inlined.css")
FROZEN_CSS_PATH = os.path.join(ROOT, "assets/tailwind-frozen.css")
SITE_CSS_PATH = os.path.join(ROOT, "assets/site.css")
SITE_CSS_TAG = '<link rel="stylesheet" href="assets/site.css">'

with open(MAIN_HTML_PATH, "r", encoding="utf-8") as f:
    main_html = f.read()

with open(FONTS_CSS_PATH, "r", encoding="utf-8") as f:
    fonts_css = f.read()

with open(FROZEN_CSS_PATH, "r", encoding="utf-8") as f:
    frozen_css = f.read()

with open(SITE_CSS_PATH, "r", encoding="utf-8") as f:
    site_css = f.read()

s_cdn = main_html.find("<!-- Tailwind CSS CDN -->")
e_cdn = main_html.find("  <!-- Brand Styling, iOS Auto-Zoom Fix")
if s_cdn == -1 or e_cdn == -1:
    raise ValueError("Could not locate CDN or styling boundary markers in main HTML.")

offline_font_block = f"""<!-- ===== OFFLINE PREVIEW BUILD: all CDN assets inlined ===== -->
  <style>
{fonts_css}
  </style>
  """

offline_html = main_html[:s_cdn] + offline_font_block + main_html[e_cdn:]

# Bundle approved local AI modules into the generated single-file preview.
LOCAL_JS_MODULES = (
    "assets/js/ai/guide-knowledge.js",
    "assets/js/ai/local-guide.js",
    "assets/js/ai/provider-contract.js",
    "assets/js/ai/mock-provider.js",
)
for relative_path in LOCAL_JS_MODULES:
    source_tag = f'<script src="{relative_path}"></script>'
    if offline_html.count(source_tag) != 1:
        raise ValueError(f"Expected exactly one source tag for {relative_path}.")
    module_path = os.path.join(ROOT, relative_path)
    with open(module_path, "r", encoding="utf-8") as f:
        module_source = f.read()
    inline_tag = (
        "<script>\n"
        f"/* Bundled local module: {relative_path} */\n"
        f"{module_source}\n"
        "</script>"
    )
    offline_html = offline_html.replace(source_tag, inline_tag, 1)

# S5: optional API address for hosting elsewhere. Unset = the page uses its own origin over http(s)
# (run-preview.sh forwards /api to the backend) and makes no request when opened as a file.
API_BASE = os.environ.get("POSHTIBAN_API_BASE", "" if PRODUCTION else None)
PORTAL_BASE = os.environ.get("POSHTIBAN_PORTAL_BASE")
if PRODUCTION and not (PORTAL_BASE and re.fullmatch(r"https://[A-Za-z0-9.\-]+(:\d+)?/?", PORTAL_BASE)):
    raise ValueError("Production needs POSHTIBAN_PORTAL_BASE, the portal's https:// address (e.g. https://portal.example.com).")
if API_BASE is not None:
    if not re.fullmatch(r"(https?://[A-Za-z0-9.\-:\[\]]+)?(/[A-Za-z0-9._~/\-]*)?", API_BASE):
        raise ValueError("POSHTIBAN_API_BASE must be empty, a path, or an http(s) origin with an optional path.")
    page_config = {"apiBase": API_BASE.rstrip("/"), **({"portalBase": PORTAL_BASE.rstrip("/")} if PORTAL_BASE else {})}
    offline_html = offline_html.replace(
        "<head>", "<head>\n<script>window.POSHTIBAN_CONFIG = " + json.dumps(page_config) + ";</script>", 1)

# retitle for the offline build (regex: the source title may change as positioning evolves)
offline_html, n_titles = re.subn(
    r"<title>.*?</title>",
    "<title>پیش‌نمایش آفلاین | پشتیبان پی‌سی (نسخه تک‌فایلی بدون اینترنت)</title>",
    offline_html, count=1) if not PRODUCTION else (offline_html, 1)
if n_titles != 1:
    raise ValueError("Could not retitle the offline build (no <title> found).")

# R1: the site stylesheet is inlined after the frozen Tailwind build, so its rules win ties.
if offline_html.count(SITE_CSS_TAG) != 1:
    raise ValueError("Expected exactly one site.css link in the main HTML.")
offline_html = offline_html.replace(SITE_CSS_TAG, "", 1)

head_close = offline_html.find("</head>")
if head_close == -1:
    raise ValueError("Could not locate </head> in HTML.")

offline_html = (
    offline_html[:head_close]
    + f"\n  <meta name=\"poshtiban-build-mode\" content=\"{'production' if PRODUCTION else 'offline-preview'}\">\n"
    + f"  <style id=\"frozen-tailwind\">\n{frozen_css}\n  </style>\n"
    + f"  <style id=\"site-css\">\n{site_css}\n  </style>\n"
    + offline_html[head_close:]
)

if f'<meta name="poshtiban-build-mode" content="{"production" if PRODUCTION else "offline-preview"}">' not in offline_html:
    raise ValueError("Offline preview build-mode marker is missing.")
if re.search(r'<link[^>]*rel=["\']stylesheet["\'][^>]*href=["\']https?:', offline_html, re.I):
    raise ValueError("The built page must not load a stylesheet from another site.")
if re.search(r'<script[^>]*src=', offline_html, re.I):
    raise ValueError("Offline preview must not include an external script tag; local modules must be bundled inline.")

os.makedirs(os.path.dirname(os.path.abspath(OFFLINE_HTML_PATH)), exist_ok=True)
with open(OFFLINE_HTML_PATH, "w", encoding="utf-8") as f:
    f.write(offline_html)

# ---- verification: every class the page uses must have a rule in the inlined CSS ----
import re

def css_unescape(s: str) -> str:
    return re.sub(r'\\(?:([0-9a-fA-F]{1,6})[ \t\n]?|(.))',
                  lambda m: chr(int(m.group(1), 16)) if m.group(1) else m.group(2), s)

inline_css = css_unescape(frozen_css)

# classes the page defines for itself (its own <style> blocks) need no Tailwind rule
custom_css = css_unescape("".join(re.findall(r'<style[^>]*>(.*?)</style>', main_html, re.S)) + site_css)
own = set(re.findall(r'\.([A-Za-z][\w-]*)', custom_css))

# JS-only hook classes that intentionally carry no CSS (behavioural selectors)
HOOKS = {
    "book-time-btn", "booking-service-card", "check-box", "check-icon",
    "faq-answer", "faq-icon", "simCpu-opt", "simRam-opt", "simStorage-opt",
    "cal-day-cell", "cal-day-cell-off", "cal-day-cell-disabled", "selected",
}

tokens = set()
# 1) every class="…" attribute — includes the ones inside JS template strings
for m in re.finditer(r'class="([^"]*)"', main_html):
    tokens.update(m.group(1).split())
# 2) classList / className assignments
for m in re.finditer(r'classList\.(?:add|remove|toggle|contains)\(\s*[\'"]([^\'"]+)[\'"]', main_html):
    tokens.update(m.group(1).split())
for m in re.finditer(r'\.className\s*=\s*[\'"`]([^\'"`]+)[\'"`]', main_html):
    tokens.update(m.group(1).split())
# 3) two multi-class constants declared as bare strings in JS
for m in re.finditer(r'const\s+\w*[Cc]lass\s*=\s*"([^"]*)"', main_html):
    tokens.update(m.group(1).split())

utility = re.compile(r'^(?:(?:sm|md|lg|xl|2xl|dark|hover|focus|focus-visible|active|disabled|group-hover|print|rtl|ltr):)*'
                     r'[a-z][a-z0-9]*(?:[-\[][a-z0-9\[\]#./%(),_-]*)?$')

missing = sorted(t for t in tokens
                 if t not in own and t not in HOOKS and utility.match(t)
                 and ('.' + t) not in inline_css)

print(f"Packaged {os.path.relpath(OFFLINE_HTML_PATH, ROOT)} successfully! ({len(offline_html)} chars, {os.path.getsize(OFFLINE_HTML_PATH)} bytes)")
if missing:
    print(f"⚠️  {len(missing)} class(es) used by the page have no CSS rule: {missing[:20]}")
    raise SystemExit(1)
print("✓ CSS coverage check passed — every class used by the page has a rule in the bundle.")
