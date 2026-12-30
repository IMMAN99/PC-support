# Manual test checklist (S6)

Tick each line on **your own Windows computer**. Persian version: [`manual-test.fa.md`](manual-test.fa.md). Use made-up names and mobiles like `09120000000`, and only the sample documents in `backend\fixtures\synthetic\`, never real ID papers. If a line doesn't match, write down the step number and what you saw.

## A. Install (once, about 30 minutes)

- [ ] A1. Follow [`setup-windows.md`](setup-windows.md) §1–§8 (on a Mac or Linux computer: [`setup-macos.md`](setup-macos.md) / [`setup-linux.md`](setup-linux.md)). → `npm test` ends with `# fail 0`; the first admin can sign in and switch on TOTP.
- [ ] A2. Follow [`portal.md`](portal.md) §1–§2 and start the three windows ([`operations.md`](operations.md) §2; the portal with `npm run dev`, or the SMS codes never appear). → The portal opens at `http://127.0.0.1:5173`, the website at `http://127.0.0.1:8899`.

## B. Website on its own

- [ ] B1. Open the website. → The badge at the top says «۰ آنلاین» (red).
- [ ] B2. Stop window 1 (API) and refresh. → Badge is grey «وضعیت در دسترس نیست».
- [ ] B3. Still without the API: «ثبت درخواست ریموت» → fill everything → «ثبت درخواست». → The code window «تأیید شمارهٔ موبایل» opens and shows red text «الان نمی‌توانیم درخواستت را ثبت کنیم…» (close it with «شماره را اشتباه زدم»); what you typed is still there; no "registered" screen.
- [ ] B4. Start window 1 again, press «ثبت درخواست» again. The code window asks for the SMS code: read it in the admin page «پیام‌های آزمایشی» (nothing is really sent) and type it. → «درخواستت ثبت شد» with a code like `PC-7K3QX9`. Write the code down.
- [ ] B5. Light/dark: switch the theme and open the remote form, booking and tracking on a phone too. → Everything readable; nothing is cut off at the sides.

## C. Technician

- [ ] C1. Open «همکاری با ما» in the footer, sign in with a mobile number and finish the application ([`portal.md`](portal.md) §3, steps 1–3).
- [ ] C2. As admin, approve it (§3, steps 4–5). → The technician sees «تأیید شد — مدارک توسط مدیر بررسی شد»; nowhere does it say "identity verified".
- [ ] C3. As the technician, open «صف درخواست‌ها». → The box says «در دسترس نیستی…» (away is the default).
- [ ] C4. Press «در دسترس هستم», refresh the website. → Badge «۱ آنلاین» (green).
- [ ] C5. The request from B4 is in the queue. → You see code, type, problem; **no** name, mobile or address.
- [ ] C6. «برداشتن» → now you see the customer's name and mobile. Try «شروع کار», then «تمام شد» with a note for the customer.
- [ ] C7. Sign out of the portal, refresh the website. → Badge back to «۰ آنلاین».

## D. Customer follow-up

- [ ] D1. Website → «پیگیری درخواست» → the code from B4 and the last 4 digits of its mobile. → «تمام شد», the four steps green, your note under «یادداشت کارشناس».
- [ ] D2. Same code with wrong digits. → «درخواستی پیدا نشد».
- [ ] D3. Booking: «رزرو نوبت حضوری» → a service → «کارشناس پیش من بیاید» without an address → «ادامه: انتخاب زمان». → It stays there and asks for the address.
- [ ] D4. Signed out, add an address and press «ادامه». → «برای ادامه وارد شو»; type the mobile, «ارسال کد», then the code. → Without credit: «۵۰ اعتبار لازم است. تو ۰ داری و ۵۰ کم داری.» «خرید اعتبار» opens the buy page in a new tab with 50 filled in. Buy as in J1 and come back to the first tab. → «اعتبار تو ۵۰ است؛ کافی است.» and «ادامه» opens the calendar. Send. → «درخواستت ثبت شد» and «کارشناس برای قطعی کردن زمان و نشانی با تو تماس می‌گیرد.»; the checklist said «قبل از آمدن کارشناس:».
- [ ] D5. Booking with «دستگاه را به دفتر می‌آورم». → Success says «…تا آن موقع لطفاً به دفتر نیا.» and shows the office address.

## E. Admin

- [ ] E1. «درخواست‌های مشتری» lists B4 and D4; a request left 15+ minutes is highlighted.
- [ ] E2. Open D4: «سپردن» it to the technician, then «برگرداندن به صف», then «لغو» with a reason.
- [ ] E3. «گزارش فعالیت» shows sign-ins, approvals, request moves and document views.
- [ ] E4. As the technician, type `http://127.0.0.1:5173/dashboard/office` in the address bar. → You see «به این بخش دسترسی نداری.»; admin pages never open.

## H. Customer panel (Part B)

Use the same mobile as in B4. Codes are read in the admin page «پیام‌های آزمایشی».

