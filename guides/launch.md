# Launch runbook: putting Poshtiban PC online

Persian: [`launch.fa.md`](launch.fa.md). Background and the decisions behind it: [`future-hosting.md`](future-hosting.md).

**What is ready (in this repository, tested):** the production website build, the portal build, the API's launch
settings (it refuses to start online until they are complete), real SMS (sms.ir or Kavenegar) and email (SMTP),
a duplicate-request guard, the reverse-proxy file with HTTPS and security
headers (`deploy/Caddyfile`), the API service file, and daily backups with a tested restore. A full rehearsal of the
online setup passes on a development computer: `python3 tools/ops/rehearse_production.py`.

**What only you can do:** buy the server and the domain, open the SMS and email accounts, and approve the legal
texts. Nothing has been bought, registered or deployed.

## 1. Decide and buy (you)

| # | What | Notes |
|---|---|---|
| 1 | **Server** | A small VPS with **Ubuntu 24.04**, 2 GB RAM, 40 GB disk is enough to start. Inside Iran is usually more reachable for customers (H-1 in the hosting plan). You get a public IP address and a root login. |
| 2 | **Domain** | For example `poshtibanpc.ir`. You need two DNS **A records**, both to the server's IP: `@` (the domain itself) and `portal`. |
| 3 | **SMS** | An account at **sms.ir** or **Kavenegar**. In its panel, create an **OTP/verify template** with one parameter for the code, for example «کد ورود شما به پشتیبان پی‌سی: #Code#», and wait for its approval. Note the API key and the template's number (sms.ir) or name (Kavenegar). |
| 4 | **Email** | Any SMTP service (your host's mail or a mail provider): host, port, user, password and a sender address such as `no-reply@your-domain`. Used for technician email verification and password reset. |
| 5 | **Payment** | A **Zarinpal** merchant account (درگاه پرداخت). Register your domain in its panel and note the **merchant code** (مرچنت). The API refuses to start online without it. |
| 6 | **Map** (optional) | An account at **Neshan** (`platform.neshan.org`). Make **two keys**: a *web map* key limited to your domain **and its portal address** (`your-domain` and `portal.your-domain`; the portal shows the map too), and a *service* key (search and address of a point) limited to the server's IP. Check the prices and the free limits first. Set the keys only after the privacy page mentions Neshan and the map point, because from then on the visitor's browser contacts Neshan. Without both keys the forms work as before, with a typed address and no map. |
| 7 | **Legal** | Approve the texts in `policies/` with a legal adviser before opening to the public (H-7). |

## 2. Prepare the server (once)

Log in as root (`ssh root@SERVER_IP`), then:

```bash
apt update && apt upgrade -y
apt install -y postgresql git ufw
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
adduser --system --group --home /opt/poshtiban poshtiban
chmod 755 /opt/poshtiban    # Caddy must be able to read the built sites under it
```

- **Node.js 22:** install the LTS release from <https://nodejs.org/en/download> (choose Linux and the package-manager
  option it recommends). Check with `node -v` (must start with `v22`).
