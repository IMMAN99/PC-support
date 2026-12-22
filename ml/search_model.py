"""The search model: train it, save it, and use it to pick a card. Runs on Colab (GPU) or on a CPU."""
import argparse
import json
import random
from pathlib import Path

import numpy as np
import torch
from sentence_transformers import SentenceTransformer
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression

from data_tools import normalize, read_jsonl, write_jsonl

DANGER = "safety."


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


def contrastive_loss(vectors, labels, temperature=0.05):
    """Pulls questions of one card together and pushes the rest away. "none" rows (label -1) only push."""
    sims = vectors @ vectors.T / temperature
    me = torch.eye(len(labels), dtype=torch.bool, device=vectors.device)
    logp = sims - torch.logsumexp(sims.masked_fill(me, -1e9), dim=1, keepdim=True)
    same = (labels[:, None] == labels[None, :]) & ~me & (labels[:, None] >= 0)
    has = same.any(dim=1)
    return -((logp * same).sum(1)[has] / same.sum(1)[has]).mean()


def train(base, rows, passages, steps, lr=3e-5, cards_per_batch=12, per_card=4, none_per_batch=8, seed=7):
    torch.manual_seed(seed)
    rng = random.Random(seed)
    model = SentenceTransformer(base)
    groups = {}
    for r in rows:
        groups.setdefault(r["label"], []).append("query: " + r["text"])
    for p in passages:
        groups.setdefault(p["label"], []).append("passage: " + p["text"])
    none = groups.pop("none", [])
    names = sorted(groups)
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=0.01)
    warm = max(1, steps // 10)
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min((s + 1) / warm, max(0.0, (steps - s) / max(1, steps - warm))))
    amp = model.device.type == "cuda"
    model.train()
    for step in range(steps):
        texts, labels = [], []
        for name in rng.sample(names, min(cards_per_batch, len(names))):
            picked = rng.sample(groups[name], min(per_card, len(groups[name])))
            texts += picked
            labels += [names.index(name)] * len(picked)
        extra = rng.sample(none, min(none_per_batch, len(none)))
        texts += extra
        labels += [-1] * len(extra)
        batch = {k: v.to(model.device) if hasattr(v, "to") else v for k, v in model.preprocess(texts).items()}
        with torch.autocast("cuda", dtype=torch.bfloat16, enabled=amp):
            out = model(batch)["sentence_embedding"]
        loss = contrastive_loss(torch.nn.functional.normalize(out.float(), dim=1), torch.tensor(labels, device=out.device))
        opt.zero_grad()
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()
        sched.step()
        if step % 50 == 0 or step == steps - 1:
            print(f"step {step + 1}/{steps}  loss {loss.item():.3f}", flush=True)
    model.eval()
    return model


