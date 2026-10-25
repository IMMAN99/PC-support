"""DL (approved 2026-10-25): official download links for the remote apps, so customers know where to get them.
- «AnyDesk یا درسان‌دسک» card in «پشتیبانی ریموت در سه قدم» and FAQ answer 6: «دانلود AnyDesk» and «دانلود درسان‌دسک».
- Remote request success screen: one line for the app the customer chose and its download link (both for «نمی‌دانم»).
Addresses: AnyDesk's all-platforms page (anydesk.com, checked 2026-10-25) and https://dorsandesk.ir/ (given by the owner;
DorsanDesk also has a web version). Links open in a new tab with rel="noopener noreferrer".
Applies to the source at b9c0e92; not idempotent.
Usage (repo root): python3 tools/patches/patch_dl.py پشتیبان_رایانه.html assets/site.css"""
import sys
from pathlib import Path

SRC, CSS = Path(sys.argv[1]), Path(sys.argv[2])
s = SRC.read_text(encoding="utf-8")
css = CSS.read_text(encoding="utf-8")

ANYDESK, DORSAN = "https://anydesk.com/en/all-platforms", "https://dorsandesk.ir/"
NEW_TAB = '<span class="sr-only"> (در صفحهٔ تازه باز می‌شود)</span>'


def link(url, name):
    return f'<a class="pp-dl" href="{url}" target="_blank" rel="noopener noreferrer">دانلود {name}{NEW_TAB}</a>'


LINKS = f'<div class="pp-dl-row">{link(ANYDESK, "AnyDesk")}{link(DORSAN, "درسان‌دسک")}</div>'


def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n:
        raise SystemExit(f"expected {n} match(es), found {c}: {old[:90]!r}")
    s = s.replace(old, new)


# the card in «پشتیبانی ریموت در سه قدم»
rep("""<b>AnyDesk یا درسان‌دسک</b><span>برنامه را فقط از سایت رسمی‌اش دانلود کن؛ اگر لازم باشد، کارشناس قدم‌به‌قدم راهنمایی‌ات می‌کند.</span></div></div>""",
    f"""<b>AnyDesk یا درسان‌دسک</b><span>برنامه را فقط از سایت رسمی‌اش دانلود کن؛ اگر لازم باشد، کارشناس قدم‌به‌قدم راهنمایی‌ات می‌کند.</span>{LINKS}</div></div>""")

# FAQ 6 (safety while connected)
rep("""کارشناس ما هیچ‌وقت رمز ویندوز یا رمز بانکی‌ات را نمی‌خواهد.</div>""",
    f"""کارشناس ما هیچ‌وقت رمز ویندوز یا رمز بانکی‌ات را نمی‌خواهد.{LINKS}</div>""")

# success screen of the remote form
rep("""        <p id="remoteSuccessNext" class="text-[11px] text-brand-gray mt-4 leading-relaxed"></p>""",
    """        <p id="remoteSuccessNext" class="text-[11px] text-brand-gray mt-4 leading-relaxed"></p>
        <p id="remoteSuccessTool" class="text-[11px] text-brand-gray mt-3 leading-relaxed"></p>
        <div id="remoteSuccessDownloads" class="pp-dl-row justify-center"></div>""")

rep("""      if (nextEl) {
        nextEl.textContent = 'هر وقت کارشناسی آنلاین باشد، از راهی که انتخاب کردی با تو در ارتباط می‌شود. این کد را نگه دار.';
      }
""", f"""      if (nextEl) {{
        nextEl.textContent = 'هر وقت کارشناسی آنلاین باشد، از راهی که انتخاب کردی با تو در ارتباط می‌شود. این کد را نگه دار.';
      }}

      // DL: where to get the remote app the customer chose (both apps when they chose «نمی‌دانم»)
      const REMOTE_APPS = {{
        'AnyDesk': {{ name: 'AnyDesk', url: '{ANYDESK}', line: 'وقتی کارشناس تماس گرفت، AnyDesk را از سایت رسمی‌اش نصب کن.' }},
        'درسان‌دسک (DorsanDesk)': {{ name: 'درسان‌دسک', url: '{DORSAN}', line: 'وقتی کارشناس تماس گرفت، درسان‌دسک را از سایت رسمی‌اش نصب کن یا نسخهٔ وب آن را باز کن.' }}
      }};
      const toolLine = document.getElementById("remoteSuccessTool");
      const downloads = document.getElementById("remoteSuccessDownloads");
      if (toolLine && downloads) {{
        const chosen = REMOTE_APPS[tool];
        toolLine.textContent = chosen ? chosen.line : 'وقتی کارشناس تماس گرفت، برنامه‌ای را که می‌گوید از سایت رسمی‌اش نصب کن.';
        downloads.innerHTML = (chosen ? [chosen] : Object.values(REMOTE_APPS))
          .map(a => `<a class="pp-dl" href="${{a.url}}" target="_blank" rel="noopener noreferrer">دانلود ${{a.name}}{NEW_TAB}</a>`).join('');
      }}
""")

CSS_ADD = """
/* ---------- DL: official download links for the remote apps (44 px, open in a new tab) ---------- */
.pp-dl-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.pp-dl {
  display: inline-flex; align-items: center; min-height: 44px; padding: 10px 16px; border-radius: 14px;
  background: var(--surface); color: var(--ink); box-shadow: inset 0 0 0 1.5px var(--line);
  font: inherit; font-weight: 700; font-size: 14px; text-decoration: none;
}
.pp-dl:hover { background: var(--blue2); }
.pp-dl:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
"""
if ".pp-dl-row" in css:
    raise SystemExit("CSS already applied")

SRC.write_text(s, encoding="utf-8")
CSS.write_text(css.rstrip("\n") + "\n" + CSS_ADD, encoding="utf-8")
print("patched", SRC, CSS)
