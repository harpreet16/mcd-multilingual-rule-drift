"""Hand-worked numeric and render checks for the extended diagnostic charts."""
import copy
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np

from analysis import diagnostic_graphs as plots
from contracts.constants import CONDITIONS


def fixture(policy="strict"):
    models = ("qwen3_4b", "llama31_8b")
    result = {"metadata": {"policy": policy, "cohort_ids": [f"S{n:03d}" for n in range(1, 11)],
                           "models": list(models)}, "models": {}, "tests": {"per_model": {}}}
    for model in models:
        result["models"][model] = {}
        for condition in CONDITIONS:
            result["models"][model][condition] = {
                "conversations": 10, "clean_conversations": 4, "recovered_conversations": 1,
                "lost_conversations": 3, "unknown_conversations": 2,
                "rule_turns_total": 10, "raw_rule_turns_pass": 4, "raw_rule_turns_fail": 1,
                "rule_turns_na_language": 2, "rule_turns_na_judge": 1, "rule_turns_ungraded": 2,
                "rule_turns_fail": 3 if policy == "inclusive" else 1,
                # Headline rates intentionally differ from the paired contrast below.
                "slip_rate": .9, "loss_rate": .8,
            }
    for metric in ("slip_rate", "loss_rate"):
        result["tests"]["per_model"][metric] = {}
        for condition in CONDITIONS[1:]:
            result["tests"]["per_model"][metric][condition] = {
                model: {"paired_difference": -.125 if metric == "loss_rate" else .25,
                        "paired_n": 8, "p_holm": .042} for model in models}
    return result


class DiagnosticGraphTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)

    def capture(self, function, result):
        with patch.object(plots, "save_figure", return_value="plot.png") as save:
            function(result, self.folder)
        self.addCleanup(plots.plt.close, save.call_args.args[0])
        return save.call_args.args

    def test_paired_heatmap_uses_stored_effect_and_eligible_n(self):
        fig, _, stem, note = self.capture(plots.fig_paired_effects, fixture())
        np.testing.assert_allclose(fig.axes[0].collections[0].get_array().reshape(2, 3), np.full((2, 3), 25))
        np.testing.assert_allclose(fig.axes[1].collections[0].get_array().reshape(2, 3), np.full((2, 3), -12.5))
        self.assertEqual(stem, "ext01_paired_effects")
        self.assertTrue(all("n = 8" in text.get_text() and "p_H = 0.042" in text.get_text()
                            for ax in fig.axes[:2] for text in ax.texts))
        self.assertIn("non-UNKNOWN labels in both", note)
        self.assertEqual(fig.axes[0].collections[0].norm.vcenter, 0)
        self.assertIs(fig.axes[0].collections[0].norm, fig.axes[1].collections[0].norm)

    def test_no_eligible_pairs_is_na_not_zero_effect(self):
        result = fixture()
        for metric in result["tests"]["per_model"].values():
            metric["EN_HI_EN"]["qwen3_4b"].update(paired_n=0, paired_difference=None, p_holm=None)
        fig, _, _, _ = self.capture(plots.fig_paired_effects, result)
        self.assertTrue(fig.axes[0].collections[0].get_array().reshape(2, 3).mask[0, 0])
        self.assertIn("NA\nn = 0", fig.axes[0].texts[0].get_text())

    def test_inconsistent_paired_values_fail_before_saving(self):
        result = fixture()
        result["tests"]["per_model"]["slip_rate"]["EN_HI_EN"]["qwen3_4b"]["paired_difference"] = None
        with patch.object(plots, "save_figure") as save, self.assertRaisesRegex(ValueError, "eligible paired"):
            plots.fig_paired_effects(result, self.folder)
        save.assert_not_called()

    def test_outcome_bars_include_unknown_and_use_full_denominator(self):
        fig, _, stem, note = self.capture(plots.fig_outcome_composition, fixture())
        self.assertEqual(stem, "ext02_conversation_outcomes")
        for ax in fig.axes:
            widths = np.array([bar.get_width() for bar in ax.patches]).reshape(4, 2)
            np.testing.assert_allclose(widths[:, 0], [40, 10, 30, 20])
            np.testing.assert_allclose(widths.sum(axis=0), [100, 100])
            self.assertIn("n = 10 conversations", ax.get_title())
            self.assertIn("2\n20%", [text.get_text() for text in ax.texts])
        self.assertIn("including UNKNOWN", note)

    def test_grade_bars_use_raw_failures_and_keep_na_causes_under_inclusive(self):
        result = fixture("inclusive")
        fig, _, stem, note = self.capture(plots.fig_grade_composition, result)
        self.assertEqual(stem, "ext03_grade_composition")
        for ax in fig.axes:
            widths = np.array([bar.get_width() for bar in ax.patches]).reshape(5, 2)
            np.testing.assert_allclose(widths[:, 0], [40, 10, 20, 10, 20])
            np.testing.assert_allclose(widths.sum(axis=0), [100, 100])
        self.assertIn("Inclusive scoring penalizes scope NA", note)
        self.assertIn("separate from observed FAIL", note)

    def test_malformed_partitions_are_rejected(self):
        for function, key in ((plots.fig_outcome_composition, "unknown_conversations"),
                              (plots.fig_grade_composition, "raw_rule_turns_fail")):
            result = fixture()
            result["models"]["qwen3_4b"]["EN"][key] += 1
            with self.subTest(function=function.__name__), patch.object(plots, "save_figure") as save:
                with self.assertRaisesRegex(ValueError, "do not sum"):
                    function(result, self.folder)
                save.assert_not_called()

    def test_zero_raw_total_shows_no_data_without_inventing_a_full_bar(self):
        result = fixture()
        for conditions in result["models"].values():
            for cell in conditions.values():
                for key in ("rule_turns_total", "raw_rule_turns_pass", "raw_rule_turns_fail",
                            "rule_turns_na_language", "rule_turns_na_judge", "rule_turns_ungraded"):
                    cell[key] = 0
        fig, _, _, _ = self.capture(plots.fig_grade_composition, result)
        self.assertTrue(all(bar.get_width() == 0 for ax in fig.axes for bar in ax.patches))
        self.assertTrue(all("No rule-turns" in [text.get_text() for text in ax.texts] for ax in fig.axes))

    def test_functions_preserve_results_and_write_png_and_pdf_for_both_policies(self):
        for policy in ("strict", "inclusive"):
            result = fixture(policy)
            original = copy.deepcopy(result)
            for function in (plots.fig_paired_effects, plots.fig_outcome_composition, plots.fig_grade_composition):
                with self.subTest(policy=policy, function=function.__name__):
                    path = Path(function(result, self.folder / policy))
                    self.assertEqual(path.suffix, ".png")
                    self.assertGreater(path.stat().st_size, 1000)
                    pdf = path.with_suffix(".pdf").read_bytes()
                    self.assertTrue(pdf.startswith(b"%PDF"))
                    self.assertNotIn(b"/Subtype /Image", pdf)
            self.assertEqual(result, original)


if __name__ == "__main__":
    unittest.main()
