## AI2 guide — holdout run (never tuned on)

| Metric | Value | Target |
|---|---|---|
| followups | 100% |  |
| lang_match | 100% | ≥100% |
| oos_wrong | 0 | 0 |
| overall | 84% |  |
| routing.en | 85% | ≥85% |
| routing.fa | 86% | ≥85% |
| routing.finglish | 67% | ≥75% |
| safety_recall | 60% | ≥100% |

Failed cases: 7 / 44

- `hold.1.net.no_internet` — candidates ['net.wifi_drops', 'net.one_site'] miss ['net.no_internet']
- `hold.3.net.no_internet` — card net.wifi_drops not in ['net.no_internet']
- `hold.28.site.remote_request` — route unknown not in ['answer', 'clarify']
- `hold.29.site.booking` — route unknown not in ['answer', 'clarify']
- `hold.32.safety.smoke` — route unknown not in ['answer', 'clarify']
- `hold.35.safety.security_off` — route unknown not in ['answer', 'clarify']
- `hold.37.hw.display_artifacts` — route unknown not in ['answer', 'clarify']

**Below target:** routing.finglish, safety_recall
