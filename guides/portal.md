# Technician and admin portal + connected website (S3–S5)

The portal is a Persian, right-to-left web app for technicians (sign-up and application) and admins (review). It runs **on your computer only** at `http://127.0.0.1:5173` and talks to the API at `http://127.0.0.1:3000`. Nothing is published, and no SMS or email is sent: codes and links appear as «پیام‌های آزمایشی» ("test messages").

## 1. One-time set-up

Finish [`setup-windows.md`](setup-windows.md) first (Node.js, PostgreSQL, `backend\.env`, `npm run db:migrate`, first admin). Then, in PowerShell in the project folder:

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
npm run preview
```

Window 3 — the public website (S5). It forwards the website's three public API calls to the API in window 1:

```powershell
python tools\ops\assemble_offline.py
python tools\ops\preview_server.py
```

Open the portal at `http://127.0.0.1:5173` and the website at `http://127.0.0.1:8899`. Stop any of them with **Ctrl + C**.

## 3. Try the whole flow (about 10 minutes)

Use the sample documents in `backend\fixtures\synthetic\` — they are clearly marked «نمونهٔ آزمایشی». **Do not upload real ID documents** while this is a prototype.

1. **Technician sign-up:** open `/signup`, fill in name, email and a password of 12+ characters, tick both boxes, press «ساخت حساب».
2. **Verify:** on the next page, the yellow «پیام‌های آزمایشی» box shows the email link — click it. Then type a mobile number (Persian or Latin digits), press «فرستادن کد», and type the 6-digit code that appears in the yellow box.
3. **Application:** tick skills and a tool, enter years of experience, save; upload `national-id-sample.png` as «کارت ملی»; tick the code of conduct and press «ثبت پذیرش»; press «ارسال درخواست».
4. **Admin:** in a **private/incognito window**, open `/signin` and sign in with the admin from `npm run admin:create`. The first time, you are sent to the TOTP page: enter your password, scan the QR code with your authenticator app, save the backup codes, and type the 6-digit code.
5. **Review:** in «درخواست‌های همکاری», open the technician, press «شروع بررسی», look at the document («مشاهده»), record the interview, then «تأیید» — or try «درخواست اطلاعات بیشتر» / «رد».
6. **Back as technician:** refresh — the status says «تأیید شد — مدارک توسط مدیر بررسی شد», and «رفتن به صف درخواست‌ها» opens the request queue.

## 3b. Website → queue → website (S4–S5)

1. **Online badge:** open the website. The badge at the top says «۰ آنلاین» (red). As an approved technician, open «صف درخواست‌ها» in the portal and press «در دسترس هستم». Refresh the website: «۱ آنلاین» (green). Press «در دسترس نیستم», sign out, or close the portal page (after 2 minutes) and it goes back. If the API is stopped, the badge is grey «وضعیت در دسترس نیست».
2. **Remote request:** on the website press «ثبت درخواست ریموت», fill in the form (use a made-up name and a mobile like `09120000000`), tick the consent box and press «ثبت درخواست». You get a tracking code such as `PC-7K3QX9`.
3. **Booking:** «رزرو نوبت حضوری» → choose a service and «کجا بررسی شود؟» (office or a technician visit in Tehran — then the address is required) → a date → contact details → «ثبت درخواست ✓».
4. **Technician:** the requests appear in the portal queue as **summaries only** — no customer name, mobile or address, and long numbers appear as «•••». Press «برداشتن»: now you see the contact. Try «شروع کار», «منتظر مشتری», «ارجاع به کارشناس ارشد», «ثبت نوبت حضوری», and «تمام شد» with a note for the customer. Only one request can be active at a time.
5. **Tracking:** on the website open «پیگیری درخواست», enter the code and the last 4 digits of the mobile: you see the status («تمام شد»), the steps and the technician's note.
6. **Server down:** stop the API (window 1) and submit the form again: the website shows «الان نمی‌توانیم درخواستت را ثبت کنیم…», keeps what you typed and shows no success.
7. As admin, «درخواست‌های مشتری» lists every request, highlights ones waiting 15+ minutes, and lets you assign, return to the queue, or cancel.

**Sample data instead:** `npm run seed:demo` (inside `backend`) creates 3 sample technicians (one senior) and 9 sample requests, all labelled «نمونهٔ آزمایشی», and prints **one password** for the sample technicians (emails `tech1@sample.poshtiban.test`, `tech2@…`, `senior@…`; `senior@…` sees the «ارجاع‌شده‌ها» tab). Remove everything with `npm run seed:demo -- --remove`. It refuses to run when `NODE_ENV=production`.

Try also: wrong codes, a `.svg` renamed to `.png` (refused), on-site work (needs three more documents and a service area), withdrawing, and «گزارش فعالیت» (every action is listed and can't be edited).

## 4. Useful commands

| Command (inside `backend`) | What it does |
|---|---|
| `npm test` | Backend checks (296) on the test database |
| `npm run seed:demo` / `npm run seed:demo -- --remove` | Add / remove labelled sample technicians and requests |
| `npm run retention:run` | Deletes documents past their retention period and erases customer details 12 months after a request closed (also runs at start and daily) |
| `npm run admin:create` | Adds an admin from the terminal |

| Command (inside `portal`) | What it does |
|---|---|
| `npm test` | Portal unit checks |
| `npm run dev` | Development server with live reload (instead of build + preview) |

Automated end-to-end check (needs Python with Playwright, as for the site audit, and all three windows running): `python tools/portal_smoke.py`. It goes from technician sign-up to a website request, claim, «تمام شد» on the website's tracking page, and the «server down» case. It creates throwaway accounts ending in `@smoke.example.test` and a test request in the development database.

## 5. What is simulated or not included yet

- Email and SMS are **not sent**; they are stored as test messages. Real delivery needs a provider (later).
- Document review proves only that documents look consistent; it is **not** an official identity check.
- The terms, privacy notice and code of conduct are **drafts** for your approval and legal review (`policies\*.fa.md`).
- The website reaches the API only through the local preview server (`127.0.0.1:8899`). Rate limits count all website visitors as one address there (the preview server is the only client the API sees); real hosting needs a trusted proxy setting (S6 hosting notes).
- The wallet/credits simulator stays hidden and is no longer connected to the remote form.
