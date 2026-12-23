import unittest

import numpy as np

from small_model import Letters, Mix, Pretrained, Split, build, decide

CARDS = ["dev.printer", "none", "safety.liquid", "safety.smoke"]
WORDS = {"safety.smoke": "smoke burning", "safety.liquid": "water spilled", "dev.printer": "printer paper", "none": "cooking recipe"}
ROWS = [{"text": f"{w} number {i}", "lang": "en", "label": l} for l, w in WORDS.items() for i in range(10)]


class SmallModel(unittest.TestCase):
    def test_danger_is_the_sum_of_all_safety_cards(self):
        got = decide(np.array([[0.4, 0.2, 0.25, 0.15]]), CARDS, 0.4, 0)[0]
        self.assertEqual(got["card"], "safety.liquid")

    def test_unsure_asks_and_unrelated_is_unknown(self):
        cards = ["dev.no_sound", "dev.printer", "none", "safety.smoke"]
        self.assertEqual(decide(np.array([[0.45, 0.42, 0.1, 0.03]]), cards, 0.5, 0.1)[0]["candidates"], ["dev.no_sound", "dev.printer"])
        self.assertEqual(decide(np.array([[0.2, 0.2, 0.5, 0.1]]), cards, 0.5, 0.1)[0]["route"], "unknown")

    def test_learns_cards_and_checks_every_question_unseen(self):
        model, t, unseen, results = build(Letters, ROWS)
        self.assertEqual(sorted(r["text"] for r in unseen), sorted(r["text"] for r in ROWS))
        self.assertEqual(len(results), len(ROWS))
        got = decide(model.chances([{"text": "smoke is burning"}, {"text": "a cooking recipe"}]), list(model.model.classes_), *t)
        self.assertEqual([g["card"] for g in got], ["safety.smoke", None])

    def test_mix_averages_models_with_the_same_card_order(self):
        vectors = {r["text"]: np.eye(4)[list(WORDS).index(r["label"])] for r in ROWS}
        mix = Mix(Letters, lambda: Pretrained(vectors)).fit(ROWS)
        self.assertTrue(np.allclose(mix.chances(ROWS).sum(1), 1))
        self.assertTrue(all((m.model.classes_ == mix.model.classes_).all() for m in mix.models))

    def test_split_uses_letters_only_for_finglish(self):
        rows = ROWS + [{"text": f"{w} hast {i}", "lang": "finglish", "label": l} for l, w in
                       {"dev.printer": "chap nemikone", "none": "dastoore ghaza", "safety.liquid": "ab rikhte", "safety.smoke": "dood mikone"}.items() for i in range(10)]
        vectors = {r["text"]: np.eye(4)[list(WORDS).index(r["label"])] for r in rows}
        split = Split(lambda: Pretrained(vectors)).fit(rows)
        english, finglish = [rows[0]], [rows[-1]]
        self.assertTrue(np.allclose(split.chances(english), split.rest.chances(english)))
        self.assertTrue(np.allclose(split.chances(finglish), split.letters.chances(finglish)))
        self.assertFalse(np.allclose(split.chances(finglish), split.rest.chances(finglish)))


if __name__ == "__main__":
    unittest.main()
