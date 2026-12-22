"""Scores today's rules, a search model, and both together on one set of test questions."""
import argparse
import json
import subprocess
import time
from pathlib import Path

from data_tools import ROOT, read_jsonl

DANGER = "safety."


def rules(rows):
    """The guide as it runs on the site now."""
    cases = [{"id": str(i), "turns": [r["text"]]} for i, r in enumerate(rows)]
    out = json.loads(subprocess.run(["node", str(ROOT / "tools/ai_eval/guide_runner.js")], input=json.dumps({"cases": cases}),
                                    capture_output=True, encoding="utf-8", check=True).stdout)
    return [{"route": r["route"], "card": r["card"], "candidates": r["candidates"] or []} for r in out["results"]]


def together(rule, model):
    """The design's order: danger from either side wins, then a clear match by the rules, then the model."""
    danger = lambda r: r["route"] == "answer" and (r["card"] or "").startswith(DANGER)
    if danger(rule) or danger(model):
        return rule if danger(rule) else model
    return rule if rule["route"] == "answer" else model


def right(result, label):
    """label: a card id, "none", or "not_safety[:card]" for a question that only sounds dangerous."""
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
    m["false alarms"] = sum(danger(x) and not r["label"].startswith(DANGER) for r, x in zip(rows, results))
    m["wrong card shown"] = sum(x["route"] == "answer" and not o for x, o in zip(results, ok))
    return m, ok


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--test", default="data/interim_test.jsonl")
    a.add_argument("--data", default="data")
    a.add_argument("--model", nargs="*", default=[], help="folders saved by search_model.py")
    o = a.parse_args()
    rows = read_jsonl(o.test)
    base = rules(rows)
    columns, misses = {"rules today": score(rows, base)[0]}, []
    for folder in o.model:
        from sentence_transformers import SentenceTransformer
        from search_model import Search
        s = Search(SentenceTransformer(folder)).fit(read_jsonl(Path(o.data) / "train.jsonl"), read_jsonl(Path(o.data) / "passages.jsonl"))
        got = s.predict([r["text"] for r in rows])
        t = time.perf_counter()
        for r in rows[:20]:
            s.predict([r["text"]])
        ms = (time.perf_counter() - t) / min(20, len(rows)) * 1000
        both = [together(x, y) for x, y in zip(base, got)]
        name = Path(folder).name
        columns[name] = {**score(rows, got)[0], "ms per question": round(ms)}
        columns[name + " + rules"], ok = score(rows, both)
        misses += [(name, r, x) for r, x, good in zip(rows, both, ok) if not good]
    keys = list(dict.fromkeys(k for c in columns.values() for k in c))
    print("| |" + "|".join(columns) + "|\n|" + "---|" * (len(columns) + 1))
    for k in keys:
        print(f"| {k} | " + " | ".join(str(c.get(k, "")) for c in columns.values()) + " |")
    for name, r, x in misses:
        print(f"- {name} + rules missed: {r['text']}  (wanted {r['label']}, got {x['route']} {x['card'] or x['candidates']})")


if __name__ == "__main__":
    main()
