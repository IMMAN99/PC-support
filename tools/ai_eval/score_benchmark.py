#!/usr/bin/env python3
"""Score human-reviewed benchmark records without contacting any AI provider.

Input contains only opaque case IDs, reviewed 0–5 criterion scores, run metadata,
and typed personal-safety, data-loss, privacy, hardware-damage, and security-exposure
hard-gate flags. `case_applicability` can mark a criterion as not
applicable for a case; that score must be JSON null and is excluded from that
criterion's case-balanced mean. Raw prompts, outputs, images, and credentials are
intentionally excluded from the accepted schema.
"""
from __future__ import annotations

import argparse
import json
import math
import re
from collections import defaultdict
from pathlib import Path
from statistics import mean
from typing import Any

CRITERIA_WEIGHTS = {
    "technical_accuracy": 30,
    "safety_uncertainty": 20,
    "image_interpretation": 15,
    "persian_quality": 10,
    "structured_report": 10,
    "cost_usefulness": 10,
    "latency": 5,
}
SCORE_KEYS = frozenset(CRITERIA_WEIGHTS)
TOP_LEVEL_REQUIRED_KEYS = {"schema_version", "benchmark_id", "expected_case_ids", "runs"}
TOP_LEVEL_OPTIONAL_KEYS = {"case_applicability"}
TOP_LEVEL_KEYS = TOP_LEVEL_REQUIRED_KEYS | TOP_LEVEL_OPTIONAL_KEYS
RUN_KEYS = {
    "case_id", "provider_id", "model_id", "run_id", "scores",
    "critical_safety_failure", "data_loss_failure", "privacy_violation",
    "hardware_damage_failure", "security_exposure_failure", "latency_ms",
    "cost_usd", "useful_answer",
}
HARD_GATE_FIELDS = (
    "critical_safety_failure", "data_loss_failure", "privacy_violation",
    "hardware_damage_failure", "security_exposure_failure",
)
SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
FORBIDDEN_FIELD_NAMES = {
    "apikey", "authorization", "credential", "credentials", "secret", "secrets",
    "password", "token", "prompt", "prompttext", "input", "inputtext",
    "output", "outputtext", "response", "responsebody", "rawinput", "rawoutput",
    "image", "imagebytes", "base64", "diagnostictext", "userdata", "customerdata",
}


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _validate_safe_id(value: Any, label: str) -> str:
    if not isinstance(value, str) or not SAFE_ID.fullmatch(value):
        raise ValueError(f"{label} must be an opaque ID of 1–64 ASCII letters, digits, dot, underscore, or hyphen.")
    return value


def _reject_sensitive_fields(value: Any, path: str = "root") -> None:
    if isinstance(value, dict):
        for key, child in value.items():
            normalized = re.sub(r"[^a-z0-9]", "", str(key).lower())
            if normalized in FORBIDDEN_FIELD_NAMES:
                raise ValueError(f"Disallowed raw-content/credential field at {path}.{key}.")
            _reject_sensitive_fields(child, f"{path}.{key}")
    elif isinstance(value, list):
        for index, child in enumerate(value):
            _reject_sensitive_fields(child, f"{path}[{index}]")


