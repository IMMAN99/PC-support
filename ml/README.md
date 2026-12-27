# Our own search model (experiment)

Finds the right guide card for a question in Persian, English or Finglish, and spots dangerous situations.
Nothing here is used by the website. Work stays on `feat/own-ai`; do not merge it into `dev` until the owner says so.

| File | Job |
|---|---|
| `export_kb.js` | Reads the cards and trigger phrases from the site's knowledge file |
| `data_tools.py` | Builds the training data and removes anything close to a test question |
| `sheet_to_test.py` | Turns the owner's filled-in question sheet into the real test |
| `small_model.py` | Letter patterns and one classifier. Trains in seconds, no GPU |
| `export_cpu.py` | Shrinks `bge-m3` for a server without a GPU and measures it. Together with the letter model it is the best so far |
| `search_model.py` | The fine-tuned neural model (versions 1 to 3), kept for comparison |
| `final_test_on_colab.ipynb` | Tests the saved model on messages it has never seen, without training |
| `finglish.py` | Makes the server's small check for Finglish, which skips the meaning model |
| `check_site.py`, `server_answers.mjs` | The last check: real messages through the site's own server and page code |
| `make_test_model.py` | Makes the tiny model the backend tests use |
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
python small_model.py
```

`data/real_train.jsonl` (messages from real people, optional) is added to the training questions when it is there. It stays out of git.

Rules: never tune on `human_test.jsonl`. Once it has decided a gate, a second attempt needs new questions.
