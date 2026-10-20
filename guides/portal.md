# Technician and admin portal (S3–S4)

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

## 2. Start (two PowerShell windows)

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

Open `http://127.0.0.1:5173`. Stop either one with **Ctrl + C**.

## 3. Try the whole flow (about 10 minutes)

Use the sample documents in `backend\fixtures\synthetic\` — they are clearly marked «نمونهٔ آزمایشی». **Do not upload real ID documents** while this is a prototype.

1. **Technician sign-up:** open `/signup`, fill in name, email and a password of 12+ characters, tick both boxes, press «ساخت حساب».
2. **Verify:** on the next page, the yellow «پیام‌های آزمایشی» box shows the email link — click it. Then type a mobile number (Persian or Latin digits), press «فرستادن کد», and type the 6-digit code that appears in the yellow box.
3. **Application:** tick skills and a tool, enter years of experience, save; upload `national-id-sample.png` as «کارت ملی»; tick the code of conduct and press «ثبت پذیرش»; press «ارسال درخواست».
4. **Admin:** in a **private/incognito window**, open `/signin` and sign in with the admin from `npm run admin:create`. The first time, you are sent to the TOTP page: enter your password, scan the QR code with your authenticator app, save the backup codes, and type the 6-digit code.
5. **Review:** in «درخواست‌های همکاری», open the technician, press «شروع بررسی», look at the document («مشاهده»), record the interview, then «تأیید» — or try «درخواست اطلاعات بیشتر» / «رد».
6. **Back as technician:** refresh — the status says «تأیید شد — مدارک توسط مدیر بررسی شد», and «رفتن به صف درخواست‌ها» opens the request queue.

## 3b. Customer requests and the queue (S4)

The public website is connected in S5. Until then, try the queue with sample data:

```powershell
cd backend
npm run seed:demo
```

It creates 3 sample technicians (one senior) and 9 sample requests, all labelled «نمونهٔ آزمایشی», and prints **one password** for the sample technicians (emails `tech1@sample.poshtiban.test`, `tech2@…`, `senior@…`). Remove everything with `npm run seed:demo -- --remove`. It refuses to run when `NODE_ENV=production`.

1. Sign in as `tech1@sample.poshtiban.test`: the queue shows **summaries only** — no customer name, mobile or address, and long numbers appear as «•••».
2. Press «برداشتن» on a request: now you see the customer's contact. Try «شروع کار», «منتظر مشتری», «ارجاع به کارشناس ارشد», «ثبت نوبت حضوری», «تمام شد». Only one request can be active at a time.
3. Sign in as `senior@…` to see the «ارجاع‌شده‌ها» tab.
4. As admin, «درخواست‌های مشتری» lists every request, highlights ones waiting 15+ minutes, and lets you assign, return to the queue, or cancel.

Try also: wrong codes, a `.svg` renamed to `.png` (refused), on-site work (needs three more documents and a service area), withdrawing, and «گزارش فعالیت» (every action is listed and can't be edited).

## 4. Useful commands

| Command (inside `backend`) | What it does |
|---|---|
| `npm test` | Backend checks (278) on the test database |
| `npm run seed:demo` / `npm run seed:demo -- --remove` | Add / remove labelled sample technicians and requests |
| `npm run retention:run` | Deletes documents past their retention period and erases customer details 12 months after a request closed (also runs at start and daily) |
| `npm run admin:create` | Adds an admin from the terminal |

| Command (inside `portal`) | What it does |
|---|---|
| `npm test` | Portal unit checks |
| `npm run dev` | Development server with live reload (instead of build + preview) |

Automated end-to-end check (needs Python with Playwright, as for the site audit, and both servers running): `python tools/portal_smoke.py`. It creates throwaway accounts ending in `@smoke.example.test` in the development database.

## 5. What is simulated or not included yet

- Email and SMS are **not sent**; they are stored as test messages. Real delivery needs a provider (later).
- Document review proves only that documents look consistent; it is **not** an official identity check.
- The terms, privacy notice and code of conduct are **drafts** for your approval and legal review (`policies\*.fa.md`).
- The public website's forms and tracking page are connected in S5; until then requests come from `seed:demo` or the API.
