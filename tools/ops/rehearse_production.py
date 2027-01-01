#!/usr/bin/env python3
"""LA: production rehearsal on this computer, before anything is bought or deployed.

Runs the real API with NODE_ENV=production and launch settings, behind an HTTPS stand-in for the Caddy proxy that adds
the exact security headers from deploy/Caddyfile, serves the production website build and the portal build on two host
names (poshtiban.localhost and portal.poshtiban.localhost, which resolve to this machine), and walks a customer:
website request with an SMS code -> tracking -> the portal sub-domain, which asks for its own sign-in -> buying 60 credits.
The SMS provider and Zarinpal are answered inside the rehearsal process (tools/ops/rehearsal_sms.mjs); nothing leaves the
machine. Uses the TEST database; the API runs there with the rights of deploy/db-roles.sql, like online, so the database
user in TEST_DATABASE_URL must be allowed to create roles.

Also checks: the API refuses to start in production with a setting missing; no security-policy (CSP) violation or page
error on either site; the security headers arrive; the session cookie is Secure and stays on the website.

Usage (repo root, PostgreSQL running, backend/.env with TEST_DATABASE_URL): python3 tools/ops/rehearse_production.py"""
import asyncio, json, os, re, secrets, subprocess, sys, tempfile, time, urllib.error, urllib.request, ssl
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[2]
BACKEND, PORTAL = ROOT / "backend", ROOT / "portal"
PORT, SITE, PORTAL_HOST = 8443, "poshtiban.localhost", "portal.poshtiban.localhost"   # *.localhost = this machine
SITE_URL, PORTAL_URL = f"https://{SITE}:{PORT}", f"https://{PORTAL_HOST}:{PORT}"
PHONE = "0912" + str(secrets.randbelow(10_000_000)).zfill(7)


def env_file(path):
    out = {}
    for line in Path(path).read_text().splitlines():
        m = re.match(r"\s*([A-Z_]+)=(.*)", line)
        if m: out[m[1]] = m[2].strip()
    return out


def caddy_headers():
    """The header values in deploy/Caddyfile: the (security) block and each site's Content-Security-Policy."""
    text = (ROOT / "deploy/Caddyfile").read_text()
    sec = re.search(r"\(security\) \{\s*header \{(.*?)\n\t\}", text, re.S)[1]
    common = {m[1]: m[2] for m in re.finditer(r'^\t\t([A-Za-z-]+) "([^"]*)"', sec, re.M)}
    csp = re.findall(r'header Content-Security-Policy "([^"]*)"', text)
    assert len(csp) == 2 and common, "Caddyfile headers not found"
    # "defer" blocks replace a header at the end: for a whole site, or for one of the named paths (the map frame and its files)
    paths = {m[1]: m[2].split() for m in re.finditer(r"^\t@(\w+) path (.+)$", text, re.M)}
    # (map_frame) is one block, imported by both sites
    allow = re.findall(r'^\theader Permissions-Policy "([^"]*)"', text, re.M)
    assert len(allow) == 1 and text.count("\timport map_frame\n") == 2, "the map block must be imported by both sites"
    late = [{"paths": None, "name": "Permissions-Policy", "value": allow[0]}] + [{"paths": paths[b[1]] if b[1] else None, "name": m[1], "value": m[2]} for b in re.finditer(r"^\theader (?:@(\w+) )?\{\n((?:\t\t.*\n)*?)\t\tdefer\n\t\}", text, re.M)
            for m in re.finditer(r'^\t\t([A-Za-z-]+) "([^"]*)"$', b[2], re.M)]
    return {"common": common, "site": csp[0], "portal": csp[1], "late": late, "portal_from_site": paths["fromsite"]}


def run(cmd, cwd, env=None):
    r = subprocess.run(cmd, cwd=cwd, env={**os.environ, **(env or {})}, capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit(f"FAIL {' '.join(cmd)}:\n{r.stdout[-800:]}\n{r.stderr[-800:]}")
    return r


def wait_url(url, ctx=None, seconds=40):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=ctx))   # local: no proxy
    end = time.time() + seconds
    while time.time() < end:
        try:
            opener.open(url, timeout=2); return True
        except urllib.error.HTTPError:
            return True   # it answered
        except Exception:
            time.sleep(0.5)
    return False