class Search:
    """Card search and danger check on top of an embedding model."""

    def __init__(self, model, rows, passages, thresholds=None):
        self.model = model
        self.t = thresholds
        self._index(rows, passages)

    def _embed(self, texts, kind="query"):
        return np.asarray(self.model.encode([f"{kind}: {t}" for t in texts], normalize_embeddings=True, show_progress_bar=False))

    def _index(self, rows, passages):
        items = [(r["text"], r["label"]) for r in rows]
        vec = self._embed([t for t, _ in items])
        self.danger = LogisticRegression(max_iter=2000, class_weight="balanced").fit(vec, [l.startswith(DANGER) for _, l in items])
        self.owner = np.array([l for _, l in items] + [p["label"] for p in passages])
        self.vectors = np.vstack([vec, self._embed([p["text"] for p in passages], "passage")])
        self.words = TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), preprocessor=normalize, sublinear_tf=True)
        self.word_index = self.words.fit_transform([t for t, _ in items] + [p["text"] for p in passages])
        self.cards = sorted(set(self.owner))

    def signals(self, texts):
        vec = self._embed(texts)
        near = vec @ self.vectors.T
        word = (self.words.transform(texts) @ self.word_index.T).toarray()
        best = lambda m: np.stack([m[:, self.owner == c].max(1) for c in self.cards], 1)
        return best(near), best(word), self.danger.predict_proba(vec)[:, 1]

    def decide(self, signals, t):
        near, word, danger = signals
        score = near + t["words"] * word
        out = []
        for s, d in zip(score, danger):
            order = np.argsort(-s)
            ranked = [self.cards[i] for i in order]
            real = [(c, s[i]) for c, i in zip(ranked, order) if c != "none"]
            if d >= t["danger"]:
                out.append({"route": "answer", "card": next(c for c in ranked if c.startswith(DANGER)), "candidates": []})
            elif ranked[0] == "none" or real[0][1] < t["answer"]:
                out.append({"route": "unknown", "card": None, "candidates": []})
            elif real[0][1] - real[1][1] < t["gap"]:
                out.append({"route": "clarify", "card": None, "candidates": [real[0][0], real[1][0]]})
            else:
                out.append({"route": "answer", "card": real[0][0], "candidates": []})
        return out

    def choose(self, signals, want):
        """The thresholds with the best score on questions that the model had not seen."""
        is_danger = np.array([l.startswith(DANGER) for l in want])
        # A missed danger costs as much as five extra warnings.
        cost = lambda d: 5 * np.sum(is_danger & (signals[2] < d)) + np.sum(~is_danger & (signals[2] >= d))
        danger = float(min(np.arange(0.05, 0.96, 0.05), key=lambda d: (cost(d), abs(d - 0.5))))
        best = None
        for words in (0.0, 0.2, 0.5):
            for answer in np.quantile(signals[0].max(1), [0, .02, .05, .1, .2, .3]):
                for gap in (0.0, 0.01, 0.02, 0.04):
                    t = {"answer": float(answer), "gap": gap, "danger": danger, "words": words}
                    points = 0.0
                    for r, l in zip(self.decide(signals, t), want):
                        if r["route"] == "clarify":
                            points += 0.8 if l in r["candidates"] else 0.0
                        elif r["route"] == "answer":
                            points += 1.0 if r["card"] == l else -1.0
                        else:
                            points += l == "none"
                    if best is None or points > best[0]:
                        best = (points, t)
        return best[1]

    def predict(self, texts):
        return self.decide(self.signals(texts), self.t)


def build(make_model, rows, passages, k=5):
    """make_model(rows) gives an embedding model trained on those rows. Every question is scored once by a model that
    never saw it, and the thresholds are chosen on all of them. Choosing them on one small slice made them jump."""
    signals, want = [], []
    for i, held in enumerate(parts := folds(rows, k)):
        rest = [r for j, p in enumerate(parts) if j != i for r in p]
        print(f"-- check {i + 1} of {k}", flush=True)
        signals.append(Search(make_model(rest), rest, passages).signals([r["text"] for r in held]))
        want += [r["label"] for r in held]
    pooled = tuple(np.concatenate(x) for x in zip(*signals))
    print("-- final model, on every question", flush=True)
    search = Search(make_model(rows), rows, passages)
    search.t = search.choose(pooled, want)
    unseen = [r for p in parts for r in p]
    return search, unseen, search.decide(pooled, search.t)


def load(folder, data="data"):
    """A saved model with the questions it was built from. Version 1 did not keep them, so it uses the current ones."""
    own = Path(folder) if Path(folder, "train.jsonl").exists() else Path(data)
    t = json.loads(Path(folder, "thresholds.json").read_text())
    return Search(SentenceTransformer(str(folder)), read_jsonl(own / "train.jsonl"), read_jsonl(own / "passages.jsonl"), t)


def main():
    from evaluate import table
    a = argparse.ArgumentParser()
    a.add_argument("--base", default="intfloat/multilingual-e5-small")
    a.add_argument("--data", default="data")
    a.add_argument("--out", default="models/search-v1")
    a.add_argument("--steps", type=int, default=600, help="0 keeps the starting model as it is")
    a.add_argument("--lr", type=float, default=3e-5)
    o = a.parse_args()
    data = Path(o.data)
    rows, passages = read_jsonl(data / "train.jsonl"), read_jsonl(data / "passages.jsonl")
    make = lambda some: train(o.base, some, passages, o.steps, lr=o.lr) if o.steps else SentenceTransformer(o.base)
    search, unseen, results = build(make, rows, passages)
    out = Path(o.out)
    search.model.save(str(out))
    write_jsonl(out / "train.jsonl", rows)
    write_jsonl(out / "passages.jsonl", passages)
    info = {"base": o.base, "steps": o.steps, "rows": len(rows)}
    (out / "thresholds.json").write_text(json.dumps({**{k: float(v) for k, v in search.t.items()}, **info}, indent=1))
    report = table(unseen, {f"{out.name}, {len(rows)} training questions, each unseen": results}) + f"\n\nthresholds: {search.t}\n"
    (out / "report.md").write_text(report, encoding="utf-8")
    print(report)


if __name__ == "__main__":
    main()