- **Caddy** (official commands from <https://caddyserver.com/docs/install>, "Debian, Ubuntu, Raspbian"):

```bash
apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list
chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
apt update && apt install -y caddy
```

- **Database**: two users, each with its own long random password (keep both). `poshtiban_owner` owns the tables and is used
  only for updates; `poshtiban` is the API and can't switch off the protection of the audit log and the money lines:

```bash
sudo -u postgres psql -c "CREATE ROLE poshtiban_owner LOGIN PASSWORD 'CHANGE_TO_A_LONG_RANDOM_PASSWORD';"
sudo -u postgres psql -c "CREATE ROLE poshtiban LOGIN PASSWORD 'ANOTHER_LONG_RANDOM_PASSWORD';"
sudo -u postgres createdb --owner=poshtiban_owner --template=template0 --encoding=UTF8 --locale=C.UTF-8 poshtiban
```

`--locale=C.UTF-8` lets search index Persian text; never `C` or `POSIX` (the API refuses to start on such a database).

## 3. Install the code

```bash
cd /opt/poshtiban
sudo -u poshtiban git clone https://github.com/IMMAN99/PC-support.git app
cd app && sudo -u poshtiban git checkout main
cd backend && sudo -u poshtiban npm ci && sudo -u poshtiban npm run build && cd ..
cd portal && sudo -u poshtiban npm ci && sudo -u poshtiban npm run build && cd ..
mkdir -p backend/storage/private && chown -R poshtiban:poshtiban backend/storage
```

Website (replace `your-domain`):

```bash
POSHTIBAN_BUILD_MODE=production POSHTIBAN_PORTAL_BASE=https://portal.your-domain \
  POSHTIBAN_OUT=/opt/poshtiban/site/index.html python3 tools/ops/assemble_offline.py
ln -sfn /opt/poshtiban/app/portal/dist /opt/poshtiban/portal
```

## 4. API settings (secrets)

Create `/etc/poshtiban/api.env` (`mkdir -p /etc/poshtiban && chmod 700 /etc/poshtiban`), then `chmod 600` the file.
Generate the secret on the server with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`;
never copy it from your computer. Changing it later signs everyone out and resets the sign-in failure counters, the SMS limits
and the once-only free check and welcome discount (they are keyed by it).

**Keep a copy of `BETTER_AUTH_SECRET` off the server**, in a password manager and not next to the backups: `backup.sh` does not save
`/etc/poshtiban/`. Every admin's two-step sign-in (and its backup codes) is encrypted with this secret. On a rebuilt server put
the **same** secret back in `api.env`, not a new one. If it is lost for good, admins' passwords still work, but every
authenticator code and backup code fails with an error. Then set a new secret, restart the API, and switch the old two-step sign-in off:

```bash
sudo -u postgres psql -v ON_ERROR_STOP=1 -d poshtiban <<'SQL'
BEGIN;
UPDATE "user" SET "twoFactorEnabled" = false WHERE "twoFactorEnabled";
DELETE FROM "twoFactor";
COMMIT;
SQL
```

Everybody who used the app then signs in with their password and an SMS code, and sets the app up again at `/setup`. An owner is asked for
both before that page opens, and must do it **at once**. A worker without a confirmed number gets the setup page with the password alone, so
they must do it at once too: until then, whoever has that password could do it instead.

```ini
NODE_ENV=production
DATABASE_URL=postgresql://poshtiban:THE_DB_PASSWORD@127.0.0.1:5432/poshtiban
BETTER_AUTH_SECRET=THE_GENERATED_SECRET
BETTER_AUTH_URL=https://your-domain
TRUSTED_ORIGINS=https://your-domain,https://portal.your-domain
PORTAL_URL=https://portal.your-domain
TRUST_PROXY=loopback
PORT=3000
# In this file a comment needs its own line: systemd reads one after a value as part of the value.
# smsir or kavenegar
SMS_PROVIDER=smsir
SMS_API_KEY=YOUR_SMS_KEY
# sms.ir: the template's number; Kavenegar: its name
SMS_TEMPLATE=YOUR_TEMPLATE_ID
# sms.ir only: the parameter name in the template, without its hash signs
SMS_TEMPLATE_PARAM=Code
# plan renewal reminder (see below); empty = reminders skipped
SMS_PLAN_TEMPLATE=YOUR_PLAN_TEMPLATE
SMS_REMINDER_TEMPLATE=YOUR_REMINDER_TEMPLATE
SMS_CANCELLED_TEMPLATE=YOUR_CANCELLED_TEMPLATE
SMS_DONE_TEMPLATE=YOUR_DONE_TEMPLATE
SMS_HANDOVER_TEMPLATE=YOUR_HANDOVER_TEMPLATE
SMS_CHOICE_REMINDER_TEMPLATE=YOUR_CHOICE_REMINDER_TEMPLATE
SMS_CHOICE_CLOSED_TEMPLATE=YOUR_CHOICE_CLOSED_TEMPLATE
SMS_HOME_OFFER_TEMPLATE=YOUR_HOME_OFFER_TEMPLATE
SMS_VISIT_TEMPLATE=YOUR_VISIT_TEMPLATE
SMS_PRICE_TEMPLATE=YOUR_PRICE_TEMPLATE
SMS_PRICE_REMINDER_TEMPLATE=YOUR_PRICE_REMINDER_TEMPLATE
SMS_TAKEN_TEMPLATE=YOUR_TAKEN_TEMPLATE
SMS_STAFF_TEMPLATE=YOUR_STAFF_TEMPLATE
SMS_PASSWORD_CHANGED_TEMPLATE=YOUR_PASSWORD_CHANGED_TEMPLATE
SMS_NUMBER_CHANGED_TEMPLATE=YOUR_NUMBER_CHANGED_TEMPLATE
SMTP_URL=smtps://USER:PASSWORD@SMTP_HOST:465
SMTP_FROM="Poshtiban PC <no-reply@your-domain>"
PAYMENT_GATEWAY=zarinpal
ZARINPAL_MERCHANT_ID=YOUR_MERCHANT_CODE
# the map of a home visit (optional; both keys or neither). The web key is visible in every browser: its limit to your domain protects it
NESHAN_WEB_KEY=YOUR_NESHAN_WEB_KEY
NESHAN_SERVICE_KEY=YOUR_NESHAN_SERVICE_KEY
# all lookups together per day (cost cap)
NESHAN_CALLS_PER_DAY=3000
```

Create `/etc/poshtiban/migrate.env` the same way (`chmod 600`). Only the update commands read it, never the API service:

```ini
DATABASE_URL=postgresql://poshtiban_owner:THE_OWNER_PASSWORD@127.0.0.1:5432/poshtiban
```

Don't set `COOKIE_DOMAIN`: the public website would then receive the staff sign-in cookie too (the API refuses to start with it).
Customers sign in separately on the website and on the portal.

Plan renewal reminder: a second template in the same SMS panel, same parameter name as the sign-in template. Text approved by the owner 2026-12-18 (sms.ir; on Kavenegar write `%token%` instead of `#Code#`):

```
پشتیبان پی‌سی
طرح ماهانه‌ات تا #Code# تمام می‌شود. برای تمدید به «اعتبار من» در پنل برو.
```

The date is sent as a Jalali date, e.g. ۱۴۰۵/۱۰/۰۱. [unverified: whether Kavenegar accepts `/` and Persian digits in the token.]

Office reservations, finished work, in-person handovers, prices, messages to workers and account changes: fourteen more templates, with these parameter names on sms.ir. On Kavenegar write `%token%` for the first one, `%token2%` for the second and `%token3%` for the third. Without a template that message is skipped; a cancelled reservation then stays on the «نوبت‌ها» page with «پیامک نرفت».

```
SMS_REMINDER_TEMPLATE (the day before):
پشتیبان پی‌سی: یادآوری نوبت دفتر، #Date# ساعت #Time#. شارژر دستگاه را هم بیاور. برای تغییر نوبت وارد پنل شو یا با ۰۲۱۸۸۹۷۲۲۱۱ تماس بگیر.

SMS_CANCELLED_TEMPLATE (the office closed and the customer couldn't be reached):
پشتیبان پی‌سی: نوبتت در دفتر برای #Date# به‌خاطر تعطیلی دفتر لغو شد. برای نوبت تازه با ۰۲۱۸۸۹۷۲۲۱۱ تماس بگیر یا در سایت، در صفحهٔ درخواستت، روز دیگری انتخاب کن.

SMS_DONE_TEMPLATE (the work on a request is finished; if `jobs.dispute_hours` or `jobs.confirm_hours` changes from 48, change the text too):
پشتیبان پی‌سی: کار درخواست #Code# تمام شد. اگر مشکلی هست تا ۴۸ ساعت اعتراض بزن؛ وگرنه خودکار تأیید می‌شود.

SMS_HANDOVER_TEMPLATE (the technician handed the request over to in-person service):
پشتیبان پی‌سی: کار تو به خدمات حضوری نیاز دارد. درخواست #Code# را در داشبورد باز کن و دفتر یا خانه را انتخاب کن.

SMS_CHOICE_REMINDER_TEMPLATE (a day later without an answer):
پشتیبان پی‌سی: درخواست #Code# منتظر انتخاب توست. اگر تا ۲ روز دیگر جواب ندهی، بسته می‌شود.

SMS_CHOICE_CLOSED_TEMPLATE (closed without an answer):
پشتیبان پی‌سی: درخواست #Code# چون جوابی نرسید بسته شد. هر وقت خواستی درخواست تازه بده.

SMS_HOME_OFFER_TEMPLATE (staff offer to come instead of the office):
پشتیبان پی‌سی: برای درخواست #Code# پیشنهاد می‌کنیم کارشناس پیش تو بیاید. درخواست را در داشبورد باز کن و جواب بده.

SMS_VISIT_TEMPLATE (a home visit's time or technician was set or changed):
پشتیبان پی‌سی: #Name# روز #Date# ساعت #Time# پیش تو می‌آید.

SMS_PRICE_TEMPLATE (a price waits for the customer, who hasn't opened the request for two minutes):
پشتیبان پی‌سی: قیمت درخواست #Code# آماده است. در داشبورد ببین و جواب بده.

SMS_PRICE_REMINDER_TEMPLATE (a day later without an answer):
پشتیبان پی‌سی: قیمت درخواست #Code# هنوز منتظر جواب توست.

SMS_TAKEN_TEMPLATE (a technician took the request while the customer wasn't on its page):
پشتیبان پی‌سی: کارشناس درخواست #Code# را برداشت و به‌زودی شروع می‌کند.

SMS_STAFF_TEMPLATE (to a worker who has new messages and isn't in the panel):
پشتیبان پی‌سی: #Count# پیام تازه در پنل داری. لطفاً وارد پنل شو.

SMS_PASSWORD_CHANGED_TEMPLATE (the password of an account was set or changed):
رمز حسابت در پشتیبان پی‌سی در #Date# عوض شد. اگر کار تو نبود، با ۰۲۱۸۸۹۷۲۲۱۱ تماس بگیر.

SMS_NUMBER_CHANGED_TEMPLATE (the number of an account was changed; goes to the old number):
شمارهٔ حسابت در پشتیبان پی‌سی در #Date# عوض شد. اگر کار تو نبود، با ۰۲۱۸۸۹۷۲۲۱۱ تماس بگیر.
```

Workers get the last one only if their mobile number is confirmed in the portal; the managers page shows «شماره تأیید نشده» for staff who still have to do it.

Then:

```bash
cd /opt/poshtiban/app/backend
(set -a; . /etc/poshtiban/migrate.env; npx prisma migrate deploy)
sudo -u postgres psql -v ON_ERROR_STOP=1 -d poshtiban < /opt/poshtiban/app/deploy/db-roles.sql   # what the API's user may do
set -a; . /etc/poshtiban/api.env; set +a
sudo -u postgres psql -d poshtiban -c "SELECT array_length(show_trgm(U&'\0633\0627\0631\0627'), 1);"   # expected: 5, not empty
npm run admin:create          # the first admin; sign in on the portal and set up the app at once
cp /opt/poshtiban/app/deploy/poshtiban-api.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now poshtiban-api
systemctl status poshtiban-api   # "active (running)"; if it lists missing settings, fix api.env and restart
```

## 5. HTTPS and the two sites

```bash
sed -e 's/{\$SITE_DOMAIN}/your-domain/g' -e 's/{\$ACME_EMAIL}/you@example.com/' \
  /opt/poshtiban/app/deploy/Caddyfile > /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy
```

Open `https://your-domain` and `https://portal.your-domain`. Caddy gets the certificates by itself once DNS points to
the server (it can take a few minutes).

## 6. Backups and monitoring

```bash
apt install -y rsync age
crontab -e     # add:  15 3 * * * POSHTIBAN_BACKUP_AGE_RECIPIENT=age1... POSHTIBAN_OFFSITE=backup@other-host:/srv/poshtiban/ /opt/poshtiban/app/deploy/backup.sh >> /var/log/poshtiban-backup.log 2>&1
POSHTIBAN_BACKUP_AGE_RECIPIENT=age1... POSHTIBAN_OFFSITE=backup@other-host:/srv/poshtiban/ /opt/poshtiban/app/deploy/backup.sh   # run once now
```

- `POSHTIBAN_OFFSITE` sends the backups to **another** machine (a user `backup` there with an SSH key from root on this
  server, and `rsync` installed there too). The script mirrors the folder into `<destination>/poshtiban-backups/` and
  touches nothing else there, so copies older than 14 days disappear there too: the privacy texts promise backups are
  kept at most 14 days. Don't copy backups anywhere else by hand.
- `backup.sh` prunes old copies only after a new dump and archive succeeded, and on any failure it prints `backup FAILED` and exits non-zero. Every failed day leaves the newest backup one day older, so set up an alert:
  make a "heartbeat" (cron job) check at a monitoring service that alerts you when a daily call does not arrive, and add its address to the
  cron line as `POSHTIBAN_BACKUP_PING=https://...`. The script calls it only after a run where the dump, the clean-up and the off-site copy all worked.
  Test it from the server first (`curl -fsS -m 20 THE_ADDRESS`). [not checked: which monitoring services a server in Iran can reach.]
- Off-site copies are encrypted with `age`: `POSHTIBAN_BACKUP_AGE_RECIPIENT` is the **public** key (`age1...`, from `age-keygen` run on your own computer). Keep the private key off the server. Without the recipient (or `age`) nothing is sent and the script exits with an error. To restore an off-site `.age` file, `restore.sh` decrypts it with `POSHTIBAN_BACKUP_AGE_KEY` (path to the private key file).
- Check the log line ends with `off-site: mirrored (encrypted) to …`; if the copy fails the script exits with an error.
- Server logs (Caddy and the API write to the system journal) also hold visitors' IP addresses, and the privacy texts
  promise IPs are kept at most 6 months. Cap the journal: in `/etc/systemd/journald.conf` set `MaxRetentionSec=6month`,
  then `systemctl restart systemd-journald`.
- Test one restore with `deploy/restore.sh` into a new database (it never touches the live one).
- **After switching to a restored database, change the backup too.** `restore.sh` makes a new database (`poshtiban_restore` unless you
  give a name), but `backup.sh` keeps saving the one called `poshtiban` until `POSHTIBAN_DB` says otherwise, and it still reports
  `backup ok`. Add `POSHTIBAN_DB=poshtiban_restore` to the cron line, change the name in `DATABASE_URL` in both `api.env` and
  `migrate.env`, and use it in the `psql -d poshtiban` commands on this page. Then run the backup once by hand with the same
  settings as the cron line.
- Add a free external uptime check for `https://your-domain`, `https://your-domain/api/health` and `https://your-domain/api/health/jobs`. The last one answers 503 and `late` when a timed job (payments, urgent requests, office reservations, messages to customers and workers, hourly, daily) has not finished in time (a single item that fails inside a job is only in the log); look at `journalctl -u poshtiban-api` then.
- Once a year, before Nowruz: add the new public holidays to `OFFICE_HOLIDAYS` in both `assets/js/site/app.js` and `backend/src/reservations/office-days.ts` (from time.ir; the two lists must be equal, `node --test tools/test_site_office.mjs` checks it) and check the lunar ones. For any other closed day the managing director uses the «تعطیلی دفتر» card on the overview page.

## 7. Before opening to the public (checklist)

- [ ] Backups reach the other machine and old copies disappear there after 14 days (`POSHTIBAN_OFFSITE` set).
- [ ] The journal keeps at most 6 months (`journalctl --header | grep -i retention` or check `journald.conf`).
- [ ] The production database starts empty (no copy of the development or demo database): audit rows written before the masking migration keep full emails and mobile numbers and can't be changed afterwards.
- [ ] The lawyer checked the retention sentences of `policies/customer-privacy.fa.md` (IP 6 months, masking, backups 14 days, deleted accounts' open requests).
- [ ] `systemctl status poshtiban-api` is running and the log shows no "Refusing to start".
- [ ] A real SMS code reaches your own phone; a request from the website shows in the portal queue.
- [ ] If you use the map: in «رزرو نوبت حضوری» → «کارشناس پیش من بیاید» the map appears, search and «جای من» work, and the address fills in. If the map never appears, look at the domain limit of the web key first: the map runs in a sealed frame, and a limit that expects the exact page address may refuse it.
- [ ] Send that request, open it in the portal on an Android phone **and** an iPhone, and try every row of «مسیریابی» once. Tell the developer which one opens the wrong place or nothing.
- [ ] One small real credit purchase with your own card: the amount on the Zarinpal page is right, you come back to «اعتبار من», the credits arrive and «پرداخت‌ها» shows the reference number. Then refund it as a credit adjustment.
- [ ] If you want to start with a gift code: one person makes it on «کدها», another starts it. Buy the smallest amount with it once and check that both the credits and the gift arrive.
- [ ] Money settings checked: cash-out limit (`limits.cashout_toman`), visit fee, 48-hour windows, welcome discount, company share (15%); the price list on «فهرست قیمت». The portal has no settings page yet: the defaults are in `SETTING_KEYS` (`backend/src/policy/load.ts`), and `sudo -u postgres psql -d poshtiban -c 'SELECT key, value FROM setting'` lists the ones that were changed (no rows = all defaults).
- [ ] Signed in on the website, `https://portal.your-domain/dashboard` asks you to sign in once more, then shows your requests.
- [ ] A copy of `BETTER_AUTH_SECRET` is kept off the server (§4).
- [ ] The managing director has confirmed their mobile number («اطلاعات من»). Until one has, every managing director, also a newly added admin, can work without one. Best is two: if the only one is away while SMS is down, nobody else can get in.
- [ ] Every owner has the app on and every worker a confirmed number; no sample data (`npm run seed:demo` refuses to run online anyway).
- [ ] Backup ran and one restore was tested; the uptime check alerts you, and so does the backup check (`POSHTIBAN_BACKUP_PING`) when a day is missed.
- [ ] Policies approved and published; the cards and texts in the Copy Register reviewed.
- [ ] Someone who did not build the site reviews sign-in, admin pages, uploads and the forms.
- [ ] **Soft launch:** your own team uses it as customers for a few days, then open it to everyone.

## 8. Updating later and rolling back

In this section `poshtiban` after `POSHTIBAN_DB=` and `-d` means the database in the `DATABASE_URL` of `api.env`. After a rollback or a
restore it has another name; with the old name the backup saves the database you left and still says `backup ok`.

```bash
cd /opt/poshtiban/app && sudo -u poshtiban git fetch && sudo -u poshtiban git log --oneline HEAD..origin/main   # what will change
sudo -u poshtiban git rev-parse HEAD                                       # write this commit down: rolling back needs it
POSHTIBAN_DB=poshtiban /opt/poshtiban/app/deploy/backup.sh                  # always back up first
sudo -u poshtiban git pull && (cd backend && sudo -u poshtiban npm ci && sudo -u poshtiban npm run build && set -a && . /etc/poshtiban/migrate.env && set +a && npx prisma migrate deploy)
sudo -u postgres psql -v ON_ERROR_STOP=1 -d poshtiban < deploy/db-roles.sql
(cd portal && sudo -u poshtiban npm ci && sudo -u poshtiban npm run build)
# rebuild the website as in §3, then:
systemctl restart poshtiban-api
```

### Rolling back

```bash
cd /opt/poshtiban/app                                                       # PREVIOUS_COMMIT = the one you wrote down before the update
sudo -u poshtiban git diff --name-only PREVIOUS_COMMIT HEAD -- backend/prisma/migrations   # any file listed = the update changed the database
systemctl stop poshtiban-api                                                # the website stays up; its forms show an error meanwhile
POSHTIBAN_DB=poshtiban /opt/poshtiban/app/deploy/backup.sh                  # keep what was entered since the update
sudo -u poshtiban git checkout PREVIOUS_COMMIT
(cd backend && sudo -u poshtiban npm ci && sudo -u poshtiban npm run build)   # no "prisma migrate deploy" when going back
(cd portal && sudo -u poshtiban npm ci && sudo -u poshtiban npm run build)
# rebuild the website as in §3
```

If the second command listed nothing, `systemctl start poshtiban-api` and you are done. If it listed files, the old code needs the
old database. **Everything entered since the update (requests, payments) is missing from it**, so first consider fixing the new
version instead. To go on:

1. Restore the backup taken just before the update into a new database:
   `deploy/restore.sh /var/backups/poshtiban/db-<stamp>.dump /var/backups/poshtiban/docs-<stamp>.tar.gz poshtiban_rollback`
2. Put `poshtiban_rollback` in `DATABASE_URL` in `api.env` and `migrate.env`, and `POSHTIBAN_DB=poshtiban_rollback` in the backup's
   cron line (§6), or the daily backup keeps saving the database you left.
3. Move the documents: `mv backend/storage/private backend/storage/private.old`, then move `documents/private` from the folder that
   `restore.sh` printed to `backend/storage/private`, and `chown -R poshtiban:poshtiban backend/storage`.
4. `systemctl start poshtiban-api`, then check `https://your-domain/api/health`, a sign-in and the request list.
5. When everything works, delete `backend/storage/private.old` and the folder that `restore.sh` printed: they hold identity
   documents, and the privacy texts promise how long those are kept.

Compare the payments made since the update with the Zarinpal panel. Before the next update, run `sudo -u poshtiban git checkout main`
first: `git pull` does not work on a checked-out commit.
