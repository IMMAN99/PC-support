## AI2 guide — holdout2 run (never tuned on)

| Metric | Value | Target |
|---|---|---|
| followups | 100% |  |
| lang_match | 100% | ≥100% |
| oos_wrong | 0 | 0 |
| overall | 89% |  |
| routing.en | 87% | ≥85% |
| routing.fa | 87% | ≥85% |
| routing.finglish | 93% | ≥75% |
| safety_recall | 87% | ≥100% |

Failed cases: 5 / 45

- `hold2.2.safety.liquid` — route unknown not in ['answer', 'clarify']
- `hold2.12.safety.data_risk` — route unknown not in ['answer', 'clarify']
- `hold2.31.hw.display_artifacts` — route unknown not in ['answer', 'clarify']
- `hold2.41.upg.gaming_specs` — route unknown not in ['answer', 'clarify']
- `hold2.45.site.booking` — route unknown not in ['answer', 'clarify']

**Below target:** safety_recall
