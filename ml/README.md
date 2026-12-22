# Our own search model (experiment)

Finds the right guide card for a question in Persian, English or Finglish, and spots dangerous situations.
Nothing here is used by the website. Work stays on `feat/own-ai`; do not merge it into `dev` until the owner says so.

| File | Job |
|---|---|
| `export_kb.js` | Reads the cards and trigger phrases from the site's knowledge file |
| `data_tools.py` | Builds the training data and removes anything close to a test question |
| `sheet_to_test.py` | Turns the owner's filled-in question sheet into the real test |
| `search_model.py` | Trains the model, scores every question with a model that never saw it, and picks the thresholds from that |
| `evaluate.py` | Compares today's rules, the model, and both together |
| `train_on_colab.ipynb` | Runs all of it on Google Colab |

[Open the notebook in Colab](https://colab.research.google.com/github/IMMAN99/PC-support/blob/feat%2Fown-ai/ml/train_on_colab.ipynb)

This repo is public. The drafted training questions (`data/drafts/`) are in it by the owner's choice.
The human test questions, any customer wording and the trained models must never be added.

```
cd ml
pip install -r requirements.txt
python -m unittest discover -p "test_*.py"
python data_tools.py
python search_model.py --out models/search-v3
python evaluate.py --model models/search-v3
```

Rules: never tune on `human_test.jsonl`. Once it has decided a gate, a second attempt needs new questions.
