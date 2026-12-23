#!/usr/bin/env python3
"""Build the Glisse website (site/). Same settings as tools/ops/assemble_offline.py, which stays the builder of today's page.

Real site:   POSHTIBAN_BUILD_MODE=production POSHTIBAN_PORTAL_BASE=https://portal.<domain> [POSHTIBAN_OUT=dist/glisse-site/index.html]
One file:    [POSHTIBAN_OUT=dist/glisse-offline.html]   opens from disk, with no server: forms say so, photo reading is off
Needs `npm ci` in site/ once. The real site fits deploy/Caddyfile unchanged: files with a content hash under assets/{js,fonts,img,vendor},
no inline script, 404.html and 50x.html. Search and sharing details are read from today's page, so they are kept in one place.
Check: python3 tools/test_glisse_site_build.py"""
import hashlib, json, os, re, shutil, subprocess, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SITE = ROOT / "site"
PRODUCTION = os.environ.get("POSHTIBAN_BUILD_MODE") == "production"
OUT = Path(os.environ.get("POSHTIBAN_OUT") or ROOT / ("dist/glisse-site/index.html" if PRODUCTION else "dist/glisse-offline.html")).resolve()
LIVE = (ROOT / "پشتیبان_رایانه.html").read_text(encoding="utf-8")
OFFLINE_TITLE = "پیش‌نمایش آفلاین | پشتیبان پی‌سی (نسخه تک‌فایلی بدون اینترنت)"   # today's one-file page has the same


def once(pattern, text, what):
    found = re.findall(pattern, text, re.S)
    if len(found) != 1:
        raise SystemExit(f"FAIL: expected exactly one {what}, found {len(found)}")
    return found[0]


def swap(text, old, new, what):
    if text.count(old) != 1:
        raise SystemExit(f"FAIL: expected exactly one {what}, found {text.count(old)}")
    return text.replace(old, new, 1)


def site_url():
    portal = os.environ.get("POSHTIBAN_PORTAL_BASE", "")
    m = re.fullmatch(r"https://portal\.([A-Za-z0-9.\-]+)(:\d+)?/?", portal)
    if not m:
        raise SystemExit("FAIL: production needs POSHTIBAN_PORTAL_BASE, https://portal.<domain> (the website is https://<domain>).")
    return portal.rstrip("/"), f"https://{m[1]}/"


