# Operations guide (S6)

How to run Poshtiban PC day to day **on your own computer**, without help. Persian version: [`operations.fa.md`](operations.fa.md).

Everything runs on `127.0.0.1` (this computer only). Nothing is online, and no email or SMS is sent. First-time installation is in [`setup-windows.md`](setup-windows.md) (or [`setup-macos.md`](setup-macos.md) / [`setup-linux.md`](setup-linux.md)); a full walk-through is in [`portal.md`](portal.md).

## 1. The three parts

| Part | Folder | Address | What it is |
|---|---|---|---|
| API (server) | `backend` | `http://127.0.0.1:3000` | Stores everything in PostgreSQL; decides who may do what |
| Portal | `portal` | `http://127.0.0.1:5173` | Technicians and admins sign in here |
| Website | project folder | `http://127.0.0.1:8899` | The public site; sends requests to the API |

PostgreSQL must be running (on Windows it starts by itself as a service).

## 2. Start and stop

Open three PowerShell windows in the project folder:

```powershell
# window 1 — API
cd backend
npm start

# window 2 — portal
cd portal
npm run dev

# window 3 — website
python tools\ops\assemble_offline.py
python tools\ops\preview_server.py
```

Use `npm run dev`, not `npm run preview`: a built portal leaves out the test messages, so you would never see the SMS codes.

Stop each with **Ctrl + C**. Order doesn't matter, but if the API is stopped the website shows a grey «وضعیت در دسترس نیست» badge and forms show an error. That is expected.

## 3. Everyday tasks

