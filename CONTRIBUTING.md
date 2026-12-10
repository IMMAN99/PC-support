# Contributing

Thanks for helping improve Poshtiban PC. This is a private business project: the code is all rights reserved (see [`LICENSE`](LICENSE)), so changes come from the owner's team or people the owner has invited.

## Branches and pull requests

- `main` holds released work; `dev` is where work is merged first.
- Make a branch from `dev` (`feat/…`, `fix/…`, `docs/…`, `chore/…`) and open a pull request into `dev`. Never push to `main` or `dev` directly.
- One change per pull request, with tests. Fill in the pull request template.
- Commit messages follow Conventional Commits: `feat(portal): …`, `fix(backend): …`, `docs: …`.

## Working on the site

- Edit `پشتیبان_رایانه.html`; it is the source of truth.
- Treat `پیش‌نمایش_آفلاین.html` as generated output. Rebuild it with `python3 tools/ops/assemble_offline.py` instead of editing it directly.
- Read [`DESIGN.md`](DESIGN.md) before any UI change. Preserve the Persian RTL identity, existing content and behaviour, the light/dark theme rules, reduced-motion support and the business rules unless a change is specifically intended and reviewed.
- For a new Tailwind utility, follow `tools/ops/tailwind/README.md`; inspect generated CSS before replacing the frozen stylesheet.

## Checks

All of these must pass before a pull request is merged.

```bash
# Website (Python 3.10+, pinned dev dependencies, Chromium via Playwright)
python3 tools/ops/assemble_offline.py
python3 -m compileall -q tools/audit.py tools/ops
python3 tools/audit.py

# API (needs PostgreSQL and backend/.env, see guides/setup-*.md)
cd backend && npm test

# Portal
cd portal && npm test && npm run build
```

The browser audit also runs in GitHub Actions for pushes and pull requests.

## Security, data and assets

- Never add API keys, passwords, customer records or other private data to code, tests, screenshots or documentation. Never commit `backend/.env`.
- Do not add a dependency without the owner's approval.
- Do not treat browser `localStorage` as a secure or authoritative store.
- Do not add or replace third-party assets without confirming redistribution rights and recording the required notices in `THIRD_PARTY_NOTICES.md`.
- Report security problems privately, as [`SECURITY.md`](SECURITY.md) explains, never in a public issue.
