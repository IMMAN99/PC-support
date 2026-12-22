import unittest

import numpy as np
import torch

from search_model import Search, contrastive_loss, split


class Fake:
    """Turns a text into a fixed vector by its first word, so card choice can be tested without a real model."""
    AXES = {"smoke": 0, "wet": 1, "print": 2, "sound": 3, "cook": 4}

    def encode(self, texts, **_):
        out = np.full((len(texts), 5), 0.05)
        for row, t in zip(out, texts):
            row[self.AXES[t.split(": ", 1)[1].split()[0]]] = 1
        return out / np.linalg.norm(out, axis=1, keepdims=True)


ROWS = [{"text": f"{w} {i}", "lang": "en", "label": l} for w, l in
        [("smoke", "safety.smoke"), ("wet", "safety.liquid"), ("print", "dev.printer"), ("sound", "dev.no_sound"), ("cook", "none")] for i in range(10)]
PASSAGES = [{"text": f"{w} card", "lang": "en", "label": l} for w, l in
            [("smoke", "safety.smoke"), ("wet", "safety.liquid"), ("print", "dev.printer"), ("sound", "dev.no_sound")]]


class SearchModel(unittest.TestCase):
    def test_picks_the_card_and_admits_not_knowing(self):
        got = Search(Fake()).fit(ROWS, PASSAGES).predict(["smoke now", "wet laptop", "print page", "cook rice"])
        self.assertEqual([r["card"] for r in got], ["safety.smoke", "safety.liquid", "dev.printer", None])
        self.assertEqual(got[3]["route"], "unknown")

    def test_one_odd_danger_example_does_not_make_everything_dangerous(self):
        odd = ROWS + [{"text": "print 99", "lang": "en", "label": "safety.smoke"}]
        got = Search(Fake()).fit(odd, PASSAGES).predict(["print page", "sound off"])
        self.assertEqual([r["card"] for r in got], ["dev.printer", "dev.no_sound"])

    def test_every_card_is_in_both_parts_and_nothing_is_shared(self):
        fit, val = split(ROWS)
        self.assertEqual({r["label"] for r in fit}, {r["label"] for r in val})
        self.assertFalse({r["text"] for r in fit} & {r["text"] for r in val})

    def test_loss_is_lower_when_cards_are_apart(self):
        labels = torch.tensor([0, 0, 1, 1, -1])
        apart = torch.eye(3)[[0, 0, 1, 1, 2]]
        mixed = torch.eye(3)[[0, 1, 0, 1, 2]]
        self.assertLess(contrastive_loss(apart, labels).item(), contrastive_loss(mixed, labels).item())


if __name__ == "__main__":
    unittest.main()
