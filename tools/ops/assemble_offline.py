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
          The real site: the site's own title, the API on the same origin, the portal address, no script or stylesheet
          from another site, photo text reading (Tesseract) served from assets/vendor/. QA-1 (P-01, S-01): scripts and the six font
          weights are separate files next to index.html (assets/js/*.<hash>.js, assets/fonts/*.<hash>.woff2) so the
          first view needs only the HTML and later visits use the browser cache; the page has no inline script except
          the theme boot, which deploy/Caddyfile allows by its sha256 hash.
          en/index.html is the same page with its English text already in the HTML (english_page.py): its own address for readers without
          JavaScript and for search engines. Addresses of files start with "/", so both pages use the same ones.
"""
import base64
import hashlib
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from english_page import english_page, english_table  # noqa: E402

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

OUT_DIR = os.path.dirname(os.path.abspath(OFFLINE_HTML_PATH))


def emit(rel_dir, name, data: bytes) -> str:
    """Production: write data as OUT_DIR/rel_dir/<name>.<hash><ext> (content-hashed, cacheable for a year)."""
    stem, ext = os.path.splitext(name)
    file_name = f"{stem}.{hashlib.sha256(data).hexdigest()[:10]}{ext}"
    os.makedirs(os.path.join(OUT_DIR, rel_dir), exist_ok=True)
    with open(os.path.join(OUT_DIR, rel_dir, file_name), "wb") as f:
        f.write(data)
    return f"{rel_dir}/{file_name}"


if PRODUCTION:
    import shutil
    for stale in ("assets/js", "assets/fonts", "assets/img", "assets/vendor"):  # earlier builds' files
        shutil.rmtree(os.path.join(OUT_DIR, stale), ignore_errors=True)
    # AI-01: Tesseract (photo text reading) is served from our own site; copied unchanged, the version is in the folder name
    shutil.copytree(os.path.join(ROOT, "assets/vendor"), os.path.join(OUT_DIR, "assets/vendor"))
    # P-01: one woff2 file per weight; the browser downloads only the weights the page shows. 400/700 are preloaded.
    faces, preload = [], []
    for block in re.findall(r"@font-face\{[^}]*\}", fonts_css):
        weight = re.search(r"font-weight:(\d+)", block).group(1)
        b64 = re.search(r"url\(data:font/woff2;base64,([A-Za-z0-9+/=]+)\)", block).group(1)
        url = "/" + emit("assets/fonts", f"vazirmatn-{weight}.woff2", base64.b64decode(b64))
        faces.append(re.sub(r"url\(data:font/woff2;base64,[A-Za-z0-9+/=]+\)", f"url({url})", block))
        if weight in ("400", "700"):
            preload.append(f'<link rel="preload" href="{url}" as="font" type="font/woff2" crossorigin>')
    if len(faces) != 6:
        raise ValueError(f"Expected 6 Vazirmatn faces, found {len(faces)}.")
    offline_font_block = ("<!-- ===== PRODUCTION BUILD: fonts are separate cached files ===== -->\n  "
                          + "\n  ".join(preload) + "\n  <style>\n" + "\n".join(faces) + "\n  </style>\n  ")
else:
    offline_font_block = f"""<!-- ===== OFFLINE PREVIEW BUILD: all CDN assets inlined ===== -->
  <style>
{fonts_css}
  </style>
  """

offline_html = main_html[:s_cdn] + offline_font_block + main_html[e_cdn:]

# Local scripts, in page order. The offline preview inlines them (one file that works from disk); production
# writes each as a content-hashed file next to the page (QA-1: cacheable, and no inline script for the CSP).
LOCAL_JS_MODULES = (
    "assets/js/site/actions.js",
    "assets/js/site/i18n.js",
    "assets/i18n/fa.js",
    "assets/js/site/consent.js",
    "assets/js/ai/provider-response.js",
    "assets/js/site/human-check.js",
    "assets/js/site/app.js",
    "assets/js/site/map.js",
    "assets/js/site/motion.js",
    "assets/js/ai/provider-contract.js",
    "assets/js/ai/mock-provider.js",
)
# Only the tests use these two (tools/test_ai_provider_contract.py, on the source page and the offline file): the real site leaves them out.
TEST_ONLY_JS = ("assets/js/ai/provider-contract.js", "assets/js/ai/mock-provider.js")
# W2 5.7: the English dictionary is not a page script. The offline file inlines it right after fa.js, marked data-i18n-inline
# (the inline path: no request, nothing to validate). Production emits it hashed and the boot script loads it from the
# config block's i18n.en; it is served under /assets/js/, which deploy/Caddyfile already caches as immutable.
EN_DICT_PATH = "assets/i18n/en.js"
with open(os.path.join(ROOT, EN_DICT_PATH), "r", encoding="utf-8") as f:
    en_dict_source = f.read()
if "w2.fixture" in en_dict_source:
    raise ValueError("The test fixture dictionary must never be bundled.")
en_dict_url = "/" + emit("assets/js", "en.js", en_dict_source.encode("utf-8")) if PRODUCTION else None
# Human check: the solver worker is its own hashed file (a Worker needs an address; the offline file has none and solves in the page).
with open(os.path.join(ROOT, "assets/js/site/human-check-worker.js"), "rb") as f:
    worker_source = f.read()
worker_url = "/" + emit("assets/js", "human-check-worker.js", worker_source) if PRODUCTION else None
js_sources = {}
# The built-in guide loads on first use (app.js loadGuide): the offline file inlines it, production names the two hashed files in the config.
LAZY_GUIDE = ("assets/js/ai/guide-knowledge.js", "assets/js/ai/local-guide.js")
guide_urls, guide_inline = [], ""
for relative_path in LAZY_GUIDE:
    with open(os.path.join(ROOT, relative_path), "r", encoding="utf-8") as f:
        js_sources[relative_path] = f.read()
    if PRODUCTION:
        guide_urls.append("/" + emit("assets/js", os.path.basename(relative_path), js_sources[relative_path].encode("utf-8")))
    else:
        guide_inline += f"<script>\n/* Bundled local module: {relative_path} */\n{js_sources[relative_path]}\n</script>\n"
offline_html, n_guide = re.subn(r"<!-- LAZY:guide .*?-->", lambda m: guide_inline, offline_html)
if n_guide != 1:
    raise ValueError("Expected exactly one LAZY:guide marker in the main HTML.")
for relative_path in LOCAL_JS_MODULES:
    source_tag = f'<script src="{relative_path}"></script>'
    if offline_html.count(source_tag) != 1:
        raise ValueError(f"Expected exactly one source tag for {relative_path}.")
    module_path = os.path.join(ROOT, relative_path)
    with open(module_path, "r", encoding="utf-8") as f:
        module_source = f.read()
    js_sources[relative_path] = module_source
    if PRODUCTION and relative_path in TEST_ONLY_JS:
        offline_html = offline_html.replace(source_tag, "", 1)
        continue
    if PRODUCTION:
        url = "/" + emit("assets/js", os.path.basename(relative_path), module_source.encode("utf-8"))
        offline_html = offline_html.replace(source_tag, f'<script src="{url}"></script>', 1)
        continue
    inline_tag = (
        "<script>\n"
        f"/* Bundled local module: {relative_path} */\n"
        f"{module_source}\n"
        "</script>"
    )
    if relative_path == "assets/i18n/fa.js":
        inline_tag += f"\n<script data-i18n-inline>\n/* Bundled local module: {EN_DICT_PATH} */\n{en_dict_source}\n</script>"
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
    page_config = {"apiBase": API_BASE.rstrip("/"), **({"portalBase": PORTAL_BASE.rstrip("/")} if PORTAL_BASE else {}),
                   **({"i18n": {"en": en_dict_url, "page": "/en/"}, "humanCheckWorker": worker_url, "guide": guide_urls} if PRODUCTION else {}),
                   **({"guideQuestions": True} if os.environ.get("POSHTIBAN_GUIDE_QUESTIONS") == "on" else {})}
    # QA-1: data, not a script (the CSP allows no inline script but the theme boot); the theme boot reads it.
    offline_html = offline_html.replace(
        "<head>", '<head>\n<script type="application/json" id="poshtiban-config">'
        + json.dumps(page_config).replace("</", "<\\/") + "</script>", 1)

# retitle for the offline build (regex: the source title may change as positioning evolves)
offline_html, n_titles = re.subn(
    r"<title>.*?</title>",
    "<title>پیش‌نمایش آفلاین | پشتیبان پی‌سی (نسخه تک‌فایلی بدون اینترنت)</title>",
    offline_html, count=1) if not PRODUCTION else (offline_html, 1)
if n_titles != 1:
    raise ValueError("Could not retitle the offline build (no <title> found).")

# QA-3 (G-01): customer privacy notice, terms and cookie policy from policies/*.fa.md into the legal dialog.
import html as html_lib


def render_policy(md: str) -> str:
    """The small Markdown subset the policy texts use: # / ## headings, > note, - lists, **bold**, `code`, paragraphs."""
    def inline(text):
        text = html_lib.escape(text, quote=False)
        text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
        return re.sub(r"`([^`]+)`", r'<code dir="ltr">\1</code>', text)
    out, items, para = [], [], []

    def flush():
        if para:
            out.append("<p>" + inline(" ".join(para)) + "</p>")
            para.clear()
        if items:
            out.append("<ul>" + "".join(f"<li>{inline(i)}</li>" for i in items) + "</ul>")
            items.clear()
    for line in md.splitlines():
        s = line.strip()
        if not s:
            flush()
        elif s.startswith("## "):
            flush(); out.append(f"<h5>{inline(s[3:])}</h5>")
        elif s.startswith("# "):
            flush(); out.append(f"<h4>{inline(s[2:])}</h4>")
        elif s.startswith("> "):
            flush(); out.append(f'<p class="pp-legal-draft">{inline(s[2:])}</p>')
        elif s.startswith("- "):
            if para: flush()
            items.append(s[2:])
        else:
            if items: flush()
            para.append(s)
    flush()
    return "".join(out)


# Each legal text: its file in policies/, its own page in production, its name in the menu, and the day the text last changed.
# Change the day here whenever the text changes.
LEGAL = (("customer-privacy", "privacy.html", "حریم خصوصی", "۴ آذر ۱۴۰۵"),
         ("customer-terms", "terms.html", "شرایط استفاده", "۲۵ آذر ۱۴۰۵"),
         ("cookies", "cookies.html", "کوکی‌ها", "۸ آبان ۱۴۰۵"))
for name, *_ in LEGAL:
    marker = f"<!-- LEGAL:{name} -->"
    if offline_html.count(marker) != 1:
        raise ValueError(f"Expected exactly one {marker} in the main HTML.")
    with open(os.path.join(ROOT, "policies", f"{name}.fa.md"), encoding="utf-8") as f:
        offline_html = offline_html.replace(marker, render_policy(f.read()), 1)

# Phase 3: photos the page names as url(assets/img/<name>.webp) (the «از کجا شروع کنم؟» cards) — inlined in the one-file preview,
# content-hashed files next to the page in production (the CSP allows img-src 'self' data:)
def _page_image(m):
    name = m.group(1)
    with open(os.path.join(ROOT, "assets/img", name), "rb") as f:
        data = f.read()
    return f"url(/{emit('assets/img', name, data)})" if PRODUCTION else "url(data:image/webp;base64," + base64.b64encode(data).decode() + ")"
offline_html = re.sub(r"url\(assets/img/([\w-]+\.webp)\)", _page_image, offline_html)

# QA-1 L-02: home-screen icon — inlined in the one-file preview; production serves it at the root, where iOS also looks
ICON_TAG = '<link rel="apple-touch-icon" href="assets/img/apple-touch-icon.png">'
if offline_html.count(ICON_TAG) != 1:
    raise ValueError("Expected exactly one apple-touch-icon link in the main HTML.")
with open(os.path.join(ROOT, "assets/img/apple-touch-icon.png"), "rb") as f:
    icon_png = f.read()
if PRODUCTION:
    with open(os.path.join(OUT_DIR, "apple-touch-icon.png"), "wb") as f:
        f.write(icon_png)
    offline_html = offline_html.replace(ICON_TAG, '<link rel="apple-touch-icon" href="/apple-touch-icon.png">', 1)
else:
    offline_html = offline_html.replace(
        ICON_TAG, '<link rel="apple-touch-icon" href="data:image/png;base64,' + base64.b64encode(icon_png).decode() + '">', 1)

if PRODUCTION:
    # QA-1 SEO-02 / SEO-03 / L-01: the website lives at the portal's parent domain (deploy/Caddyfile: portal.{SITE_DOMAIN})
    portal_host = re.match(r"https://([^/:]+)", PORTAL_BASE).group(1)
    if not portal_host.startswith("portal."):
        raise ValueError("POSHTIBAN_PORTAL_BASE must be https://portal.<domain> (the website is https://<domain>).")
    SITE_URL = "https://" + portal_host[len("portal."):] + "/"
    with open(os.path.join(ROOT, "assets/img/share.png"), "rb") as f:
        share_url = SITE_URL + emit("assets/img", "share.png", f.read())
    EN_URL = SITE_URL + "en/"
    LANGUAGES = (("fa", SITE_URL), ("en", EN_URL), ("x-default", SITE_URL))
    SHARE_ALT = {"fa": "پشتیبان پی‌سی — پشتیبانی رایانه از راه دور و حضوری", "en": "Poshtiban PC — remote and in-person PC support"}
    seo_tags = (f'  <link rel="canonical" href="{SITE_URL}">\n'
                + "".join(f'  <link rel="alternate" hreflang="{lang}" href="{url}">\n' for lang, url in LANGUAGES) +
                '  <meta property="og:locale:alternate" content="en_US">\n'
                f'  <meta property="og:url" content="{SITE_URL}">\n'
                f'  <meta property="og:image" content="{share_url}">\n'
                '  <meta property="og:image:width" content="1200">\n  <meta property="og:image:height" content="630">\n'
                '  <meta property="og:image:alt" content="' + SHARE_ALT["fa"] + '">\n'
                f'  <meta name="twitter:image" content="{share_url}">\n')
    if offline_html.count('<meta name="twitter:card" content="summary">') != 1:
        raise ValueError("Expected the twitter:card summary tag.")
    offline_html = offline_html.replace('<meta name="twitter:card" content="summary">',
                                        seo_tags + '  <meta name="twitter:card" content="summary_large_image">', 1)
    ld = re.search(r'(<script type="application/ld\+json" id="ldLocalBusiness">)(.*?)(</script>)', offline_html, re.S)
    if not ld:
        raise ValueError("LocalBusiness JSON-LD block not found.")
    business = {**json.loads(ld.group(2)), "url": SITE_URL, "image": share_url}
    offline_html = (offline_html[:ld.start(2)] + "\n  " + json.dumps(business, ensure_ascii=False, indent=2).replace("</", "<\\/")
                    + "\n  " + offline_html[ld.end(2):])
    with open(os.path.join(OUT_DIR, "robots.txt"), "w", encoding="utf-8") as f:
        f.write(f"User-agent: *\nAllow: /\n\nSitemap: {SITE_URL}sitemap.xml\n")
    with open(os.path.join(OUT_DIR, "sitemap.xml"), "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n'
                + "".join(f"  <url><loc>{page}</loc>" + "".join(f'<xhtml:link rel="alternate" hreflang="{lang}" href="{url}"/>' for lang, url in LANGUAGES) + "</url>\n" for page in (SITE_URL, EN_URL)) + "".join(f"  <url><loc>{SITE_URL}{page}</loc></url>\n" for _, page, *_ in LEGAL) + "</urlset>\n")
    with open(os.path.join(ROOT, "assets/pages/legal.html"), encoding="utf-8") as f:
        legal_page = f.read()
    for name, page, title, day in LEGAL:
        with open(os.path.join(ROOT, "policies", f"{name}.fa.md"), encoding="utf-8") as f:
            heading, body = re.fullmatch(r"<h4>(.*?)</h4>(.*)", render_policy(f.read()), re.S).groups()
        nav = "".join(f'<a href="/{p}"{" aria-current=\"page\"" if p == page else ""}>{t}</a>' for _, p, t, _ in LEGAL)
        text = legal_page
        for key, value in (("TITLE", title), ("URL", SITE_URL + page), ("FONTS", "\n".join(faces)), ("NAV", nav), ("HEADING", heading), ("DATE", day),
                           ("BODY", body.replace("<h5>", "<h2>").replace("</h5>", "</h2>"))):
            text = text.replace("{{" + key + "}}", value)
        with open(os.path.join(OUT_DIR, page), "w", encoding="utf-8") as f:
            f.write(text)
    # the sealed map frame of the booking form: its own page, its own script; the main page never loads Neshan's code
    with open(os.path.join(ROOT, "assets/js/map/frame.js"), "rb") as f:
        frame_url = "/" + emit("assets/js", "map-frame.js", f.read())
    with open(os.path.join(ROOT, "assets/pages/map.html"), encoding="utf-8") as src, open(os.path.join(OUT_DIR, "map.html"), "w", encoding="utf-8") as dst:
        dst.write(src.read().replace("{{VENDOR}}", "/assets/vendor/neshan-leaflet-1.0.8").replace("{{FRAME}}", frame_url))
    for page in ("404.html", "50x.html"):
        with open(os.path.join(ROOT, "assets/pages", page), "rb") as src, open(os.path.join(OUT_DIR, page), "wb") as dst:
            dst.write(src.read())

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
if re.search(r'<script[^>]*src=["\']?(https?:)?//', offline_html, re.I):
    raise ValueError("The built page must not load a script from another site.")
if not PRODUCTION and re.search(r'<script[^>]*src=', offline_html, re.I):
    raise ValueError("Offline preview must not include an external script tag; local modules must be bundled inline.")
if PRODUCTION:
    # S-01: the only executable inline script is the theme boot (its hash is in deploy/Caddyfile)
    inline_scripts = [m.group(1) for m in re.finditer(r"<script(?![^>]*\bsrc=)(?![^>]*type=\"application/(?:ld\+)?json\")[^>]*>(.*?)</script>", offline_html, re.S)]
    if len(inline_scripts) != 1:
        raise ValueError(f"Production page must have exactly one inline script (theme boot), found {len(inline_scripts)}.")
    if re.search(r"\son[a-z]+=[\"']", offline_html):
        raise ValueError("Production page must not have inline event handler attributes.")

os.makedirs(os.path.dirname(os.path.abspath(OFFLINE_HTML_PATH)), exist_ok=True)
with open(OFFLINE_HTML_PATH, "w", encoding="utf-8") as f:
    f.write(offline_html)

if PRODUCTION:
    # /en/: the same page in English. en.js comes with it right after fa.js, marked like the offline file's own copy: there is nothing to load or to wait for.
    def swap(text, old, new):
        if text.count(old) != 1:
            raise ValueError(f"English page: expected exactly one {old}")
        return text.replace(old, new, 1)
    fa_tag = re.search(r'<script src="/assets/js/fa\.[0-9a-f]+\.js"></script>', offline_html).group(0)
    en_html = offline_html
    for old, new in ((f'rel="canonical" href="{SITE_URL}"', f'rel="canonical" href="{EN_URL}"'), (f'property="og:url" content="{SITE_URL}"', f'property="og:url" content="{EN_URL}"'),
                     ('property="og:locale:alternate" content="en_US"', 'property="og:locale:alternate" content="fa_IR"'), (SHARE_ALT["fa"], SHARE_ALT["en"]),
                     (fa_tag, fa_tag + f'\n  <script data-i18n-inline src="{en_dict_url}"></script>')):
        en_html = swap(en_html, old, new)
    os.makedirs(os.path.join(OUT_DIR, "en"), exist_ok=True)
    with open(os.path.join(OUT_DIR, "en", "index.html"), "w", encoding="utf-8") as f:
        f.write(english_page(en_html, english_table(en_dict_source)))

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
# the page markup and its scripts (QA-1: the page script lives in assets/js/site/)
page_text = main_html + "".join(js_sources.values())
# 1) every class="…" attribute — includes the ones inside JS template strings
for m in re.finditer(r'class="([^"]*)"', page_text):
    tokens.update(m.group(1).split())
# 2) classList / className assignments
for m in re.finditer(r'classList\.(?:add|remove|toggle|contains)\(\s*[\'"]([^\'"]+)[\'"]', page_text):
    tokens.update(m.group(1).split())
for m in re.finditer(r'\.className\s*=\s*[\'"`]([^\'"`]+)[\'"`]', page_text):
    tokens.update(m.group(1).split())
# 3) two multi-class constants declared as bare strings in JS
for m in re.finditer(r'const\s+\w*[Cc]lass\s*=\s*"([^"]*)"', page_text):
    tokens.update(m.group(1).split())

utility = re.compile(r'^(?:(?:sm|md|lg|xl|2xl|dark|hover|focus|focus-visible|active|disabled|group-hover|print|rtl|ltr):)*'
                     r'[a-z][a-z0-9]*(?:[-\[][a-z0-9\[\]#./%(),_-]*)?$')

missing = sorted(t for t in tokens
                 if t not in own and t not in HOOKS and utility.match(t)
                 and ('.' + t) not in inline_css)

# ---- QA-1: every data-on*="…" handler must be something assets/js/site/actions.js can run (calls with literal args) ----
def split_outside_quotes(src, sep):
    out, cur, q, i = [], "", "", 0
    while i < len(src):
        ch = src[i]
        if q:
            cur += ch
            if ch == "\\":
                i += 1
                cur += src[i] if i < len(src) else ""
            elif ch == q:
                q = ""
        elif ch in "'\"":
            q, cur = ch, cur + ch
        elif ch == sep:
            out, cur = out + [cur], ""
        else:
            cur += ch
        i += 1
    return [x.strip() for x in out + [cur] if x.strip()]


HANDLER_CALL = re.compile(r"^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\((.*)\)$", re.S)
HANDLER_ARG = re.compile(r"""^(this|event|true|false|null|-?\d+(\.\d+)?|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|\$\{\w+(\.\w+)*\}|'\$\{\w+(\.\w+)*\}')$""")
bad_handlers = []
for m in re.finditer(r'data-on(?:click|change|submit|keydown|input)="([^"]*)"', page_text):
    for stmt in split_outside_quotes(m.group(1), ";"):
        call = HANDLER_CALL.match(stmt)
        if not call or (call.group(1) not in ("event.preventDefault", "event.stopPropagation") and "." in call.group(1)) or not all(
                HANDLER_ARG.match(a) for a in split_outside_quotes(call.group(2), ",")):
            bad_handlers.append(stmt)
if bad_handlers:
    print(f"⚠️  data-on* handlers that actions.js cannot run: {bad_handlers[:10]}")
    raise SystemExit(1)

print(f"Packaged {os.path.relpath(OFFLINE_HTML_PATH, ROOT)} successfully! ({len(offline_html)} chars, {os.path.getsize(OFFLINE_HTML_PATH)} bytes)")
if missing:
    print(f"⚠️  {len(missing)} class(es) used by the page have no CSS rule: {missing[:20]}")
    raise SystemExit(1)
print("✓ CSS coverage check passed — every class used by the page has a rule in the bundle.")