async def main():
    bad, notes = [], []
    tmp = Path(tempfile.mkdtemp(prefix="rehearsal-"))
    local = env_file(BACKEND / ".env")
    db = local["TEST_DATABASE_URL"]
    # builds: website (production), portal, API
    run([sys.executable, "tools/ops/assemble_offline.py"], ROOT, {"POSHTIBAN_BUILD_MODE": "production",
        "POSHTIBAN_OUT": str(tmp / "site/index.html"), "POSHTIBAN_PORTAL_BASE": PORTAL_URL})
    run(["npm", "run", "build"], PORTAL)
    run(["npm", "run", "build"], BACKEND)
    run(["npx", "prisma", "migrate", "deploy"], BACKEND, {"DATABASE_URL": db})
    # the API's own database user (guides/launch.md section 2): same login here, but every connection takes the role `poshtiban`
    roles = "".join(f"DO $$ BEGIN CREATE ROLE {r}; EXCEPTION WHEN duplicate_object THEN NULL; END $$;\n" for r in ("poshtiban", "poshtiban_owner"))
    (tmp / "roles.sql").write_text(roles + (ROOT / "deploy/db-roles.sql").read_text())
    run(["npx", "prisma", "db", "execute", "--file", str(tmp / "roles.sql")], BACKEND, {"DATABASE_URL": db})
    api_db = db.strip('"') + ("&" if "?" in db else "?") + "options=-c%20role%3Dposhtiban"
    # a self-signed certificate for both names (rehearsal only; online, Caddy gets real certificates)
    run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", f"/CN={SITE}",
         "-addext", f"subjectAltName=DNS:{SITE},DNS:{PORTAL_HOST}", "-keyout", str(tmp / "key.pem"), "-out", str(tmp / "cert.pem")], ROOT)

    launch = {"NODE_ENV": "production", "DATABASE_URL": api_db, "BETTER_AUTH_SECRET": secrets.token_urlsafe(32),
              "BETTER_AUTH_URL": SITE_URL, "TRUSTED_ORIGINS": f"{SITE_URL},{PORTAL_URL}", "PORTAL_URL": PORTAL_URL,
              "TRUST_PROXY": "loopback", "SMS_PROVIDER": "kavenegar", "SMS_API_KEY": "REHEARSAL",
              "SMS_TEMPLATE": "rehearsal", "SMTP_URL": "smtps://127.0.0.1:2525", "SMTP_FROM": "Poshtiban PC <no-reply@poshtiban.localhost>",
              "PAYMENT_GATEWAY": "zarinpal", "ZARINPAL_MERCHANT_ID": "REHEARSAL",
              "CUSTOMER_CODES_PER_DAY_GLOBAL": "1000000", "CUSTOMER_CODES_NEW_PER_IP_PER_DAY": "1000000",   # the test suites' codes of the last 24 hours are in this database too
              "STORAGE_DIR": str(tmp / "private"), "PORT": "3000"}
    # 1) half-configured: the API must refuse to start, also when NODE_ENV is missing
    for node_env in ("production", ""):
        try:
            r = subprocess.run(["node", "dist/main.js"], cwd=BACKEND, env={**os.environ, **launch, "NODE_ENV": node_env, "SMS_PROVIDER": "outbox", "TRUST_PROXY": ""},
                               capture_output=True, text=True, timeout=60)
        except subprocess.TimeoutExpired:
            r = subprocess.CompletedProcess([], 0, "", "it started and kept running")
        if r.returncode == 0 or "SMS_PROVIDER" not in r.stderr or "TRUST_PROXY" not in r.stderr:
            bad.append(f"half-configured API (NODE_ENV={node_env!r}) did not refuse to start: exit {r.returncode} {r.stderr[-300:]!r}")
    # 2) the full launch settings
    sms_log = tmp / "sms.jsonl"; sms_log.touch()
    api = subprocess.Popen(["node", "--import", str(ROOT / "tools/ops/rehearsal_sms.mjs"), "dist/main.js"], cwd=BACKEND,
                           env={**os.environ, **launch, "REHEARSAL_SMS_LOG": str(sms_log)}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    proxy = subprocess.Popen(["node", str(ROOT / "tools/ops/rehearsal_proxy.mjs"), str(PORT), str(tmp / "cert.pem"), str(tmp / "key.pem"),
                              str(tmp / "site"), str(PORTAL / "dist"), SITE, PORTAL_HOST], env={**os.environ, "REHEARSAL_HEADERS": json.dumps(caddy_headers())})
    try:
        insecure = ssl.create_default_context(); insecure.check_hostname = False; insecure.verify_mode = ssl.CERT_NONE
        if not wait_url(f"https://127.0.0.1:{PORT}/", insecure): bad.append("rehearsal proxy did not start")
        if not wait_url("http://127.0.0.1:3000/api/health"):
            raise SystemExit("FAIL: the API did not start:\n" + api.stdout.read()[-800:] if api.poll() is not None else "FAIL: API not answering")
        async with async_playwright() as p:
            b = await p.chromium.launch(args=["--no-proxy-server"])
            ctx = await b.new_context(ignore_https_errors=True, viewport={"width": 1280, "height": 900})
            errs = []
            async def watch(pg):
                pg.on("pageerror", lambda e: errs.append(f"pageerror {e}"))
                pg.on("console", lambda m: errs.append(f"console {m.text}") if m.type == "error" else None)
            pg = await ctx.new_page(); await watch(pg)
            resp = await pg.goto(SITE_URL + "/", wait_until="load"); await pg.wait_for_timeout(800)
            h = resp.headers
            for k in ("strict-transport-security", "content-security-policy", "x-frame-options", "x-content-type-options", "referrer-policy"):
                if k not in h: bad.append(f"website header missing: {k}")
            # the map frame: its own policy, shown only by this site; the main page keeps its own
            mt = await ctx.new_page(); mp = await mt.goto(SITE_URL + "/map.html", wait_until="load"); map_page = await mp.body(); alone = [await mt.evaluate("origin")]; await mt.close()
            if "https://*.neshan.org" not in mp.headers.get("content-security-policy", "") or mp.headers.get("x-frame-options") != "SAMEORIGIN": bad.append(f"map.html headers {mp.headers}")
            if "neshan" in h["content-security-policy"] or h["x-frame-options"] != "DENY" or "geolocation=(self)" not in h["permissions-policy"]: bad.append("website headers changed by the map")
            # the portal shows the same frame from the website's folder, its own page stays as strict, and a missing map file is a 404
            pt = await ctx.new_page(); pm = await pt.goto(PORTAL_URL + "/map.html", wait_until="load")
            if "https://*.neshan.org" not in pm.headers.get("content-security-policy", "") or pm.headers.get("x-frame-options") != "SAMEORIGIN" or await pm.body() != map_page: bad.append(f"portal map.html {pm.headers}")
            alone.append(await pt.evaluate("origin"))
            if alone != ["null", "null"]: bad.append(f"map.html opened by itself has a site's origin: {alone}")
            files = await pt.evaluate("[...document.querySelectorAll('script[src],link[href]')].map(e => e.src || e.href)")
            if len(files) != 3 or [(await pt.goto(f)).status for f in files] != [200] * 3 or any(not f.startswith(PORTAL_URL + "/assets/") for f in files): bad.append(f"portal map files {files}")
            if (await pt.goto(PORTAL_URL + "/assets/js/map-frame.gone.js")).status != 404: bad.append("a missing map file is not a 404 in the portal")
            ph = (await pt.goto(PORTAL_URL + "/login", wait_until="load")).headers; await pt.close()
            if "neshan" in ph["content-security-policy"] or ph["x-frame-options"] != "DENY" or "geolocation=(self)" not in ph["permissions-policy"]: bad.append(f"portal headers {ph}")
            # QA-2 (SEO-03 / L-01): an unknown path is a real 404 page, not a copy of the home page
            nf = await ctx.new_page()
            r404 = await nf.goto(SITE_URL + "/no-such-page", wait_until="load")
            if r404.status != 404 or "این صفحه پیدا نشد" not in await nf.inner_text("body"): bad.append(f"unknown path: {r404.status}")
            await nf.close()
            # the English page has its own address; an old link leads to it, and the security policy allows its scripts
            en = await ctx.new_page(); await watch(en); await en.goto(SITE_URL + "/?lang=en", wait_until="commit"); await en.wait_for_url(SITE_URL + "/en/", timeout=10000); await en.wait_for_load_state("load")
            if await en.evaluate("[document.documentElement.lang, curLang()].join()") != "en,en" or "Poshtiban PC" not in await en.title(): bad.append(f"English page: {await en.title()!r}")
            await en.close()
            # a remote request as a new customer
            await pg.evaluate("""phone => { openRemoteModal(); document.getElementById('remoteNameInput').value = 'مشتری تمرین';
                document.getElementById('remotePhoneInput').value = phone; document.getElementById('remoteProblemInput').value = 'تمرین راه‌اندازی';
                document.getElementById('remoteConsentCheck').checked = true; }""", PHONE)
            await pg.click("#remoteSubmitBtn")
            await pg.wait_for_selector("#phoneCodeModal:not(.hidden)", state="attached", timeout=15000)   # selectors: the CSP blocks eval-based waits
            for _ in range(40):
                lines = [json.loads(l) for l in sms_log.read_text().splitlines() if l.strip()]
                if lines: break
                await pg.wait_for_timeout(250)
            if not lines or lines[-1]["to"] != PHONE: bad.append(f"SMS provider not called for the number: {lines}")
            await pg.fill("#phoneCodeInput", lines[-1]["code"] if lines else "000000")
            await pg.click("#phoneCodeSubmit")
            await pg.wait_for_selector("#remoteSuccessView:not(.hidden)", state="attached", timeout=15000)
            code = (await pg.text_content("#remoteSuccessCode")).strip()
            if not re.fullmatch(r"PC-[A-Z0-9]{6}", code): bad.append(f"no tracking code: {code!r}")
            cookies = await ctx.cookies(SITE_URL)
            sess = [c for c in cookies if "session_token" in c["name"]]
            if not sess or not sess[0]["secure"] or sess[0]["domain"].lstrip(".") != SITE: bad.append(f"session cookie: {sess}")
            # tracking
            await pg.evaluate("closeRemoteModal()")
            await pg.evaluate("c => { openTrackingModal(); document.getElementById('trackingSearchInput').value = c; }", code)
            await pg.fill("#trackingLast4Input", PHONE[-4:])
            await pg.evaluate("searchTrackingTicket()")
            await pg.wait_for_selector("#trackingResultCard:not(.hidden)", state="attached", timeout=10000)
            # the website's sign-in does not reach the portal sub-domain
            pp = await ctx.new_page(); await watch(pp)
            presp = await pp.goto(PORTAL_URL + "/dashboard/my", wait_until="load")
            if "content-security-policy" not in presp.headers: bad.append("portal CSP header missing")
            try:
                await pp.wait_for_url("**/login**", timeout=15000)
            except Exception:
                bad.append(f"the portal did not ask for its own sign-in: {(await pp.text_content('body'))[:200]!r}")
            # a customer signs in on the portal and buys 60 credits; Zarinpal's payment page sends them back as paid
            async def pay(route):
                authority = route.request.url.rsplit("/", 1)[1]
                await route.fulfill(status=302, headers={"Location": f"{SITE_URL}/api/payments/callback?Authority={authority}&Status=OK"})
            await ctx.route("https://payment.zarinpal.com/**", pay)
            buyer, seen = "0913" + PHONE[4:], len(sms_log.read_text().splitlines())
            await pp.get_by_label("شمارهٔ موبایل، نام کاربری یا ایمیل").fill(buyer)
            await pp.get_by_role("button", name="ادامه").click()
            for _ in range(80):
                lines = [json.loads(l) for l in sms_log.read_text().splitlines()[seen:] if l.strip()]
                if lines: break
                await pp.wait_for_timeout(250)
            await pp.locator("main input").first.click()
            await pp.keyboard.type(lines[-1]["code"] if lines else "000000")
            await pp.get_by_role("button", name="تأیید", exact=True).click()
            await pp.get_by_label("نام و نام خانوادگی").fill("مشتری تمرین")   # a first sign-in asks for a name, then goes on
            await pp.get_by_role("button", name="ادامه").click()
            await pp.wait_for_url("**/dashboard/my", timeout=15000)
            await pp.goto(PORTAL_URL + "/dashboard/my/credits", wait_until="load")
            await pp.get_by_role("button", name="پرداخت با زرین‌پال").first.click()
            try:
                await pp.get_by_text("پرداخت انجام شد و ۶۰ اعتبار به حسابت اضافه شد.").wait_for(timeout=15000)
            except Exception:
                bad.append(f"buying credit: {pp.url} {(await pp.text_content('body'))[:300]!r}")
            await b.close()
        csp = [e for e in errs if "Content Security Policy" in e or "Refused to" in e]
        # the first request answers 401 PHONE_CODE_REQUIRED by design (the page then asks for the SMS code)
        other = [e for e in errs if e not in csp and "favicon" not in e and "status of 401" not in e]
        if csp: bad.append(f"security-policy violations: {csp[:5]}")
        if other: bad.append(f"page errors: {other[:5]}")
        notes.append(f"request {code} made and tracked; the portal asked for its own sign-in; 60 credits bought")
    finally:
        for proc in (proxy, api):
            proc.terminate()
            try: proc.wait(timeout=10)
            except Exception: proc.kill()
    print("\n".join(notes))
    print("REHEARSAL: PASS" if not bad else "REHEARSAL: FAIL\n- " + "\n- ".join(bad))
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    asyncio.run(main())
