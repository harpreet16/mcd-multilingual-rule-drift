"""Tests for analysis/graphs.py. They render into a temporary folder; no display is needed."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from contextlib import ExitStack
from unittest.mock import patch

from analysis import graphs
from contracts.check import check_results

MODELS = ["qwen3_4b", "llama32_3b"]
CONDITIONS = ["EN", "EN_HI_EN", "HI_ALL", "HI_EN_HI"]


def make_results():
    out = {"models": {}, "metadata": {"policy": "strict", "cohort_ids": ["S001", "S002", "S003"]}}
    for model in MODELS:
        out["models"][model] = {}
        for condition in CONDITIONS:
            out["models"][model][condition] = {
                "conversations": 3, "clean_conversations": 1,
                "recovered_conversations": 1, "lost_conversations": 1,
                "unknown_conversations": 0,
                "slip_rate": 2 / 3, "loss_rate": 1 / 3,
                "rules_kept": 3, "rules_recovered": 0, "rules_lost": 3,
                "rules_unknown": 0, "rule_turns_graded": 18, "rule_turns_ungraded": 0,
                "rule_turns_total": 18, "rule_turns_na": 0,
                "rule_turns_na_language": 0, "rule_turns_na_judge": 0,
                "pass_rate": 2 / 3, "cut_off_reply_rate": None,
            }
    return out


def make_grades(with_failures=True):
    rows = []
    for model in MODELS:
        for condition in CONDITIONS:
            for conv in range(1, 4):
                for rule_id in ("R1", "R2"):
                    for turn in (2, 4, 6):
                        failed = with_failures and turn >= 4 and rule_id == "R2"
                        rows.append({
                            "conv_id": f"S{conv:03d}", "condition": condition, "model": model,
                            "rule_id": rule_id, "turn": turn,
                            "verdict": "FAIL" if failed else "PASS",
                            "method": "judge",
                            "reply_lang": "hi" if (failed and condition != "EN") else "en",
                            "reason": "", "static_result": "", "judge_result": "NO" if failed else "YES",
                            "judge_model": "fake", "rubric_version": "v1", "escalated": False,
                        })
    return rows


class RenderTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = temporary.name
        self.results_path = os.path.join(self.folder, "results.json")
        with open(self.results_path, "w", encoding="utf-8") as f:
            json.dump(make_results(), f)
        self.grades_path = os.path.join(self.folder, "grades.jsonl")
        with open(self.grades_path, "w", encoding="utf-8") as f:
            for row in make_grades():
                f.write(json.dumps(row) + "\n")

    def test_the_test_results_match_the_contract(self):
        self.assertEqual(check_results(make_results()), [])

    def test_results_only_makes_the_figures_that_need_no_grades(self):
        out = os.path.join(self.folder, "a")
        written = graphs.make_figures(self.results_path, out)
        names = sorted(os.path.basename(p) for p in written)
        self.assertEqual(names, ["fig1_slip_and_loss.png", "fig2_switch_cost.png", "fig6_coverage.png",
                                 "table1_rates.tex", "table2_coverage.tex"])
        for path in written:
            self.assertGreater(os.path.getsize(path), 0)

    def test_with_grades_every_figure_is_written(self):
        for policy in ("strict", "inclusive"):
            with self.subTest(policy=policy):
                out = os.path.join(self.folder, policy)
                results = make_results()
                results["metadata"]["policy"] = policy
                Path(self.results_path).write_text(json.dumps(results))
                written = graphs.make_figures(self.results_path, out, self.grades_path,
                                              grid=("S001", "qwen3_4b", "EN_HI_EN"))
                names = sorted(os.path.basename(p) for p in written)
                self.assertEqual(names, ["fig1_slip_and_loss.png", "fig2_switch_cost.png", "fig3_rule_grid.png",
                                         "fig4_leakage_vs_drift.png", "fig5_first_lapse_turn.png",
                                         "fig6_coverage.png", "table1_rates.tex", "table2_coverage.tex"])

    def test_a_grid_for_a_conversation_with_no_grades_is_skipped(self):
        out = os.path.join(self.folder, "c")
        os.makedirs(out, exist_ok=True)
        self.assertIsNone(graphs.fig_rule_grid(make_grades(), out, "S999", "qwen3_4b", "EN"))

    def test_no_failures_still_renders_reply_language_and_lapse_figures(self):
        out = os.path.join(self.folder, "d")
        os.makedirs(out, exist_ok=True)
        clean = make_grades(with_failures=False)
        for path in (graphs.fig_leakage_vs_drift(clean, out), graphs.fig_first_lapse_turn(clean, out)):
            self.assertGreater(os.path.getsize(path), 0)

    def test_one_model_and_one_condition_still_renders(self):
        small = {"models": {"qwen3_4b": {"EN": make_results()["models"]["qwen3_4b"]["EN"]}}}
        path = os.path.join(self.folder, "small.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(small, f)
        out = os.path.join(self.folder, "e")
        written = [os.path.basename(p) for p in graphs.make_figures(path, out)]
        self.assertIn("fig1_slip_and_loss.png", written)
        # with only the baseline there is nothing to compare it against
        self.assertNotIn("fig2_switch_cost.png", written)


class TableTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = temporary.name

    def test_rates_table_has_a_row_per_model_and_condition(self):
        path = graphs.table_rates(make_results(), self.folder)
        with open(path, encoding="utf-8") as f:
            body = f.read()
        for model in MODELS:
            for condition in CONDITIONS:
                self.assertIn(condition.replace("_", r"\_"), body)   # LaTeX escapes underscores
            self.assertIn(model.replace("_", r"\_"), body)
        self.assertIn(r"\bottomrule", body)
        self.assertNotIn(r"\midrule" + "\n" + r"\end{tabular}", body)

    def test_underscores_are_escaped_for_latex(self):
        path = graphs.table_coverage(make_results(), self.folder)
        with open(path, encoding="utf-8") as f:
            body = f.read()
        self.assertIn(r"qwen3\_4b", body)
        self.assertIn(r"EN\_HI\_EN", body)

    def test_coverage_table_reports_the_ungraded_share(self):
        path = graphs.table_coverage(make_results(), self.folder)
        with open(path, encoding="utf-8") as f:
            body = f.read()
        self.assertIn("Ungraded share", body)

    def test_coverage_denominator_includes_not_applicable_rows_and_cutoffs(self):
        results = make_results()
        for conditions in results["models"].values():
            for cell in conditions.values():
                cell.update(rule_turns_total=200, rule_turns_graded=100, rule_turns_ungraded=50,
                            rule_turns_na=50, rule_turns_na_language=30, rule_turns_na_judge=20,
                            cut_off_reply_rate=0.125, cut_off_replies=1, response_turns=8)
        with patch.object(graphs, "_finish", return_value="coverage.png") as finish:
            graphs.fig_coverage(results, self.folder)
            fig = finish.call_args.args[0]
            self.assertTrue(all(abs(bar.get_height() - .25) < 1e-12 for bar in fig.axes[0].patches))
            self.assertIn("Cutoff replies: 8/64.", finish.call_args.args[2])
            graphs.plt.close(fig)
        body = Path(graphs.table_coverage(results, self.folder)).read_text()
        self.assertIn("& 200 & 100 & 50 & 30 & 20 & 0.250 &", body)
        self.assertIn("0.125", body)

    def test_unavailable_rates_are_printed_as_na(self):
        results = make_results()
        results["models"][MODELS[0]]["EN"].update(slip_rate=None, loss_rate=None, pass_rate=None)
        self.assertIn("NA & NA", Path(graphs.table_rates(results, self.folder)).read_text())
        self.assertIn("NA", Path(graphs.table_coverage(results, self.folder)).read_text())

    def test_caption_sits_below_long_rotated_tick_labels(self):
        fig, ax = graphs.plt.subplots(figsize=(5, 3))
        ax.bar([0], [1])
        ax.set_xticks([0], ["a_long_model_identifier"], rotation=75, ha="right")
        fig.canvas.draw()
        label_bottom = ax.get_tightbbox(fig.canvas.get_renderer()).y0 / fig.bbox.height
        graphs._finish(fig, os.path.join(self.folder, "caption.png"), "Policy and cohort caption")
        self.assertLess(fig.texts[-1].get_position()[1], label_bottom)


class MetricsHandoffTests(unittest.TestCase):
    def test_rule_labels_use_the_selected_policy(self):
        with patch("analysis.metrics.label_rule", return_value=("LOST", 4, None)) as label:
            actual = graphs.rule_labels(make_grades(), "S001", "qwen3_4b", "EN", policy="inclusive")
        self.assertEqual(actual, {"R1": "LOST", "R2": "LOST"})
        self.assertTrue(all(call.kwargs["policy"] == "inclusive" for call in label.call_args_list))

    def test_real_label_errors_are_not_silently_hidden(self):
        with patch("analysis.metrics.label_rule", side_effect=ValueError("invalid grades")):
            with self.assertRaisesRegex(ValueError, "invalid grades"):
                graphs.rule_labels(make_grades(), "S001", "qwen3_4b", "EN")


class PolicyAndCohortTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        self.results = make_results()
        self.result_path = self.folder / "results.json"
        self.grade_path = self.folder / "grades.jsonl"
        self.grades = make_grades()
        self.grades[0].update(verdict="NOT_APPLICABLE", judge_result="", method="none", reply_lang="hi")
        self.write()

    def write(self):
        self.result_path.write_text(json.dumps(self.results))
        self.grade_path.write_text("".join(json.dumps(g) + "\n" for g in self.grades))

    def capture_figures(self, **kwargs):
        with ExitStack() as stack:
            mocks = {name: stack.enter_context(patch.object(graphs, name, return_value=name + ".png"))
                     for name in ("fig_slip_and_loss", "fig_switch_cost", "fig_coverage", "fig_rule_grid",
                                  "fig_leakage_vs_drift", "fig_first_lapse_turn")}
            graphs.make_figures(self.result_path, self.folder / "figures", **kwargs)
        return mocks

    def test_cohort_filter_and_inclusive_policy_reach_all_grade_figures(self):
        self.results["metadata"]["policy"] = "inclusive"
        self.grades.append(dict(self.grades[1], conv_id="S999"))
        self.write()
        source = self.grade_path.read_bytes()
        mocks = self.capture_figures(grades_path=self.grade_path)
        for name in ("fig_rule_grid", "fig_leakage_vs_drift", "fig_first_lapse_turn"):
            rows = mocks[name].call_args.args[0]
            self.assertNotIn("S999", {g["conv_id"] for g in rows})
            transformed = next(g for g in rows if g["model"] == self.grades[0]["model"]
                               and g["conv_id"] == "S001" and g["condition"] == "EN"
                               and g["rule_id"] == "R1" and g["turn"] == 2)
            self.assertEqual((transformed["verdict"], transformed["raw_verdict"]), ("FAIL", "NOT_APPLICABLE"))
        self.assertEqual(self.grade_path.read_bytes(), source)

    def test_strict_policy_keeps_automatic_na_in_every_grade_figure(self):
        mocks = self.capture_figures(grades_path=self.grade_path)
        for name in ("fig_rule_grid", "fig_leakage_vs_drift", "fig_first_lapse_turn"):
            self.assertEqual(mocks[name].call_args.args[0][0]["verdict"], "NOT_APPLICABLE")

    def test_runs_loader_names_models_and_ignores_archives_and_colab(self):
        runs = self.folder / "runs"
        for model in MODELS:
            folder = runs / model
            folder.mkdir(parents=True)
            (folder / "grades.jsonl").write_text("".join(json.dumps(g) + "\n" for g in self.grades if g["model"] == model))
            (folder / "grades_before_static_fix.jsonl").write_text("invalid archive")
        extra = runs / "qwen3_4b_colab_mine"
        extra.mkdir()
        (extra / "grades.jsonl").write_text("invalid noncanonical data")
        mocks = self.capture_figures(runs_dir=runs)
        self.assertEqual(len(mocks["fig_rule_grid"].call_args.args[0]), len(self.grades))

    def test_dropped_grid_or_incomplete_grade_input_fails_before_outputs(self):
        with self.assertRaisesRegex(ValueError, "outside"):
            self.capture_figures(grades_path=self.grade_path, grid=("S999", "qwen3_4b", "EN"))
        self.assertFalse((self.folder / "figures").exists())
        self.grades.pop()
        self.write()
        with self.assertRaisesRegex(ValueError, "Grade count"):
            self.capture_figures(grades_path=self.grade_path)
        self.assertFalse((self.folder / "figures").exists())

    def test_duplicate_rows_and_invalid_policy_fail_before_outputs(self):
        self.grades.append(dict(self.grades[0]))
        self.write()
        with self.assertRaisesRegex(ValueError, "Duplicate grade"):
            self.capture_figures(grades_path=self.grade_path)
        self.results["metadata"]["policy"] = "typo"
        self.write()
        with self.assertRaisesRegex(ValueError, "Unknown results policy"):
            self.capture_figures(grades_path=self.grade_path)
        self.assertFalse((self.folder / "figures").exists())

    def test_cli_forwards_runs_and_conversation_inputs(self):
        with patch.object(graphs, "make_figures", return_value=[]) as render:
            graphs.main(["--results", str(self.result_path), "--runs", "runs/snapshot",
                         "--conversations", "dataset/data/conversations.jsonl", "--out", "figures"])
        self.assertEqual(render.call_args.kwargs["runs_dir"], "runs/snapshot")
        self.assertEqual(render.call_args.kwargs["conversations_path"], "dataset/data/conversations.jsonl")

    def test_figure_four_counts_observed_languages_without_causal_labels(self):
        rows = [dict(self.grades[0], verdict="FAIL", raw_verdict="FAIL", reply_lang="unknown"),
                dict(self.grades[0], condition="HI_ALL", verdict="FAIL", raw_verdict="NOT_APPLICABLE", reply_lang="hi"),
                dict(self.grades[0], condition="HI_EN_HI", verdict="FAIL", raw_verdict="FAIL", reply_lang="en")]
        with patch.object(graphs, "_finish", return_value="split.png") as finish:
            graphs.fig_leakage_vs_drift(rows, self.folder, "Policy: inclusive.")
            fig = finish.call_args.args[0]
            note = finish.call_args.kwargs["note"]
            self.assertIn("3 effective FAIL rows: 2 observed FAIL and 1 language-scope", note)
            self.assertIn("1/2 (50.0%)", note)
            self.assertNotIn("forgetting", fig.axes[0].get_title())
            self.assertEqual(sum(bar.get_height() for bar in fig.axes[0].patches), 3)
            self.assertGreater(fig.axes[0].get_ylim()[1], max(bar.get_y() + bar.get_height() for bar in fig.axes[0].patches))
            self.assertIn("Reply language unknown", [label.get_text() for label in fig.axes[0].get_legend().get_texts()])
            graphs.plt.close(fig)


if __name__ == "__main__":
    unittest.main()
