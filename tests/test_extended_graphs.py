"""Numeric and source-integrity checks for the additional offline figures."""
import copy
import hashlib
from pathlib import Path
import tempfile
import unittest

from analysis.extended_graphs import (recovery_summary, rule_age_summary,
                                      _verify_grade_hash, _write_csv)
from analysis.metrics import compute_results
from contracts.constants import CONDITIONS
from contracts.models import Conversation, Grade, Rule, Turn


def example_pair():
    en = [Turn(n, "en", "Question") for n in range(1, 6)]
    hi = [Turn(n, "hi", "प्रश्न") for n in range(1, 6)]
    rule = Rule("R1", "S001", "Keep the prefix", 1, 1, "judge",
                question="Prefix kept?", language_scope="english_only")
    conv = Conversation("S001", "test", en, hi, [rule])
    rows = []
    for condition in CONDITIONS:
        for n in range(1, 6):
            scope = condition == "HI_ALL" and n > 1
            verdict = "NOT_APPLICABLE" if scope else "FAIL" if condition == "EN" and n == 2 else "PASS"
            rows.append(Grade("S001", condition, "m", "R1", n, verdict,
                              "none" if scope else "judge", "hi" if scope else "en",
                              judge_result="" if scope else "NO" if verdict == "FAIL" else "YES",
                              judge_model="" if scope else "test"))
    return conv, rows, compute_results(rows, [conv]), compute_results(rows, [conv], "inclusive")


class SummaryTests(unittest.TestCase):
    def test_final_recovery_denominator_excludes_kept_and_unknown(self):
        _, _, strict, inclusive = example_pair()
        a = {r["condition"]: r for r in recovery_summary(strict)}
        b = {r["condition"]: r for r in recovery_summary(inclusive)}
        self.assertEqual(a["EN"]["final_recovery_fraction"], 1)
        self.assertEqual(a["EN"]["rules_ever_failed"], 1)
        self.assertIsNone(a["EN_HI_EN"]["final_recovery_fraction"])
        self.assertEqual(a["HI_ALL"]["rules_unknown"], 1)
        self.assertIsNone(a["HI_ALL"]["final_recovery_fraction"])
        self.assertEqual(b["HI_ALL"]["final_recovery_fraction"], 0)
        self.assertEqual(b["HI_ALL"]["rules_lost"], 1)

    def test_rule_ages_align_to_stated_turn_and_preserve_clock_gaps(self):
        conv, _, _, _ = example_pair()
        conv.rules[0].stated_turn = 3
        conv.rules[0].from_turn = 3
        rows = [Grade("S001", "EN", "m", "R1", n, v, "judge", "en")
                for n, v in ((3, "PASS"), (5, "FAIL"))]
        data = rule_age_summary(rows, [conv], "strict")
        self.assertEqual([r["rule_age"] for r in data], [0, 2])
        self.assertEqual([r["failure_fraction"] for r in data], [0, 1])
        self.assertEqual([r["graded_rule_turns"] for r in data], [1, 1])

    def test_age_profiles_preserve_raw_scope_na_and_apply_policy_once(self):
        conv, rows, _, _ = example_pair()
        original = copy.deepcopy(rows)
        strict = rule_age_summary(rows, [conv], "strict")
        inclusive = rule_age_summary(rows, [conv], "inclusive")
        a = next(r for r in strict if r["condition"] == "HI_ALL" and r["rule_age"] == 1)
        b = next(r for r in inclusive if r["condition"] == "HI_ALL" and r["rule_age"] == 1)
        self.assertEqual((a["graded_rule_turns"], a["remaining_na"], a["raw_scope_na"]), (0, 1, 1))
        self.assertIsNone(a["failure_fraction"])
        self.assertEqual((b["graded_rule_turns"], b["effective_fail"], b["raw_fail"]), (1, 1, 0))
        self.assertEqual(b["failure_fraction"], 1)
        self.assertEqual(rows, original)

    def test_unknown_or_future_rules_are_rejected(self):
        conv, _, _, _ = example_pair()
        with self.assertRaises(ValueError):
            rule_age_summary([Grade("S001", "EN", "m", "missing", 1, "PASS", "judge", "en")], [conv], "strict")
        conv.rules[0].stated_turn = 3
        with self.assertRaises(ValueError):
            rule_age_summary([Grade("S001", "EN", "m", "R1", 1, "PASS", "judge", "en")], [conv], "strict")

    def test_age_counts_account_for_every_rule_turn(self):
        conv, rows, _, _ = example_pair()
        for policy in ("strict", "inclusive"):
            data = rule_age_summary(rows, [conv], policy)
            self.assertEqual(sum(r["rule_turns"] for r in data), 20)
            self.assertTrue(all(r["rule_turns"] == r["graded_rule_turns"] + r["remaining_na"] + r["ungraded"] for r in data))


class IntegrityAndExportTests(unittest.TestCase):
    def test_grade_hash_validation_matches_content_under_a_different_root(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "grades.jsonl"
            path.write_text("original")
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            result = {"metadata": {"input_sha256": {"old/location/m/grades.jsonl": digest}}}
            _verify_grade_hash(result, "m", path)
            path.write_text("changed")
            with self.assertRaises(ValueError):
                _verify_grade_hash(result, "m", path)

    def test_missing_hash_cannot_match_a_recorded_input_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "grades.jsonl"
            path.write_text("{}")
            with self.assertRaises(ValueError):
                _verify_grade_hash({"metadata": {"input_sha256": {"unrelated": "abc"}}}, "m", path)

    def test_csv_preserves_unavailable_values_and_real_denominators(self):
        import csv
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "data.csv"
            _write_csv(path, [{"known_n": 0, "rate": None}, {"known_n": 3, "rate": 1 / 3}])
            with path.open() as handle:
                data = list(csv.DictReader(handle))
            self.assertEqual(data[0], {"known_n": "0", "rate": ""})
            self.assertEqual(data[1]["known_n"], "3")
            self.assertAlmostEqual(float(data[1]["rate"]), 1 / 3)


if __name__ == "__main__":
    unittest.main()
