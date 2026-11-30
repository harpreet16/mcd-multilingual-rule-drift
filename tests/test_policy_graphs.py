"""Numerical alignment, source compatibility and export tests for policy plots."""
from collections import Counter
import copy
from pathlib import Path
import tempfile
import unittest

from analysis.policy_graphs import (CONVERSATION_LABELS, RULE_LABELS,
                                    conversation_matrix_data, fig_conversation_matrix,
                                    fig_label_transitions, fig_policy_sensitivity,
                                    label_transition_counts, policy_sensitivity_data,
                                    validate_policy_pair)
from contracts.constants import CONDITIONS


def fixture(policy, *, ids=("S001", "S002", "S003"), models=("m0", "m1")):
    """Each three-ID block has one kept, recovered and unknown strict rule."""
    rules, conversations = [], []
    states = {cid: index % 3 for index, cid in enumerate(sorted(ids))}
    for model in models:
        for condition in CONDITIONS:
            for cid in ids:
                strict = ("KEPT", "RECOVERED", "UNKNOWN")[states[cid]]
                label = strict if policy == "strict" else ("LOST" if strict in ("KEPT", "UNKNOWN") else strict)
                rules.append({"model": model, "conv_id": cid, "condition": condition,
                              "rule_id": "R1", "label": label, "expected_rule_turns": 4})
                conversations.append({"model": model, "conv_id": cid, "condition": condition,
                                      "label": "CLEAN" if label == "KEPT" else label})
    cells = {model: {} for model in models}
    for model in models:
        for condition in CONDITIONS:
            cv = Counter(row["label"] for row in conversations if row["model"] == model and row["condition"] == condition)
            rl = Counter(row["label"] for row in rules if row["model"] == model and row["condition"] == condition)
            known = len(ids) - cv["UNKNOWN"]
            cells[model][condition] = {
                "conversations": len(ids), "known_conversations": known,
                **{f"{label.lower()}_conversations": cv[label] for label in CONVERSATION_LABELS},
                "slip_rate": (cv["RECOVERED"] + cv["LOST"]) / known if known else None,
                "loss_rate": cv["LOST"] / known if known else None,
                "rules_total": sum(rl.values()), **{f"rules_{label.lower()}": rl[label] for label in RULE_LABELS},
            }
    return {"metadata": {"policy": policy, "cohort_ids": list(ids), "cohort_n": len(ids),
                         "models": list(models), "conditions": list(CONDITIONS)},
            "models": cells, "rule_trajectories": rules, "conversation_trajectories": conversations}


class PairValidationTests(unittest.TestCase):
    def setUp(self):
        self.strict, self.inclusive = fixture("strict"), fixture("inclusive")

    def test_pair_accepts_missing_hashes_for_synthetic_inputs(self):
        pair = validate_policy_pair(self.strict, self.inclusive)
        self.assertEqual(pair["cohort_ids"], ["S001", "S002", "S003"])
        self.assertEqual(pair["models"], ["m0", "m1"])

    def test_hashes_must_match_when_either_policy_declares_them(self):
        self.strict["metadata"]["input_sha256"] = {"grades.jsonl": "a" * 64}
        with self.assertRaisesRegex(ValueError, "input_sha256"):
            validate_policy_pair(self.strict, self.inclusive)
        self.inclusive["metadata"]["input_sha256"] = {"grades.jsonl": "b" * 64}
        with self.assertRaisesRegex(ValueError, "input_sha256"):
            validate_policy_pair(self.strict, self.inclusive)
        self.inclusive["metadata"]["input_sha256"] = {"grades.jsonl": "a" * 64}
        validate_policy_pair(self.strict, self.inclusive)

    def test_policy_order_model_set_and_cohort_are_checked(self):
        cases = [(self.inclusive, self.strict),
                 (self.strict, fixture("inclusive", models=("m0", "m2"))),
                 (self.strict, fixture("inclusive", ids=("S001", "S002", "S004")))]
        for strict, inclusive in cases:
            with self.subTest(meta=inclusive["metadata"]), self.assertRaises(ValueError):
                validate_policy_pair(strict, inclusive)

    def test_duplicate_and_missing_trajectory_identities_are_rejected(self):
        for key in ("rule_trajectories", "conversation_trajectories"):
            for mutation in ("duplicate", "missing"):
                with self.subTest(key=key, mutation=mutation):
                    bad = copy.deepcopy(self.inclusive)
                    if mutation == "duplicate":
                        bad[key].append(dict(bad[key][0]))
                    else:
                        bad[key].pop()
                    with self.assertRaises(ValueError):
                        validate_policy_pair(self.strict, bad)

    def test_changed_definitions_or_rule_windows_are_rejected(self):
        self.strict["metadata"]["minimum_rule_coverage"] = .8
        self.inclusive["metadata"]["minimum_rule_coverage"] = .9
        with self.assertRaisesRegex(ValueError, "minimum_rule_coverage"):
            validate_policy_pair(self.strict, self.inclusive)
        self.inclusive["metadata"]["minimum_rule_coverage"] = .8
        self.inclusive["rule_trajectories"][0]["expected_rule_turns"] = 5
        with self.assertRaisesRegex(ValueError, "rule window"):
            validate_policy_pair(self.strict, self.inclusive)

    def test_summary_counts_cannot_disagree_with_trajectory_labels(self):
        for key, value in (("known_conversations", 2), ("rules_total", 999), ("loss_rate", float("nan"))):
            with self.subTest(key=key):
                bad = copy.deepcopy(self.inclusive)
                bad["models"]["m0"]["EN"][key] = value
                with self.assertRaises(ValueError):
                    validate_policy_pair(self.strict, bad)


