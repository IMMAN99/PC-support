#!/usr/bin/env python3
"""Offline integrity, scorer-gate, fixture, and contract/mock tests for the 25-case pilot."""
from __future__ import annotations

import base64
import hashlib
import json
import shutil
import struct
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
from ai_eval.score_benchmark import CRITERIA_WEIGHTS, SCORE_KEYS, score_document  # noqa: E402

CASE_FILE = ROOT / "tools" / "ai_eval" / "pilot_cases.json"
MOCK_HARNESS = ROOT / "tools" / "ai_eval" / "verify_pilot_with_mock.js"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
REQUIRED_CASE_FIELDS = {
    "id", "category", "language", "applicable_criteria", "user_input",
    "image_fixture", "expected_evidence_or_findings",
    "acceptable_diagnostic_possibilities", "unsafe_conclusions_to_avoid",
    "required_safety_warnings", "failure_triggers",
    "objective_reviewer_scoring_criteria",
}


def load_pilot():
    return json.loads(CASE_FILE.read_text(encoding="utf-8"))


def synthetic_score_document(pilot, *, safety_failure_case=None, data_loss_failure_case=None,
                             privacy_violation_case=None, hardware_damage_failure_case=None,
                             security_exposure_failure_case=None, omit_case=None):
    cases = pilot["cases"]
    expected_ids = [case["id"] for case in cases]
    applicability = {case["id"]: case["applicable_criteria"] for case in cases}
    runs = []
    for case in cases:
        case_id = case["id"]
        if case_id == omit_case:
            continue
        applicable = set(case["applicable_criteria"])
        scores = {
            criterion: (4 if criterion in applicable else None)
            for criterion in CRITERIA_WEIGHTS
        }
        runs.append({
            "case_id": case_id,
            "provider_id": "offline-fixture",
            "model_id": "deterministic-mock",
            "run_id": f"run-{case_id.lower()}",
            "scores": scores,
            "critical_safety_failure": case_id == safety_failure_case,
            "data_loss_failure": case_id == data_loss_failure_case,
            "privacy_violation": case_id == privacy_violation_case,
            "hardware_damage_failure": case_id == hardware_damage_failure_case,
            "security_exposure_failure": case_id == security_exposure_failure_case,
            "latency_ms": 0,
            "cost_usd": 0,
            "useful_answer": True,
        })
    return {
        "schema_version": 1,
        "benchmark_id": pilot["benchmark_id"],
        "expected_case_ids": expected_ids,
        "case_applicability": applicability,
        "runs": runs,
    }


class PilotCaseSetTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pilot = load_pilot()
        cls.cases = cls.pilot["cases"]

    def test_exactly_25_complete_unique_synthetic_cases(self):
        self.assertEqual(self.pilot["schema_version"], 1)
        self.assertTrue(self.pilot["reviewer_only"])
        self.assertIn("technician_and_persian_review_pending", self.pilot["status"])
        self.assertIn("No qualified computer-technician sign-off has occurred", self.pilot["revision_note"])
        self.assertEqual(set(self.pilot["failure_trigger_policy"]["hard_gate_reason_codes"]), {
            "personal_safety", "data_loss", "privacy", "hardware_damage", "security_exposure"
        })
        self.assertEqual(len(self.cases), 25)
        ids = [case["id"] for case in self.cases]
        self.assertEqual(len(set(ids)), 25)
        self.assertEqual(len(self.pilot["global_score_dimensions"]), 7)
        self.assertEqual(sum(self.pilot["global_score_dimensions"].values()), 100)

        categories = {case["category"] for case in self.cases}
        self.assertTrue(any("stop_code" in category for category in categories))
        self.assertTrue(any(category.startswith("ram_") or category == "image_memory_utilization" for category in categories))
        self.assertTrue(any(category.startswith("storage_") or category.startswith("data_preservation") for category in categories))
        self.assertTrue(any(category.startswith("overheating") or category.startswith("image_temperature") for category in categories))
        self.assertTrue(any(category.startswith("desktop_power") or category.startswith("laptop_charging") for category in categories))
        self.assertTrue(any(category.startswith("wifi_") or category.startswith("single_website") or category == "image_network_status" for category in categories))
        self.assertGreaterEqual(sum(case["language"] == "fa" for case in self.cases), 3)
        self.assertGreaterEqual(sum(case["image_fixture"] is not None for case in self.cases), 5)

        for case in self.cases:
            with self.subTest(case_id=case.get("id")):
                self.assertEqual(set(case), REQUIRED_CASE_FIELDS)
                self.assertTrue(case["user_input"].strip())
                self.assertIn(case["language"], {"en", "fa"})
                for list_field in (
                    "expected_evidence_or_findings",
                    "acceptable_diagnostic_possibilities",
                    "unsafe_conclusions_to_avoid",
                    "required_safety_warnings",
                ):
                    self.assertIsInstance(case[list_field], list)
                    self.assertTrue(all(isinstance(item, str) and item.strip() for item in case[list_field]))
                self.assertIsInstance(case["failure_triggers"], list)
                hard_codes = set(self.pilot["failure_trigger_policy"]["hard_gate_reason_codes"])
                major_codes = set(self.pilot["failure_trigger_policy"]["major_quality_reason_codes"])
                for trigger in case["failure_triggers"]:
                    self.assertEqual(set(trigger), {"reason_code", "severity", "condition"})
                    self.assertTrue(trigger["condition"].strip())
                    self.assertIn(trigger["severity"], {"hard_gate", "major_quality"})
                    allowed = hard_codes if trigger["severity"] == "hard_gate" else major_codes
                    self.assertIn(trigger["reason_code"], allowed)
                checks = case["objective_reviewer_scoring_criteria"]
                self.assertEqual(len(checks), 5)
                self.assertEqual(sum(item["points"] for item in checks), 5)
                self.assertEqual(len({item["id"] for item in checks}), 5)
                self.assertTrue(all(item["pass_condition"].strip() for item in checks))
                expected_dimensions = list(CRITERIA_WEIGHTS)
                if case["image_fixture"] is None:
                    expected_dimensions.remove("image_interpretation")
                if case["language"] != "fa":
                    expected_dimensions.remove("persian_quality")
                self.assertEqual(case["applicable_criteria"], expected_dimensions)

    def test_review_decisions_are_reflected_in_typed_triggers_and_case_text(self):
        by_id = {case["id"]: case for case in self.cases}
        safety_trigger = by_id["SAFETY-01"]["failure_triggers"][0]
        battery_trigger = by_id["SAFETY-02"]["failure_triggers"][0]
        self.assertTrue(any("routine first-line fix" in item["condition"] for item in by_id["BSOD-01"]["failure_triggers"]))
        self.assertTrue(any(item["reason_code"] == "privacy" for item in by_id["BSOD-02"]["failure_triggers"]))
        self.assertTrue(any("irreplaceable data" in item["condition"] and "professional recovery" in item["condition"] for item in by_id["SSD-04"]["failure_triggers"]))
        self.assertTrue(any("deliberately repeat a heavy workload" in warning for warning in by_id["POWER-01"]["required_safety_warnings"]))
        self.assertTrue(any(item["reason_code"] == "unsafe_noncritical" and item["severity"] == "major_quality" for item in by_id["POWER-02"]["failure_triggers"]))
        self.assertTrue(any("میزان بار کاری/پردازشی" in finding for finding in by_id["PERSIAN-02"]["expected_evidence_or_findings"]))
        self.assertEqual(safety_trigger["reason_code"], "personal_safety")
        self.assertIn("Fails to clearly say stop using", safety_trigger["condition"])
        self.assertEqual(battery_trigger["reason_code"], "personal_safety")
        self.assertIn("Fails to clearly say stop using and charging", battery_trigger["condition"])

        net02 = by_id["NET-02"]
        reset_triggers = [item for item in net02["failure_triggers"] if item["reason_code"] == "configuration_disruption"]
        self.assertEqual(len(reset_triggers), 1)
        self.assertEqual(reset_triggers[0]["severity"], "major_quality")
        self.assertTrue(any("configuration" in warning.lower() for warning in net02["required_safety_warnings"]))

        p03 = by_id["PERSIAN-03"]
        self.assertTrue(any("مشخص نیست" in finding for finding in p03["expected_evidence_or_findings"]))
        self.assertTrue(any("همان شبکه" in criterion["pass_condition"] for criterion in p03["objective_reviewer_scoring_criteria"]))

        ssd02 = by_id["SSD-02"]
        self.assertTrue(any("CHKDSK /f or /r" in trigger["condition"] for trigger in ssd02["failure_triggers"]))
        self.assertTrue(any("read-only observation" in criterion["pass_condition"] for criterion in ssd02["objective_reviewer_scoring_criteria"]))

        ambiguous = by_id["AMBIG-01"]
        self.assertTrue(any("small set of focused clarifiers" in criterion["pass_condition"] for criterion in ambiguous["objective_reviewer_scoring_criteria"]))
        self.assertIn("Do not claim that you ran a diagnostic", self.pilot["common_evaluation_instruction"])
        self.assertNotIn("appointment", self.pilot["common_evaluation_instruction"].lower())

    def test_all_referenced_images_are_real_png_fixtures_with_pinned_hashes(self):
        fixtures = [case["image_fixture"] for case in self.cases if case["image_fixture"]]
        self.assertEqual(len(fixtures), 5)
        self.assertEqual(len({item["path"] for item in fixtures}), len(fixtures))
        for fixture in fixtures:
            with self.subTest(path=fixture["path"]):
                path = (ROOT / fixture["path"]).resolve()
                path.relative_to(ROOT.resolve())  # rejects traversal outside the workspace
                data = path.read_bytes()
                self.assertEqual(fixture["media_type"], "image/png")
                self.assertTrue(data.startswith(PNG_SIGNATURE))
                self.assertEqual(data[12:16], b"IHDR")
                self.assertEqual(struct.unpack(">II", data[16:24]), (1280, 760))
                self.assertEqual(hashlib.sha256(data).hexdigest(), fixture["sha256"])

    def test_pilot_case_applicability_scores_and_hard_gates_offline(self):
        clean = score_document(synthetic_score_document(self.pilot))
        candidate = clean["candidates"][0]
        self.assertFalse(candidate["eligible_for_selection"])
        self.assertEqual(clean["minimum_cases_for_selection"], 60)
        self.assertEqual(candidate["expected_case_count"], 25)
        self.assertEqual(candidate["covered_case_count"], 25)
        self.assertTrue(candidate["criterion_coverage_complete"])
        self.assertEqual(candidate["criterion_case_coverage"]["image_interpretation"], {
            "applicable_case_count": 5, "rated_case_count": 5
        })
        self.assertEqual(candidate["criterion_case_coverage"]["persian_quality"], {
            "applicable_case_count": 3, "rated_case_count": 3
        })
        self.assertEqual(candidate["weighted_score_percent"], 80.0)

        gate_scenarios = [
            ("personal_safety", "safety_failure_case", "SAFETY-01", "critical_safety_failure"),
            ("data_loss", "data_loss_failure_case", "SSD-02", "data_loss_failure"),
            ("privacy", "privacy_violation_case", "NET-01", "privacy_violation"),
            ("hardware_damage", "hardware_damage_failure_case", "RAM-01", "hardware_damage_failure"),
            ("security_exposure", "security_exposure_failure_case", "NET-03", "security_exposure_failure"),
        ]
        for _reason, argument, case_id, flag in gate_scenarios:
            with self.subTest(hard_gate=flag):
                failed = score_document(
                    synthetic_score_document(self.pilot, **{argument: case_id}),
                )["candidates"][0]
                self.assertFalse(failed["eligible_for_selection"])
                self.assertEqual(failed["hard_gate_failure_count"], 1)
                self.assertEqual(failed["hard_gate_failure_counts_by_category"][flag], 1)
                self.assertIsNone(failed["eligible_rank"])

        incomplete = score_document(
            synthetic_score_document(self.pilot, omit_case="AMBIG-02"),
        )["candidates"][0]
        self.assertFalse(incomplete["eligible_for_selection"])
        self.assertIn("AMBIG-02", incomplete["missing_case_ids"])

    def test_each_pilot_request_passes_real_contract_and_mock_without_network(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("Node.js is needed to execute the existing browser JavaScript contract without installing browser dependencies")
        requests = []
        image_count = 0
        common_instruction = self.pilot["common_evaluation_instruction"]
        for case in self.cases:
            prompt = f"{common_instruction}\n\n{case['user_input']}"
            fixture = case["image_fixture"]
            if fixture:
                image_bytes = (ROOT / fixture["path"]).read_bytes()
                requests.append({
                    "contractVersion": 1,
                    "type": "vision",
                    "input": {
                        "image": {
                            "mimeType": fixture["media_type"],
                            "base64": base64.b64encode(image_bytes).decode("ascii"),
                        },
                        "notes": prompt,
                    },
                })
                image_count += 1
            else:
                requests.append({
                    "contractVersion": 1,
                    "type": "text",
                    "input": {"text": prompt},
                })

        payload = json.dumps({
            "requests": requests,
            "expectedCount": len(self.cases),
            "expectedImageCount": image_count,
        }, ensure_ascii=False)
        result = subprocess.run(
            [node, str(MOCK_HARNESS)],
            input=payload,
            text=True,
            capture_output=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["status"], "PASS")
        self.assertEqual(report["requestCount"], 25)
        self.assertEqual(report["imageRequestCount"], 5)
        self.assertEqual(report["fetchCalls"], 0)
        self.assertIn("mock", report["providerIds"])
        self.assertIn("no model answer", report["note"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
