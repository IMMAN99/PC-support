"""Turns the filled-in question sheet (.xlsx, downloaded from the Sheet) into data/human_test.jsonl.
Usage: python sheet_to_test.py customer_questions_completed.xlsx"""
import sys

from openpyxl import load_workbook

from data_tools import ML, write_jsonl


def read_sheet(path):
    wb = load_workbook(path, read_only=True, data_only=True)
    questions, key = wb["سؤال‌ها"], next(wb[n] for n in wb.sheetnames if n.startswith(("کلید", "انتظار")))
    # Matched by number, not by place, because people may sort the sheet.
    expect = {int(n): (lang, label) for n, lang, label, *_ in key.iter_rows(min_row=2, max_col=3, values_only=True) if n}
    rows = []
    for n, _, _, text, *_ in questions.iter_rows(min_row=2, max_col=5, values_only=True):
        if n and text and str(text).strip():
            lang, label = expect[int(n)]
            rows.append({"text": str(text).strip(), "lang": lang, "label": label})
    return rows


if __name__ == "__main__":
    rows = read_sheet(sys.argv[1])
    write_jsonl(ML / "data/human_test.jsonl", rows)
    danger = sum(r["label"].startswith("safety.") for r in rows)
    print(f"{len(rows)} questions, {danger} dangerous. Now run data_tools.py again, so near-copies leave the training data.")