def vite(folder, **env):
    if not (SITE / "node_modules").is_dir():
        raise SystemExit("FAIL: run `npm ci` in site/ first.")
    clean = {k: v for k, v in os.environ.items() if k != "NODE_ENV" and not k.startswith(("VITE_", "SITE_"))}   # nothing from the shell may slip into a build
    r = subprocess.run(["npm", "run", "build"], cwd=SITE, env={**clean, "SITE_OUT": str(folder), **env}, capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(f"FAIL: site build:\n{r.stdout[-1500:]}\n{r.stderr[-1500:]}")


def head(url, share):
    """Today's description, sharing tags, icon and business data, with the real address."""
    meta = "\n    ".join(re.findall(r'<meta (?:name="(?:description|twitter:[a-z]+)"|property="og:[a-z_]+") content="[^"]*">', LIVE))
    meta = swap(meta, '<meta name="twitter:card" content="summary">', '<meta name="twitter:card" content="summary_large_image">', "twitter:card")
    icon = once(r'(<link rel="icon"[^>]*>)', LIVE, "icon")
    website = json.loads(once(r'<script type="application/ld\+json">(.*?)</script>', LIVE, "WebSite data"))
    office = json.loads(once(r'<script type="application/ld\+json" id="ldLocalBusiness">(.*?)</script>', LIVE, "LocalBusiness data"))
    data = lambda d, a="": f'<script type="application/ld+json"{a}>{json.dumps(d, ensure_ascii=False)}</script>'.replace("</", "<\\/").replace("<\\/script>", "</script>")
    return f"""{meta}
    <link rel="canonical" href="{url}">
    <meta property="og:url" content="{url}">
    <meta property="og:image" content="{share}">
    <meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
    <meta property="og:image:alt" content="پشتیبان پی‌سی — پشتیبانی رایانه از راه دور و حضوری">
    <meta name="twitter:image" content="{share}">
    {icon}
    <link rel="apple-touch-icon" href="/apple-touch-icon.png">
    <meta name="poshtiban-build-mode" content="production">
    {data({**website, "url": url})}
    {data({**office, "url": url, "image": share}, ' id="ldLocalBusiness"')}"""


def production():
    portal, url = site_url()
    if OUT.name != "index.html":
        raise SystemExit("FAIL: POSHTIBAN_OUT must end in index.html for production.")
    with tempfile.TemporaryDirectory() as d:
        new = Path(d) / "site"
        vite(new, SITE_BASE="/", VITE_PORTAL_URL=portal)
        png = (ROOT / "assets/img/share.png").read_bytes()
        share = f"assets/img/share.{hashlib.sha256(png).hexdigest()[:10]}.png"
        (new / share).write_bytes(png)
        shutil.copy(ROOT / "assets/img/apple-touch-icon.png", new)
        page = (new / "index.html").read_text(encoding="utf-8")
        page = swap(page, '<meta name="robots" content="noindex">', head(url, url + share), "noindex line")
        page = swap(page, "<body>", "<body>\n    " + once(r"(<noscript>.*?</noscript>)", LIVE, "noscript notice"), "body")
        (new / "index.html").write_text(page, encoding="utf-8")
        (new / "robots.txt").write_text(f"User-agent: *\nAllow: /\n\nSitemap: {url}sitemap.xml\n", encoding="utf-8")
        (new / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
                                         f"  <url><loc>{url}</loc></url>\n</urlset>\n", encoding="utf-8")
        with (new / "licenses.md").open("a", encoding="utf-8") as f:   # what Vite does not know: the font and the photo reader
            for name in sorted(p.name for p in (ROOT / "third_party_licenses").glob("*.txt") if not p.name.startswith("Tailwind")):
                f.write(f"\n## {name[:-4]}\n\n{(ROOT / 'third_party_licenses' / name).read_text(encoding='utf-8')}\n")
        # S-01: the web server's policy allows scripts only as files
        for p in new.glob("*.html"):
            text = p.read_text(encoding="utf-8")
            if re.search(r'<script(?![^>]*\bsrc=)(?![^>]*type="application/ld\+json")', text) or re.search(r'<[a-z][^>]*\son[a-z]+=["\']', text):
                raise SystemExit(f"FAIL: {p.name} has an inline script or handler.")
        # earlier builds' files; nothing else in the folder is touched
        for stale in ("js", "fonts", "img", "vendor"):
            shutil.rmtree(OUT.parent / "assets" / stale, ignore_errors=True)
        shutil.copytree(new, OUT.parent, dirs_exist_ok=True)
    print(f"Glisse website for {url} in {OUT.parent}")


def offline():
    with tempfile.TemporaryDirectory() as d:
        new = Path(d) / "site"
        vite(new, VITE_OFFLINE="1")
        page = (new / "index.html").read_text(encoding="utf-8")
        read = lambda ref: (new / ref).read_text(encoding="utf-8")
        css = once(r'(<link rel="stylesheet"[^>]*>)', page, "stylesheet")
        page = swap(page, css, "<style>" + read(once(r'href="\./([^"]+)"', css, "stylesheet address")).replace("</style", "<\\/style") + "</style>", "stylesheet")
        for tag in re.findall(r'<script[^>]*\bsrc="\./[^"]+"[^>]*></script>', page):
            body = read(once(r'src="\./([^"]+)"', tag, "script address")).replace("</script", "<\\/script").replace("<!--", "<\\!--")
            page = swap(page, tag, ('<script type="module">' if 'type="module"' in tag else "<script>") + body + "</script>", "script")
        page = swap(page, once(r"(<title>.*?</title>)", page, "title"), f"<title>{OFFLINE_TITLE}</title>\n    <meta name=\"poshtiban-build-mode\" content=\"offline-preview\">", "title")
        if re.search(r'<(?:script|link|img)[^>]*\b(?:src|href)="(?!data:|#|https?:|tel:)', page):
            raise SystemExit("FAIL: the one-file page names a file beside it.")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(page, encoding="utf-8")
    print(f"One-file page: {OUT} ({len(page) // 1024} KB)")


if __name__ == "__main__":
    production() if PRODUCTION else offline()
