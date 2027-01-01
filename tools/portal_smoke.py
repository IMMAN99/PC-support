#!/usr/bin/env python3
"""Portal + site smoke test (S3–S5, B): sign-in → name → work account → application → submit → admin TOTP → approve →
account page (username, leave) → available → website badge → website request (SMS code popup) → queue → claim → customer panel note → technician
sees it → resolve → website tracking → second request from the panel without a code → buy credit, price, accept,
done, confirm, dispute, refund → portal code sign-in.

Needs the API (development mode, fake payment gateway) on 127.0.0.1:3000, the portal's development server
(npm run dev) on 127.0.0.1:5173 and the website preview (run-preview.sh) on 127.0.0.1:8899 (see guides/portal.md).
It also starts a second preview on 127.0.0.1:8898 whose API address points at a closed port, to check the
"server down" behaviour. Other addresses: SMOKE_PORTAL, SMOKE_SITE, SMOKE_SITE_DOWN_PORT.
Creates a throwaway admin and technician in the DEVELOPMENT database (emails *@smoke.example.test) and a customer
with a fresh 0912… number. Codes are read only through the signed-in admin (GET /api/dev/outbox), never on customer pages.
Uses only synthetic documents. Run from the repository root:  python3 tools/portal_smoke.py [--shots DIR]
"""
import argparse, base64, hashlib, hmac, os, re, struct, subprocess, sys, time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

ROOT = Path(__file__).resolve().parent.parent
PORTAL = os.environ.get("SMOKE_PORTAL", "http://127.0.0.1:5173")
SITE = os.environ.get("SMOKE_SITE", "http://127.0.0.1:8899")
SITE_DOWN_PORT = int(os.environ.get("SMOKE_SITE_DOWN_PORT", "8898"))
PASSWORD = "smoke-test-password-123"
AXE = ROOT / "portal" / "node_modules" / "axe-core" / "axe.min.js"   # test-only dev dependency (P1)

def totp(secret: str, step_offset: int = 0) -> str:
    key = base64.b32decode(secret + "=" * (-len(secret) % 8), casefold=True)
    counter = struct.pack(">Q", int(time.time() // 30) + step_offset)
    h = hmac.new(key, counter, hashlib.sha1).digest()
    o = h[-1] & 0x0F
    return f"{(struct.unpack('>I', h[o:o + 4])[0] & 0x7FFFFFFF) % 1_000_000:06d}"

def make_admin(email: str):
    script = ("import {createAdmin} from './dist/cli/create-admin.js'; import {prisma} from './dist/prisma.js';"
              "await createAdmin(process.env.SMOKE_EMAIL, 'مدیر آزمایشی', process.env.SMOKE_PASSWORD); await prisma.$disconnect();")
    subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT / "backend", check=True,
                   env={**os.environ, "SMOKE_EMAIL": email, "SMOKE_PASSWORD": PASSWORD})

def start_code(code: str):
    """The second person of a gift code: whoever made it can't start it, and this run has one admin."""
    script = ("import {prisma} from './dist/prisma.js'; await prisma.giftCode.update({where:{code:process.env.SMOKE_CODE},data:{startedAt:new Date(),startedBy:'smoke'}}); await prisma.$disconnect();")
    subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT / "backend", check=True, env={**os.environ, "SMOKE_CODE": code})