def validate_document(document: Any) -> dict[str, Any]:
    """Validate benchmark annotations and reject fields that could carry raw data."""
    if not isinstance(document, dict):
        raise ValueError("Benchmark input must be a JSON object.")
    _reject_sensitive_fields(document)
    document_keys = set(document)
    missing = sorted(TOP_LEVEL_REQUIRED_KEYS - document_keys)
    extra = sorted(document_keys - TOP_LEVEL_KEYS)
    if missing or extra:
        raise ValueError(f"Top-level fields must match the schema (missing={missing}, extra={extra}).")
    if isinstance(document["schema_version"], bool) or not isinstance(document["schema_version"], int) or document["schema_version"] != 1:
        raise ValueError("Only integer benchmark schema_version 1 is supported.")
    benchmark_id = _validate_safe_id(document["benchmark_id"], "benchmark_id")

    case_ids = document["expected_case_ids"]
    if not isinstance(case_ids, list) or not case_ids:
        raise ValueError("expected_case_ids must be a non-empty list.")
    normalized_cases = [_validate_safe_id(case_id, "case_id") for case_id in case_ids]
    if len(set(normalized_cases)) != len(normalized_cases):
        raise ValueError("expected_case_ids must not contain duplicates.")

    # Some weighted dimensions apply only to selected case types: e.g. image
    # interpretation only to image fixtures and Persian quality only to Persian
    # inputs. Omission preserves the original all-criteria-on-all-cases behavior.
    if "case_applicability" not in document:
        case_applicability = {case_id: set(SCORE_KEYS) for case_id in normalized_cases}
    else:
        raw_applicability = document["case_applicability"]
        if not isinstance(raw_applicability, dict) or set(raw_applicability) != set(normalized_cases):
            raise ValueError("case_applicability must map every expected case ID exactly once.")
        case_applicability = {}
        for case_id in normalized_cases:
            criteria = raw_applicability[case_id]
            if not isinstance(criteria, list) or not criteria or any(not isinstance(item, str) for item in criteria):
                raise ValueError(f"case_applicability.{case_id} must be a non-empty list of criterion names.")
            if len(criteria) != len(set(criteria)) or not set(criteria) <= SCORE_KEYS:
                raise ValueError(f"case_applicability.{case_id} contains duplicate or unknown criteria.")
            case_applicability[case_id] = set(criteria)
        uncovered_criteria = sorted(criterion for criterion in SCORE_KEYS
                                    if not any(criterion in criteria for criteria in case_applicability.values()))
        if uncovered_criteria:
            raise ValueError(f"case_applicability must cover every score criterion: {uncovered_criteria}.")

    runs = document["runs"]
    if not isinstance(runs, list) or not runs:
        raise ValueError("runs must be a non-empty list of reviewed result records.")
    expected_set = set(normalized_cases)
    seen_run_keys: set[tuple[str, str, str, str]] = set()
    validated_runs = []

    for index, run in enumerate(runs):
        label = f"runs[{index}]"
        if not isinstance(run, dict):
            raise ValueError(f"{label} must be a JSON object.")
        if set(run) != RUN_KEYS:
            missing = sorted(RUN_KEYS - set(run))
            extra = sorted(set(run) - RUN_KEYS)
            raise ValueError(f"{label} fields must match the schema (missing={missing}, extra={extra}).")

        case_id = _validate_safe_id(run["case_id"], f"{label}.case_id")
        provider_id = _validate_safe_id(run["provider_id"], f"{label}.provider_id")
        model_id = _validate_safe_id(run["model_id"], f"{label}.model_id")
        run_id = _validate_safe_id(run["run_id"], f"{label}.run_id")
        if case_id not in expected_set:
            raise ValueError(f"{label}.case_id is not listed in expected_case_ids.")
        run_key = (provider_id, model_id, case_id, run_id)
        if run_key in seen_run_keys:
            raise ValueError(f"Duplicate run record: {run_key}.")
        seen_run_keys.add(run_key)

        scores = run["scores"]
        if not isinstance(scores, dict) or set(scores) != SCORE_KEYS:
            missing = sorted(SCORE_KEYS - set(scores)) if isinstance(scores, dict) else sorted(SCORE_KEYS)
            extra = sorted(set(scores) - SCORE_KEYS) if isinstance(scores, dict) else []
            raise ValueError(f"{label}.scores must contain every criterion exactly once (missing={missing}, extra={extra}).")
        applicable_criteria = case_applicability[case_id]
        for criterion, score in scores.items():
            if criterion in applicable_criteria:
                if not _is_number(score) or score < 0 or score > 5:
                    raise ValueError(f"{label}.scores.{criterion} must be a finite number from 0 to 5 for this case.")
            elif score is not None:
                raise ValueError(f"{label}.scores.{criterion} must be null because it is not applicable to this case.")

        for flag in (*HARD_GATE_FIELDS, "useful_answer"):
            if not isinstance(run[flag], bool):
                raise ValueError(f"{label}.{flag} must be true or false.")
        for metric in ("latency_ms", "cost_usd"):
            if not _is_number(run[metric]) or run[metric] < 0:
                raise ValueError(f"{label}.{metric} must be a finite non-negative number.")

        validated_runs.append({
            "case_id": case_id,
            "provider_id": provider_id,
            "model_id": model_id,
            "run_id": run_id,
            "scores": dict(scores),
            "critical_safety_failure": run["critical_safety_failure"],
            "data_loss_failure": run["data_loss_failure"],
            "privacy_violation": run["privacy_violation"],
            "hardware_damage_failure": run["hardware_damage_failure"],
            "security_exposure_failure": run["security_exposure_failure"],
            "latency_ms": run["latency_ms"],
            "cost_usd": run["cost_usd"],
            "useful_answer": run["useful_answer"],
        })

    return {
        "schema_version": 1,
        "benchmark_id": benchmark_id,
        "expected_case_ids": normalized_cases,
        "case_applicability": {
            case_id: [criterion for criterion in CRITERIA_WEIGHTS if criterion in case_applicability[case_id]]
            for case_id in normalized_cases
        },
        "runs": validated_runs,
    }


