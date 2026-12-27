"""Makes bge-m3 small enough for a server without a GPU, then measures it.
1. Keeps only the word pieces Persian, English and Finglish can use.  2. Stores the numbers in 8 bits (ONNX).
3. Writes classifier.json, so the output folder holds everything the site's server needs (backend/src/guide).
Usage: python export_cpu.py [model name] [output folder]      python export_cpu.py --time <output folder>"""
import base64
import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

THREADS = 2   # the planned server has two cores
LONGEST = 512   # word pieces; a question is at most 1,000 letters


def usable(piece):
    arabic = lambda c: "\u0600" <= c <= "\u077f" or "\ufb50" <= c <= "\ufdff" or "\ufe70" <= c <= "\ufeff"
    return all(ord(c) < 128 or arabic(c) or not c.isalpha() for c in piece)


def trim(tokenizer):
    """tokenizer: the content of tokenizer.json. Returns (smaller tokenizer, old numbers of the pieces that stay)."""
    special = {t["content"] for t in tokenizer["added_tokens"]}
    vocab = tokenizer["model"]["vocab"]
    keep = [i for i, (piece, _) in enumerate(vocab) if piece in special or usable(piece)]
    new = {old: i for i, old in enumerate(keep)}
    assert keep[:4] == [0, 1, 2, 3], "start, padding, end and unknown must keep their numbers"
    small = json.loads(json.dumps(tokenizer))
    small["model"]["vocab"] = [vocab[i] for i in keep]
    small["added_tokens"] = [{**t, "id": new[t["id"]]} for t in tokenizer["added_tokens"] if t["id"] in new]
    return small, keep


def export(model, tokenizer, out):
    """model: a Hugging Face XLM-RoBERTa. Writes tokenizer.json and model.onnx (with model.onnx.data) to out."""
    import torch
    from onnxruntime.quantization import QuantType, quantize_dynamic

    class Sentence(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.model = model

        def forward(self, input_ids, attention_mask):
            first = self.model(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state[:, 0]
            return torch.nn.functional.normalize(first, dim=-1)

    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    small, keep = trim(tokenizer)
    (out / "tokenizer.json").write_text(json.dumps(small, ensure_ascii=False), encoding="utf-8")
    words = model.get_input_embeddings()
    model.set_input_embeddings(torch.nn.Embedding.from_pretrained(words.weight[keep].detach().clone(), padding_idx=1))
    ids = torch.tensor([[0, 5, 6, 7, 2]])
    length = torch.export.Dim("length", min=2, max=LONGEST)
    torch.onnx.export(Sentence().eval(), (ids, torch.ones_like(ids)), str(out / "full.onnx"), input_names=["input_ids", "attention_mask"],
                      output_names=["vector"], dynamo=True, verbose=False, dynamic_shapes=({1: length}, {1: length}), external_data=True)
    # reduce_range: without it, older server processors can overflow and give wrong answers
    quantize_dynamic(out / "full.onnx", out / "model.onnx", weight_type=QuantType.QInt8, per_channel=True, reduce_range=True,
                     use_external_data_format=True)
    for f in out.glob("full.onnx*"):
        f.unlink()


def packed(numbers):
    return base64.b64encode(np.asarray(numbers, dtype="<f4").tobytes()).decode()


def save_classifier(mix, t, sample, out):
    """mix: the trained letters + meaning model. sample: training rows whose chances the server's tests compare with its own."""
    letters, meaning = mix.models
    weights = lambda m: {"weights": packed(m.coef_), "bias": packed(m.intercept_)}
    pieces = letters.words.get_feature_names_out().tolist()
    chances = mix.chances(sample)
    (Path(out) / "classifier.json").write_text(json.dumps({
        "cards": letters.model.classes_.tolist(), "danger": t[0], "gap": t[1],
        "letters": {"pieces": pieces, "rarity": packed(letters.words.idf_), **weights(letters.model)}, "meaning": weights(meaning.model),
        "sample": [{"text": r["text"], "chances": [round(float(c), 4) for c in p]} for r, p in zip(sample, chances)]}, ensure_ascii=False), encoding="utf-8")


class Small:
    def __init__(self, folder):
        import onnxruntime as ort
        from tokenizers import Tokenizer
        self.tokenizer = Tokenizer.from_file(str(Path(folder) / "tokenizer.json"))
        self.tokenizer.enable_truncation(LONGEST)
        self.tokenizer.no_padding()
        o = ort.SessionOptions()
        o.intra_op_num_threads = THREADS
        o.enable_cpu_mem_arena = False
        self.session = ort.InferenceSession(str(Path(folder) / "model.onnx"), o, providers=["CPUExecutionProvider"])

    def vector(self, text):
        e = self.tokenizer.encode(text)
        return self.session.run(None, {"input_ids": np.array([e.ids]), "attention_mask": np.array([e.attention_mask])})[0][0]


def timing(folder):
    """Run in a fresh process, so the memory is only what the server would need."""
    import psutil
    texts = json.loads(sys.stdin.read())
    small = Small(folder)
    small.vector(texts[0])
    times = []
    for t in texts:
        start = time.perf_counter()
        small.vector(t)
        times.append((time.perf_counter() - start) * 1000)
    me = psutil.Process().memory_info()
    size = sum(f.stat().st_size for f in Path(folder).iterdir()) / 1e6
    print(f"on {THREADS} cores: half under {np.median(times):.0f} ms, 95 of 100 under {np.percentile(times, 95):.0f} ms, "
          f"slowest {max(times):.0f} ms; memory {me.rss / 1e6:.0f} MB; files {size:.0f} MB")


def main(name="BAAI/bge-m3", out="models/cpu"):
    from sentence_transformers import SentenceTransformer

    from data_tools import ML, read_jsonl
    from evaluate import rules, table, together
    from small_model import Letters, Mix, Pretrained, build

    train = read_jsonl(ML / "data/train.jsonl")
    texts = list({r["text"] for r in train})
    original = SentenceTransformer(name)
    full = dict(zip(texts, original.encode(texts, normalize_embeddings=True)))
    export(original[0].auto_model.cpu().float(), json.loads(original.tokenizer.backend_tokenizer.to_str()), out)
    print(subprocess.run([sys.executable, __file__, "--time", out], input=json.dumps([r["text"] for r in train if r.get("real")] or texts),
                         capture_output=True, text=True, check=True).stdout)
    small = Small(out)
    tiny = {t: small.vector(t) for t in texts}
    print(f"same meaning as the full model: average {np.mean([full[t] @ tiny[t] for t in texts]):.3f} of 1\n")
    seen = {}
    for title, vectors in {"full": full, "small": tiny}.items():
        model, t, unseen, results = build(lambda: Mix(Letters, lambda: Pretrained(vectors)), train)
        seen[f"letters + {title}"] = results
    ours = [r for r in train if not r.get("real")]   # the sample is stored as text, so no real person's words
    save_classifier(model, t, ours[::max(1, len(ours) // 40)], out)   # the last one built is the shrunk one
    print(f"## {len(train)} training questions, each one unseen\n\n" + table(unseen, seen))
    at = [i for i, r in enumerate(unseen) if r.get("real")]
    if at:
        real = [unseen[i] for i in at]
        base = rules(real)
        both = {n + " + safety rules": [together(x, results[i]) for x, i in zip(base, at)] for n, results in seen.items()}
        print(f"\n## {len(real)} of them from real people\n\n" + table(real, {"rules today": base, **both}))


if __name__ == "__main__":
    timing(sys.argv[2]) if sys.argv[1:2] == ["--time"] else main(*sys.argv[1:])
