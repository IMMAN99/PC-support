"""Login patch (approved 2026-10-24): «ورود» menu in the header (customer / technician / «همکاری با ما»),
three rows in the phone menu, «پنل من» for a signed-in customer, «همکاری با ما» in the footer.
Every item is a real <a href> set from JS against PORTAL_BASE (window.POSHTIBAN_CONFIG.portalBase, else the local
portal on 127.0.0.1/localhost, else null = all items stay hidden). CSS: LOGIN block at the end of assets/site.css.
Applies to the current dev source (after commit 15c1742); it is not idempotent.
Usage (repo root): python3 tools/patches/patch_login.py پشتیبان_رایانه.html
Every replacement asserts its exact match count; nothing is written if any check fails."""
import sys
from pathlib import Path

SRC = Path(sys.argv[1])
CSS = SRC.parent / "assets" / "site.css"
s = SRC.read_text(encoding="utf-8")
css = CSS.read_text(encoding="utf-8")


def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n:
        raise SystemExit(f"expected {n} match(es), found {c}: {old[:90]!r}")
    s = s.replace(old, new)


USER_ICON = ('<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" '
             'stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="12" cy="8" r="3.6"></circle>'
             '<path d="M4.8 20c.6-3.8 3.6-6 7.2-6s6.6 2.2 7.2 6"></path></svg>')

# ---------------- header: «ورود» disclosure button + menu, «پنل من» link (next to «پیگیری») ----------------
rep('''<span class="pp-hdr-label">پیگیری</span>
      </button>
''', '''<span class="pp-hdr-label">پیگیری</span>
      </button>
      <div id="loginWrap" class="pp-login pp-desk" data-portal hidden>
        <button type="button" id="loginBtn" class="pp-hdr-link" aria-expanded="false" aria-controls="loginMenu" aria-label="ورود" data-portal onclick="toggleLoginMenu()">
          ''' + USER_ICON + '''<span class="pp-hdr-label">ورود</span>
        </button>
        <a id="panelLink" class="pp-hdr-link" aria-label="پنل من" data-portal hidden>
          ''' + USER_ICON + '''<span class="pp-hdr-label">پنل من</span>
        </a>
        <div id="loginMenu" class="pp-login-menu" role="group" aria-label="ورود" data-portal hidden>
          <a id="loginCustomer">ورود مشتری</a>
          <a id="loginTech">ورود کارشناس</a>
          <a id="loginJoin" class="pp-login-sub">همکاری با ما</a>
        </div>
      </div>
''')

# ---------------- phone menu rows ----------------
rep('''onclick="closeMobileMenu(); openWalletModal();">اعتبار و کیف پول<span aria-hidden="true">←</span></button>
''', '''onclick="closeMobileMenu(); openWalletModal();">اعتبار و کیف پول<span aria-hidden="true">←</span></button>
      <a id="drawerLoginCustomer" class="pp-menu-link" data-portal hidden onclick="closeMobileMenu()">ورود مشتری<span aria-hidden="true">←</span></a>
      <a id="drawerLoginTech" class="pp-menu-link" data-portal hidden onclick="closeMobileMenu()">ورود کارشناس<span aria-hidden="true">←</span></a>
      <a id="drawerPanel" class="pp-menu-link" data-portal hidden onclick="closeMobileMenu()">پنل من<span aria-hidden="true">←</span></a>
      <a id="drawerJoin" class="pp-menu-link" data-portal hidden onclick="closeMobileMenu()">همکاری با ما<span aria-hidden="true">←</span></a>
''')

# ---------------- footer link ----------------
rep('''        <a href="#plans" data-feature="plans">طرح‌های پشتیبانی</a>
      </nav>''', '''        <a href="#plans" data-feature="plans">طرح‌های پشتیبانی</a>
        <a id="footJoin" data-portal hidden>همکاری با ما</a>
      </nav>''')

# ---------------- script: PORTAL_BASE, links, menu ----------------
rep('''    async function apiCall(path, body) {
      if (API_BASE === null)''', '''    /* L: the portal's address, computed like API_BASE. portalBase from window.POSHTIBAN_CONFIG (set at build time), else
       the local portal when this page runs from 127.0.0.1 / localhost, else null: then no login item is shown at all
       (no dead links). */
    const PORTAL_BASE = (function () {
      const c = window.POSHTIBAN_CONFIG;
      if (c && typeof c.portalBase === 'string') {
        const v = c.portalBase.replace(/\\/$/, '');   // only http(s) addresses; '' = same site, meaningless on file://
        return /^https?:\\/\\//.test(v) || (v === '' && /^https?:$/.test(location.protocol)) ? v : null;
      }
      return /^https?:$/.test(location.protocol) && /^(127\\.0\\.0\\.1|localhost)$/.test(location.hostname) ? 'http://127.0.0.1:5173' : null;
    })();
    async function apiCall(path, body) {
      if (API_BASE === null)''')

