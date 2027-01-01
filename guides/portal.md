# Technician, admin and customer portal + connected website (S3–S5, B)

The portal is a Persian, right-to-left web app for technicians (application and work), admins (review) and customers (their own requests, Part B). It runs **on your computer only** at `http://127.0.0.1:5173` and talks to the API at `http://127.0.0.1:3000`. Nothing is published, and no SMS or email is sent: codes and links appear as «پیام‌های آزمایشی» ("test messages").

## 1. One-time set-up

Finish [`setup-windows.md`](setup-windows.md) first (Node.js, PostgreSQL, `backend\.env`, `npm run db:migrate`, first admin). On a Mac or Linux computer, follow [`setup-macos.md`](setup-macos.md) or [`setup-linux.md`](setup-linux.md) instead: they include this section and section 2 as Terminal commands (use `/` instead of `\` in paths, `python3` instead of `python`, and `bash run-preview.sh` for the website). On Windows, in PowerShell in the project folder:

```powershell
cd backend
npm ci
npm run db:migrate
npm run build
cd ..\portal
npm ci
npm run build
```

## 2. Start (three PowerShell windows)

Window 1 — the API (keep `NODE_ENV=development` in `backend\.env` while testing, so test messages are shown):

```powershell
cd backend
npm start
```

Window 2 — the portal:

```powershell
cd portal
npm run dev
```

Use `npm run dev`, not `npm run preview`: a built portal leaves out the test messages, so you would never see the SMS codes.

Window 3 — the public website (S5). It forwards the website's three public request calls and the four customer sign-in calls (with their cookies) to the API in window 1:

```powershell
python tools\ops\assemble_offline.py
python tools\ops\preview_server.py
```

Open the portal at `http://127.0.0.1:5173` and the website at `http://127.0.0.1:8899`. Stop any of them with **Ctrl + C**.

## 3. Try the whole flow (about 10 minutes)

Use the sample documents in `backend\fixtures\synthetic\` — they are clearly marked «نمونهٔ آزمایشی». **Do not upload real ID documents** while this is a prototype.

1. **Joining:** open `/dashboard/apply` (the website's «همکاری با ما» leads there). Sign in with a made-up mobile number; the 6-digit code is in the admin page «پیام‌های آزمایشی» (`/dashboard/office/outbox`, see step 4 for the admin sign-in). A new account is asked for a name first; the email there is optional.
2. **Work account:** in «حساب کاری» choose a «نام کاربری» (3–30 characters: Persian or Latin letters, digits, `_` and `.`; not digits only) and a password of 12+ characters, and confirm an email with the code from «پیام‌های آزمایشی». Tick both boxes and press «شروع درخواست». The person stays a customer until an admin approves the application.
3. **Application:** tick skills and a tool, enter years of experience, save; upload `national-id-sample.png` as «کارت ملی»; tick the code of conduct and press «ثبت پذیرش»; press «ارسال درخواست».
4. **Admin:** in a **private/incognito window**, open `/login` and sign in with the admin from `npm run admin:create` (name, then password). The first time, the password opens only `/setup`: confirm your mobile number, or press «برنامهٔ کدساز را فعال می‌کنم», scan the QR code with your authenticator app, save the backup codes, and type the 6-digit code.
5. **Review:** in «درخواست‌های همکاری», open the technician, press «شروع بررسی», look at the document («مشاهده»), record the interview, then «تأیید» — or try «درخواست اطلاعات بیشتر» / «رد». «تأیید» signs the person out everywhere; the next sign-in, with the password and a code, opens the work pages.
6. **Back as technician:** refresh — you land on the request queue (`/dashboard/tech`). The status «تأیید شد — مدارک توسط مدیر بررسی شد» is on «وضعیت همکاری» (`/dashboard/apply`). The top bar now reads «پشتیبان پی‌سی · داشبورد · {your name}».

## 3b. Website → queue → website (S4–S5)

1. **Online badge:** open the website. The badge at the top says «۰ آنلاین» (red). As an approved technician, open «صف درخواست‌ها» in the portal and press «در دسترس هستم». Refresh the website: «۱ آنلاین» (green). Press «در دسترس نیستم», sign out, or close the portal page (after 2 minutes) and it goes back. If the API is stopped, the badge is grey «وضعیت در دسترس نیست».
2. **Remote request:** on the website press «ثبت درخواست ریموت», fill in the form (use a made-up name and a mobile like `09120000000`), tick the consent box and press «ثبت درخواست». You get a tracking code such as `PC-7K3QX9`.
3. **Booking:** «رزرو نوبت حضوری» → choose a service and «کجا بررسی شود؟» (office or a technician visit in Tehran — then the address is required) → a date → contact details → «ثبت درخواست ✓».
4. **Technician:** the requests appear in the portal queue as **summaries only** — no customer name, mobile or address, and long numbers appear as «•••». Press «برداشتن»: now you see the contact. Try «شروع کار», «منتظر مشتری», «ارجاع به کارشناس ارشد», «ثبت نوبت حضوری», and «تمام شد» with a note for the customer. Only one request can be active at a time.
5. **Tracking:** on the website open «پیگیری درخواست», enter the code and the last 4 digits of the mobile: you see the status («تمام شد»), the steps and the technician's note.
6. **Server down:** stop the API (window 1) and submit the form again: the website shows «الان نمی‌توانیم درخواستت را ثبت کنیم…», keeps what you typed and shows no success.
7. As admin, «درخواست‌های مشتری» lists every request, highlights ones waiting 15+ minutes, and lets you assign, return to the queue, or cancel.

**Sample data instead:** `npm run seed:demo` (inside `backend`) creates 3 sample technicians (one senior) and 9 sample requests, all labelled «نمونهٔ آزمایشی», and prints **one password** for the sample technicians (emails `tech1@sample.poshtiban.test`, `tech2@…`, `senior@…`; `senior@…` sees the «ارجاع‌شده‌ها» tab). Remove everything with `npm run seed:demo -- --remove`. It refuses to run when `NODE_ENV=production`.

## 3c. Customer panel (Part B)

Every request from the website now needs a customer who has proved their mobile with an SMS code. **No SMS is sent while testing:** the code appears in the admin page «پیام‌های آزمایشی» (sign in as admin, open it, take the newest 6-digit code for that number).

1. **First request:** on the website submit the remote form (or the booking). A window «تأیید شمارهٔ موبایل» asks for the 6-digit code. Read it in «پیام‌های آزمایشی» (admin, private window), type it, press «تأیید و ارسال درخواست». You get the tracking code and the line «پنل تو آماده است…».
2. **Panel:** open `http://127.0.0.1:5173/dashboard/my`. You are already signed in (same browser): the list «درخواست‌ها» shows the request. Open it to see the status, the technician's public note, the history, and to add «یادداشت برای کارشناس». «لغو» appears only while the request is still «new» (nobody has taken it).
3. **Second request:** submit another one on the website. The phone field is locked to your number and **no code is asked**. In the portal the same works from «درخواست جدید» (`/dashboard/my/new`).
4. **Other browser or after sign-out:** at `/login` type the number, then the code.
5. **My info** (`/dashboard/my/info`): name, preferred contact, address, saved devices, and «حذف حساب» (deletes the account and devices; requests are erased on the usual 12-month schedule).
6. A worker's number works on the website too, for their own requests. The portal then asks for the password as well: an SMS code alone never opens a work page. Limits: one code per number per minute, 3 per number per hour, 30 per address per hour.

Try also: wrong codes, a `.svg` renamed to `.png` (refused), on-site work (needs three more documents and a service area), withdrawing, and «گزارش فعالیت» (every action is listed and can't be edited).

## 3d. Technician account, change requests and leave (Part T)

There is one sign-in page, `/login`, for everybody: a mobile number (then an SMS code, or the password), a username or an email (then the password). Workers always need a second step: the code of their authenticator app, a backup code, or an SMS code; an owner only the app or a backup code. The old addresses `/signin` and `/dashboard/my/signin` lead there.

**«اطلاعات من»** (menu; `/dashboard/my/info`; the same page for technicians and admins, without the work profile and change requests for admins):

1. **Username:** type a new one and press «ذخیرهٔ نام کاربری». Taken, reserved or invalid names are refused. Technicians who signed up before this part create theirs here.
2. **Email and mobile:** a 6-digit code goes to the new address or number (5 minutes, 5 tries) — in testing it appears in the yellow «پیام‌های آزمایشی» box or the admin outbox page. After an email change a notice goes to the old address. A number already used by another account (checked only after the right code is typed) is refused with «این شماره به حساب دیگری وصل است. اگر مال توست، با پشتیبانی تماس بگیر.»; if no code arrives within 2 minutes the page suggests contacting support.
3. **Password:** current password, then the new one (12+ characters).
4. **Work profile** (approved technicians): skills, tools, on-site area and working hours can be edited directly.
5. **Name and documents** cannot be edited by the technician. Use «درخواست اصلاح»: pick «نام» or a document type, write a note (required, up to 1000 characters), attach a JPG or PNG photo (required for documents, optional for a name). One open request per subject; «پس گرفتن» withdraws it.

**Admin — «درخواست‌های اصلاح»** (`/dashboard/office/change-requests`): open requests first. The detail shows the current value or document next to the new one. «تأیید» applies it (a new name is saved on the account, a new document replaces the old one and the old file is deleted); «رد» needs a reason and deletes the uploaded file. The technician sees the result in «اطلاعات من». Every step is in «گزارش فعالیت».

**Leave — technician «مرخصی»** (`/dashboard/tech/leave`): date, start time, number of hours (1–10), optional reason (300 characters). **Times are Tehran time.** A request in the past is refused. «لغو» works on a waiting request, or an approved one that has not started. While approved leave is running the technician cannot switch to «در دسترس هستم» and is not counted in the website's online badge. To finish a running leave early, press «درخواست پایان مرخصی» (optional reason); the page shows «در انتظار تأیید», then «پایان زودتر تأیید شد» with the new end time (the technician can switch to «در دسترس هستم» at once) or «درخواست پایان رد شد» with the reason (it may be asked again).

**Leave — admin «مرخصی‌ها»** (`/dashboard/office/leave`): waiting requests first, each with any approved leave of other technicians that overlaps. «تأیید», or «رد» with a reason (required). Both are audited. A running leave with an end request is listed with the waiting ones and shows the request (time and reason) with «تأیید پایان» or «رد» (reason required); approving ends the leave at that moment.

## 3e. Search (Part S)

Search boxes (placeholder «جستجو…») are on the admin lists «درخواست‌های مشتری» (`/dashboard/office/requests`), «درخواست‌های همکاری» (`/dashboard/office/applications`) and «گزارش فعالیت» (`/dashboard/office/audit`), and as in-page filters on the customer's «درخواست‌ها», the technician queue, «درخواست‌های اصلاح» and «مرخصی‌ها».

- **What you can type:** part of a name, email, username, request code or mobile number, in Persian or Latin letters and in Persian, Arabic or Latin digits (Arabic «ي» and «ك» match Persian «ی» and «ک»; upper and lower case are the same). Several words (up to 5) all have to match, in any order. Minimum: 2 letters; digits only need 4 or more.
- **Typos:** if nothing matches exactly and every word has 3+ letters, the list shows near matches under «نتیجه‌ای دقیقاً پیدا نشد؛ این‌ها نزدیک‌اند:» (no highlighting). Matches found are marked in colour. «بیشتر» loads the next 50.
- **Admin requests / applications:** the search covers the request code, the customer's name, mobile and username (requests) or name, email, username and mobile (applications). The mobile number is not shown in the table, so a match by number appears without a mark.
- **Activity log:** pick a person (a list that searches by name or username), an action, and «از تاریخ» / «تا تاریخ» (Tehran dates).
- **Privacy:** what you type is sent in the request body, never in the address, and is kept only in this browser tab (cleared on sign-out). The address holds only filters such as the status. Nothing you search for is written to server logs or statistics. «پاک کردن» or Esc empties the box.
- **Check by hand:** sign in as admin → `/dashboard/office/requests` → type part of a customer's name → the row appears with the match marked → type the last digits of the mobile (try Persian digits too) → the same row → refresh the page: the text is still there; open the same page in a new tab: the box is empty.

## 3f. Money: credits, jobs, disputes (money projects 1–2)

Locally purchases go through a fake gateway page (`PAYMENT_GATEWAY=fake`, the default): it has two links, «پرداخت موفق» and «لغو», instead of a bank.

1. **Buy credits (customer):** `/dashboard/my/credits` («اعتبار من») → pick a pack or type an amount → «پرداخت با زرین‌پال» → «پرداخت موفق» on the fake page → back on «اعتبار من» the balance has grown.
2. **A remote job:** the customer chooses up to ten services or «نمی‌دانم، بررسی کنید» on the form; nothing is held yet → a technician claims the request, sends the chosen services with «فرستادن قیمت» (the customer can add more during the job) → on the request page, «شروع بررسی رایگان» with the remote-tool device ID (once per phone and per device) → «فرستادن قیمت» from the price list or a custom amount with a reason → more services can be added the same way, up to ten → the customer sees them on their request page, ticks what they want (first job 50% off, at most 60 credits in total) and accepts → the technician presses «انجام شد» or «انجام نشد» on each service («انجام نشد» gives its credits back) → when none is left, the customer gets one SMS → the customer presses «تأیید», or the hourly check charges it 48 hours after the SMS. Closing the request («تمام شد», with a note) is its own step, after every service has a result.
3. **A technician visit:** booking a visit from the website holds 50 credits (not enough credit refuses the booking). The technician presses «کارشناس رسید» or «مشتری نبود» (the fee is kept). On site the customer can pay with credits or «پرداخت مستقیم به کارشناس»; paid directly, the technician owes 15% («بدهی به شرکت» on their home page).
4. **Disputes:** the customer has 48 hours after being told to press «اعتراض» on a service (and for one paid directly that ended «انجام نشد» or cancelled). Whoever has the job «تصمیم دربارهٔ اعتراض» decides on «اعتراض‌ها»; approval gives the credits back, or a refund the customer can cash out.
5. **Cash-out:** refunded credit can be cashed out to a Sheba number on «اعتبار من»; one person prepares, another approves, and whoever approved doesn't record the bank transfer.
6. **A gift code:** somebody with «ساخت کد هدیه» (growth) makes it on «کدها»; somebody else with «شروع کد هدیه» (finance) starts it. A customer types it above the packs on «اعتبار من», or opens `/dashboard/my/credits?code=THECODE`, sees the extra credits beside each pack and pays the same price. One use per mobile number; monthly plans don't take codes.
7. **Finance pages:** «مالی» in the admin menu (each page only for those who have its job): پرداخت‌ها، اعتبار مشتری‌ها، اصلاح اعتبار، برداشت‌ها، فهرست قیمت، اعتراض‌ها، کارهای پرداخت‌شده، بدهی کارشناس‌ها.

The numbers (visit fee, 48 hours, 50%, 15%, cash-out limit) are settings; an admin changes them on «تنظیمات».

## 4. Useful commands

| Command (inside `backend`) | What it does |
|---|---|
| `npm test` | Backend checks on the test database (expected: `# fail 0`) |
| `npm run seed:demo` / `npm run seed:demo -- --remove` | Add / remove labelled sample technicians and requests |
| `npm run retention:run` | Deletes documents past their retention period and erases customer details 12 months after a request closed (also runs at start and daily) |
| `npm run admin:create` | Adds an admin from the terminal |

| Command (inside `portal`) | What it does |
|---|---|
| `npm test` | Portal unit checks |
| `npm run dev` | The portal for local use, with the test messages (section 2) |
| `npm run preview` | The built portal as it will be online: no test messages, so no SMS codes |

Automated end-to-end check (needs Python with Playwright, as for the site audit, and all three windows running): `python tools/portal_smoke.py`. It goes from a first sign-in with a mobile number, the name page and an application to approval, then the account page (changing the username), an hourly leave request for tomorrow approved by the admin on «مرخصی‌ها» (with an accessibility scan of the new pages), and on to a website request (through the code popup, reading the code from the test messages), the customer panel (note, no «لغو» while in progress, a second request without a code, a device, code sign-in), claim, «تمام شد» on the website's tracking page, the «server down» case, signing in again by the new username, the money steps (buying credit, a price, accept, done, confirm, a dispute and its refund), and typing part of the customer's name and the last digits of the mobile (Latin and Persian) into the search box on «درخواست‌های مشتری» (marked match, nothing of the query in the address, accessibility scan with a query typed). It creates throwaway accounts ending in `@smoke.example.test`, a throwaway customer number and test requests in the development database.

Each run uses **3 of the 30 codes per address per hour** (technician, website popup, portal sign-in) and **one of the 20 started applications per address per day**. If a run stops at a code step with «تعداد درخواست کد زیاد شد», restart the API (window 1): that counter is in memory. The counter of applications is in the database: set `TECHNICIAN_SIGNUPS_PER_IP_PER_DAY=1000` in `backend/.env` if you need more runs in a day. The run waits up to a minute before the last sign-in, because one number gets one code a minute. `--check` also scans every portal screen for accessibility and phone layout.

## 5. What is simulated or not included yet

- Email and SMS are **not sent**; they are stored as test messages. Real delivery needs a provider (later).
- Document review proves only that documents look consistent; it is **not** an official identity check.
- The terms, privacy notice and code of conduct are **drafts** for your approval and legal review (`policies\*.fa.md`).
- The website reaches the API only through the local preview server (`127.0.0.1:8899`). Rate limits count all website visitors as one address there (the preview server is the only client the API sees); real hosting needs a trusted proxy setting (S6 hosting notes).
- No real SMS: customer codes are also written as test messages (development only) and no SMS provider is connected. A provider needs your approval and a purchase ([`future-hosting.md`](future-hosting.md) H-4).
- Customer sessions last 7 days of use, like staff sessions (renewed while used), not 30 days as the spec's example said.
- Locally one sign-in covers the website and the portal, because browsers share cookies between ports on `127.0.0.1`. Online they are two addresses with a sign-in each; a customer who is signed in on the website gets into the portal by a one-time ticket (`GET /api/portal-link/start` on the portal's address, `GET /api/portal-link` on the website's; one use, one minute, customers only), and signing out on one signs out both, also for a customer with a second step. When the ticket doesn't work and a customer is signed in on the portal, the portal asks first whether to go on with that account. To see that locally, start the API with `BETTER_AUTH_URL=http://localhost:3000` and `TRUSTED_ORIGINS=http://localhost:8899,http://127.0.0.1:8899,http://127.0.0.1:5173`, and open the website at `http://localhost:8899` ([`future-hosting.md`](future-hosting.md) §3).
- Everybody has their own requests, credits and details under `/dashboard/my`. The menu shows only what the person may open; any other address says «به این بخش دسترسی نداری.». Addresses from before the one dashboard (`/customer/…`, `/technician/…`, `/admin/…`, `/apply`) lead to the new ones.
- Part T: a national ID **number** is never stored (only the document image); the name and documents change only through a change request; leave times are Tehran time (fixed +03:30).
- The wallet/credits simulator was deleted from the public site (S-15).
- **Payments:** locally a fake gateway page stands in for Zarinpal; no real money moves. Cash-outs to a bank account are paid by hand and only recorded here. Online the API refuses to start until `PAYMENT_GATEWAY=zarinpal` and a merchant code are set ([`launch.md`](launch.md)).
