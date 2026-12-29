# Local setup on macOS

This runs the Poshtiban PC API, the portal and the website on **your Mac only**. Nothing is published, and no email or SMS is sent. The steps are the same as in [`setup-windows.md`](setup-windows.md), with Terminal commands instead of PowerShell.

> These macOS steps have not been run on a Mac yet (only the Linux steps were tested). If a step fails, note the exact message and the step number.

## 1. Install (once)

1. **Homebrew** — open brew.sh, copy the install command shown there into **Terminal** (Applications → Utilities), and follow its last instructions (it may ask you to add Homebrew to your PATH).
2. **Node.js 22 LTS** — open nodejs.org → Download, choose **v22 (LTS)** and the **macOS Installer (.pkg)**, and install with the default options. Check in a new Terminal:
   ```bash
   node -v        # v22.12 or newer
   ```
3. **PostgreSQL 16, Git and Python 3:**
   ```bash
   brew install postgresql@16 git python
   brew services start postgresql@16
   echo 'export PATH="$(brew --prefix postgresql@16)/bin:$PATH"' >> ~/.zshrc
   source ~/.zshrc
   psql --version   # 16.x
   ```
   `brew services start` keeps PostgreSQL running, also after a restart.

## 2. Get the code (once)

```bash
git clone https://github.com/IMMAN99/pc-support.git
cd pc-support
```

Later, `git pull` inside this folder gets the newest version.

## 3. Create the databases (once)

Homebrew's PostgreSQL lets your own Mac user in without a password:

```bash
psql postgres
```

Then, inside `psql` (pick your own password instead of `YOUR_PASSWORD`):

```sql
CREATE ROLE poshtiban LOGIN PASSWORD 'YOUR_PASSWORD' CREATEDB;
CREATE DATABASE poshtiban_dev OWNER poshtiban TEMPLATE template0 ENCODING 'UTF8' LOCALE 'en_US.UTF-8';
CREATE DATABASE poshtiban_test OWNER poshtiban TEMPLATE template0 ENCODING 'UTF8' LOCALE 'en_US.UTF-8';
\q
```

The locale is named on purpose: Homebrew may create the server with locale `C`, and with `C` search cannot index Persian
text. Never use `C` or `POSIX` here.

## 4. Configure (once)

```bash
cd backend
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
open -e .env
```

In `.env` (it opens in TextEdit):
- put `YOUR_PASSWORD` in place of `CHANGE_ME` in both database lines;
- paste the printed random text after `BETTER_AUTH_SECRET=`.

Save and close. Never share or commit `backend/.env`.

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

Open a new window with **⌘ + N** and go to the folder with `cd` each time.

| Window | Commands | Open |
|---|---|---|
| 1 — API | `cd backend && npm start` | `http://127.0.0.1:3000/api/health` shows `{"status":"ok"}` |
| 2 — portal | `cd portal && npm run dev` | `http://127.0.0.1:5173` |
| 3 — website | `python3 tools/ops/assemble_offline.py && bash run-preview.sh` | `http://127.0.0.1:8899` |

Use `npm run dev`, not `npm run preview`: a built portal leaves out the test messages, so you would never see the SMS codes.

Stop any of them with **Control + C**. What to try next is in [`portal.md`](portal.md) (sections 3–3c): applying as a technician, admin review with TOTP, website requests and the customer panel. Test SMS codes appear in the admin page «پیام‌های آزمایشی».

## Troubleshooting

- `Missing environment variable ...` — check `backend/.env` (step 4).
- `password authentication failed` — the password in `DATABASE_URL` doesn't match step 3.
- `psql: command not found` — open a new Terminal (step 1.3 adds it to the PATH).
- `connection refused` on port 5432 — run `brew services start postgresql@16`.
- A port is already in use — another copy is still running; stop it with **Control + C** in its window.
