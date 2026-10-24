"""Header login entry (approved by the owner 2026-10-24): a signed-in customer's header button shows their name
(«پنل من» when the name is empty or is the number, the server's temporary name) and opens a menu with «پنل من» and «خروج»;
the «ورود» menu and this one also open on mouse hover (fine pointers only, closes ~250 ms after the pointer leaves).
The phone menu shows the name as plain text, then «پنل من», «خروج», «همکاری با ما». No new copy; the name goes in with
textContent only. The old plain #panelLink is gone (the one header button serves both states).
Applies to the current dev source (after commit 701aa66); it is not idempotent.
Usage (repo root): python3 tools/patches/patch_namemenu.py پشتیبان_رایانه.html assets/site.css
Every replacement asserts its exact match count; nothing is written if any check fails."""
import sys
from pathlib import Path

SRC, CSS = Path(sys.argv[1]), Path(sys.argv[2])
s = SRC.read_text(encoding="utf-8")
css = CSS.read_text(encoding="utf-8")


def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n:
        raise SystemExit(f"expected {n} match(es), found {c}: {old[:90]!r}")
    s = s.replace(old, new)


def rep_css(old, new, n=1):
    global css
    c = css.count(old)
    if c != n:
        raise SystemExit(f"expected {n} css match(es), found {c}: {old[:90]!r}")
    css = css.replace(old, new)


# ---------------- header: one button for both states; the menu holds both item sets ----------------
ICON = ('<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" '
        'stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="12" cy="8" r="3.6"></circle>'
        '<path d="M4.8 20c.6-3.8 3.6-6 7.2-6s6.6 2.2 7.2 6"></path></svg>')
rep('''        <a id="panelLink" class="pp-hdr-link" aria-label="پنل من" data-portal hidden>
          ''' + ICON + '''<span class="pp-hdr-label">پنل من</span>
        </a>
''', '')
rep('''          <a id="loginCustomer">ورود مشتری</a>
          <a id="loginTech">ورود کارشناس</a>
          <a id="loginJoin" class="pp-login-sub">همکاری با ما</a>
''', '''          <a id="loginCustomer" data-portal>ورود مشتری</a>
          <a id="loginTech" data-portal>ورود کارشناس</a>
          <a id="loginJoin" class="pp-login-sub" data-portal>همکاری با ما</a>
          <a id="menuPanel" data-portal hidden>پنل من</a>
          <button type="button" id="menuSignOut" data-portal hidden onclick="signOutCustomer()">خروج</button>
''')

# ---------------- phone menu: name line, then «پنل من», «خروج», «همکاری با ما» ----------------
rep('''      <a id="drawerLoginCustomer" class="pp-menu-link" data-portal hidden''',
    '''      <div id="drawerName" class="pp-menu-name" data-portal hidden></div>
      <a id="drawerLoginCustomer" class="pp-menu-link" data-portal hidden''')
rep('''      <a id="drawerPanel" class="pp-menu-link" data-portal hidden onclick="closeMobileMenu()">پنل من<span aria-hidden="true">←</span></a>
''', '''      <a id="drawerPanel" class="pp-menu-link" data-portal hidden onclick="closeMobileMenu()">پنل من<span aria-hidden="true">←</span></a>
      <button type="button" id="drawerSignOut" class="pp-menu-link" data-portal hidden onclick="closeMobileMenu(); signOutCustomer()">خروج<span aria-hidden="true">←</span></button>
''')

# ---------------- script ----------------
rep('''    /* L: login items. A signed-in customer sees «پنل من» instead of the two login entries; «همکاری با ما» stays.
       The menu is a light disclosure (not a dialog): Esc, an outside click or choosing an item closes it. */''',
    '''    /* L: login items. A signed-in customer's header button shows their name (or «پنل من») and its menu holds «پنل من» and «خروج»
       instead of the login entries; in the phone menu «همکاری با ما» stays. The menu is a light disclosure (not a dialog):
       Esc, an outside click or choosing an item closes it; with a mouse it also opens on hover and closes shortly after the pointer leaves. */''')
rep("loginJoin: '/signup', drawerJoin: '/signup', footJoin: '/signup', panelLink: '/customer', drawerPanel: '/customer' };",
    "loginJoin: '/signup', drawerJoin: '/signup', footJoin: '/signup', menuPanel: '/customer', drawerPanel: '/customer' };\n"
    "    let loginHoverOpen = false, loginHoverTimer = 0;   // opened by hover (so a click keeps it open) / pending hover close")