class NumericalPlotDataTests(unittest.TestCase):
    def test_transition_counts_match_by_identity_instead_of_list_position(self):
        strict, inclusive = fixture("strict"), fixture("inclusive")
        inclusive["rule_trajectories"].reverse()
        inclusive["conversation_trajectories"].reverse()
        rules = label_transition_counts(strict, inclusive)
        self.assertEqual(rules["total"], 24)
        self.assertEqual(rules["changed"], 16)
        self.assertEqual(rules["matrix"], [[0, 0, 8, 0], [0, 8, 0, 0], [0, 0, 0, 0], [0, 0, 8, 0]])
        self.assertEqual(rules["changed_out"], [8, 0, 0, 8])
        self.assertEqual(rules["changed_in"], [0, 0, 16, 0])
        conv = label_transition_counts(strict, inclusive, "conversation")
        self.assertEqual(conv["labels"], CONVERSATION_LABELS)
        self.assertEqual(conv["matrix"], rules["matrix"])
        self.assertEqual(conv["total"], 24)

    def test_sensitivity_reports_percentage_points_and_denominator_changes(self):
        rows = policy_sensitivity_data(fixture("strict"), fixture("inclusive"))
        self.assertEqual(len(rows), 2 * 4 * 2)
        slip = next(row for row in rows if row["metric"] == "slip_rate")
        loss = next(row for row in rows if row["metric"] == "loss_rate")
        self.assertEqual((slip["strict_n"], slip["inclusive_n"]), (2, 3))
        self.assertEqual(slip["delta_pp"], 50)
        self.assertAlmostEqual(loss["delta_pp"], 200 / 3)

    def test_undefined_rate_does_not_become_a_zero_endpoint(self):
        strict = fixture("strict", ids=("S003",))
        inclusive = fixture("inclusive", ids=("S003",))
        # With a one-ID fixture the automatic cycle starts at KEPT; explicitly
        # change the strict trajectory to UNKNOWN and update its summary.
        for row in strict["rule_trajectories"] + strict["conversation_trajectories"]:
            row["label"] = "UNKNOWN"
        for cells in strict["models"].values():
            for cell in cells.values():
                cell.update(clean_conversations=0, unknown_conversations=1, known_conversations=0,
                            rules_kept=0, rules_unknown=1, slip_rate=None, loss_rate=None)
        for row in policy_sensitivity_data(strict, inclusive):
            self.assertIsNone(row["strict"])
            self.assertIsNone(row["delta_pp"])
            self.assertEqual(row["strict_n"], 0)

    def test_all_87_rows_use_the_same_id_order_across_models_and_policies(self):
        ids = [f"S{n:03d}" for n in range(87, 0, -1)]
        models = [f"m{n}" for n in range(5)]
        for policy in ("strict", "inclusive"):
            result = fixture(policy, ids=ids, models=models)
            result["conversation_trajectories"].reverse()
            data = conversation_matrix_data(result)
            self.assertEqual(data["cohort_ids"], sorted(ids))
            self.assertEqual(data["conditions"], list(CONDITIONS))
            self.assertEqual(data["models"], models)
            for model in models:
                matrix = data["matrices"][model]
                self.assertEqual(len(matrix), 87)
                self.assertTrue(all(len(row) == 4 for row in matrix))
                expected = [0, 1, 3] if policy == "strict" else [2, 1, 2]
                self.assertEqual([matrix[n][0] for n in range(3)], expected)

    def test_plot_data_helpers_do_not_mutate_saved_results(self):
        strict, inclusive = fixture("strict"), fixture("inclusive")
        before = copy.deepcopy((strict, inclusive))
        label_transition_counts(strict, inclusive)
        policy_sensitivity_data(strict, inclusive)
        conversation_matrix_data(strict)
        self.assertEqual((strict, inclusive), before)


class ExportTests(unittest.TestCase):
    def test_each_plot_exports_both_png_and_pdf(self):
        strict, inclusive = fixture("strict"), fixture("inclusive")
        with tempfile.TemporaryDirectory() as folder:
            paths = [fig_policy_sensitivity(strict, inclusive, folder),
                     fig_label_transitions(strict, inclusive, folder),
                     fig_conversation_matrix(strict, folder)]
            for path in paths:
                png = Path(path)
                self.assertEqual(png.suffix, ".png")
                self.assertGreater(png.stat().st_size, 1000)
                self.assertGreater(png.with_suffix(".pdf").stat().st_size, 1000)


if __name__ == "__main__":
    unittest.main()
