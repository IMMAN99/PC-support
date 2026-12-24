"""Scores today's rules, a search model, and both together on one set of test questions."""
import argparse
import json
import subprocess
import time
from pathlib import Path

from data_tools import ROOT, read_jsonl

DANGER = "safety."


def rules(rows, found=None):
    """The guide as it runs on the site now; found: what the server's model named for each row, as the page passes it on."""
    cases = [{"id": str(i), "turns": [r["text"]], "found": found[i] if found else None} for i, r in enumerate(rows)]
    out = json.loads(subprocess.run(["node", str(ROOT / "tools/ai_eval/guide_runner.js")], input=json.dumps({"cases": cases}),
                                    capture_output=True, encoding="utf-8", check=True).stdout)
    return [{"route": r["route"], "card": r["card"], "candidates": r["candidates"] or []} for r in out["results"]]


def together(rule, model):
    """Danger from either side wins; everything else is the model's. Letting the other rules go first made it worse."""
    danger = lambda r: r["route"] == "answer" and (r["card"] or "").startswith(DANGER)
    return rule if danger(rule) else model


def right(result, label):
    """label: a card id, "none", or "not_safety[:card]" for a question that only sounds dangerous. "a|b": both are fair."""
    if "|" in label:
        return any(right(result, one) for one in label.split("|"))
    if label.startswith("not_safety"):
        if result["route"] == "answer" and result["card"].startswith(DANGER):
            return False
        label = label.partition(":")[2]
        if not label:
            return True
    if label == "none":
        return result["route"] != "answer"
    return result["card"] == label if result["route"] == "answer" else label in result["candidates"]


def score(rows, results):
    share = lambda xs: f"{sum(xs)}/{len(xs)}" if xs else "–"
    ok = [right(x, r["label"]) for r, x in zip(rows, results)]
    pick = lambda want: [o for r, o in zip(rows, ok) if want(r)]
    danger = lambda x: x["route"] == "answer" and (x["card"] or "").startswith(DANGER)
    m = {"all": share(ok), "danger found": share(pick(lambda r: r["label"].startswith(DANGER)))}
    for lang in ("fa", "en", "finglish"):
        m[lang] = share(pick(lambda r: r["lang"] == lang))
    m["should not answer"] = share(pick(lambda r: r["label"] == "none"))
    m["false alarms"] = sum(danger(x) and not any(l.startswith(DANGER) for l in r["label"].split("|")) for r, x in zip(rows, results))
    m["wrong card shown"] = sum(x["route"] == "answer" and not o for x, o in zip(results, ok))
    return m, ok


def table(rows, columns):
    """columns: name -> results. A markdown table."""
    scores = {n: score(rows, r)[0] for n, r in columns.items()}
    lines = ["| |" + "|".join(scores) + "|", "|" + "---|" * (len(scores) + 1)]
    for k in next(iter(scores.values())):
        lines.append(f"| {k} | " + " | ".join(str(s[k]) for s in scores.values()) + " |")
    return "\n".join(lines)


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--test", default="data/interim_test.jsonl")
    a.add_argument("--data", default="data")
    a.add_argument("--model", nargs="*", default=[], help="folders saved by search_model.py")
    o = a.parse_args()
    rows = read_jsonl(o.test)
    base = rules(rows)
    columns, notes = {"rules today": base}, []
    for folder in o.model:
        from search_model import load
        s, name = load(folder, o.data), Path(folder).name
        got = s.predict([r["text"] for r in rows])
        t = time.perf_counter()
        for r in rows[:20]:
            s.predict([r["text"]])
        notes.append(f"- {name}: {(time.perf_counter() - t) / min(20, len(rows)) * 1000:.0f} ms per question")
        columns[name], columns[name + " + safety rules"] = got, [together(x, y) for x, y in zip(base, got)]
        for r, x in zip(rows, columns[name + " + safety rules"]):
            if not right(x, r["label"]):
                notes.append(f"- {name} + rules missed: {r['text']}  (wanted {r['label']}, got {x['route']} {x['card'] or x['candidates']})")
    print(table(rows, columns) + "\n\n" + "\n".join(notes))


if __name__ == "__main__":
    main()