rep('''      const on = PORTAL_BASE !== null, user = on && !!customerSession;
      const show = { loginWrap: on, loginBtn: !user, panelLink: user, drawerLoginCustomer: !user, drawerLoginTech: !user,
        drawerPanel: user, drawerJoin: on, footJoin: on };
      for (const id in show) { const el = document.getElementById(id); if (el) el.hidden = !(on && show[id]); }
''', '''      const on = PORTAL_BASE !== null, user = on && !!customerSession;
      const given = user ? String(customerSession.name || '').trim() : '';
      const name = given && given !== customerSession.phone ? given : '';   // the server's temporary name is the number itself
      const label = user ? name || 'پنل من' : 'ورود';
      const btn = document.getElementById('loginBtn');
      if (btn) { btn.setAttribute('aria-label', label); btn.querySelector('.pp-hdr-label').textContent = label; }
      const menuEl = document.getElementById('loginMenu');
      if (menuEl) menuEl.setAttribute('aria-label', label);
      const dn = document.getElementById('drawerName');
      if (dn) dn.textContent = name;
      const show = { loginWrap: on, loginBtn: on, loginCustomer: !user, loginTech: !user, loginJoin: !user, menuPanel: user, menuSignOut: user,
        drawerName: !!name, drawerLoginCustomer: !user, drawerLoginTech: !user, drawerPanel: user, drawerSignOut: user, drawerJoin: on, footJoin: on };
      for (const id in show) { const el = document.getElementById(id); if (el) el.hidden = !(on && show[id]); }
''')
rep('''      const btn = document.getElementById('loginBtn'), menu = document.getElementById('loginMenu');
      if (!btn || !menu || menu.hidden) return;
      menu.hidden = true;''', '''      const btn = document.getElementById('loginBtn'), menu = document.getElementById('loginMenu');
      clearTimeout(loginHoverTimer);
      loginHoverOpen = false;
      if (!btn || !menu || menu.hidden) return;
      menu.hidden = true;''')
rep('''    function toggleLoginMenu() {
      const menu = document.getElementById('loginMenu');
      if (!menu.hidden) return closeLoginMenu();
      menu.hidden = false;
      document.getElementById('loginBtn').setAttribute('aria-expanded', 'true');
    }''', '''    function openLoginMenu() {
      document.getElementById('loginMenu').hidden = false;
      document.getElementById('loginBtn').setAttribute('aria-expanded', 'true');
    }
    function toggleLoginMenu() {
      const menu = document.getElementById('loginMenu');
      if (!menu.hidden) {
        if (loginHoverOpen) { loginHoverOpen = false; clearTimeout(loginHoverTimer); return; }   // the hover already opened it: the click keeps it
        return closeLoginMenu();
      }
      openLoginMenu();
    }''')
rep('''      wrap.addEventListener('click', e => { if (e.target.closest('#loginMenu a')) closeLoginMenu(); });''',
    '''      wrap.addEventListener('click', e => { const it = e.target.closest('#loginMenu a, #loginMenu button'); if (it) closeLoginMenu(it.tagName === 'BUTTON'); });   // «خروج» hides itself: focus goes back to the button
      const fine = matchMedia('(hover: hover) and (pointer: fine)');
      wrap.addEventListener('mouseenter', () => {
        clearTimeout(loginHoverTimer);
        if (!fine.matches || !document.getElementById('loginMenu').hidden) return;
        openLoginMenu();
        loginHoverOpen = true;
      });
      wrap.addEventListener('mouseleave', () => {
        clearTimeout(loginHoverTimer);
        if (loginHoverOpen) loginHoverTimer = setTimeout(() => closeLoginMenu(), 250);
      });''')

# ---------------- CSS ----------------
rep_css('''.pp-login-menu a { display: flex;''', '''.pp-login-menu a, .pp-login-menu button { display: flex;''')
rep_css('''.pp-login-menu a:hover { background: var(--frame); color: #FFB38A; }''',
        '''.pp-login-menu button { width: 100%; border: 0; background: transparent; font-family: inherit; text-align: start; cursor: pointer; }
.pp-login-menu a:hover, .pp-login-menu button:hover { background: var(--frame); color: #FFB38A; }''')
rep_css('''/* the extra header button needs a little room''', '''/* a signed-in customer's name in the header button: it takes the room the bar has left and is cut with an ellipsis, so a long name never widens the bar */
.pp-login { flex: 0 1 auto; min-width: 44px; }
#loginBtn .pp-hdr-label { max-width: 11em; overflow: hidden; text-overflow: ellipsis; }
@media (min-width: 1101px) { #loginBtn { min-width: 0; max-width: 100%; justify-content: center; } }
.pp-menu-name { padding: 12px 4px 4px; color: var(--frame-ink); font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
/* the extra header button needs a little room''')

SRC.write_text(s, encoding="utf-8")
CSS.write_text(css, encoding="utf-8")
print("ok")