def newest_code(recipient: str) -> str:
    """The 6-digit code from the development outbox: the person has no page that shows it before the admin signs in. A mail goes out just after the reply, so it waits."""
    script = ("import {prisma} from './dist/prisma.js'; let m; for (let i = 0; i < 40 && !m; i++) { m = await prisma.devOutbox.findFirst({where: {recipient: process.env.SMOKE_TO},"
              " orderBy: {createdAt: 'desc'}}); if (!m) await new Promise((r) => setTimeout(r, 250)); } console.log(m.body.match(/\\d{6}/)[0]); await prisma.$disconnect();")
    return subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT / "backend", check=True, capture_output=True, text=True,
                          env={**os.environ, "SMOKE_TO": recipient}).stdout.strip()

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--shots", help="folder for screenshots")
    ap.add_argument("--check", action="store_true",
                    help="P1: at every portal screenshot point also run the accessibility scan and phone layout probes")
    args = ap.parse_args()
    shots = Path(args.shots) if args.shots else None
    if shots: shots.mkdir(parents=True, exist_ok=True)
    stamp = int(time.time())
    tech_email, admin_email = f"tech{stamp}@smoke.example.test", f"admin{stamp}@smoke.example.test"
    user_a, user_b = f"smoke_a{stamp}", f"Smoke_B{stamp}"   # username at sign-up; the account page changes it (sign-in is case-blind)
    mobile = f"0939{stamp % 10_000_000:07d}"
    tech_code = {"at": 0.0}   # when this number last got a code: one a minute
    cust_mobile = f"0912{stamp % 10_000_000:07d}"   # new number each run: the per-number code limit is 3 an hour
    make_admin(admin_email)

    from playwright.sync_api import sync_playwright, expect
    with sync_playwright() as p:
        browser = p.chromium.launch()
        problems = []

        def check(page, name):
            """P1 probes, in light and dark: axe-core (WCAG 2.0/2.1 A+AA) at 1280 and 390 px, no sideways scroll at
            390 and 320 px, 44 px controls at 390 px, and on a request page the fixed action bar covers nothing."""
            size = page.viewport_size
            page.emulate_media(reduced_motion="reduce")   # measure the settled page, not a fade in progress
            for theme in ("light", "dark"):
                page.evaluate(f"document.documentElement.setAttribute('data-theme', '{theme}')")
                for w, h in ((1280, 900), (390, 844), (320, 700)):
                    page.set_viewport_size({"width": w, "height": h}); page.wait_for_timeout(150)
                    tag = f"{name}/{theme}/{w}"
                    side = page.evaluate("document.documentElement.scrollWidth - innerWidth")
                    if side > 0: problems.append(f"{tag}: sideways scroll {side}px")
                    if w == 320: continue
                    if w == 1280:
                        clipped = page.evaluate("""() => [...document.querySelectorAll('.card.table-wrap')].filter(e => !['auto', 'scroll'].includes(getComputedStyle(e).overflowX)).length""")
                        if clipped: problems.append(f"{tag}: {clipped} table card(s) cut wide content off instead of scrolling")
                    page.add_script_tag(path=str(AXE))
                    v = page.evaluate("""async () => (await axe.run(document, {runOnly: {type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']},
                        resultTypes: ['violations']})).violations.map(x => x.id + ':' + x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | '))""")
                    problems.extend(f"{tag}: axe {x}" for x in v)
                    if w != 390: continue
                    if shots: page.screenshot(path=str(shots / f"{name}-phone-{theme}.png"), full_page=True)
                    misplaced = page.evaluate("""() => [...document.querySelectorAll('table.cards-on-phone td')].flatMap(td => {
                        const cols = getComputedStyle(td).gridTemplateColumns.split(' ').map(parseFloat); if (cols.length < 2) return [];
                        const valueRight = td.getBoundingClientRect().right - cols[0] - parseFloat(getComputedStyle(td).columnGap || 0);   // RTL: labels on the right
                        return [...td.children].filter(c => c.getBoundingClientRect().right > valueRight + 1).map(c => td.dataset.label + ': ' + c.textContent.trim().slice(0, 20)); })""")
                    problems.extend(f"{tag}: phone card value in the label column — {x}" for x in misplaced)
                    menu = None
                    if page.evaluate("(() => { const b = document.querySelector('.menu-btn'); return !!b && b.offsetParent !== null; })()"):
                        page.click(".menu-btn"); page.wait_for_timeout(100)   # separate clicks: the page re-renders in between
                        menu = page.evaluate("(() => { const cs = getComputedStyle(document.querySelector('#adminMenu a:not(.active)')); return [cs.display, cs.borderBottomWidth, cs.color]; })()")
                        page.click(".menu-btn"); page.wait_for_timeout(100)
                        if page.get_attribute(".menu-btn", "aria-expanded") != "false": problems.append(f"{tag}: phone menu did not close")
                    if menu and menu != ["flex", "1px", "rgb(255, 255, 255)"]: problems.append(f"{tag}: phone menu rows look wrong {menu}")
                    off = page.evaluate("""() => { const sw = document.querySelector('.switch[aria-checked="false"]'); if (!sw) return null;
                        const parse = c => c.match(/[\\d.]+/g).map(Number); const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
                        const a = lum(parse(getComputedStyle(sw, '::after').backgroundColor)), page = parse(getComputedStyle(document.documentElement).backgroundColor);   // the page colour is on <html>; the body is see-through
                        // the card, or the see-through top bar (admins) as it looks over the page colour
                        const [r, g, b, o = 1] = parse(getComputedStyle(sw.closest('.switch-card, .topbar')).backgroundColor);
                        const c = lum([r, g, b].map((v, i) => v * o + page[i] * (1 - o)));
                        return (Math.max(a, c) + .05) / (Math.min(a, c) + .05); }""")
                    if off is not None and off < 3: problems.append(f"{tag}: switch 'off' track contrast {off:.2f}:1 < 3:1")
                    small = page.evaluate("""() => [...document.querySelectorAll('a, button, input, select, textarea')]
                        .filter(e => e.offsetParent !== null && e.type !== 'hidden')
                        .filter(e => !(e.tagName === 'A' && e.closest('p, li, .note, .small, label')))   // links inside running text (WCAG 2.5.8 exception)
                        .map(e => { const t = (e.type === 'checkbox' || e.type === 'radio') ? (e.closest('label') || e) : e;
                                    const r = t.getBoundingClientRect(); return [(e.getAttribute('aria-label') || e.textContent || e.name || e.type).trim().slice(0, 20), Math.round(r.width), Math.round(r.height)]; })
                        .filter(([, w, h]) => w < 44 || h < 44)""")
                    problems.extend(f"{tag}: small target {x}" for x in small)
                    covered = page.evaluate("""() => { const bar = document.querySelector('.actions'); if (!bar || getComputedStyle(bar).position !== 'fixed') return null;
                        scrollTo(0, document.documentElement.scrollHeight); const top = bar.getBoundingClientRect().top;
                        const last = [...document.querySelectorAll('main textarea, main input, main button, main select')].filter(e => !bar.contains(e) && e.offsetParent !== null).pop();
                        const r = last && last.getBoundingClientRect(); const info = r && r.bottom > top ? `${Math.round(r.bottom - top)}px (${last.tagName} «${(last.textContent || last.name || '').trim().slice(0, 20)}» bottom=${Math.round(r.bottom)} barTop=${Math.round(top)} barH=${bar.offsetHeight} pad=${getComputedStyle(document.querySelector('main')).paddingBottom} y=${scrollY}/${document.documentElement.scrollHeight - innerHeight})` : 0; scrollTo(0, 0); return info; }""")
                    if covered: problems.append(f"{tag}: action bar covers the last control by {covered}")
            page.evaluate("document.documentElement.removeAttribute('data-theme')")
            page.set_viewport_size(size)
            page.emulate_media(reduced_motion="no-preference")

        def axe_scan(page, name):
            """Always-on accessibility scan (WCAG A+AA) of one portal screen, in the current theme and size."""
            page.emulate_media(reduced_motion="reduce"); page.wait_for_timeout(150)   # not mid-way through the fade-in
            page.add_script_tag(path=str(AXE))
            v = page.evaluate("""async () => (await axe.run(document, {runOnly: {type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']},
                resultTypes: ['violations']})).violations.map(x => x.id + ':' + x.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | '))""")
            page.emulate_media(reduced_motion="no-preference")
            problems.extend(f"{name}: axe {x}" for x in v)

        def shot(page, name):
            if shots: page.screenshot(path=str(shots / f"{name}.png"), full_page=True)
            if args.check and page.url.startswith(PORTAL): check(page, name)

        # ---- technician: signs in by SMS like a customer, gives a name, completes the account and starts the application
        tech = browser.new_context(viewport={"width": 1280, "height": 900}, locale="fa-IR").new_page()
        tech.goto(f"{PORTAL}/signup")                      # the old address leads to the form, and that asks for the sign-in first
        tech.wait_for_url(re.compile(r"/login\?"))
        shot(tech, "01-join-login")
        tech.get_by_label("شمارهٔ موبایل، نام کاربری یا ایمیل").fill("".join("۰۱۲۳۴۵۶۷۸۹"[int(c)] for c in mobile))  # Persian digits on purpose
        tech.get_by_role("button", name="ادامه").click()
        tech_code["at"] = time.time()
        tech.get_by_text("کد به").wait_for()
        tech.get_by_label("رقم ۱ از ۶").fill(newest_code(mobile))
        tech.get_by_role("button", name="تأیید", exact=True).click()
        tech.wait_for_url(re.compile(r"/welcome\?"))
        tech.get_by_label("نام و نام خانوادگی").fill("کارشناس آزمایشی")
        shot(tech, "02-welcome")
        tech.get_by_role("button", name="ادامه").click()
        tech.wait_for_url("**/dashboard/apply")
        tech.get_by_label("نام کاربری").fill(user_a)
        tech.get_by_role("button", name="ذخیرهٔ نام کاربری").click()
        tech.get_by_label("رمز جدید", exact=True).fill(PASSWORD)
        tech.get_by_label("تکرار رمز جدید").fill(PASSWORD)
        tech.get_by_role("button", name="ذخیرهٔ رمز").click()
        expect(tech.get_by_text("رمز ذخیره شد")).to_be_visible()
        tech.get_by_label("ایمیل جدید").fill(tech_email)
        tech.get_by_role("button", name="ارسال کد").click()
        tech.get_by_label("کد ایمیل").fill(newest_code(tech_email))
        tech.get_by_role("button", name="تأیید ایمیل").click()
        expect(tech.get_by_text("ایمیل ثبت شد.")).to_be_visible()
        for box in tech.get_by_role("checkbox").all(): box.check()
        shot(tech, "02-work-account")
        tech.get_by_role("button", name="شروع درخواست").click()

        # ---- technician: application wizard
        tech.get_by_role("checkbox", name="ویندوز و بالا آمدن سیستم").check()
        tech.get_by_role("checkbox", name="AnyDesk").check()
        tech.get_by_label("چند سال سابقهٔ کار داری؟").fill("3")
        tech.get_by_role("button", name="ذخیرهٔ پروفایل").click()
        profile, docs, terms = (tech.locator("details.step", has=tech.get_by_role("heading", name=n)) for n in ("پروفایل کاری", "مدارک", "تعهدها"))
        expect(profile).to_contain_text("تکمیل شد")   # a finished step folds to its title
        tech.locator("input[type=file]").set_input_files(str(ROOT / "backend/fixtures/synthetic/national-id-sample.png"))
        tech.get_by_role("button", name="بارگذاری").click()
        expect(docs).to_contain_text("تکمیل شد")
        docs.locator("summary").click()
        expect(docs.locator("table").get_by_text("کارت ملی (روی کارت)")).to_be_visible()
        tech.get_by_text("«اصول رفتار حرفه‌ای» را خواندم و رعایت می‌کنم.").click()
        tech.get_by_role("button", name="ثبت پذیرش").click()
        expect(terms).to_contain_text("تکمیل شد")
        terms.locator("summary").click()
        expect(terms.get_by_text("همهٔ متن‌ها را پذیرفته‌ای.")).to_be_visible()
        shot(tech, "03-apply-ready")
        tech.get_by_role("button", name="ارسال درخواست").click()
        expect(tech.get_by_text("ارسال شد؛ منتظر بررسی")).to_be_visible()
        shot(tech, "04-apply-submitted")

        # ---- admin: TOTP set-up, review, approve
        admin = browser.new_context(viewport={"width": 1280, "height": 900}).new_page()
        admin.on("dialog", lambda d: d.accept())
        admin.goto(f"{PORTAL}/login")
        admin.get_by_label("شمارهٔ موبایل، نام کاربری یا ایمیل").fill(admin_email)
        admin.get_by_role("button", name="ادامه").click()
        admin.get_by_label("رمز عبور").fill(PASSWORD)
        admin.get_by_role("button", name="ورود").click()
        admin.wait_for_url("**/setup")
        admin.get_by_role("button", name="برنامهٔ کدساز را فعال می‌کنم").click()
        admin.get_by_label("برای شروع، رمز عبورت را دوباره وارد کن").fill(PASSWORD)
        admin.get_by_role("button", name="ادامه").click()
        expect(admin.locator("img.qr")).to_be_visible()
        secret = admin.locator(".keyrow .key").inner_text().replace(" ", "").strip()
        shot(admin, "05-admin-totp")
        admin.get_by_role("button", name="ادامه").click()
        expect(admin.locator("ul.codes li")).to_have_count(10)
        admin.get_by_label("کدها را جای امن ذخیره کردم").check()
        admin.get_by_role("button", name="ادامه").click()
        admin.get_by_label("رقم ۱ از ۶").fill(totp(secret))   # six digits in one box, like an autofill
        admin.get_by_role("button", name="فعال کردن").click()
        admin.wait_for_url(f"{PORTAL}/dashboard/office")
        admin.goto(f"{PORTAL}/dashboard/office/applications")
        row = admin.locator("tr", has_text=tech_email)
        expect(row).to_be_visible()
        row.get_by_role("link", name="بررسی").click()
        admin.get_by_role("button", name="شروع بررسی").click()
        expect(admin.get_by_text("در حال بررسی").first).to_be_visible()
        shot(admin, "06-admin-review")
        admin.get_by_role("button", name="تأیید", exact=True).click()
        admin.get_by_role("alertdialog").get_by_role("button", name="تأیید", exact=True).click()
        expect(admin.get_by_text("تأیید شد — مدارک توسط مدیر بررسی شد")).to_be_visible()

        def sms_codes(phone):
            """Development outbox, read as the signed-in admin (the admin-only list), newest first."""
            rows = admin.evaluate("fetch('/api/dev/outbox').then(r => r.json())")
            return [m["body"] for m in rows if m["channel"] == "sms" and m["recipient"] == phone and m["body"].isdigit()]   # not the news about a request

        def wait_code(phone, before):
            for _ in range(50):
                codes = sms_codes(phone)
                if len(codes) > before: return codes[0]
                time.sleep(0.2)
            raise AssertionError(f"no SMS code for {phone}")

        def second_step(page):
            """A worker's sign-in: the password, then the SMS code, sent by itself once a minute has passed since the last one."""
            page.get_by_label("رمز عبور").fill(PASSWORD)
            before = len(sms_codes(mobile))
            time.sleep(max(0, 61 - (time.time() - tech_code["at"])))
            page.get_by_role("button", name="ورود", exact=True).click()
            page.get_by_label("رقم ۱ از ۶").fill(wait_code(mobile, before))
            tech_code["at"] = time.time()
            page.get_by_role("button", name="تأیید", exact=True).click()

        # ---- technician: approval ended the sign-in from before (it may be open on the website too); the next one needs the password and a code.
        #      The wording never claims identity verification
        tech.goto(f"{PORTAL}/dashboard/apply")
        tech.wait_for_url("**/login?**")
        tech.get_by_label("شمارهٔ موبایل، نام کاربری یا ایمیل").fill(user_a)
        tech.get_by_role("button", name="ادامه", exact=True).click()
        second_step(tech)
        expect(tech.get_by_text("مدارکت توسط مدیر بررسی شد")).to_be_visible()
        assert "هویت احراز" not in tech.content()
        tech.get_by_role("link", name="رفتن به صف درخواست‌ها").click()
        expect(tech.get_by_role("heading", name="صف درخواست‌ها")).to_be_visible()

        # ---- T: an approved technician lands on /dashboard/tech; header «داشبورد · name»; account page, username, leave
        tech.goto(PORTAL + "/")
        tech.wait_for_url("**/dashboard/tech")
        expect(tech.locator("header.topbar")).to_contain_text("داشبورد · کارشناس آزمایشی")
        tech.get_by_role("link", name="اطلاعات من").first.click()
        tech.wait_for_url("**/dashboard/my/info")
        expect(tech.locator("section", has_text="نام کاربری").get_by_text(user_a, exact=True)).to_be_visible()
        tech.get_by_role("button", name="ویرایش نام کاربری").click()
        expect(tech.get_by_role("textbox", name="نام کاربری")).to_have_value(user_a)
        tech.get_by_role("textbox", name="نام کاربری").fill(user_b)
        tech.get_by_role("button", name="ذخیرهٔ نام کاربری").click()
        expect(tech.get_by_text("ذخیره شد.").first).to_be_visible()
        shot(tech, "04b-technician-account"); axe_scan(tech, "technician/account")
        tomorrow = (datetime.now(timezone(timedelta(hours=3, minutes=30))) + timedelta(days=1)).strftime("%Y-%m-%d")
        jalali = tech.evaluate("""iso => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', {year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC'})
            .formatToParts(new Date(iso + 'T12:00:00Z')).map(x => [x.type, x.value])); return `${p.year}/${p.month}/${p.day}`; }""", tomorrow)
        tech.get_by_role("link", name="مرخصی").first.click()
        tech.wait_for_url("**/dashboard/tech/leave")
        tech.get_by_label("تاریخ").fill(jalali)
        tech.get_by_label("ساعت شروع").fill("10:00")
        tech.get_by_label("مدت").select_option("2")
        tech.get_by_label("دلیل (اختیاری)").fill(f"smoke-{stamp}")
        tech.get_by_role("button", name="ثبت درخواست مرخصی").click()
        expect(tech.get_by_text("درخواستت ثبت شد؛ منتظر تأیید مدیر باش.")).to_be_visible()
        expect(tech.locator("li", has_text=f"smoke-{stamp}")).to_contain_text("در انتظار تأیید")
        shot(tech, "04c-technician-leave"); axe_scan(tech, "technician/leave")
        admin.goto(f"{PORTAL}/dashboard/office/leave")
        leave = admin.locator("tr", has_text=f"smoke-{stamp}")
        expect(leave).to_contain_text("کارشناس آزمایشی")
        shot(admin, "06b-admin-leave"); axe_scan(admin, "admin/leave")
        leave.get_by_role("button", name="تأیید", exact=True).click()
        expect(leave).to_contain_text("تأیید شد")
        tech.reload()
        expect(tech.locator("li", has_text=f"smoke-{stamp}")).to_contain_text("تأیید شد")
        tech.goto(f"{PORTAL}/dashboard/tech")

        # ---- S5: the website badge follows the technician's available/away switch
        site = browser.new_context(viewport={"width": 1280, "height": 900}).new_page()
        badge = site.locator("#shopHoursStatusText")
        site.goto(SITE)
        expect(badge).to_contain_text("آنلاین")
        # other technicians may still be online (e.g. from an earlier run, for up to 2 minutes): count relative to them
        before = int(badge.inner_text().split()[0].translate(str.maketrans("۰۱۲۳۴۵۶۷۸۹", "0123456789")))
        fa = lambda n: str(n).translate(str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹"))
        switch = tech.get_by_role("switch", name="در دسترس هستم")   # P1: availability is a switch
        expect(switch).to_have_attribute("aria-checked", "false")   # starts as away (Q-S5-2)
        switch.focus(); tech.keyboard.press("Space")   # reachable and usable by keyboard
        expect(switch).to_have_attribute("aria-checked", "true")
        site.reload()
        expect(badge).to_have_text(f"{fa(before + 1)} آنلاین")
        shot(site, "07a-site-online")

        # ---- S5 + S4 + B: a customer request from the website (SMS code popup first) reaches the queue as a summary
        cust_fa = "".join("۰۱۲۳۴۵۶۷۸۹"[int(c)] for c in cust_mobile)
        site.get_by_role("button", name="ثبت درخواست ریموت").click()
        site.fill("#remoteNameInput", "مشتری آزمایشی دود")
        site.fill("#remotePhoneInput", cust_fa)
        site.fill("#remoteProblemInput", f"پرینتر دیده نمی‌شود؛ شماره‌ام {cust_fa}")
        site.check("#remoteConsentCheck")
        site.locator("#remoteSubmitBtn").click()
        expect(site.locator("#phoneCodeModal")).to_be_visible()
        code_at = time.time()
        site.fill("#phoneCodeInput", "".join("۰۱۲۳۴۵۶۷۸۹"[int(c)] for c in wait_code(cust_mobile, 0)))   # Persian digits on purpose
        site.get_by_role("button", name="تأیید و ارسال درخواست").click()
        expect(site.locator("#remoteSuccessView")).to_be_visible()
        expect(site.locator("#remoteSuccessView h3")).to_have_text("درخواستت ثبت شد")
        code = site.locator("#remoteSuccessCode").inner_text().strip()
        assert code.startswith("PC-") and len(code) == 9, code
        assert site.evaluate("localStorage.getItem('poshtiban_tickets')") is None
        shot(site, "07b-site-request-sent")
        tech.reload()
        card = tech.locator("table.pv-q tr", has_text=code)
        expect(card).to_be_visible()
        assert cust_mobile not in card.inner_text() and "مشتری آزمایشی دود" not in card.inner_text()
        expect(card).to_contain_text("•••")
        shot(tech, "07-technician-queue")
        card.get_by_role("button", name="برداشتن").click()
        tech.wait_for_url("**/dashboard/tech/requests/**")
        tech.get_by_role("button", name="نمایش شماره").click()
        expect(tech.get_by_role("link", name=cust_fa)).to_be_visible()
        tech.get_by_role("button", name="شروع کار").click()
        expect(tech.locator(".badge", has_text="در حال انجام")).to_be_visible()

        # ---- B: the same browser opens the customer panel already signed in (cookie on 127.0.0.1), adds a note
        def no_codes_here(page):   # customer pages must never ask for codes
            page.on("request", lambda r: "/api/dev/outbox" in r.url and problems.append(f"customer page called {r.url}"))
        cust = site.context.new_page()
        no_codes_here(cust)
        cust.on("dialog", lambda d: d.accept())
        cust.goto(f"{PORTAL}/dashboard/my")
        expect(cust.get_by_role("heading", name="سلام مشتری")).to_be_visible()
        shot(cust, "07c-customer-home")
        cust.locator("li.req-card", has_text=code).get_by_role("link", name="باز کردن").click()
        cust.wait_for_url(f"**/dashboard/my/requests/{code}")
        expect(cust.locator(".badge", has_text="در حال انجام")).to_be_visible()
        expect(cust.get_by_role("button", name="لغو")).to_have_count(0)   # cancel only while new
        cust.get_by_label("یادداشت برای کارشناس").fill("لپ‌تاپ را روشن گذاشتم")
        cust.get_by_role("button", name="افزودن یادداشت").click()
        expect(cust.get_by_text("یادداشت تو: لپ‌تاپ را روشن گذاشتم")).to_be_visible()
        shot(cust, "07d-customer-request")
        tech.reload()
        expect(tech.get_by_text("مشتری: لپ‌تاپ را روشن گذاشتم")).to_be_visible()
        tech.get_by_label("یادداشت برای مشتری (اختیاری؛ در صفحهٔ پیگیری دیده می‌شود)").fill("مشکل حل شد")
        shot(tech, "08-technician-request")
        tech.get_by_role("button", name="تمام شد").click()
        tech.get_by_label("یادداشت پایان (داخلی)").fill("درایور پرینتر نصب شد")
        tech.get_by_role("button", name="ثبت پایان کار").click()
        expect(tech.locator(".badge", has_text="تمام شد")).to_be_visible()
        site.get_by_role("button", name="پیگیری این درخواست").click()          # code + last 4 digits carried over
        expect(site.locator("#trackStatusBadge")).to_have_text("تمام شد")
        expect(site.locator("#trackTechnicianNotes")).to_have_text("مشکل حل شد")
        shot(site, "08a-site-tracking-resolved")
        site.locator("#trackingModal button[aria-label='بستن']").click()

        # ---- S5: signing out leaves the online count at once
        tech.get_by_role("button", name="خروج").click()
        tech.wait_for_url("**/login")
        site.reload()
        expect(badge).to_have_text(f"{fa(before)} آنلاین")

        # ---- S5: website with the server unreachable → grey badge, clear error, nothing faked
        down = subprocess.Popen([sys.executable, str(ROOT / "tools/ops/preview_server.py")],
                                env={**os.environ, "PORT": str(SITE_DOWN_PORT), "API_UPSTREAM": "http://127.0.0.1:9"},
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            time.sleep(0.8)
            site.goto(f"http://127.0.0.1:{SITE_DOWN_PORT}/")
            expect(badge).to_have_text("وضعیت در دسترس نیست")
            site.get_by_role("button", name="ثبت درخواست ریموت").click()
            site.fill("#remoteNameInput", "مشتری آزمایشی دود")
            site.fill("#remotePhoneInput", "09121112233")
            site.check("#remoteConsentCheck")
            site.locator("#remoteSubmitBtn").click()   # W1-1: the request is tried first; unreachable → plain error, no code popup
            expect(site.locator("#remoteSubmitError")).to_contain_text("الان نمی‌توانیم درخواستت را ثبت کنیم")
            expect(site.locator("#phoneCodeModal")).to_be_hidden()
            expect(site.locator("#remoteSuccessView")).to_be_hidden()
            assert site.input_value("#remoteNameInput") == "مشتری آزمایشی دود"
            shot(site, "08b-site-server-down")
        finally:
            down.terminate()
        tech.goto(f"{PORTAL}/login")
        tech.get_by_label("شمارهٔ موبایل، نام کاربری یا ایمیل").fill(user_b)   # T: sign in by the new username (mixed case on purpose)
        tech.get_by_role("button", name="ادامه").click()
        second_step(tech)
        tech.wait_for_url("**/dashboard/tech")   # approved technicians land on the queue, not /apply
        tech.goto(f"{PORTAL}/dashboard/tech")
        expect(tech.get_by_role("switch", name="در دسترس هستم")).to_have_attribute("aria-checked", "false")   # away again after a new sign-in
        admin.goto(f"{PORTAL}/dashboard/office/requests")
        expect(admin.get_by_role("link", name=code)).to_be_visible()
        shot(admin, "09-admin-requests")

        # ---- S: admin request search — part of the name (match is marked), then the mobile's last digits (Latin and Persian)
        box = admin.get_by_role("searchbox", name="جستجو")
        mine = admin.locator("tr", has_text=code)

        def type_query(q):
            """Type q and wait for the server's answer (the box debounces and old rows stay until it arrives)."""
            with admin.expect_response(lambda r: "/api/admin/requests/search" in r.url and r.request.method == "POST" and r.status == 200):
                box.fill(q)

        type_query("آزمایشی دود")
        expect(mine).to_be_visible()
        expect(mine.locator("mark").first).to_be_visible()
        for q in (cust_mobile[-7:], "".join("۰۱۲۳۴۵۶۷۸۹"[int(c)] for c in cust_mobile[-7:])):
            type_query("7777777")   # a miss first: the row must go away and come back by this query alone (Persian digits normalise to the same query as Latin)
            expect(mine).to_have_count(0)
            type_query(q)
            expect(mine).to_be_visible()   # the mobile is not shown in the table, so no <mark> is expected here
            expect(mine.locator("mark")).to_have_count(0)   # the rows are the mobile search's own, not the name search's leftovers
        type_query("آزمایشی دود")
        expect(mine.locator("mark").first).to_be_visible()
        # query text lives only in this tab's sessionStorage, never in the address
        shown = unquote(admin.url)
        assert "آزمایشی" not in shown and cust_mobile[-7:] not in shown and "q=" not in shown, shown
        assert any(k.startswith("pp-search:") for k in admin.evaluate("Object.keys(sessionStorage)"))
        shot(admin, "09-admin-requests-search"); axe_scan(admin, "admin/requests (search)")
        admin.get_by_role("button", name="پاک کردن").click()
        expect(box).to_have_value("")

        # ---- B: a second request from the panel needs no code; info page; the portal's own code sign-in
        sent_before = len(sms_codes(cust_mobile))
        cust.goto(f"{PORTAL}/dashboard/my/new")
        expect(cust.get_by_label("نام و نام خانوادگی")).to_have_value("مشتری آزمایشی دود")   # pre-filled from the profile
        cust.get_by_label("مشکلت را کوتاه بنویس").fill("صدای سیستم قطع است")
        cust.get_by_role("checkbox", name="اجازه می‌دهم").check()
        shot(cust, "09a-customer-new")
        cust.get_by_role("button", name="ثبت درخواست").click()
        cust.wait_for_url("**/dashboard/my/requests/PC-*")
        code2 = cust.url.rsplit("/", 1)[1]
        assert code2 != code, code2
        expect(cust.get_by_role("button", name="لغو")).to_be_visible()   # still new
        assert len(sms_codes(cust_mobile)) == sent_before, "a signed-in customer was asked for a new code"
        cust.goto(f"{PORTAL}/dashboard/my")
        expect(cust.locator("li.req-card", has_text=code2)).to_be_visible()
        # ---- money (local fake gateway): buy credit → price → accept → done → confirm → dispute
        cust.goto(f"{PORTAL}/dashboard/my/credits")
        cust.locator(".credit-packs li", has_text="۶۰ اعتبار").get_by_role("button", name="پرداخت با زرین‌پال").click()
        cust.get_by_role("link", name="پرداخت موفق").click()   # the local page that stands in for the bank
        cust.wait_for_url(f"{PORTAL}/dashboard/my/credits?**")
        expect(cust.get_by_text("پرداخت انجام شد و ۶۰ اعتبار به حسابت اضافه شد.")).to_be_visible()
        shot(cust, "07e-customer-credits")
        tech.goto(f"{PORTAL}/dashboard/tech")
        tech.locator("table.pv-q tr", has_text=code2).get_by_role("button", name="برداشتن").click()
        tech.wait_for_url("**/dashboard/tech/requests/**")
        tech.locator("select", has_text="مبلغ دلخواه").select_option("custom")
        tech.get_by_label("تعداد اعتبار").fill("۴۰")
        tech.get_by_label("دلیل قیمت").fill("تنظیم صدا")
        tech.get_by_role("button", name="فرستادن قیمت").click()
        expect(tech.get_by_text("منتظر جواب مشتری")).to_be_visible()
        cust.goto(f"{PORTAL}/dashboard/my/requests/{code2}")
        expect(cust.get_by_text("۵۰٪ تخفیف اولین درخواست، تا ۶۰ اعتبار: ۲۰ اعتبار کمتر")).to_be_visible()
        cust.get_by_role("button", name="قبول و نگه‌داشتن اعتبار").click()
        expect(cust.get_by_text("اعتبار نگه داشته شد؛ پس از پایان کار برداشته می‌شود.")).to_be_visible()
        tech.reload()
        tech.get_by_role("button", name="انجام شد: تنظیم صدا").click()
        expect(tech.get_by_text("انجام شد؛ منتظر تأیید مشتری")).to_be_visible()
        cust.reload()
        cust.get_by_role("button", name="تأیید: تنظیم صدا").click()
        expect(cust.get_by_text("پرداخت شد.", exact=True)).to_be_visible()
        cust.get_by_role("button", name="اعتراض: تنظیم صدا").click()
        cust.get_by_label("دلیل اعتراض").fill("صدا دوباره قطع شد")
        cust.get_by_role("button", name="ثبت اعتراض").click()
        expect(cust.get_by_text("اعتراض ثبت شد؛ در حال بررسی است.")).to_be_visible()
        shot(cust, "07f-customer-dispute")
        cust.goto(f"{PORTAL}/dashboard/my/credits")
        expect(cust.locator(".tile", has_text="اعتبار قابل استفاده")).to_contain_text("۴۰")   # 60 bought − 20 charged
        admin.goto(f"{PORTAL}/dashboard/office/disputes")
        dispute = admin.locator("li.card", has_text=code2)
        dispute.get_by_role("button", name="پذیرفتن").click()
        dispute.get_by_label("یادداشت تصمیم").fill("کار دوباره خراب شد")
        dispute.get_by_role("button", name="ثبت تصمیم").click()
        expect(dispute).to_have_count(0)   # the list shows the open ones
        cust.reload()
        expect(cust.locator(".tile", has_text="اعتبار قابل استفاده")).to_contain_text("۶۰")   # the charge came back

        # ---- a gift code: made here, started by somebody else, 20% more for the same price
        gift = "SM" + str(int(time.time()))[-8:]
        admin.goto(f"{PORTAL}/dashboard/office/codes")
        today = admin.evaluate("new Date().toLocaleDateString('fa-IR-u-nu-latn', {timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit'})")
        for label, value in (("کد (", gift), ("نام", "آزمایش"), ("درصد اعتبار بیشتر", "۲۰"), ("بیشترین اعتبار هدیه", "۱۰۰"), ("تعداد استفاده", "۵"), ("از روز", today), ("تا پایان روز", today)):
            admin.locator("form").get_by_label(label).fill(value)
        admin.get_by_role("button", name="ساخت کد").click()
        expect(admin.get_by_text("حالا باید همکار دیگری شروعش کند.")).to_be_visible()
        shot(admin, "09d-admin-codes")
        start_code(gift)
        cust.goto(f"{PORTAL}/dashboard/my/credits?code={gift.lower()}")
        pack = cust.locator("#buy-credit .credit-packs li").first
        expect(pack).to_contain_text("+۱۲ اعتبار هدیه با این کد")
        shot(cust, "09e-customer-code")
        pack.get_by_role("button", name="پرداخت با زرین‌پال").click()
        cust.get_by_role("link", name="پرداخت موفق").click()
        expect(cust.get_by_text("پرداخت انجام شد؛ ۶۰ اعتبار خریدی و ۱۲ اعتبار هدیه گرفتی.")).to_be_visible()
        expect(cust.locator(".tile", has_text="اعتبار قابل استفاده")).to_contain_text("۱۳۲")

        cust.goto(f"{PORTAL}/dashboard/my/info")
        cust.get_by_label("نام دستگاه").fill("لپ‌تاپ کار")
        cust.get_by_label("شناسهٔ اتصال").fill("123 456 789")
        cust.get_by_role("button", name="افزودن دستگاه").click()
        expect(cust.locator("td", has_text="لپ‌تاپ کار")).to_be_visible()
        shot(cust, "09b-customer-info")
        fresh = browser.new_context(viewport={"width": 1280, "height": 900}).new_page()
        no_codes_here(fresh)
        fresh.goto(f"{PORTAL}/login")
        fresh.get_by_label("شمارهٔ موبایل، نام کاربری یا ایمیل").fill(cust_mobile)
        time.sleep(max(0, code_at + 61 - time.time()))   # one number gets a new code at most once a minute
        fresh.get_by_role("button", name="ادامه").click()
        expect(fresh.get_by_text("کد ۶ رقمی را که به شماره‌ات پیامک شد بنویس.")).to_be_visible()
        shot(fresh, "09c-customer-signin")
        fresh.get_by_label("رقم ۱ از ۶").fill(wait_code(cust_mobile, sent_before))
        fresh.get_by_role("button", name="تأیید").click()
        fresh.wait_for_url(f"{PORTAL}/dashboard/my")
        expect(fresh.locator("li.req-card", has_text=code2)).to_be_visible()
        fresh.context.close()

        # ---- the server, not the page, decides: an unapproved account calling admin APIs gets 403
        status = tech.evaluate("fetch('/api/admin/applications').then(r => r.status)")
        assert status == 403, status

        if shots:  # dark theme and phone width
            for name, page in (("10-dark-technician", tech), ("11-dark-admin-requests", admin)):
                page.emulate_media(color_scheme="dark")
                page.goto(f"{PORTAL}/dashboard/tech" if page is tech else f"{PORTAL}/dashboard/office/requests")
                page.wait_for_timeout(400)
                shot(page, name)
            phone = browser.new_context(viewport={"width": 390, "height": 844}, color_scheme="light").new_page()
            phone.goto(f"{PORTAL}/login?next=/dashboard/apply"); phone.wait_for_timeout(300); shot(phone, "12-phone-join")
        browser.close()
    if problems:
        print("PORTAL CHECK: FAIL"); print("\n".join(problems)); sys.exit(1)
    if args.check: print("PORTAL CHECK: PASS (axe 0 violations, no sideways scroll, 44 px controls, action bar covers nothing)")
    print("PORTAL SMOKE: PASS")

if __name__ == "__main__":
    sys.exit(main())
