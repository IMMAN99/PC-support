"""Makes the tiny model in backend/test/fixtures/guide-model: same files and code path as the real one, random meaning part.
Usage: python make_test_model.py   (needed again only when the files' format changes)"""
import json

import torch
from tokenizers import Tokenizer, models, pre_tokenizers, processors, trainers
from transformers import XLMRobertaConfig, XLMRobertaModel

from data_tools import ML, ROOT, read_jsonl
from export_cpu import Small, export, save_classifier
from small_model import Letters, Mix, Pretrained

CARDS = ["dev.printer", "none", "perf.slow_pc", "safety.liquid", "safety.smoke"]
OUT = ROOT / "backend/test/fixtures/guide-model"

if __name__ == "__main__":
    rows = [r for c in CARDS for r in [r for r in read_jsonl(ML / "data/train.jsonl") if r["label"] == c][:30]]
    t = Tokenizer(models.Unigram())
    t.pre_tokenizer = pre_tokenizers.Metaspace()
    t.train_from_iterator([r["text"] for r in rows], trainers.UnigramTrainer(vocab_size=400, special_tokens=["<s>", "<pad>", "</s>", "<unk>"], unk_token="<unk>"))
    t.post_processor = processors.TemplateProcessing(single="<s> $A </s>", special_tokens=[("<s>", 0), ("</s>", 2)])
    torch.manual_seed(0)
    model = XLMRobertaModel(XLMRobertaConfig(vocab_size=t.get_vocab_size(), hidden_size=16, num_hidden_layers=1, num_attention_heads=2,
                                             intermediate_size=32, max_position_embeddings=520, type_vocab_size=1), add_pooling_layer=False)
    export(model, json.loads(t.to_str()), OUT)
    small = Small(OUT)
    mix = Mix(Letters, lambda: Pretrained({r["text"]: small.vector(r["text"]) for r in rows})).fit(rows)
    save_classifier(mix, (0.4, 0.05), rows[::8], OUT)