| Task | How |
|---|---|
| Approve a new technician | Portal → «درخواست‌های همکاری» → open → «شروع بررسی» → look at documents, record the interview → «تأیید» (or «رد» with a reason, or «درخواست اطلاعات بیشتر») |
| Suspend / reinstate / revoke a technician | Open the technician's application → «تعلیق» / «بازگرداندن» / «لغو همکاری» (a reason is required) |
| Make someone a senior technician | Same page → «ارشد کردن» (or «برداشتن سطح ارشد») |
| Add an admin | Portal → «مدیرها» → «افزودن مدیر»: type an email or a mobile number. If the person is already a customer, that same account becomes the staff account, with its requests and credits. It needs a name, a username, a password, and a confirmed email and number; if something is missing, the page says what. Technicians, and people whose application waits for an answer, can't be added here. If the person has no account, type their email and name (they must confirm their mobile number before the work pages open; until the first «مدیر کل» has confirmed a number, every «مدیر کل» can work without one, so a broken SMS service can't lock everyone out). A new admin starts without any access; give them their jobs on the same page, under «دسترسی‌ها». Or in `backend`: `npm run admin:create` (this one makes a «مدیر کل») |
| Give or take a job | Dashboard → «مدیرها» → «دسترسی‌ها»: choose the person, tick their jobs in each department or make them its manager, write a reason and save. It counts from their next click. Only a «مدیر کل» or an owner does this, and only an owner gives or takes «مدیر کل». |
| Offer a gift code (festival, advertising, anniversary) | Two people. Whoever has «ساخت کد هدیه» makes it on «کدها»: the code, the percent, the most extra credits, the smallest purchase, the days and the number of uses; the page shows the highest cost while typing. Whoever has «شروع کد هدیه» gets a message, looks at the offer and starts it. After that it can't be changed, only ended («پایان دادن»). To give people a link, use `https://portal.your-domain/dashboard/my/credits?code=THECODE`. A refund of the purchase as a credit adjustment also takes back its part of the gift; if the gift is held for a job, approve it after that job. A cash-out of credit from that purchase takes the gift along the same way. End running codes before raising the technicians' share |
| Remove an admin | Portal → «مدیرها». Their jobs are taken away, the requests they hold go back to the queue and all their devices are signed out. The account stays as a customer account; only one without a confirmed number is blocked. If there is money in their work wallet, they sign in with a password and a second step and take it out from «کیف پول من» after leaving too; the account can't be deleted until the wallet is at zero. The last admin can't be removed |
| See customer requests | Portal → «درخواست‌های مشتری». Requests waiting 15+ minutes are highlighted. You can assign, return to the queue, or cancel |
| Requests nobody will finish | Cancel them with a reason. Customer details are erased 12 months after a request is **closed**; open requests are never erased |
| Work messages | The bell at the top of the portal. Everyone sees only their own. Someone whose portal isn't open, or who hasn't read a message within 5 minutes, gets one SMS; between 21:00 and 8:00 only for office closings and urgent requests. The mobile number must be confirmed (the «مدیرها» page shows it). Sound and browser pop-ups are set per device |
| See who did what | Portal → «گزارش فعالیت» (can't be edited by anyone) |
| Test messages (codes, email links) | Portal → «پیام‌های آزمایشی» — development mode only |
| Remove sample data | `cd backend` → `npm run seed:demo -- --remove` |
| Search statistics | See §7b. Search text is never logged |

## 3b. Going into another person's account

Only an owner can do this: to help somebody who is stuck, or to see what they see. Never into another owner's account, a blocked account or your own.

1. Press «ورود به حساب» beside the person's name: staff on «مدیرها», a technician on the page of their application, a customer on «اعتبار مشتری‌ها».
2. Write the reason and a fresh code from your authenticator app.
3. That person's pages open. The bar at the top says whose account you are in; «برگشت به حساب خودم» takes you back. After 30 minutes you go back by yourself.

**Closed inside:** password, mobile number, email, username, the second step and deleting the account; buying credit, cashing out, the bank account number, confirming a finished job for a customer, anything that pays the technician at once (the visit fee, the urgent fee, finishing a job paid by hand), and preparing or approving money; staff access, adding or removing staff, recovery codes, prices and settings; accepting the rules, and starting or sending a job application; being shown as available for work, and the messages. Do these from your own account, or let the person do them.

**Good to know:** you can accept a price for a customer or send an urgent or home-visit request for them, and that holds their credit. A job you mark as done inside a technician's account is paid by itself after the confirm time, like any other, unless the customer objects. A remote request you send for a customer also records their consent to the remote connection, so ask them first.

**Where it is recorded:** «گزارش فعالیت» shows going in (with the reason), coming back, and everything you change there, under your own name with «از داخل حساب …». After 12 months the details are emptied and only your name stays. The history inside a request keeps the name of the account you were in, so look in «گزارش فعالیت» to see who really did it. The person gets no message about it.

## 4. Automatic clean-up (retention)

Runs when the API starts and once a day; you can also run it by hand in `backend`: `npm run retention:run`.
- Documents of rejected or withdrawn applicants: deleted 90 days after the decision.
- Documents of revoked or deactivated technicians: deleted 12 months after leaving.
- Customer name, mobile, address and notes: erased 12 months after the request was closed (code, status and dates are kept).
- Work messages of the portal bell: deleted after 30 days.

## 5. Backup and restore — please do this weekly

A backup needs **two things**: the database and the private documents folder `backend\storage\private`.

On Windows the PostgreSQL tools are in `C:\Program Files\PostgreSQL\16\bin` (change `16` to your version). Make a backup folder outside the project, for example `D:\poshtiban-backup`.

**Backup** (PowerShell; it asks for the `poshtiban` database password):

```powershell
$pg = "C:\Program Files\PostgreSQL\16\bin"
$day = Get-Date -Format yyyy-MM-dd
& "$pg\pg_dump.exe" -h 127.0.0.1 -U poshtiban -F c -f "D:\poshtiban-backup\db-$day.dump" poshtiban_dev
Compress-Archive -Path backend\storage\private -DestinationPath "D:\poshtiban-backup\documents-$day.zip"
```

Copy the backup folder to a second place (an external drive). Delete copies there that are older than 14 days, so customer details do not outlive the 12-month promise. The documents are identity papers: keep the backup somewhere only you can open.

**Restore** (only when something is lost; stop the API first). This replaces the current data with the backup:

```powershell
$pg = "C:\Program Files\PostgreSQL\16\bin"
& "$pg\pg_restore.exe" -h 127.0.0.1 -U poshtiban -d poshtiban_dev --clean --if-exists --no-owner "D:\poshtiban-backup\db-2026-10-20.dump"
Expand-Archive -Path "D:\poshtiban-backup\documents-2026-10-20.zip" -DestinationPath backend\storage -Force
```

Then start the API again and check the portal. (These commands were tested here with a restore into a separate database: every table and the audit-log protection came back.)

## 6. Updating the code

```powershell
git pull
cd backend;  npm ci; npm run db:migrate; npm run build; npm test
cd ..\portal; npm ci; npm run build
cd ..; python tools\ops\assemble_offline.py
```

Make a backup (§5) **before** `npm run db:migrate`. If `npm test` shows `# fail` other than 0, don't use the update; tell me what it says.

## 7. When something goes wrong

| What you see | What to do |
|---|---|
| Website badge is grey «وضعیت در دسترس نیست» | Is window 1 (API) running? Is PostgreSQL running (Windows: Services → `postgresql-x64-16`)? |
| Website form says «الان نمی‌توانیم درخواستت را ثبت کنیم…» | Same as above |
| «چند درخواست پشت‌سرهم فرستادی…» | Rate limit (5 requests a minute). Wait a minute |
| API window shows `DATABASE_URL` or connection errors | Check `backend\.env` and that PostgreSQL runs |
| A page asks to prove who you are again | Sign in with the password and the second step: the app's code, an SMS code (not for owners) or a backup code |
| Somebody forgot their password | Portal sign-in page → «رمزم را فراموش کرده‌ام»: a code by SMS, email or the authenticator app, then a new password. An owner needs the app **and** the email. In development the codes appear in «پیام‌های آزمایشی» |
| A technician or a staff member has no way to a new password (no email and no app, so the SMS code alone is refused) | They come in person. An admin checks who they are and makes a one-time code: for a technician on the page of the application, for staff on «مدیرها» → «کد بازیابی حضوری». Only an owner can do it for an admin. The code changes only the password: signing in still needs the SMS code or the app, so somebody who has lost the phone number too needs «شمارهٔ تازه، حضوری» right below it: the admin writes the new number and the code texted to it. If the number is taken because they already signed in with it as a customer, they first delete that customer account in «اطلاعات من». Both need the admin's sign-in from the last 10 minutes |
| An owner can't reset the password | On the server: `npm run recover-account -- <email, username or mobile>`. It prints a code that works once, for 15 minutes, on the «فراموشی رمز عبور» page under «کد حضوری دارم». The owner still needs the app to sign in |
| Badge shows a technician online who left | It drops out by itself 2 minutes after their portal page closed |
| `npm test` fails | Don't change anything; copy the last 30 lines and send them to me |

Logs: the API prints to window 1. There is no log file; copy what you see.

## 7b. Search statistics (Part S)

The API writes one JSON line per search to its log (`search.metrics`): which list, exact or typo mode, how many words, length bucket, result bucket, time in ms and HTTP status — **never the words typed**. On the server (systemd unit `poshtiban-api`, log in journald; needs `jq`) this summarises the last day — searches, empty results and the 95th-percentile time per list and mode:

```bash
journalctl -u poshtiban-api --since -1d -o cat | grep '"event":"search.metrics"' | jq -sr 'map(select(.status == 200 and .mode != "none" and .page == 1)) | group_by(.list + "/" + .mode)[] | "\(.[0].list)/\(.[0].mode)\t\(length) searches\t\(map(select(.resultBucket == "0")) | length) empty\tp95 \(map(.latencyMs) | sort | .[(length * 0.95 | ceil) - 1]) ms"'
```

`mode` `none` means a list opened without text. Locally the lines are in the API window.

`GET /api/admin/search-stats` (a signed-in admin) shows live numbers for the **running API process only**: `processStartedAt` and `sampleCount` (searches in the last-1000 window), and per list the searches since start, the share of typo mode and of empty results, and p50/p95 times. They start empty after every restart or update, so for anything older use the log command above.

## 8. Things that are not real yet

No SMS or email is sent (test messages only) · document review is not an official identity check · policies are drafts · the website and API are not online · the AI troubleshooter on the site is the old local version (real AI is stage A-41).
