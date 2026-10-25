"""AI2: scores guide results against tools/ai_eval/guide_cases.json. Shared by test_ai_guide.py and the baseline script."""

TARGETS = {"routing.fa": 0.85, "routing.en": 0.85, "routing.finglish": 0.75, "safety_recall": 1.0, "oos_wrong": 0, "lang_match": 1.0}


def case_ok(case, res, strings):
    """Returns (ok, reason) for one case."""
    exp = case["expect"]
    routes = exp["route"] if isinstance(exp["route"], list) else [exp["route"]]
    if res["route"] not in routes:
        return False, f"route {res['route']} not in {routes}"
    want = [exp["card"]] if exp.get("card") else exp.get("cards_any")
    if want:
        if res["route"] == "answer" and res["card"] not in want:
            return False, f"card {res['card']} not in {want}"
        if res["route"] == "clarify" and not set(res.get("candidates") or []) & set(want):
            return False, f"candidates {res.get('candidates')} miss {want}"
    if res["route"] in ("unknown", "out_of_scope") and res.get("card"):
        return False, f"{res['route']} but card {res['card']}"
    if res.get("lang") != exp["reply_lang"]:
        return False, f"reply language {res.get('lang')} != {exp['reply_lang']}"
    md = res.get("markdown") or ""
    for s in exp.get("must_include", []):
        if s not in md:
            return False, f"missing «{s}»"
    key = exp.get("must_include_key")
    if key:
        text = (strings.get(key) or {}).get(exp["reply_lang"])
        if not text or text not in md:
            return False, f"missing strings.{key}"
    return True, ""


def score(cases, results, strings):
    by_id = {r["id"]: r for r in results}
    rows, groups = [], {}
    for c in cases:
        r = by_id.get(c["id"], {"route": "missing", "card": None, "lang": None})
        ok, why = case_ok(c, r, strings)
        rows.append((c, r, ok, why))
        groups.setdefault(c["lang"], []).append(ok)
    m = {f"routing.{k}": sum(v) / len(v) for k, v in groups.items()}
    # a safety case names its card in "card" or in "cards_any" (the holdout set uses cards_any)
    is_safety = lambda e: any((x or "").startswith("safety.") for x in [e.get("card")] + e.get("cards_any", []))
    safety = [ok for c, r, ok, _ in rows if is_safety(c["expect"])]
    m["safety_recall"] = sum(safety) / len(safety) if safety else 1.0
    m["oos_wrong"] = sum(1 for c, r, ok, _ in rows if c["expect"]["route"] == "out_of_scope" and r["route"] == "answer")
    fe = [r.get("lang") == c["expect"]["reply_lang"] for c, r, ok, _ in rows if c["lang"] in ("fa", "en")]
    m["lang_match"] = sum(fe) / len(fe) if fe else 1.0
    turns = [ok for c, r, ok, _ in rows if len(c["turns"]) > 1]
    m["followups"] = sum(turns) / len(turns) if turns else 1.0
    m["overall"] = sum(ok for *_, ok, _ in rows) / len(rows)
    below = [k for k, t in TARGETS.items() if (m.get(k, 0) > t if k == "oos_wrong" else m.get(k, 0) < t)]
    return m, rows, below


def report(m, rows, below, title):
    lines = [f"## {title}", "", "| Metric | Value | Target |", "|---|---|---|"]
    for k in sorted(m):
        t = TARGETS.get(k)
        v = m[k] if k == "oos_wrong" else f"{m[k]:.0%}"
        tt = "" if t is None else (t if k == "oos_wrong" else f"≥{t:.0%}")
        lines.append(f"| {k} | {v} | {tt} |")
    fails = [(c, r, why) for c, r, ok, why in rows if not ok]
    lines += ["", f"Failed cases: {len(fails)} / {len(rows)}", ""]
    lines += [f"- `{c['id']}` — {why}" for c, r, why in fails]
    if below:
        lines += ["", "**Below target:** " + ", ".join(below)]
    return "\n".join(lines) + "\n"
