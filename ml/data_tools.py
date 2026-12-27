"""Training data: read the drafts, check them, and keep test questions out. A row is {"text", "lang", "label"};
label is a card id, or "none" for a question the site should not answer."""
import json
import random
import re
import subprocess
from pathlib import Path

ML = Path(__file__).resolve().parent
ROOT = ML.parent
LANGS = {"f": "fa", "e": "en", "g": "finglish"}


def normalize(text):
    t = text.lower().translate(str.maketrans("يىكأإۀ۰۱۲۳۴۵۶۷۸۹", "ییکااه0123456789"))
    t = re.sub(r"[\u064b-\u065f\u0670\u0640]", "", t).replace("\u200c", " ")
    return " ".join(re.sub(r"[^\w\s]", " ", t).split())


def _grams(text):
    t = f" {normalize(text)} "
    return {t[i:i + 3] for i in range(len(t) - 2)}


def similarity(a, b):
    """Share of three-letter pieces two questions have in common, 0 to 1."""
    x, y = _grams(a), _grams(b)
    return len(x & y) / len(x | y) if x | y else 0.0


def without_leaks(train, tests, limit=0.6):
    """Splits train into (kept, removed): a row too close to any test question is removed."""
    grams = [_grams(t) for t in tests]
    kept, removed = [], []
    for r in train:
        g = _grams(r["text"])
        near = any(g and len(g & h) / len(g | h) >= limit for h in grams)
        (removed if near else kept).append(r)
    return kept, removed


def parse_drafts(text, labels):
    rows, label = [], None
    for n, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        if line.startswith("#"):
            label = line[1:].strip()
            if label not in labels:
                raise ValueError(f"line {n}: unknown card «{label}»")
            continue
        code, _, question = line.partition(" ")
        if label is None or code not in LANGS or not question.strip():
            raise ValueError(f"line {n}: expected «f|e|g question» under a #card")
        rows.append({"text": question.strip(), "lang": LANGS[code], "label": label})
    return rows


def dedupe(rows):
    """One row per wording. The same wording under two cards is a labelling mistake, so it stops the build."""
    seen = {}
    for r in rows:
        k = normalize(r["text"])
        if k in seen and seen[k]["label"] != r["label"]:
            raise ValueError(f"«{r['text']}» is under both {seen[k]['label']} and {r['label']}")
        seen.setdefault(k, r)
    return list(seen.values())


def folds(rows, k=5, seed=7):
    """Deals every card's questions over k parts, so each part holds some of every card."""
    by_label = {}
    for r in rows:
        by_label.setdefault(r["label"], []).append(r)
    rng, parts = random.Random(seed), [[] for _ in range(k)]
    for label in sorted(by_label):
        group = by_label[label][:]
        rng.shuffle(group)
        for i, r in enumerate(group):
            parts[i % k].append(r)
    return parts


def load_kb():
    return json.loads(subprocess.check_output(["node", str(ML / "export_kb.js")], encoding="utf-8"))


def load_cases(name):
    """A tools/ai_eval case file as rows. Cases with several turns or several right cards are left out."""
    rows = []
    for c in json.loads((ROOT / "tools/ai_eval" / f"{name}.json").read_text(encoding="utf-8"))["cases"]:
        e = c["expect"]
        want = [e["card"]] if e.get("card") else e.get("cards_any") or []
        routes = e["route"] if isinstance(e["route"], list) else [e["route"]]
        label = want[0] if len(want) == 1 else "none" if not want and set(routes) <= {"unknown", "out_of_scope"} else None
        if len(c["turns"]) == 1 and label:
            rows.append({"text": c["turns"][0], "lang": c["lang"], "label": label})
    return rows


def write_jsonl(path, rows):
    path.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")


def read_jsonl(path):
    return [json.loads(x) for x in Path(path).read_text(encoding="utf-8").splitlines() if x.strip()]


def main():
    kb = load_kb()
    labels = {p["label"] for p in kb["passages"]} | {"none"}
    drafts = [r for f in sorted((ML / "data/drafts").glob("*.txt")) for r in parse_drafts(f.read_text(encoding="utf-8"), labels)]
    # A trigger phrase may belong to several cards; only phrases with one owner are safe training examples.
    owners = {}
    for t in kb["triggers"]:
        owners.setdefault(normalize(t["text"]), set()).add(t["label"])
    triggers = [t for t in kb["triggers"] if len(owners[normalize(t["text"])]) == 1]
    ours = {normalize(r["text"]) for r in drafts}
    old = [r for r in load_cases("guide_cases") + load_cases("guide_holdout") + triggers if normalize(r["text"]) not in ours]
    test = load_cases("guide_holdout2")
    human = ML / "data/human_test.jsonl"
    guarded = test + (read_jsonl(human) if human.exists() else [])
    real = ML / "data/real_train.jsonl"   # messages from real people; never in git
    train, removed = without_leaks(dedupe(drafts + old + ([{**r, "real": True} for r in read_jsonl(real)] if real.exists() else [])), [r["text"] for r in guarded])
    write_jsonl(ML / "data/train.jsonl", train)
    write_jsonl(ML / "data/interim_test.jsonl", test)
    write_jsonl(ML / "data/passages.jsonl", kb["passages"])
    print(f"train {len(train)} (drafts {len(drafts)}), removed as too close to a test: {len(removed)}, interim test {len(test)}")
    for r in removed:
        print("  removed:", r["text"])


if __name__ == "__main__":
    main()
