# Manual test checklist (S6)

Tick each line on **your own Windows computer**. Persian version: [`manual-test.fa.md`](manual-test.fa.md). Use made-up names and mobiles like `09120000000`, and only the sample documents in `backend\fixtures\synthetic\`, never real ID papers. If a line doesn't match, write down the step number and what you saw.

## A. Install (once, about 30 minutes)

- [ ] A1. Follow [`setup-windows.md`](setup-windows.md) §1–§8. → `npm test` ends with `# fail 0`; the first admin can sign in and switch on TOTP.
- [ ] A2. Follow [`portal.md`](portal.md) §1–§2 and start the three windows ([`operations.md`](operations.md) §2). → The portal opens at `http://127.0.0.1:5173`, the website at `http://127.0.0.1:8899`.

## B. Website on its own

- [ ] B1. Open the website. → The badge at the top says «۰ آنلاین» (red).
- [ ] B2. Stop window 1 (API) and refresh. → Badge is grey «وضعیت در دسترس نیست».
- [ ] B3. Still without the API: «ثبت درخواست ریموت» → fill everything → «ثبت درخواست». → Red text «الان نمی‌توانیم درخواستت را ثبت کنیم…»; what you typed is still there; no "registered" screen.
- [ ] B4. Start window 1 again, press «ثبت درخواست» again. → «درخواستت ثبت شد» with a code like `PC-7K3QX9`. Write the code down.
- [ ] B5. Light/dark: switch the theme and open the remote form, booking and tracking on a phone too. → Everything readable; nothing is cut off at the sides.

## C. Technician

- [ ] C1. Sign up a technician in the portal and finish the application ([`portal.md`](portal.md) §3, steps 1–3).
- [ ] C2. As admin, approve it (§3, steps 4–5). → The technician sees «تأیید شد — مدارک توسط مدیر بررسی شد»; nowhere does it say "identity verified".
- [ ] C3. As the technician, open «صف درخواست‌ها». → The box says «در دسترس نیستی…» (away is the default).
- [ ] C4. Press «در دسترس هستم», refresh the website. → Badge «۱ آنلاین» (green).
- [ ] C5. The request from B4 is in the queue. → You see code, type, problem; **no** name, mobile or address.
- [ ] C6. «برداشتن» → now you see the customer's name and mobile. Try «شروع کار», then «تمام شد» with a note for the customer.
- [ ] C7. Sign out of the portal, refresh the website. → Badge back to «۰ آنلاین».

## D. Customer follow-up

- [ ] D1. Website → «پیگیری درخواست» → the code from B4 and the last 4 digits of its mobile. → «تمام شد», the four steps green, your note under «یادداشت کارشناس».
- [ ] D2. Same code with wrong digits. → «درخواستی پیدا نشد».
- [ ] D3. Booking: «رزرو نوبت حضوری» → a service → «کارشناس پیش من بیاید» without an address → continue to the end → «ثبت درخواست ✓». → It goes back to step 1 and asks for the address.
- [ ] D4. Add an address and finish. → «درخواستت ثبت شد» and «کارشناس برای قطعی کردن زمان و نشانی با تو تماس می‌گیرد.»; the checklist said «قبل از آمدن کارشناس:».
- [ ] D5. Booking with «دستگاه را به دفتر می‌آورم». → Success says «…تا آن موقع لطفاً به دفتر نیا.» and shows the office address.

## E. Admin

- [ ] E1. «درخواست‌های مشتری» lists B4 and D4; a request left 15+ minutes is highlighted.
- [ ] E2. Open D4: «سپردن» it to the technician, then «برگرداندن به صف», then «لغو» with a reason.
- [ ] E3. «گزارش فعالیت» shows sign-ins, approvals, request moves and document views.
- [ ] E4. As the technician, type `http://127.0.0.1:5173/admin` in the address bar. → You are sent back to your own page; admin pages never open.

## F. Backup

- [ ] F1. Make a backup ([`operations.md`](operations.md) §5). → Two files: `db-….dump` and `documents-….zip`.
- [ ] F2. (Optional, with care) Restore it into a **separate** test database first: `createdb -U poshtiban poshtiban_restore_check`, then `pg_restore -d poshtiban_restore_check --no-owner` the dump. → No errors. Delete it afterwards with `dropdb -U poshtiban poshtiban_restore_check`.

## G. Clean-up

- [ ] G1. If you used `seed:demo`: `npm run seed:demo -- --remove`.
- [ ] G2. Tell me which steps failed (step number + what you saw).