rep('''    function renderCustomerSession() {
      CUSTOMER_FIELDS.forEach''', '''    function renderCustomerSession() {
      renderPortalLinks();
      CUSTOMER_FIELDS.forEach''')

rep('''    async function loadCustomerSession() {''', '''    /* L: login items. A signed-in customer sees «پنل من» instead of the two login entries; «همکاری با ما» stays.
       The menu is a light disclosure (not a dialog): Esc, an outside click or choosing an item closes it. */
    const PORTAL_LINKS = { loginCustomer: '/customer/signin', drawerLoginCustomer: '/customer/signin', loginTech: '/signin',
      drawerLoginTech: '/signin', loginJoin: '/signup', drawerJoin: '/signup', footJoin: '/signup', panelLink: '/customer', drawerPanel: '/customer' };
    function renderPortalLinks() {
      const on = PORTAL_BASE !== null, user = on && !!customerSession;
      const show = { loginWrap: on, loginBtn: !user, panelLink: user, drawerLoginCustomer: !user, drawerLoginTech: !user,
        drawerPanel: user, drawerJoin: on, footJoin: on };
      for (const id in show) { const el = document.getElementById(id); if (el) el.hidden = !(on && show[id]); }
      if (on) for (const id in PORTAL_LINKS) { const a = document.getElementById(id); if (a) a.href = PORTAL_BASE + PORTAL_LINKS[id]; }
      closeLoginMenu();
    }
    function closeLoginMenu(focusBack) {
      const btn = document.getElementById('loginBtn'), menu = document.getElementById('loginMenu');
      if (!btn || !menu || menu.hidden) return;
      menu.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      if (focusBack === true) btn.focus();
    }
    function toggleLoginMenu() {
      const menu = document.getElementById('loginMenu');
      if (!menu.hidden) return closeLoginMenu();
      menu.hidden = false;
      document.getElementById('loginBtn').setAttribute('aria-expanded', 'true');
    }
    function initLoginMenu() {
      renderPortalLinks();
      const wrap = document.getElementById('loginWrap');
      if (!wrap) return;
      document.addEventListener('click', e => { if (!wrap.contains(e.target)) closeLoginMenu(); });
      wrap.addEventListener('click', e => { if (e.target.closest('#loginMenu a')) closeLoginMenu(); });
      wrap.addEventListener('focusout', e => { if (e.relatedTarget && !wrap.contains(e.relatedTarget)) closeLoginMenu(); });
      document.addEventListener('keydown', e => { if (e.key === 'Escape') closeLoginMenu(true); });
    }
    async function loadCustomerSession() {''')

rep("      loadCustomerSession();   // B\n", "      loadCustomerSession();   // B\n      initLoginMenu();         // L\n")
rep("wide.addEventListener('change', e => { if (e.matches) closeMobileMenu(); });",
    "wide.addEventListener('change', e => { if (e.matches) closeMobileMenu(); else closeLoginMenu(); });")

# ---------------- CSS ----------------
if "/* ---------- LOGIN" in css:
    raise SystemExit("LOGIN block already in assets/site.css")
css = css.rstrip("\n") + '''

/* ---------- LOGIN: «ورود» menu in the header, phone-menu rows, footer link (approved 2026-10-24) ----------
   The header and menu sit on the navy frame in both themes, so the frame tokens carry the contrast. */
[data-portal][hidden] { display: none !important; }
a.pp-hdr-link { text-decoration: none; }
.pp-login { position: relative; display: inline-flex; align-items: center; flex: none; }
.pp-login-menu { position: absolute; top: calc(100% + 6px); inset-inline-start: 0; z-index: 45; min-width: 200px; display: flex; flex-direction: column; padding: 6px; border-radius: 14px; background: var(--frame2); border: 1px solid var(--frame-line); box-shadow: 0 18px 40px -16px rgba(0,0,0,.6); }
.pp-login-menu a { display: flex; align-items: center; min-height: 44px; padding: 0 12px; border-radius: 10px; color: #FFFFFF; text-decoration: none; font-size: 14px; font-weight: 700; white-space: nowrap; }
.pp-login-menu a:hover { background: var(--frame); color: #FFB38A; }
.pp-login-menu a.pp-login-sub { margin-top: 4px; border-top: 1px solid var(--frame-line); border-radius: 0 0 10px 10px; font-size: 13px; font-weight: 600; color: var(--frame-ink); }
.pp-login-menu a.pp-login-sub:hover { color: #FFFFFF; }
/* the extra header button needs a little room: tighter link gaps at 1181–1260 px, tighter bar gaps at 901–1000 px keep the bar inside the screen */
@media (min-width: 1181px) and (max-width: 1260px) { .pp-nav { gap: 14px; } }
@media (min-width: 901px) and (max-width: 1000px) { .pp-hdr-bar { gap: 8px; } .pp-nav { gap: 10px; } }
'''

SRC.write_text(s, encoding="utf-8")
CSS.write_text(css, encoding="utf-8")
print("ok")