- [ ] H1. After B4, open `http://127.0.0.1:5173/dashboard/my`. → You are already signed in; «درخواست‌ها» lists the B4 request with its code and status. (If you did B4 in another browser, sign in at `/login` with the number and a new code.)
- [ ] H2. Open the request, write a short «یادداشت برای کارشناس» and save. → It shows as «یادداشت تو: …». As the technician (C6) you see «مشتری: …» in its history.
- [ ] H3. While the request is «new» you see «لغو»; once a technician took it (C6) there is no «لغو». On a new request press «لغو» and confirm. → Status «لغو شد».
- [ ] H4. Website → send another request. → **No code is asked**; the phone field is locked to your number and the line «با شمارهٔ … وارد شده‌ای ·» shows. Press «خروج»; the field opens again.
- [ ] H5. Wrong code: send a request while signed out and type a wrong code. → «کد درست نیست یا وقتش تمام شده؛ دوباره امتحان کن.»; your form is still filled. Asking for a second code within a minute, or more than 3 codes for one number in an hour → «تعداد درخواست کد زیاد شد؛ کمی بعد دوباره امتحان کن.»
- [ ] H6. Try the technician's or admin's own mobile as the customer number. → No code appears in «پیام‌های آزمایشی», and any code you type gets «کد درست نیست یا وقتش تمام شده؛ دوباره امتحان کن.» (staff numbers can't sign in as customers).
- [ ] H7. «اطلاعات من»: change the name, add a device (name + connection ID), edit it, delete it.
- [ ] H8. «حذف حساب» → confirm. (Cancel or finish D4 first: while credits are held for a job, the account can't be deleted.) → You are sent to the customer sign-in; the old request pages no longer open. Sign in again with a new code: an empty panel.

## J. Money (fake payment page, no real money)

Sign in as the customer, the technician and the admin in three separate browser windows (normal, private, another browser).

- [ ] J1. Customer: «اعتبار من» → 60 credits → «پرداخت با زرین‌پال» → on the test page «پرداخت موفق». → «پرداخت انجام شد…» and the balance is 60 higher.
- [ ] J2. Customer: send a remote request («درخواست جدید») with «نمی‌دانم، بررسی کنید». In-person services are locked there. Then once more with two services, one of them twice: the total is right and nothing is taken yet. Technician: «برداشتن» → under «هزینه» choose «مبلغ دلخواه», 40 credits and a reason → «فرستادن قیمت». → The customer sees the price; on a first job the total is 20 («۵۰٪ تخفیف اولین درخواست»).
- [ ] J3. Customer: «قبول و نگه‌داشتن اعتبار». → «اعتبار نگه داشته شد…»; «اعتبار من» shows it under «نگه‌داشته برای کارها».
- [ ] J4. Technician: refresh, press «انجام شد» beside the service, then «تمام شد» with a note to close the request. Customer: refresh, press «تأیید». → «پرداخت شد.»; the balance is lower by the price.
- [ ] J5. Customer: «اعتراض» → a reason → «ثبت اعتراض». Admin: «اعتراض‌ها» → «پذیرفتن» → a note → «ثبت تصمیم». → The customer's request says «اعتراض پذیرفته شد و اعتبار برگشت.» and the balance is back.

## I. Website redesign (W2): checks only you can do

These need your own devices and your eyes; the automated results are in the PR description. Persian is the default; do each line in Persian (`/`) and English (`/?lang=en`), light and dark, unless the line says otherwise. Write *visible* / *not visible* or *ok* / *not ok* with the device, browser version and date.

- [ ] I1. Keyboard walk: press Tab from the top of the page to the footer, then Shift+Tab back. → Every focused control shows a clear two-colour ring that nothing covers (header, cookie banner, chat button); the skip link works; Esc closes each window and focus returns to the control that opened it.
- [ ] I2. Focus items the tests could not decide (the list is in the PR description: for each, a screenshot at 100% and at 200% zoom). → Record *visible* or *not visible* for each.
- [ ] I3. Windows contrast theme (FC-02): Settings → Accessibility → Contrast themes → Aquatic or Night sky, in Edge or Chrome. Tab through the header, the hero, one window and the cookie banner. → A focus indicator is visible on every control; take screenshots.
- [ ] I4. Screen reader: NVDA on Windows (and VoiceOver on a Mac or iPhone if you have one), in Persian and in English. → The page language is read correctly after switching; the help cards, the menu, the language and theme buttons say their state; toasts are read once; windows announce their title.
- [ ] I5. Real phone: swipe the row of four "ways to get help" cards. → The cards slide, the dots follow, the page itself never scrolls sideways.
- [ ] I6. Safari, Edge and Firefox on your devices: open the site, switch language and theme, open the phone menu at 375 px (or on the phone). → Same layout as Chrome; header fits; no text cut off.
- [ ] I7. AnyDesk and DorsanDesk links: click each in the remote-support section. → A new tab opens at `https://anydesk.com/en/all-platforms` and `https://dorsandesk.ir/`; write down the final address.
- [ ] I8. Slow network: on mobile data (or Slow 4G in the browser), open `/` and `/?lang=en`. → Persian text appears quickly; English never flashes Persian first; if English takes over 3 seconds, the slim retry bar shows under the header and the page stays Persian.
- [ ] I9. Look: compare the screenshots of every section (375 and 1440 px, Persian and English, light and dark) with Direction D. → Write your decision per section.
- [ ] I10. English text: read it through. → Approve it, or write the changes. Launch only when the number of `draft` strings in `tools/i18n_copy_status.json` is 0 (it is not yet).
- [ ] I11. Real server: after the first deploy with Caddy, open a wrong address and stop the API for a moment. → The 404 and 50x pages show in your language, with the real status codes (404 and 502/503).
- [ ] I12. AI refusal with a real Anthropic key (yours, entered in AI settings, never pasted into a chat): ask something the model refuses. → The site shows the safety message, not a technical error, and does not retry or switch to another answer.

## F. Backup

- [ ] F1. Make a backup ([`operations.md`](operations.md) §5). → Two files: `db-….dump` and `documents-….zip`.
- [ ] F2. (Optional, with care) Restore it into a **separate** test database first: `createdb -U poshtiban poshtiban_restore_check`, then `pg_restore -d poshtiban_restore_check --no-owner` the dump. → No errors. Delete it afterwards with `dropdb -U poshtiban poshtiban_restore_check`.

## G. Clean-up

- [ ] G1. If you used `seed:demo`: `npm run seed:demo -- --remove`.
- [ ] G2. Tell me which steps failed (step number + what you saw).
