"""Writes backend/src/guide/finglish.ts: a few letter pieces that tell Finglish from English. Usage: python finglish.py
Needed because the meaning model reads Finglish badly; the letter model alone answers it better."""
import json

from sklearn.feature_extraction.text import CountVectorizer
from sklearn.linear_model import LogisticRegression

from data_tools import ML, ROOT, normalize, read_jsonl


def learn(rows):
    rows = [r for r in rows if r["lang"] != "fa"]
    pieces = CountVectorizer(analyzer="char_wb", ngram_range=(2, 5), preprocessor=normalize, binary=True)
    x = pieces.fit_transform([r["text"] for r in rows])
    m = LogisticRegression(l1_ratio=1, solver="liblinear", C=1, random_state=0).fit(x, [r["lang"] == "finglish" for r in rows])
    return {p: round(float(w), 2) for p, w in zip(pieces.get_feature_names_out(), m.coef_[0]) if abs(w) >= 0.01}, round(float(m.intercept_[0]), 2)


if __name__ == "__main__":
    weights, bias = learn(read_jsonl(ML / "data/train.jsonl"))
    (ROOT / "backend/src/guide/finglish.ts").write_text(
        "// Made by ml/finglish.py; do not edit. Letter pieces that speak for Finglish (above 0) or English (below 0).\n"
        f"export const BIAS = {bias};\nexport const PIECES: Record<string, number> = {json.dumps(weights)};\n", encoding="utf-8")
    print(len(weights), "pieces")
