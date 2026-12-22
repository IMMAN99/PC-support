import tempfile
import unittest

from openpyxl import Workbook

from sheet_to_test import read_sheet


class SheetToTest(unittest.TestCase):
    def test_reads_filled_rows_by_number_and_skips_blank_ones(self):
        wb = Workbook()
        q = wb.active
        q.title = "سؤال‌ها"
        for r in (["شماره", "زبان", "موقعیت", "سؤال", "نویسنده"], [2, "فینگلیش", "x", " laptop dagh ", "ا"], [1, "فارسی", "x", None, None], [3, "فارسی", "x", "  ", None]):
            q.append(r)
        k = wb.create_sheet("کلید (برای Claude)")
        for r in (["شماره", "زبان", "انتظار"], [1, "fa", "none"], [2, "finglish", "hw.overheat"], [3, "fa", "none"]):
            k.append(r)
        for name in ("کلید (برای Claude)", "انتظار"):   # the second is what the owner's file calls it
            k.title = name
            self.check(wb)

    def check(self, wb):
        with tempfile.NamedTemporaryFile(suffix=".xlsx") as f:
            wb.save(f.name)
            self.assertEqual(read_sheet(f.name), [{"text": "laptop dagh", "lang": "finglish", "label": "hw.overheat"}])


if __name__ == "__main__":
    unittest.main()
