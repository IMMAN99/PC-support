"""The built site's second page, /en/: the finished Persian page with the English text of assets/i18n/en.js written into its HTML.

What becomes English: every data-i18n / data-i18n-attr key; data-en / data-en-attr (the start text of elements that scripts fill later: an en.js
key, `key name=key` to fill one {name}, or empty for none); title, description and sharing tags; the JSON-LD; numbers standing alone.
Persian text that is left outside lang="fa" parts stops the build. Used by assemble_offline.py and preview_server.py.
"""
import html as html_lib
import json
import re
from html.parser import HTMLParser

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
LETTER = re.compile("[\u0621-\u065f\u066e-\u06ef\u06fa-\u06ff]")
DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٫٬٪،", "0123456789.,%,")
META = {"description": "meta.description", "og:title": "meta.title", "og:description": "meta.description", "og:site_name": "header.logo",
        "twitter:title": "meta.title", "twitter:description": "meta.description"}
SHOWN_ATTRS = ("title", "alt", "placeholder", "aria-label", "content")
LD_DESCRIPTION = "Remote and in-person PC support in Tehran: troubleshooting, software and driver installation, virus removal, repairs and upgrades."


def english_table(source):
    """The entries of en.js: one `"key": "text"` a line, both plain JSON strings."""
    return {json.loads(k): json.loads(v) for k, v in re.findall(r'^\s*("[^"]+"): ("(?:\\.|[^"\\])*"),?\s*$', source, re.M)}


class _Page(HTMLParser):
    def __init__(self, page, en):
        super().__init__(convert_charrefs=False)
        self.page, self.en, self.edits, self.left = page, en, [], []
        self.stack = []   # [tag, where its content starts, its English text or None, no walk-in: Persian on purpose or replaced, raw kind]
        self.lines = [0]
        for line in page.split("\n"):
            self.lines.append(self.lines[-1] + len(line) + 1)
        self.feed(page)
        self.close()

    def at(self):
        line, col = self.getpos()
        return self.lines[line - 1] + col

    def say(self, ref):
        key, *fills = ref.split()
        text = self.en[key]
        for name, other in (f.split("=") for f in fills):
            text = text.replace("{" + name + "}", self.en[other])
        return text

    def handle_starttag(self, tag, attrs, closed=False):
        a, raw, at = dict(attrs), self.get_starttag_text(), self.at()
        quiet = bool(self.stack and self.stack[-1][3])
        text, new = None, {}
        if tag == "html":
            new = {"lang": "en", "dir": "ltr"}
        elif a.get("id") in ("langToggleBtn", "mobileLangBtn"):
            new, text = {"lang": "fa", "aria-label": "فارسی"}, "FA"
        elif tag == "title":
            text = self.en["meta.title"]
        elif tag == "meta":
            name = a.get("property") or a.get("name")
            if name in META:
                new = {"content": self.en[META[name]]}
            elif name == "og:locale":
                new = {"content": "en_US"}
        if not quiet:
            for pair in re.split("[;,]", f"{a.get('data-i18n-attr') or ''};{a.get('data-en-attr') or ''}"):
                if ":" in pair:
                    attr, ref = pair.split(":", 1)
                    new[attr.strip()] = self.say(ref.strip())
            if a.get("data-i18n"):
                text = self.say(a["data-i18n"])
            elif "data-en" in a:
                text = self.say(a["data-en"]) if a["data-en"] else ""
            if tag == "input" and a.get("type") not in ("hidden", "radio", "checkbox") and a.get("value") and not LETTER.search(a["value"]):
                new["value"] = a["value"].translate(DIGITS)
            persian = (new.get("lang") or a.get("lang")) == "fa"
            if not persian:
                self.left += [f"line {self.getpos()[0]}: {tag} {k}={v[:50]!r}" for k, v in {**a, **new}.items() if k in SHOWN_ATTRS and v and LETTER.search(v)]
            quiet = persian or text is not None
        start = raw
        for attr, value in new.items():
            start, n = re.subn(rf'(\s{re.escape(attr)}=")[^"]*(")', lambda m: m[1] + html_lib.escape(value) + m[2], start, count=1)
            if n != 1:
                raise ValueError(f"English page: {attr} is missing in {raw[:120]}")
        if start != raw:
            self.edits.append((at, at + len(raw), start))
        if not closed and tag not in VOID:
            kind = "ld" if a.get("type") == "application/ld+json" else "raw" if tag in ("script", "style") else None
            self.stack.append([tag, at + len(raw), text, quiet, kind])

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs, closed=True)

    def handle_endtag(self, tag):
        if not any(entry[0] == tag for entry in self.stack):
            return   # a stray end tag: the browser ignores it too
        while True:
            opened, start, text, _quiet, _kind = self.stack.pop()
            if text is not None:
                self.edits.append((start, self.at(), html_lib.escape(text, quote=False)))
            if opened == tag:
                return

    def handle_data(self, data):
        if not self.stack or self.stack[-1][3]:
            return
        at, kind = self.at(), self.stack[-1][4]
        if kind == "ld":
            self.edits.append((at, at + len(data), "\n  " + json.dumps(self.ld(json.loads(data)), ensure_ascii=False, indent=2).replace("</", "<\\/") + "\n  "))
        elif kind is None and LETTER.search(data):
            self.left.append(f"line {self.getpos()[0]}: {data.strip()[:60]!r}")
        elif kind is None and data.translate(DIGITS) != data:
            self.edits.append((at, at + len(data), data.translate(DIGITS)))

    def ld(self, data):
        en = self.en
        street, city = en["footer.address"].rsplit(", ", 1)
        data.update({"name": en["header.logo"], "inLanguage": "en"} if data["@type"] == "WebSite" else
                    {"name": en["header.logo"], "description": LD_DESCRIPTION, "legalName": en["footer.operator.name"],
                     "address": {**data["address"], "streetAddress": street, "addressLocality": city, "addressRegion": city}, "areaServed": {**data["areaServed"], "name": city}})
        if LETTER.search(json.dumps(data, ensure_ascii=False)):
            self.left.append(f"JSON-LD {data['@type']}")
        return data


def english_page(page, en):
    p = _Page(page, en)
    if p.left:
        raise ValueError("English page: Persian text without an English one (add a data-i18n key, or data-en for text that scripts fill):\n  " + "\n  ".join(p.left[:20]))
    out, at = [], 0
    for start, end, text in sorted(p.edits):
        if start < at:
            raise ValueError(f"English page: overlapping changes near {page[start:start + 80]!r}")
        out += [page[at:start], text]
        at = end
    return "".join(out) + page[at:]
