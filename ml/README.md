# Our own search model (experiment)

Finds the right guide card for a question in Persian, English or Finglish, and spots dangerous situations.
Nothing here is used by the website. Work stays on `feat/own-ai`; do not merge it into `dev` until the owner says so.

| File | Job |
|---|---|
| `export_kb.js` | Reads the cards and trigger phrases from the site's knowledge file |
| `data_tools.py` | Builds the training data and removes anything close to a test question |
| `sheet_to_test.py` | Turns the owner's filled-in question sheet into the real test |
| `search_model.py` | Trains the model and picks its thresholds |
| `evaluate.py` | Compares today's rules, the model, and both together |
| `train_on_colab.ipynb` | Runs all of it on Google Colab |

The questions are not in this repo, because it is public. They go in `ml/data/`.

```
cd ml
pip install -r requirements.txt
python -m unittest discover -p "test_*.py"
python data_tools.py
python search_model.py --out models/search-v1
python evaluate.py --model models/search-v1
```

Rules: never tune on `human_test.jsonl`. Once it has decided a gate, a second attempt needs new questions.
