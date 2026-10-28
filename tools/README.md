# Development tools

The maintained tools are portable and resolve project files relative to their own location. Run commands from the repository root unless a command says otherwise.

## Build and preview

```bash
python3 tools/ops/assemble_offline.py
python3 tools/ops/preview_server.py
```

The assembler creates the ignored, generated `پیش‌نمایش_آفلاین.html` from `پشتیبان_رایانه.html` and the frozen CSS/font assets. The preview server serves only that single file; it defaults to `127.0.0.1:8899` and does not expose the workspace directory. `./run-preview.sh` is a shortcut to start the server after building.

To expose the preview through a sandbox proxy, opt in explicitly:

```bash
PREVIEW_HOST=0.0.0.0 PORT=8899 python3 tools/ops/preview_server.py
```

## Automated browser audit

Install the pinned development requirements and Chromium as described in the root `README.md`, then run:

```bash
python3 tools/audit.py
```

The audit opens the generated offline page in Chromium. It is a regression check, not a production deployment or security certification.

## Asset and CSS maintenance

- `tools/ops/make_images.py` converts the PNG sources in `assets/img/src/` to WebP files. It requires Pillow. Updating the embedded images in the HTML remains a separate, reviewed step.
- `tools/ops/tailwind/` contains the optional Tailwind 3.4.17 generator. Its README explains how to build to a reviewable `out.css` without overwriting the committed frozen stylesheet automatically.

## Site patch scripts and screenshot helpers

`tools/patches/` keeps the replayable site patches from the R1 redesign onward (listed in [`patches/README.md`](patches/README.md)); `tools/shots/` keeps the R1 screenshot helpers. Older one-off patches and screenshot scripts stay local and in Git history only; `.gitignore` lists exactly which files are published.

## Other tests

- `python3 tools/portal_smoke.py [--check]` — end-to-end website + portal + API check (needs the three local servers; see `guides/portal.md`).
- `python3 -m unittest tools/ops/test_preview_server.py` — preview server forwarding (cookies, allowed routes).
- `python3 tools/test_ai_*.py` — the AI troubleshooter suites; `test_ai_guide.py` is the built-in guide (AI2: unit checks + `ai_eval/guide_cases.json`; `--holdout` measures `ai_eval/guide_holdout.json`, which is never used for tuning; needs Node.js).
- `python3 tools/test_production_build.py` — the production website build (title, same-origin API, portal address, no outside scripts or stylesheets, photo reading off).
- `python3 tools/ops/rehearse_production.py` — local production rehearsal: real API with launch settings behind an HTTPS stand-in for Caddy (rehearsal_proxy.mjs, the Caddyfile's own headers), SMS answered in-process (rehearsal_sms.mjs), a customer walks request → tracking → portal. Needs PostgreSQL and the TEST database.
- `python3 tools/ai_eval/baseline_old_engines.py PAGE OUT.md [CASES.json]` — scores the pre-AI2 engines (a page built from commit `ddf5928`) with the same scorer.

Review boards, uploaded references and older test output are local workspace material and are excluded by `.gitignore`.
