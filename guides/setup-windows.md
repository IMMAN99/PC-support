# Backend setup on Windows 11 (S2–S3)

This runs the Poshtiban PC API on **your computer only** (`http://127.0.0.1:3000`). Nothing is published and nothing is sent by email or SMS.

On a Mac or a Linux computer, use [`setup-macos.md`](setup-macos.md) or [`setup-linux.md`](setup-linux.md) instead.

## 1. Install (once)

1. **Node.js 22 LTS** — download the Windows installer (`.msi`) from nodejs.org and install with the default options. Check in a new terminal: `node -v` (should show v22.12 or newer).
2. **PostgreSQL 16 or newer** — download the Windows installer from postgresql.org (EDB installer). During setup:
   - keep the port **5432**;
   - keep the installer's default **locale** (or choose `fa-IR` or `en-US`); **never** choose `C` or `POSIX` — with it,
     Persian search cannot use its index and typo matching finds nothing;
   - choose a password for the `postgres` superuser and keep it safe;
   - the Stack Builder at the end is not needed.
3. **Git for Windows** — already used for this project.

## 2. Create the databases (once)

Open **SQL Shell (psql)** from the Start menu, press Enter for the defaults, type the `postgres` password, then run (pick your own password instead of `YOUR_PASSWORD`):

```sql
CREATE ROLE poshtiban LOGIN PASSWORD 'YOUR_PASSWORD' CREATEDB;
CREATE DATABASE poshtiban_dev OWNER poshtiban;
CREATE DATABASE poshtiban_test OWNER poshtiban;
```

Do not add `LOCALE 'C'` (or `POSIX`) to these commands: the databases take the installer's locale, which supports Persian
search.

## 3. Configure (once)

In PowerShell, inside the project folder:

```powershell
cd backend
copy .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Open `backend\.env` in Notepad:
- put `YOUR_PASSWORD` in place of `CHANGE_ME` in both database lines;
- paste the printed random text after `BETTER_AUTH_SECRET=`.

## 4. Install packages, create tables, build

```powershell
npm ci
npm run db:migrate
npm run build
```

Check that the database can index Persian text for search: in **SQL Shell (psql)**, connect to `poshtiban_dev` as
`poshtiban` and run

```sql
SELECT array_length(show_trgm(U&'\0633\0627\0631\0627'), 1);
```

Expected: `5` (the Persian word is written as escapes so the console code page does not matter). If it shows nothing (NULL), the database locale is `C`/`POSIX`, and the API warns about it at start (and
refuses to start online). To see which Windows locales work on your PC, run the check script in `tools\ops` (it only
creates and deletes four temporary databases; `poshtiban_dev` and `poshtiban_test` are not changed):

```powershell
cd tools\ops
powershell -ExecutionPolicy Bypass -File .\check_trgm_windows.ps1
```

It asks for the `poshtiban` password and writes `trgm-check-result.txt` next to the script: `fa_trigrams` must be more than
0 and `startup_check_would_say` must be `OK`. Then recreate the two databases with a locale that shows `OK`, for example
(in SQL Shell as `postgres`; development data is test data):

```sql
DROP DATABASE poshtiban_dev;
DROP DATABASE poshtiban_test;
CREATE DATABASE poshtiban_dev OWNER poshtiban TEMPLATE template0 ENCODING 'UTF8' LOCALE 'en-US';
CREATE DATABASE poshtiban_test OWNER poshtiban TEMPLATE template0 ENCODING 'UTF8' LOCALE 'en-US';
```

and run `npm run db:migrate` again.

## 5. Check everything works

```powershell
npm test
```

Expected: `# fail 0` (the number of checks grows over time). The tests only touch `poshtiban_test` and `backend\storage\test-private`.

## 6. Create the first admin

```powershell
npm run admin:create
```

Type the email, a name and a password of at least 12 characters (the password is not shown while you type). The account is an admin, but **admin pages stay locked until TOTP is switched on** (step 8).

## 7. Start and stop the API

```powershell
npm start
```

Leave the window open. Check in the browser: `http://127.0.0.1:3000/api/health` shows `{"status":"ok"}`. To stop, press **Ctrl + C** in that window.

## 8. Admin sign-in with TOTP (manual check)

**Easier since S3:** use the portal instead — see [`guides/portal.md`](portal.md); signing in as admin there walks you through TOTP with a QR code. The PowerShell steps below still work. They need the API running (step 7) in another window. You need an authenticator app (for example Google Authenticator, Microsoft Authenticator or Aegis).

```powershell
$o = @{ Origin = "http://127.0.0.1:5173" }
$s = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$base = "http://127.0.0.1:3000"

# Sign in with the admin email and password from step 6: first the name, then the password
Invoke-RestMethod "$base/api/auth/login/start" -Method Post -WebSession $s -Headers $o -ContentType "application/json" -Body (@{ name = "YOUR_EMAIL" } | ConvertTo-Json)
Invoke-RestMethod "$base/api/auth/login/prove" -Method Post -WebSession $s -Headers $o -ContentType "application/json" -Body (@{ way = "password"; value = "YOUR_PASSWORD" } | ConvertTo-Json)

# Admin pages are locked until there is a second way to sign in (expect 403 MORE_PROOF)
try { Invoke-RestMethod "$base/api/admin/audit" -WebSession $s } catch { $_.ErrorDetails.Message }

# Switch on TOTP: prints a link that contains "secret=..."
$e = Invoke-RestMethod "$base/api/auth/two-factor/enable" -Method Post -WebSession $s -Headers $o -ContentType "application/json" -Body (@{ password = "YOUR_PASSWORD" } | ConvertTo-Json)
$e.totpURI
```

Add the account to your authenticator app by typing the `secret` value from that link (choose "time-based"). Also save the backup codes: `$e.backupCodes`. Then confirm with the 6-digit code shown in the app:

```powershell
Invoke-RestMethod "$base/api/auth/two-factor/verify-totp" -Method Post -WebSession $s -Headers $o -ContentType "application/json" -Body (@{ code = "123456" } | ConvertTo-Json)

# Now the audit log opens
Invoke-RestMethod "$base/api/admin/audit" -WebSession $s | Select-Object -First 5
```

From now on, `login/prove` with the password returns `done: False` and the ways that may come next; the session only opens after `login/prove` with `way = "app"` and a current code.

## Troubleshooting

- `Missing environment variable ...` — check `backend\.env` (step 3).
- `password authentication failed` — the password in `DATABASE_URL` doesn't match step 2.
- Port 3000 in use — change `PORT` and `BETTER_AUTH_URL` in `.env`.
- `npm test` refuses to run — `TEST_DATABASE_URL` must point to a database whose name contains `test`.
