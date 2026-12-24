"""The last check before the site: the real messages through the server's own code and the page's own guide.
Usage: python check_site.py <folder from export_cpu.py> [node command]   (first: npm ci in backend/)"""
import json
import shlex
import subprocess
import sys

from data_tools import ML, read_jsonl
from evaluate import right, rules, table

if __name__ == "__main__":
    rows = read_jsonl(ML / "data/human_test.jsonl")
    node = shlex.split(sys.argv[2]) if len(sys.argv) > 2 else ["node"]
    got = json.loads(subprocess.run([*node, "--experimental-strip-types", str(ML / "server_answers.mjs"), sys.argv[1]], input=json.dumps([r["text"] for r in rows]),
                                    capture_output=True, encoding="utf-8", check=True).stdout)
    print(f"server and training differ by {got['off'] * 100:.2f}%; {got['ms']:.0f} ms per question; memory {got['memory']:.0f} MB\n")
    today, ours = rules(rows), rules(rows, got["out"])
    print(f"## {len(rows)} real messages on the site\n\n" + table(rows, {"today": today, "with our model": ours}) + "\n\nWrong with our model:\n")
    for i, (r, x) in enumerate(zip(rows, ours)):
        if not right(x, r["label"]):
            print(f"- {r.get('n', i + 1)}: wanted {r['label']}, got {x['card'] or x['candidates'] or x['route']}")
