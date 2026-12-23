import unittest

from tokenizers import Tokenizer

from export_cpu import trim, usable

PIECES = ["<s>", "<pad>", "</s>", "<unk>", "▁", "▁لپ", "▁تاپ", "本", "▁laptop", "привет", "!", "▁é", "s", "<mask>"]
FULL = {"version": "1.0", "truncation": None, "padding": None, "normalizer": None, "post_processor": None, "decoder": None,
        "pre_tokenizer": {"type": "Metaspace", "replacement": "▁", "prepend_scheme": "always", "split": True},
        "added_tokens": [{"id": PIECES.index(p), "content": p, "single_word": False, "lstrip": False, "rstrip": False,
                          "normalized": False, "special": True} for p in ("<s>", "<pad>", "</s>", "<unk>", "<mask>")],
        "model": {"type": "Unigram", "unk_id": 3, "byte_fallback": False, "vocab": [[p, -float(i)] for i, p in enumerate(PIECES)]}}


class Export(unittest.TestCase):
    def test_other_alphabets_go(self):
        self.assertEqual([p for p in PIECES if not usable(p)], ["本", "привет", "▁é"])

    def test_our_languages_are_cut_into_the_same_pieces(self):
        import json
        small, keep = trim(FULL)
        a, b = Tokenizer.from_str(json.dumps(FULL)), Tokenizer.from_str(json.dumps(small))
        for text in ("لپ تاپ!", "laptops!", "laptop لپ"):
            self.assertEqual(a.encode(text).tokens, b.encode(text).tokens)
            self.assertEqual(a.encode(text).ids, [keep[i] for i in b.encode(text).ids])
        self.assertEqual(b.token_to_id("<mask>"), len(keep) - 1)


if __name__ == "__main__":
    unittest.main()
