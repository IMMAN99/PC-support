"""The small model: picks a card from the letter patterns in a question. One classifier decides everything, so a danger
warning and the card always come from the same judgement. No GPU; trains in seconds.
Usage: python small_model.py [--with intfloat/multilingual-e5-small BAAI/bge-m3]   (the second form needs a GPU)"""
import argparse
from collections import Counter

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression

from data_tools import ML, folds, normalize, read_jsonl
from evaluate import DANGER, right, rules, table, together


def classifier(rows):
    """Cards with few questions weigh more, by the square root. Without it «none», the largest group, wins too often."""
    n = Counter(r["label"] for r in rows)
    return LogisticRegression(max_iter=3000, C=10, class_weight={k: (len(rows) / len(n) / v) ** 0.5 for k, v in n.items()})


class Letters:
    def fit(self, rows):
        self.words = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 5), preprocessor=normalize, sublinear_tf=True)
        self.model = classifier(rows).fit(self.words.fit_transform([r["text"] for r in rows]), [r["label"] for r in rows])
        return self

    def chances(self, rows):
        return self.model.predict_proba(self.words.transform([r["text"] for r in rows]))


class Pretrained:
    """The same classifier on the vectors of an untouched pretrained model."""

    def __init__(self, vectors):
        self.vectors = vectors   # text -> vector

    def fit(self, rows):
        self.model = classifier(rows).fit([self.vectors[r["text"]] for r in rows], [r["label"] for r in rows])
        return self

    def chances(self, rows):
        return self.model.predict_proba([self.vectors[r["text"]] for r in rows])


class Mix:
    """The average judgement of several models."""

    def __init__(self, *makers):
        self.makers = makers

    def fit(self, rows):
        self.models = [m().fit(rows) for m in self.makers]
        self.model = self.models[0].model
        return self

    def chances(self, rows):
        return np.mean([m.chances(rows) for m in self.models], axis=0)


class Split:
    """Letters for Finglish, the other model for the rest. It guesses the language itself, as it must on the site."""

    def __init__(self, other):
        self.other = other

    def fit(self, rows):
        self.letters, self.rest = Letters().fit(rows), self.other().fit(rows)
        self.language = Letters().fit([{**r, "label": r["lang"]} for r in rows])
        self.model = self.letters.model
        return self

    def chances(self, rows):
        finglish = self.language.model.classes_[self.language.chances(rows).argmax(1)] == "finglish"
        return np.where(finglish[:, None], self.letters.chances(rows), self.rest.chances(rows))


def decide(chances, cards, danger, gap):
    """danger: how sure of any safety card is enough to warn. gap: a closer second card means asking the visitor."""
    is_danger = np.array([c.startswith(DANGER) for c in cards])
    out = []
    for p in chances:
        ranked = [cards[i] for i in np.argsort(-p)]
        real = [c for c in ranked if c != "none"]
        if p[is_danger].sum() >= danger:
            out.append({"route": "answer", "card": next(c for c in ranked if c.startswith(DANGER)), "candidates": []})
        elif ranked[0] == "none":
            out.append({"route": "unknown", "card": None, "candidates": []})
        elif p[cards.index(real[0])] - p[cards.index(real[1])] < gap:
            out.append({"route": "clarify", "card": None, "candidates": real[:2]})
        else:
            out.append({"route": "answer", "card": real[0], "candidates": []})
    return out


def choose(chances, cards, want):
    """Thresholds from questions the model had not seen. A missed danger costs as much as five extra warnings."""
    is_danger = np.array([w.startswith(DANGER) for w in want])
    total = chances[:, [c.startswith(DANGER) for c in cards]].sum(1)
    cost = lambda d: 5 * np.sum(is_danger & (total < d)) + np.sum(~is_danger & (total >= d))
    danger = float(min(np.arange(0.05, 0.96, 0.025), key=cost))

    def points(gap):
        got = decide(chances, cards, danger, gap)
        return sum((0.8 if r["route"] == "clarify" else 1) if right(r, w) else -(r["route"] == "answer") for r, w in zip(got, want))
    return danger, max((0.0, 0.03, 0.06, 0.1), key=points)


def build(make, rows):
    """Returns (model trained on every row, thresholds, rows in checking order, their results when unseen)."""
    parts = folds(rows)
    chances = np.concatenate([make().fit([r for j, p in enumerate(parts) if j != i for r in p]).chances(held) for i, held in enumerate(parts)])
    unseen = [r for p in parts for r in p]
    model = make().fit(rows)
    cards = list(model.model.classes_)
    t = choose(chances, cards, [r["label"] for r in unseen])
    return model, t, unseen, decide(chances, cards, *t)


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--with", nargs="*", default=[], dest="extra", help="pretrained models to try beside it")
    o = a.parse_args()
    data = ML / "data"
    rows, tests = read_jsonl(data / "train.jsonl"), {"45 older questions": read_jsonl(data / "interim_test.jsonl")}
    if (data / "human_test.jsonl").exists():
        tests = {"Questions from people (human_test)": read_jsonl(data / "human_test.jsonl"), **tests}
    makers = {"letters": Letters}
    for name in o.extra:
        from sentence_transformers import SentenceTransformer
        texts = list({r["text"] for t in [rows, *tests.values()] for r in t})
        prefix = "query: " if "e5" in name else ""
        vectors = dict(zip(texts, SentenceTransformer(name).encode([prefix + t for t in texts], normalize_embeddings=True)))
        short = name.split("/")[-1]
        makers[short] = lambda v=vectors: Pretrained(v)
        makers["split: " + short] = lambda v=vectors: Split(lambda: Pretrained(v))
        makers["letters + " + short] = lambda v=vectors: Mix(Letters, lambda: Pretrained(v))
    built = {name: build(make, rows) for name, make in makers.items()}
    unseen = next(iter(built.values()))[2]
    print(f"## {len(rows)} training questions, each one unseen\n\n" + table(unseen, {n: b[3] for n, b in built.items()}))
    for title, test in tests.items():
        base = rules(test)
        columns = {"rules today": base}
        for name, (model, t, _, _) in built.items():
            columns[name] = decide(model.chances(test), list(model.model.classes_), *t)
            columns[name + " + safety rules"] = [together(x, y) for x, y in zip(base, columns[name])]
        print(f"\n## {title}\n\n" + table(test, columns))
    print("\nthresholds (danger, gap):", {n: tuple(round(x, 3) for x in b[1]) for n, b in built.items()})
    model, t, _, _ = built["letters"]
    for test in tests.values():
        for r, x in zip(test, decide(model.chances(test), list(model.model.classes_), *t)):
            if not right(x, r["label"]):
                print(f"- letters missed: {r['text']}  (wanted {r['label']}, got {x['route']} {x['card'] or x['candidates']})")


if __name__ == "__main__":
    main()
