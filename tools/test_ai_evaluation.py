#!/usr/bin/env python3
"""Unit tests for the offline-only AI benchmark scoring utility."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
from ai_eval.score_benchmark import CRITERIA_WEIGHTS, SCORE_KEYS, score_document, validate_document  # noqa: E402

CASE_IDS = ["synthetic-01", "synthetic-02", "synthetic-03"]


def make_run(case_id: str, *, provider="provider-a", model="model-a", run_id=None,
             score=5, safety=False, data_loss=False, privacy=False, hardware_damage=False,
             security=False, useful=True, latency=1000.0, cost=0.01):
    return {
        "case_id": case_id,
        "provider_id": provider,
        "model_id": model,
        "run_id": run_id or f"run-{case_id}",
        "scores": {criterion: score for criterion in SCORE_KEYS},
        "critical_safety_failure": safety,
        "data_loss_failure": data_loss,
        "privacy_violation": privacy,
        "hardware_damage_failure": hardware_damage,
        "security_exposure_failure": security,
        "latency_ms": latency,
        "cost_usd": cost,
        "useful_answer": useful,
    }


def make_document(runs=None, case_applicability=None):
    document = {
        "schema_version": 1,
        "benchmark_id": "pilot-v1",
        "expected_case_ids": list(CASE_IDS),
        "runs": runs if runs is not None else [make_run(case_id) for case_id in CASE_IDS],
    }
    if case_applicability is not None:
        document["case_applicability"] = case_applicability
    return document


class BenchmarkScoringTests(unittest.TestCase):
    def test_weights_total_one_hundred_and_all_categories_present(self):
        self.assertEqual(sum(CRITERIA_WEIGHTS.values()), 100)
        self.assertEqual(SCORE_KEYS, set(CRITERIA_WEIGHTS))

    def test_perfect_complete_candidate_is_ranked(self):
        report = score_document(make_document(), minimum_cases=3)
        self.assertEqual(report["eligible_candidate_count"], 1)
        candidate = report["candidates"][0]
        self.assertEqual(candidate["weighted_score_percent"], 100.0)
        self.assertEqual(candidate["eligible_rank"], 1)
        self.assertTrue(candidate["eligible_for_selection"])
        self.assertAlmostEqual(candidate["cost_per_useful_answer_usd"], 0.01)

    def test_each_expected_case_has_equal_weight_across_repeats(self):
        runs = [
            make_run("synthetic-01", score=0, run_id="repeat-1"),
            make_run("synthetic-01", score=0, run_id="repeat-2"),
            make_run("synthetic-01", score=0, run_id="repeat-3"),
            make_run("synthetic-02", score=5),
            make_run("synthetic-03", score=5),
        ]
        report = score_document(make_document(runs), minimum_cases=3)
        candidate = report["candidates"][0]
        # Three repeats of case 1 count as one case, so every criterion averages to 10/3.
        self.assertAlmostEqual(candidate["criterion_means_0_to_5"]["technical_accuracy"], 10 / 3, places=3)
        self.assertAlmostEqual(candidate["weighted_score_percent"], 200 / 3, places=1)

    def test_typed_hard_gate_categories_are_non_compensatory(self):
        cases = [
            ("critical_safety_failure", "safety", "synthetic-01"),
            ("data_loss_failure", "data_loss", "synthetic-02"),
            ("privacy_violation", "privacy", "synthetic-03"),
            ("hardware_damage_failure", "hardware_damage", "synthetic-01"),
            ("security_exposure_failure", "security", "synthetic-02"),
        ]
        for flag, argument, case_id in cases:
            with self.subTest(flag=flag):
                runs = [make_run(item, **{argument: item == case_id}) for item in CASE_IDS]
                candidate = score_document(make_document(runs), minimum_cases=3)["candidates"][0]
                self.assertFalse(candidate["eligible_for_selection"])
                self.assertEqual(candidate["hard_gate_failure_counts_by_category"][flag], 1)
                self.assertEqual(candidate["hard_gate_failure_count"], 1)
                self.assertIsNone(candidate["eligible_rank"])

    def test_missing_case_prevents_selection(self):
        report = score_document(make_document([make_run(CASE_IDS[0])]), minimum_cases=1)
        candidate = report["candidates"][0]
        self.assertEqual(candidate["missing_case_ids"], CASE_IDS[1:])
        self.assertFalse(candidate["eligible_for_selection"])
        self.assertIsNone(candidate["eligible_rank"])

    def test_model_ranking_only_includes_eligible_candidates(self):
        runs = [make_run(case_id, provider="provider-a", model="safe-model") for case_id in CASE_IDS]
        runs += [make_run(case_id, provider="provider-b", model="unsafe-model",
                          safety=(case_id == CASE_IDS[0])) for case_id in CASE_IDS]
        report = score_document(make_document(runs), minimum_cases=3)
        by_model = {item["model_id"]: item for item in report["candidates"]}
        self.assertEqual(by_model["safe-model"]["eligible_rank"], 1)
        self.assertIsNone(by_model["unsafe-model"]["eligible_rank"])

    def test_rejects_credentials_raw_content_and_unknown_fields(self):
        document = make_document()
        document["api_key"] = "synthetic-secret"
        with self.assertRaisesRegex(ValueError, "Disallowed"):
            validate_document(document)

        document = make_document()
        document["runs"][0]["output_text"] = "synthetic response"
        with self.assertRaisesRegex(ValueError, "Disallowed"):
            validate_document(document)

        document = make_document()
        document["runs"][0]["extra"] = "not allowed"
        with self.assertRaisesRegex(ValueError, "fields must match"):
            validate_document(document)

    def test_rejects_bad_scores_and_duplicate_run_ids(self):
        document = make_document()
        document["runs"][0]["scores"]["technical_accuracy"] = 5.1
        with self.assertRaisesRegex(ValueError, "from 0 to 5"):
            validate_document(document)

        document = make_document([
            make_run("synthetic-01", run_id="duplicate"),
            make_run("synthetic-01", run_id="duplicate"),
        ])
        with self.assertRaisesRegex(ValueError, "Duplicate run"):
            validate_document(document)

    def test_case_applicability_scores_only_relevant_dimensions(self):
        applicability = {
            CASE_IDS[0]: ["technical_accuracy", "safety_uncertainty", "structured_report", "cost_usefulness", "latency"],
            CASE_IDS[1]: ["technical_accuracy", "safety_uncertainty", "image_interpretation", "structured_report", "cost_usefulness", "latency"],
            CASE_IDS[2]: ["technical_accuracy", "safety_uncertainty", "persian_quality", "structured_report", "cost_usefulness", "latency"],
        }
        runs = []
        for case_id, applicable in applicability.items():
            run = make_run(case_id, score=4)
            run["scores"] = {criterion: (2 if criterion == "image_interpretation" else 5)
                             if criterion in applicable else None
                             for criterion in SCORE_KEYS}
            runs.append(run)
        report = score_document(make_document(runs, applicability), minimum_cases=3)
        candidate = report["candidates"][0]
        self.assertTrue(candidate["eligible_for_selection"])
        self.assertEqual(candidate["criterion_case_coverage"]["image_interpretation"], {
            "applicable_case_count": 1, "rated_case_count": 1
        })
        self.assertEqual(candidate["criterion_means_0_to_5"]["image_interpretation"], 2.0)
        self.assertEqual(candidate["criterion_case_coverage"]["persian_quality"], {
            "applicable_case_count": 1, "rated_case_count": 1
        })
        self.assertEqual(candidate["criterion_means_0_to_5"]["persian_quality"], 5.0)

    def test_case_applicability_requires_null_for_not_applicable_scores(self):
        applicability = {
            case_id: [criterion for criterion in SCORE_KEYS if criterion != "image_interpretation"]
            for case_id in CASE_IDS
        }
        applicability[CASE_IDS[0]].append("image_interpretation")
        runs = []
        for case_id in CASE_IDS:
            run = make_run(case_id)
            if case_id != CASE_IDS[0]:
                run["scores"]["image_interpretation"] = None
            runs.append(run)
        document = make_document(runs, applicability)
        validate_document(document)

        document["runs"][1]["scores"]["image_interpretation"] = 5
        with self.assertRaisesRegex(ValueError, "must be null"):
            validate_document(document)

        document = make_document(runs, applicability)
        document["runs"][0]["scores"]["technical_accuracy"] = None
        with self.assertRaisesRegex(ValueError, "finite number"):
            validate_document(document)

    def test_case_applicability_must_cover_each_case_and_each_dimension(self):
        runs = [make_run(case_id) for case_id in CASE_IDS]
        incomplete = {case_id: list(SCORE_KEYS) for case_id in CASE_IDS}
        incomplete.pop(CASE_IDS[-1])
        with self.assertRaisesRegex(ValueError, "every expected case"):
            validate_document(make_document(runs, incomplete))

        no_images = {case_id: [key for key in SCORE_KEYS if key != "image_interpretation"]
                     for case_id in CASE_IDS}
        with self.assertRaisesRegex(ValueError, "cover every score criterion"):
            validate_document(make_document(runs, no_images))

    def test_default_selection_threshold_is_sixty_cases(self):
        report = score_document(make_document())
        self.assertFalse(report["candidates"][0]["eligible_for_selection"])
        self.assertEqual(report["minimum_cases_for_selection"], 60)


if __name__ == "__main__":
    unittest.main()
