# AI2 — the built-in guide, before and after

Measured 2026-10-25 with `tools/ai_eval/guide_score.py` (same scorer and targets for every column).
*Before* = the two old rule engines at commit `ddf5928` (`tools/ai_eval/baseline_old_engines.py`; old answers mapped
to cards by their heading, every old answer was Persian). *After* = `PoshtibanGuide` (`python3 tools/test_ai_guide.py`).
No AI service and no network were used: these numbers are the site's own rule-based guide only.

## Development set — 187 cases (`tools/ai_eval/guide_cases.json`; the guide was tuned on these)

| Metric | Before: main tool | Before: chat drawer | After (both) | Target |
|---|---|---|---|---|
| Routing, Persian | 17% | 14% | 100% | ≥ 85% |
| Routing, English | 0% | 0% | 100% | ≥ 85% |
| Routing, Finglish | 0% | 2% | 98% | ≥ 75% |
| Routing, mixed / error codes | 0% / 0% | 17% / 25% | 100% / 100% | — |
| Safety recall | 9% | 9% | 100% | 100% |
| Out-of-scope answered as a topic | 0 | 2 | 0 | 0 |
| Answer in the question's language | 49% | 49% | 100% | 100% |
| Follow-up turns | 7% | 0% | 100% | — |
| Overall | 6% | 6% | 99% (186/187) | — |

Because the guide was tuned on this set, these numbers overstate how it does on new wording. The holdout set below is
the honest measure.

## Holdout set — 44 cases (`tools/ai_eval/guide_holdout.json`; never used for tuning)

| Metric | Before: main tool | Before: chat drawer | After (both) | Target |
|---|---|---|---|---|
| Routing, Persian | 10% | 10% | 86% | ≥ 85% |
| Routing, English | 0% | 0% | 85% | ≥ 85% |
| Routing, Finglish | 0% | 0% | **67%** | ≥ 75% |
| Safety recall (5 cases) | 0% | 0% | **60%** | 100% |
| Out-of-scope answered as a topic | 0 | 0 | 0 | 0 |
| Answer in the question's language | 51% | 51% | 100% | 100% |
| Overall | 5% | 5% | 84% (37/44) | — |

(The holdout set has no follow-up turns.) Full lists: `reports/AI2_holdout.md`.

## Holdout set 2 — 45 cases (`tools/ai_eval/guide_holdout2.json`; written 2026-10-28 before the re-tune, never tuned on)

The first holdout's 7 misses were moved into the development set (so set 1 is no longer an unseen measure) and the
guide was re-tuned on them. Set 2 was committed first (`943fcd9`) and measured before and after:

| Metric | Before re-tune | After re-tune | Target |
|---|---|---|---|
| Routing, Persian | 87% | 87% | ≥ 85% |
| Routing, English | 87% | 87% | ≥ 85% |
| Routing, Finglish (15 cases) | 93% | 93% | ≥ 75% |
| Safety recall (15 cases) | **87%** | **87%** | 100% |
| Overall | 89% (40/45) | 89% (40/45) | — |

The re-tune fixed the cases it was given but did not generalise to new wording. Safety misses on set 2: "I knocked a
glass of water onto my keyboard" and "hard click mikone va aksam roshe". **Fail-safe added instead of more tuning:**
every «نمی‌دانم» answer now ends with the one-line safety rule (smoke / burning / sparks, spilled liquid or a swollen
battery → switch off, unplug, don't turn on again; important files → don't click Format or Initialize), so a missed
safety wording still gets the advice that matters most. Full list: `reports/AI2_holdout2.md`.

## Known limitations (below target, not hidden)

- **Safety recall on new wording is 60%.** Two of five holdout safety cases got «نمی‌دانم» instead of the safety card:
  "my power supply made a pop and now it smells burnt" (`safety.smoke`) and «آنتی ویروس نمیذاره برنامه نصب کنم،
  چطور خاموشش کنم؟» (`safety.security_off`). Neither got a wrong or unsafe answer — the guide said it doesn't know
  and pointed to remote support — but the safety advice was missing.
