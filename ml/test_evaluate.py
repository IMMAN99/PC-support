import unittest

from evaluate import right, together

A = lambda card: {"route": "answer", "card": card, "candidates": []}
UNKNOWN = {"route": "unknown", "card": None, "candidates": []}
ASK = {"route": "clarify", "card": None, "candidates": ["hw.noise", "safety.data_risk"]}


class Evaluate(unittest.TestCase):
    def test_model_can_add_a_danger_warning_but_never_remove_one(self):
        self.assertEqual(together(A("hw.noise"), A("safety.smoke"))["card"], "safety.smoke")
        self.assertEqual(together(A("safety.smoke"), UNKNOWN)["card"], "safety.smoke")

    def test_without_danger_the_model_decides(self):
        self.assertEqual(together(A("net.one_site"), A("err.browser"))["card"], "err.browser")
        self.assertEqual(together(A("net.one_site"), UNKNOWN)["route"], "unknown")

    def test_what_counts_as_right(self):
        self.assertTrue(right(ASK, "safety.data_risk"))
        self.assertTrue(right(UNKNOWN, "none"))
        self.assertTrue(right(A("hw.noise"), "hw.overheat|hw.noise"))
        self.assertFalse(right(A("hw.noise"), "hw.overheat|none"))
        self.assertFalse(right(A("hw.noise"), "none"))
        self.assertFalse(right(UNKNOWN, "hw.noise"))
        self.assertFalse(right(A("safety.smoke"), "not_safety:hw.overheat"))
        self.assertTrue(right(A("hw.overheat"), "not_safety:hw.overheat"))
        self.assertTrue(right(UNKNOWN, "not_safety"))


if __name__ == "__main__":
    unittest.main()
