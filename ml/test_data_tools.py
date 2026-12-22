import unittest

from data_tools import dedupe, normalize, parse_drafts, similarity, without_leaks


class DataTools(unittest.TestCase):
    def test_same_words_in_other_letters_match(self):
        self.assertEqual(normalize("وای‌فاي ۵ قطع شد!"), normalize("وای فای 5 قطع شد"))

    def test_near_copy_of_a_test_question_is_removed(self):
        train = [{"text": "my wifi keeps disconnecting!!"}, {"text": "printer is out of paper"}]
        kept, removed = without_leaks(train, ["My WiFi keeps disconnecting"])
        self.assertEqual([r["text"] for r in kept], ["printer is out of paper"])
        self.assertEqual(len(removed), 1)

    def test_empty_text_is_not_similar(self):
        self.assertEqual(similarity("سلام", "؟!"), 0.0)

    def test_drafts_reject_unknown_card_and_language(self):
        self.assertEqual(parse_drafts("#a\nf سلام", {"a"}), [{"text": "سلام", "lang": "fa", "label": "a"}])
        for bad in ("#b\nf سلام", "#a\nx hello", "f سلام", "#a\nf"):
            with self.assertRaises(ValueError):
                parse_drafts(bad, {"a"})

    def test_one_wording_under_two_cards_stops(self):
        a = {"text": "کند شد", "label": "a"}
        self.assertEqual(len(dedupe([a, dict(a)])), 1)
        with self.assertRaises(ValueError):
            dedupe([a, {"text": "کند شد", "label": "b"}])


if __name__ == "__main__":
    unittest.main()