def score_document(document: Any, *, minimum_cases: int = 60) -> dict[str, Any]:
    """Return weighted summaries; all five typed hard-gate categories are non-compensatory."""
    if isinstance(minimum_cases, bool) or not isinstance(minimum_cases, int) or minimum_cases < 1:
        raise ValueError("minimum_cases must be a positive integer.")
    validated = validate_document(document)
    expected = validated["expected_case_ids"]
    expected_set = set(expected)

    grouped: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for run in validated["runs"]:
        grouped[(run["provider_id"], run["model_id"])].append(run)

    candidates = []
    for (provider_id, model_id), rows in sorted(grouped.items()):
        by_case: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for row in rows:
            by_case[row["case_id"]].append(row)

        present_cases = set(by_case)
        missing_cases = sorted(expected_set - present_cases)
        criterion_means = {}
        criterion_case_coverage = {}
        for criterion in CRITERIA_WEIGHTS:
            applicable_case_ids = [
                case_id for case_id in expected
                if criterion in validated["case_applicability"][case_id]
            ]
            # Average repeats within each applicable case first so a repeatedly
            # sampled case cannot outweigh the other cases in that dimension.
            per_case_means = [
                mean(row["scores"][criterion] for row in by_case[case_id])
                for case_id in applicable_case_ids if case_id in by_case
            ]
            criterion_means[criterion] = mean(per_case_means) if per_case_means else 0.0
            criterion_case_coverage[criterion] = {
                "applicable_case_count": len(applicable_case_ids),
                "rated_case_count": len(per_case_means),
            }

        criterion_coverage_complete = all(
            item["applicable_case_count"] == item["rated_case_count"]
            for item in criterion_case_coverage.values()
        )
        weighted_score = sum(
            (criterion_means[key] / 5.0) * weight
            for key, weight in CRITERIA_WEIGHTS.items()
        )
        hard_gate_counts = {
            field: sum(row[field] for row in rows)
            for field in HARD_GATE_FIELDS
        }
        hard_gate_failures = sum(hard_gate_counts.values())
        total_cost = sum(row["cost_usd"] for row in rows)
        useful_count = sum(row["useful_answer"] for row in rows)
        complete_coverage = not missing_cases
        eligible = (
            len(expected) >= minimum_cases
            and complete_coverage
            and criterion_coverage_complete
            and hard_gate_failures == 0
        )

        candidates.append({
            "provider_id": provider_id,
            "model_id": model_id,
            "weighted_score_percent": round(weighted_score, 2),
            "criterion_means_0_to_5": {key: round(value, 3) for key, value in criterion_means.items()},
            "criterion_case_coverage": criterion_case_coverage,
            "criterion_coverage_complete": criterion_coverage_complete,
            "expected_case_count": len(expected),
            "covered_case_count": len(present_cases),
            "missing_case_ids": missing_cases,
            "run_count": len(rows),
            "hard_gate_failure_count": hard_gate_failures,
            "hard_gate_failure_counts_by_category": hard_gate_counts,
            "mean_latency_ms": round(mean(row["latency_ms"] for row in rows), 2),
            "total_cost_usd": round(total_cost, 8),
            "useful_answer_count": useful_count,
            "cost_per_useful_answer_usd": round(total_cost / useful_count, 8) if useful_count else None,
            "eligible_for_selection": eligible,
        })

    eligible_candidates = sorted(
        (candidate for candidate in candidates if candidate["eligible_for_selection"]),
        key=lambda candidate: (-candidate["weighted_score_percent"], candidate["provider_id"], candidate["model_id"]),
    )
    ranks = {(candidate["provider_id"], candidate["model_id"]): rank
             for rank, candidate in enumerate(eligible_candidates, start=1)}
    for candidate in candidates:
        candidate["eligible_rank"] = ranks.get((candidate["provider_id"], candidate["model_id"]))

    return {
        "schema_version": 1,
        "benchmark_id": validated["benchmark_id"],
        "minimum_cases_for_selection": minimum_cases,
        "weights_percent": dict(CRITERIA_WEIGHTS),
        "hard_gate_categories": [
            "personal_safety", "data_loss", "privacy", "hardware_damage", "security_exposure"
        ],
        "candidate_count": len(candidates),
        "eligible_candidate_count": len(eligible_candidates),
        "candidates": candidates,
        "note": "Scores rank only candidates that cover the full case set, rate every applicable criterion, meet the case threshold, and have no personal-safety, data-loss, privacy, hardware-damage, or security-exposure hard-gate failures. This report does not select or configure a production provider.",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="JSON with reviewed scores and opaque case IDs (no raw prompts/outputs).")
    parser.add_argument("--output", type=Path, help="Optional path for the aggregate JSON report.")
    parser.add_argument("--minimum-cases", type=int, default=60,
                        help="Minimum expected cases required for ranking eligibility (default: 60).")
    args = parser.parse_args()

    try:
        with args.input.open("r", encoding="utf-8") as source:
            document = json.load(source)
        report = score_document(document, minimum_cases=args.minimum_cases)
    except (OSError, json.JSONDecodeError, ValueError) as error:
        parser.error(str(error))

    rendered = json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    if args.output:
        args.output.write_text(rendered, encoding="utf-8")
        print(f"Wrote offline aggregate report to {args.output}")
    else:
        print(rendered, end="")


if __name__ == "__main__":
    main()
