# Local setup on Linux (Ubuntu / Debian)

This runs the Poshtiban PC API, the portal and the website on **your computer only**. Nothing is published, and no email or SMS is sent. The steps are the same as in [`setup-windows.md`](setup-windows.md), with Terminal commands instead of PowerShell. They were tested on Ubuntu 24.04.

## 1. Install (once)

1. **Node.js 22 LTS.** Open the Node.js download page (nodejs.org → Download), choose **v22 (LTS)**, **Linux** and **nvm**, and run the commands it shows. Then:
   ```bash
   nvm install 22
   node -v        # v22.12 or newer
   ```
2. **PostgreSQL 16 or newer.** On Ubuntu 24.04:
   ```bash
   sudo apt update
   sudo apt install -y postgresql git python3
   psql --version   # 16 or newer
   ```
   Older Ubuntu or Debian versions may install an older PostgreSQL; use the instructions on postgresql.org → Download → Linux to get version 16.
3. **Git and Python 3** — installed by the command above (most Linux systems already have both).

## 2. Get the code (once)

```bash
git clone https://github.com/IMMAN99/pc-support.git
cd pc-support
```

Later, `git pull` inside this folder gets the newest version.

## 3. Create the databases (once)

```bash
sudo -u postgres psql
```

Then, inside `psql` (pick your own password instead of `YOUR_PASSWORD`):

```sql
CREATE ROLE poshtiban LOGIN PASSWORD 'YOUR_PASSWORD' CREATEDB;
CREATE DATABASE poshtiban_dev OWNER poshtiban TEMPLATE template0 ENCODING 'UTF8' LOCALE 'C.UTF-8';
CREATE DATABASE poshtiban_test OWNER poshtiban TEMPLATE template0 ENCODING 'UTF8' LOCALE 'C.UTF-8';
\q
```

The locale `C.UTF-8` (same as `--locale=C.UTF-8`) lets search index Persian text; never use `C` or `POSIX`.

## 4. Configure (once)

```bash
cd backend
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
nano .env
```

In `.env`:
- put `YOUR_PASSWORD` in place of `CHANGE_ME` in both database lines;
- paste the printed random text after `BETTER_AUTH_SECRET=`.

Save with **Ctrl + O**, Enter, and close with **Ctrl + X**. Never share or commit `backend/.env`.

## 5. Install, create tables, test, first admin

Still in `backend`:

```bash
npm ci
npm run db:migrate
npm run build
npm test               # expected: "# fail 0"
npm run admin:create   # email, name and a password of 12+ characters
```

Check that the database can index Persian text for search (pg_trgm needs a locale that treats Persian letters as letters;
with locale `C` it makes no trigrams, the index is not used and typo matching finds nothing):

```bash
psql -h 127.0.0.1 -U poshtiban -d poshtiban_dev -c "SELECT array_length(show_trgm(U&'\0633\0627\0631\0627'), 1);"   # password from step 3; expected: 5
```

If it shows nothing (NULL), drop and recreate both databases as in step 3 and run `npm run db:migrate` again. The API also
warns about this at start (and refuses to start online).

Then the portal:

```bash
cd ../portal
npm ci
npm run build
cd ..
```

## 6. Start (three Terminal windows, all in the `pc-support` folder)

| Window | Commands | Open |
|---|---|---|
| 1 — API | `cd backend && npm start` | `http://127.0.0.1:3000/api/health` shows `{"status":"ok"}` |
| 2 — portal | `cd portal && npm run dev` | `http://127.0.0.1:5173` |
| 3 — website | `python3 tools/ops/assemble_offline.py && bash run-preview.sh` | `http://127.0.0.1:8899` |

Use `npm run dev`, not `npm run preview`: a built portal leaves out the test messages, so you would never see the SMS codes.

Stop any of them with **Ctrl + C**. What to try next is in [`portal.md`](portal.md) (sections 3–3c): applying as a technician, admin review with TOTP, website requests and the customer panel. Test SMS codes appear in the admin page «پیام‌های آزمایشی».

## Troubleshooting

- `Missing environment variable ...` — check `backend/.env` (step 4).
- `password authentication failed` — the password in `DATABASE_URL` doesn't match step 3.
- `nvm: command not found` — close the Terminal and open a new one after installing nvm.
- A port is already in use — another copy is still running; stop it with **Ctrl + C** in its window.