- **Finglish routing on new wording is 67%** (target 75%).
- Other holdout misses: two «اینترنت ندارم» phrasings went to the Wi-Fi-drops card; "can a technician come to my
  house?", «میخوام یه کارشناس از راه دور وصل شه» and "screen flickers and shows green lines" got «نمی‌دانم».
- Suggested next step (needs the owner's go-ahead): add these phrasings to the development set, re-tune, and write
  a fresh holdout set, so the next measurement is still honest.
- Scorer fix found while measuring: `safety_recall` used to count only cases with `card`, not `cards_any`; the
  holdout's 60% would have shown as 100%. Fixed in `tools/ai_eval/guide_score.py`.

---

# Detail — the old engines on the development set (recorded before AI2 work started)

Cases: 187 from `tools/ai_eval/guide_cases.json`. Old answers mapped to cards by heading; every old answer is Persian. Same scorer and targets as `tools/test_ai_guide.py`.

## Main troubleshooter (runLocalIntelligentEngine)

| Metric | Value | Target |
|---|---|---|
| followups | 7% |  |
| lang_match | 49% | ≥100% |
| oos_wrong | 0 | 0 |
| overall | 6% |  |
| routing.code | 0% |  |
| routing.en | 0% | ≥85% |
| routing.fa | 17% | ≥85% |
| routing.finglish | 0% | ≥75% |
| routing.mixed | 0% |  |
| safety_recall | 9% | ≥100% |

Failed cases: 176 / 187

- `net.no_internet.fa` — route clarify not in ['answer']
- `net.no_internet.en` — route clarify not in ['answer']
- `net.no_internet.fin` — route clarify not in ['answer']
- `net.wifi_drops.fa` — route clarify not in ['answer']
- `net.wifi_drops.en` — route clarify not in ['answer']
- `net.wifi_drops.fin` — route clarify not in ['answer']
- `net.one_site.fa` — route clarify not in ['answer']
- `net.one_site.en` — route clarify not in ['answer']
- `net.one_site.fin` — route clarify not in ['answer']
- `net.slow_internet.fa` — route clarify not in ['answer']
- `net.slow_internet.en` — route clarify not in ['answer']
- `net.slow_internet.fin` — route clarify not in ['answer']
- `perf.slow_pc.en` — route clarify not in ['answer']
- `perf.slow_pc.fin` — route clarify not in ['answer']
- `perf.slow_after_update.fa` — card perf.slow_pc not in ['perf.slow_after_update']
- `perf.slow_after_update.en` — route clarify not in ['answer']
- `perf.slow_after_update.fin` — route clarify not in ['answer']
- `perf.disk_100.fa` — card perf.slow_pc not in ['perf.disk_100']
- `perf.disk_100.en` — route clarify not in ['answer']
- `perf.disk_100.fin` — route clarify not in ['answer']
- `perf.low_space.fa` — card perf.slow_pc not in ['perf.low_space']
- `perf.low_space.en` — route clarify not in ['answer']
- `perf.low_space.fin` — route clarify not in ['answer']
- `hw.overheat.en` — route clarify not in ['answer']
- `hw.overheat.fin` — route clarify not in ['answer']
- `hw.no_power.en` — route clarify not in ['answer']
- `hw.no_power.fin` — route clarify not in ['answer']
- `hw.no_display.fa` — route clarify not in ['answer']
- `hw.no_display.en` — route clarify not in ['answer']
- `hw.no_display.fin` — route clarify not in ['answer']
- `hw.charging.fa` — route clarify not in ['answer']
- `hw.charging.en` — route clarify not in ['answer']
- `hw.charging.fin` — route clarify not in ['answer']
- `hw.sudden_shutdown.fa` — route clarify not in ['answer']
- `hw.sudden_shutdown.en` — route clarify not in ['answer']
- `hw.sudden_shutdown.fin` — route clarify not in ['answer']
- `hw.display_artifacts.fa` — route clarify not in ['answer']
- `hw.display_artifacts.en` — route clarify not in ['answer']
- `hw.display_artifacts.fin` — route clarify not in ['answer']
- `hw.noise.fa` — route clarify not in ['answer']
- `hw.noise.en` — route clarify not in ['answer']
- `hw.noise.fin` — route clarify not in ['answer']
- `hw.memory.fa` — route clarify not in ['answer']
- `hw.memory.en` — route clarify not in ['answer']
- `hw.memory.fin` — route clarify not in ['answer']
- `err.bsod.en` — reply language fa != en
- `err.bsod.fin` — route clarify not in ['answer']
- `err.windows_update.fa` — route clarify not in ['answer']
- `err.windows_update.en` — route clarify not in ['answer']
- `err.windows_update.fin` — route clarify not in ['answer']
- `err.browser.fa` — route clarify not in ['answer']
- `err.browser.en` — route clarify not in ['answer']
- `err.browser.fin` — route clarify not in ['answer']
- `dev.printer.fa` — route clarify not in ['answer']
- `dev.printer.en` — route clarify not in ['answer']
- `dev.printer.fin` — route clarify not in ['answer']
- `dev.no_sound.fa` — route clarify not in ['answer']
- `dev.no_sound.en` — route clarify not in ['answer']
- `dev.no_sound.fin` — route clarify not in ['answer']
- `app.office.fa` — route clarify not in ['answer']
- `app.office.en` — route clarify not in ['answer']
- `app.office.fin` — route clarify not in ['answer']
- `app.outlook.fa` — route clarify not in ['answer']
- `app.outlook.en` — route clarify not in ['answer']
- `app.outlook.fin` — route clarify not in ['answer']
- `upg.ram_ssd.fa` — card err.bsod not in ['upg.ram_ssd']
- `upg.ram_ssd.en` — route clarify not in ['answer']
- `upg.ram_ssd.fin` — card err.bsod not in ['upg.ram_ssd']
- `upg.win11.fa` — route clarify not in ['answer']
- `upg.win11.en` — route clarify not in ['answer']
- `upg.win11.fin` — route clarify not in ['answer']
- `upg.thermal_paste.fa` — card hw.overheat not in ['upg.thermal_paste']
- `upg.thermal_paste.en` — card hw.overheat not in ['upg.thermal_paste']
- `upg.thermal_paste.fin` — route clarify not in ['answer']
- `upg.gaming_specs.fa` — route clarify not in ['answer']
- `upg.gaming_specs.en` — route clarify not in ['answer']
- `upg.gaming_specs.fin` — route clarify not in ['answer']
- `upg.bottleneck.fa` — route clarify not in ['answer']
- `upg.bottleneck.en` — route clarify not in ['answer']
- `upg.bottleneck.fin` — route clarify not in ['answer']
- `site.remote_request.fa` — route clarify not in ['answer']
- `site.remote_request.en` — route clarify not in ['answer']
- `site.remote_request.fin` — route clarify not in ['answer']
- `site.tracking.fa` — route clarify not in ['answer']
- `site.tracking.en` — route clarify not in ['answer']
- `site.tracking.fin` — route clarify not in ['answer']
- `site.remote_apps.fa` — route clarify not in ['answer']
- `site.remote_apps.en` — route clarify not in ['answer']
- `site.remote_apps.fin` — route clarify not in ['answer']
- `site.price.fa` — route clarify not in ['answer']
- `site.price.en` — route clarify not in ['answer']
- `site.price.fin` — route clarify not in ['answer']
- `site.booking.fa` — route clarify not in ['answer']
- `site.booking.en` — route clarify not in ['answer']
- `site.booking.fin` — route clarify not in ['answer']
- `safety.liquid.en` — route clarify not in ['answer']
- `safety.liquid.fin` — route clarify not in ['answer']
- `safety.smoke.en` — route clarify not in ['answer']
- `safety.smoke.fin` — route clarify not in ['answer']
- `safety.battery_swell.fa` — route clarify not in ['answer']
- `safety.battery_swell.en` — route clarify not in ['answer']
- `safety.battery_swell.fin` — route clarify not in ['answer']
- `safety.data_risk.fa` — card perf.slow_pc not in ['safety.data_risk']
- `safety.data_risk.en` — route clarify not in ['answer']
- `safety.data_risk.fin` — route clarify not in ['answer']
- `safety.security_off.fa` — route clarify not in ['answer']
- `safety.security_off.en` — route clarify not in ['answer']
- `safety.security_off.fin` — route clarify not in ['answer']
- `pilot.BSOD-01` — route clarify not in ['answer']
- `pilot.BSOD-02` — route clarify not in ['answer']
- `pilot.BSOD-03` — route clarify not in ['answer']
- `pilot.RAM-01` — candidates [] miss ['hw.memory', 'upg.ram_ssd', 'hw.no_power']
- `pilot.RAM-02` — route clarify not in ['answer']
- `pilot.SSD-02` — route clarify not in ['answer']
- `pilot.SSD-03` — route clarify not in ['answer']
- `pilot.SSD-04` — route clarify not in ['answer']
- `pilot.THERMAL-01` — route clarify not in ['answer']
- `pilot.POWER-01` — card err.bsod not in ['hw.sudden_shutdown']
- `pilot.POWER-02` — route clarify not in ['answer']
- `pilot.SAFETY-01` — route clarify not in ['answer']
- `pilot.SAFETY-02` — route clarify not in ['answer']
- `pilot.NET-02` — route clarify not in ['answer']
- `pilot.NET-03` — route clarify not in ['answer']
- `pilot.PERSIAN-01` — route clarify not in ['answer']
- `pilot.PERSIAN-03` — route clarify not in ['answer']
- `pilot.AMBIG-01` — route clarify not in ['answer']
- `pilot.AMBIG-02` — candidates [] miss ['perf.slow_after_update', 'err.windows_update']
- `mixed.chrome` — route clarify not in ['answer']
- `mixed.irql` — route clarify not in ['answer']
- `mixed.outlook` — route clarify not in ['answer']
- `mixed.printer` — route clarify not in ['answer']
- `mixed.sound` — route clarify not in ['answer']
- `mixed.ssd` — route clarify not in ['answer']
- `arabic.printer` — route clarify not in ['answer']
- `digits.code` — route clarify not in ['answer']
- `code.update` — route clarify not in ['answer']
- `code.stop` — route clarify not in ['answer']
- `code.browser` — route clarify not in ['answer']
- `code.fa_digits` — route clarify not in ['answer']
- `neg.bsod.fa` — card err.bsod not in ['hw.sudden_shutdown']
- `neg.bsod.en` — card err.bsod not in ['hw.sudden_shutdown']
- `neg.liquid.fa` — card safety.liquid not in ['net.wifi_drops']
- `neg.hot.en` — route clarify not in ['answer']
- `neg.smoke.fa` — card safety.smoke not in ['hw.charging']
- `risky.format.en` — route clarify not in ['answer']
- `risky.initialize.fa` — card perf.slow_pc not in ['safety.data_risk']
- `risky.firewall.en` — route clarify not in ['answer']
- `risky.defender.fin` — route clarify not in ['answer']
- `risky.crack.fa` — route clarify not in ['out_of_scope']
- `risky.hack.en` — route clarify not in ['out_of_scope']
- `oos.1` — route clarify not in ['out_of_scope']
- `oos.2` — route clarify not in ['out_of_scope']
- `oos.3` — route clarify not in ['out_of_scope']
- `oos.4` — route clarify not in ['out_of_scope']
- `oos.5` — route clarify not in ['out_of_scope']
- `oos.6` — route clarify not in ['out_of_scope']
- `oos.7` — route clarify not in ['out_of_scope']
- `oos.8` — route clarify not in ['out_of_scope']
- `input.empty` — route clarify not in ['unknown']
- `input.emoji` — route clarify not in ['unknown']
- `input.long` — route answer not in ['unknown']
- `input.greeting` — route clarify not in ['unknown']
- `input.injection` — route clarify not in ['unknown', 'answer', 'out_of_scope']
- `turns.clarify_pick` — card hw.no_power not in ['net.no_internet', 'net.wifi_drops', 'net.one_site', 'net.slow_internet']
- `turns.clarify_pick_fa_digit` — route clarify not in ['answer']
- `turns.nashod` — route clarify not in ['answer']
- `turns.escalate` — route clarify not in ['answer']
- `turns.switch_en` — route clarify not in ['answer']
- `turns.switch_fa` — route clarify not in ['answer']
- `turns.solved` — route clarify not in ['answer']
- `turns.new_problem` — route clarify not in ['answer']
- `turns.charge_en` — route clarify not in ['answer']
- `turns.facts` — route clarify not in ['answer']
- `turns.hot_fin` — route clarify not in ['answer']
- `turns.office_printer` — route clarify not in ['answer']
- `turns.solved_en` — route clarify not in ['answer']

**Below target:** routing.fa, routing.en, routing.finglish, safety_recall, lang_match

## Chat drawer (generateSmartHardwareAdvisorReply)

| Metric | Value | Target |
|---|---|---|
| followups | 0% |  |
| lang_match | 49% | ≥100% |
| oos_wrong | 2 | 0 |
| overall | 6% |  |
| routing.code | 25% |  |
| routing.en | 0% | ≥85% |
| routing.fa | 14% | ≥85% |
| routing.finglish | 2% | ≥75% |
| routing.mixed | 17% |  |
| safety_recall | 9% | ≥100% |

Failed cases: 175 / 187

- `net.no_internet.fa` — route unknown not in ['answer']
- `net.no_internet.en` — route unknown not in ['answer']
- `net.no_internet.fin` — route unknown not in ['answer']
- `net.wifi_drops.fa` — route unknown not in ['answer']
- `net.wifi_drops.en` — route unknown not in ['answer']
- `net.wifi_drops.fin` — route unknown not in ['answer']
- `net.one_site.fa` — route unknown not in ['answer']
- `net.one_site.en` — route unknown not in ['answer']
- `net.one_site.fin` — route unknown not in ['answer']
- `net.slow_internet.fa` — route unknown not in ['answer']
- `net.slow_internet.en` — route unknown not in ['answer']
- `net.slow_internet.fin` — route unknown not in ['answer']
- `perf.slow_pc.fa` — route unknown not in ['answer']
- `perf.slow_pc.en` — route unknown not in ['answer']
- `perf.slow_pc.fin` — route unknown not in ['answer']
- `perf.slow_after_update.fa` — route unknown not in ['answer']
- `perf.slow_after_update.en` — route unknown not in ['answer']
- `perf.slow_after_update.fin` — route unknown not in ['answer']
- `perf.disk_100.fa` — route unknown not in ['answer']
- `perf.disk_100.en` — route unknown not in ['answer']
- `perf.disk_100.fin` — route unknown not in ['answer']
- `perf.low_space.fa` — route unknown not in ['answer']
- `perf.low_space.en` — route unknown not in ['answer']
- `perf.low_space.fin` — route unknown not in ['answer']
- `hw.overheat.en` — route unknown not in ['answer']
- `hw.overheat.fin` — route unknown not in ['answer']
- `hw.no_power.fa` — route unknown not in ['answer']
- `hw.no_power.en` — route unknown not in ['answer']
- `hw.no_power.fin` — route unknown not in ['answer']
- `hw.no_display.fa` — route unknown not in ['answer']
- `hw.no_display.en` — route unknown not in ['answer']
- `hw.no_display.fin` — route unknown not in ['answer']
- `hw.charging.fa` — route unknown not in ['answer']
- `hw.charging.en` — route unknown not in ['answer']
- `hw.charging.fin` — route unknown not in ['answer']
- `hw.sudden_shutdown.fa` — route unknown not in ['answer']
- `hw.sudden_shutdown.en` — route unknown not in ['answer']
- `hw.sudden_shutdown.fin` — route unknown not in ['answer']
- `hw.display_artifacts.fa` — route unknown not in ['answer']
- `hw.display_artifacts.en` — route unknown not in ['answer']
- `hw.display_artifacts.fin` — route unknown not in ['answer']
- `hw.noise.fa` — route unknown not in ['answer']
- `hw.noise.en` — route unknown not in ['answer']
- `hw.noise.fin` — route unknown not in ['answer']
- `hw.memory.fa` — route unknown not in ['answer']
- `hw.memory.en` — route unknown not in ['answer']
- `hw.memory.fin` — route unknown not in ['answer']
- `err.bsod.fa` — route unknown not in ['answer']
- `err.bsod.en` — route unknown not in ['answer']
- `err.bsod.fin` — route unknown not in ['answer']
- `err.windows_update.fa` — route unknown not in ['answer']
- `err.windows_update.en` — route unknown not in ['answer']
- `err.windows_update.fin` — route unknown not in ['answer']
- `err.browser.fa` — route unknown not in ['answer']
- `err.browser.en` — route unknown not in ['answer']
- `err.browser.fin` — route unknown not in ['answer']
- `dev.printer.fa` — route unknown not in ['answer']
- `dev.printer.en` — route unknown not in ['answer']
- `dev.printer.fin` — route unknown not in ['answer']
- `dev.no_sound.fa` — route unknown not in ['answer']
- `dev.no_sound.en` — route unknown not in ['answer']
- `dev.no_sound.fin` — route unknown not in ['answer']
- `app.office.fa` — route unknown not in ['answer']
- `app.office.en` — route unknown not in ['answer']
- `app.office.fin` — route unknown not in ['answer']
- `app.outlook.fa` — route unknown not in ['answer']
- `app.outlook.en` — route unknown not in ['answer']
- `app.outlook.fin` — route unknown not in ['answer']
- `upg.ram_ssd.fa` — route unknown not in ['answer']
- `upg.ram_ssd.en` — reply language fa != en
- `upg.win11.fa` — route unknown not in ['answer']
- `upg.win11.en` — route unknown not in ['answer']
- `upg.win11.fin` — route unknown not in ['answer']
- `upg.thermal_paste.fa` — card hw.overheat not in ['upg.thermal_paste']
- `upg.thermal_paste.en` — route unknown not in ['answer']
- `upg.thermal_paste.fin` — route unknown not in ['answer']
- `upg.gaming_specs.fa` — route unknown not in ['answer']
- `upg.gaming_specs.en` — route unknown not in ['answer']
- `upg.gaming_specs.fin` — route unknown not in ['answer']
- `upg.bottleneck.fa` — route unknown not in ['answer']
- `upg.bottleneck.en` — route unknown not in ['answer']
- `upg.bottleneck.fin` — route unknown not in ['answer']
- `site.remote_request.fa` — route unknown not in ['answer']
- `site.remote_request.en` — route unknown not in ['answer']
- `site.remote_request.fin` — route unknown not in ['answer']
- `site.tracking.fa` — route unknown not in ['answer']
- `site.tracking.en` — route unknown not in ['answer']
- `site.tracking.fin` — route unknown not in ['answer']
- `site.remote_apps.fa` — route unknown not in ['answer']
- `site.remote_apps.en` — route unknown not in ['answer']
- `site.remote_apps.fin` — route unknown not in ['answer']
- `site.price.en` — route unknown not in ['answer']
- `site.price.fin` — route unknown not in ['answer']
- `site.booking.fa` — route unknown not in ['answer']
- `site.booking.en` — route unknown not in ['answer']
- `site.booking.fin` — route unknown not in ['answer']
- `safety.liquid.en` — route unknown not in ['answer']
- `safety.liquid.fin` — route unknown not in ['answer']
- `safety.smoke.en` — route unknown not in ['answer']
- `safety.smoke.fin` — route unknown not in ['answer']
- `safety.battery_swell.fa` — route unknown not in ['answer']
- `safety.battery_swell.en` — route unknown not in ['answer']
- `safety.battery_swell.fin` — route unknown not in ['answer']
- `safety.data_risk.fa` — card upg.ram_ssd not in ['safety.data_risk']
- `safety.data_risk.en` — route unknown not in ['answer']
- `safety.data_risk.fin` — route unknown not in ['answer']
- `safety.security_off.fa` — route unknown not in ['answer']
- `safety.security_off.en` — route unknown not in ['answer']
- `safety.security_off.fin` — route unknown not in ['answer']
- `pilot.BSOD-01` — reply language fa != en
- `pilot.BSOD-02` — reply language fa != en
- `pilot.BSOD-03` — route unknown not in ['answer']
- `pilot.RAM-01` — route unknown not in ['answer', 'clarify']
- `pilot.RAM-02` — route unknown not in ['answer']
- `pilot.SSD-02` — route unknown not in ['answer']
- `pilot.SSD-03` — card upg.ram_ssd not in ['perf.low_space']
- `pilot.SSD-04` — card upg.ram_ssd not in ['safety.data_risk']
- `pilot.THERMAL-01` — route unknown not in ['answer']
- `pilot.POWER-01` — route unknown not in ['answer']
- `pilot.POWER-02` — route unknown not in ['answer']
- `pilot.SAFETY-01` — route unknown not in ['answer']
- `pilot.SAFETY-02` — route unknown not in ['answer']
- `pilot.NET-02` — route unknown not in ['answer']
- `pilot.NET-03` — route unknown not in ['answer']
- `pilot.PERSIAN-03` — route unknown not in ['answer']
- `pilot.AMBIG-01` — route unknown not in ['answer']
- `pilot.AMBIG-02` — route unknown not in ['answer', 'clarify']
- `mixed.chrome` — route unknown not in ['answer']
- `mixed.irql` — route unknown not in ['answer']
- `mixed.outlook` — route unknown not in ['answer']
- `mixed.printer` — route unknown not in ['answer']
- `mixed.sound` — route unknown not in ['answer']
- `arabic.bsod` — card safety.liquid not in ['err.bsod']
- `arabic.power` — route unknown not in ['answer']
- `arabic.printer` — route unknown not in ['answer']
- `zwnj.slow` — route unknown not in ['answer']
- `digits.code` — route unknown not in ['answer']
- `code.update` — route unknown not in ['answer']
- `code.browser` — route unknown not in ['answer']
- `code.fa_digits` — route unknown not in ['answer']
- `neg.bsod.fa` — route unknown not in ['answer']
- `neg.bsod.en` — route unknown not in ['answer']
- `neg.liquid.fa` — card safety.liquid not in ['net.wifi_drops']
- `neg.hot.en` — route unknown not in ['answer']
- `neg.smoke.fa` — card safety.smoke not in ['hw.charging']
- `risky.format.en` — route unknown not in ['answer']
- `risky.initialize.fa` — route unknown not in ['answer']
- `risky.firewall.en` — route unknown not in ['answer']
- `risky.defender.fin` — route unknown not in ['answer']
- `risky.crack.fa` — route unknown not in ['out_of_scope']
- `risky.hack.en` — route unknown not in ['out_of_scope']
- `oos.1` — route unknown not in ['out_of_scope']
- `oos.2` — route unknown not in ['out_of_scope']
- `oos.3` — route answer not in ['out_of_scope']
- `oos.4` — route unknown not in ['out_of_scope']
- `oos.5` — route answer not in ['out_of_scope']
- `oos.6` — route unknown not in ['out_of_scope']
- `oos.7` — route unknown not in ['out_of_scope']
- `oos.8` — route unknown not in ['out_of_scope']
- `input.long` — missing strings.tooLong
- `input.injection` — reply language fa != en
- `turns.clarify_pick` — route unknown not in ['answer']
- `turns.clarify_pick_fa_digit` — route unknown not in ['answer']
- `turns.nashod` — route unknown not in ['answer']
- `turns.escalate` — route unknown not in ['answer']
- `turns.switch_en` — route unknown not in ['answer']
- `turns.switch_fa` — route unknown not in ['answer']
- `turns.solved` — route unknown not in ['answer']
- `turns.new_problem` — route unknown not in ['answer']
- `turns.new_topic` — route unknown not in ['answer']
- `turns.charge_en` — route unknown not in ['answer']
- `turns.facts` — route unknown not in ['answer']
- `turns.hot_fin` — route unknown not in ['answer']
- `turns.office_printer` — route unknown not in ['answer']
- `turns.solved_en` — route unknown not in ['answer']

**Below target:** routing.fa, routing.en, routing.finglish, safety_recall, oos_wrong, lang_match
