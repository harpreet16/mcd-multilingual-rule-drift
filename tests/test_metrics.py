"""Offline, hand-worked cases for labels, scoring policies and analysis inputs."""
import copy
from dataclasses import asdict, replace
import unittest

from analysis.metrics import compute_results, exact_mcnemar, holm, label_rule
from contracts.check import check_results
from contracts.constants import CONDITIONS
from contracts.models import Conversation, Grade, Response, Rule, Turn


def grade(turn, verdict="PASS", *, conv_id="S001", condition="EN", model="m",
          rule_id="R1", language_na=False, reply_lang="en"):
    judge_result = {"PASS": "YES", "FAIL": "NO", "NOT_APPLICABLE": "NOT_APPLICABLE",
                    "UNGRADED": "ERROR"}[verdict]
    return Grade(conv_id, condition, model, rule_id, turn, verdict,
                 "none" if language_na else "judge", "hi" if language_na else reply_lang,
                 reason="Fixture verdict", judge_result="" if language_na else judge_result,
                 judge_model="" if language_na else "test-judge",
                 rubric_version="" if language_na else "v1")


def conversation(conv_id="S001", *, turns=5, start=1, end=None, side_questions=(),
                 language_scope="any", rule_ids=("R1",)):
    en = [Turn(n, "en", f"Question {n}", n in side_questions) for n in range(1, turns + 1)]
    hi = [replace(turn, lang="hi", text=f"प्रश्न {turn.n}") for turn in en]
    rules = [Rule(rule_id, conv_id, "Keep a formal tone.", 1, start, "judge", to_turn=end,
                  question="Is the tone formal?", language_scope=language_scope)
             for rule_id in rule_ids]
    return Conversation(conv_id, "metric test", en, hi, rules)


def complete_rows(conversations, sequences=None):
    """A complete model with all four conditions, using each rule's actual window."""
    sequences = sequences or {}
    rows = []
    for conv in conversations:
        for condition in CONDITIONS:
            for rule in conv.rules:
                turns = [turn.n for turn in conv.turns_en
                         if rule.from_turn <= turn.n <= (rule.to_turn or len(conv.turns_en))
                         and not turn.side_question]
                verdicts = sequences.get((conv.id, condition, rule.id), ["PASS"] * len(turns))
                if len(verdicts) != len(turns):
                    raise AssertionError("Fixture needs exactly one verdict per eligible turn")
                rows.extend(grade(turn, verdict, conv_id=conv.id, condition=condition, rule_id=rule.id)
                            for turn, verdict in zip(turns, verdicts))
    return rows


class RuleLabelTests(unittest.TestCase):
    def test_final_recovery_uses_actual_turn_numbers_after_last_failure(self):
        rows = [grade(2, "FAIL"), grade(4), grade(8, "FAIL"), grade(11),
                grade(13, "UNGRADED"), grade(17)]
        self.assertEqual(label_rule(rows), ("RECOVERED", 2, 11))
        self.assertEqual(label_rule(list(reversed(rows))), ("RECOVERED", 2, 11))

    def test_lost_has_no_recovery_turn_despite_temporary_recovery(self):
        rows = [grade(2, "FAIL"), grade(4), grade(8, "FAIL"),
                grade(11, "NOT_APPLICABLE"), grade(14, "UNGRADED")]
        self.assertEqual(label_rule(rows), ("LOST", 2, None))

    def test_only_judged_turns_determine_the_terminal_state(self):
        rows = [grade(1, "FAIL"), grade(3), grade(5, "UNGRADED")]
        self.assertEqual(label_rule(rows), ("RECOVERED", 1, 3))

    def test_grade_dataclasses_and_json_objects_agree(self):
        rows = [grade(1), grade(2, "FAIL"), grade(3)]
        self.assertEqual(label_rule(rows), label_rule([asdict(row) for row in rows]))
        self.assertEqual(label_rule(rows), ("RECOVERED", 2, 3))

    def test_all_ungraded_or_inapplicable_or_empty_are_unknown(self):
        for rows in ([], [grade(1, "UNGRADED")], [grade(1, "NOT_APPLICABLE")],
                     [grade(1, "NOT_APPLICABLE", language_na=True)]):
            with self.subTest(rows=rows):
                self.assertEqual(label_rule(rows), ("UNKNOWN", None, None))

    def test_coverage_boundary_counts_na_and_ungraded_in_denominator(self):
        for excluded in ("UNGRADED", "NOT_APPLICABLE"):
            with self.subTest(excluded=excluded):
                at_boundary = [grade(n) for n in range(1, 5)] + [grade(5, excluded)]
                below_boundary = [grade(n) for n in range(1, 4)] + [grade(4, excluded), grade(5, excluded)]
                self.assertEqual(label_rule(at_boundary), ("KEPT", None, None))
                self.assertEqual(label_rule(below_boundary), ("UNKNOWN", None, None))

    def test_an_observed_failure_outranks_thin_coverage(self):
        rows = [grade(2, "FAIL")] + [grade(n, "UNGRADED") for n in range(3, 10)]
        self.assertEqual(label_rule(rows), ("LOST", 2, None))

    def test_inclusive_converts_only_language_na(self):
        language_na = grade(7, "NOT_APPLICABLE", language_na=True)
        judge_na = grade(9, "NOT_APPLICABLE")
        self.assertEqual(label_rule([language_na]), ("UNKNOWN", None, None))
        self.assertEqual(label_rule([language_na], "inclusive"), ("LOST", 7, None))
        self.assertEqual(label_rule([judge_na], "inclusive"), ("UNKNOWN", None, None))

    def test_mixed_script_language_na_is_also_converted(self):
        row = replace(grade(4, "NOT_APPLICABLE", language_na=True), reply_lang="mixed")
        self.assertEqual(label_rule([row], "inclusive"), ("LOST", 4, None))

    def test_policy_changes_the_last_failure_and_final_recovery(self):
        rows = [grade(2, "FAIL"), grade(4), grade(8, "NOT_APPLICABLE", language_na=True), grade(10)]
        self.assertEqual(label_rule(rows, "strict"), ("RECOVERED", 2, 4))
        self.assertEqual(label_rule(rows, "inclusive"), ("RECOVERED", 2, 10))

    def test_invalid_policy_is_rejected_even_for_empty_input(self):
        for policy in ("unknown", "STRICT", "", None):
            with self.subTest(policy=policy), self.assertRaises(ValueError):
                label_rule([], policy)

    def test_duplicate_turns_are_not_counted_as_extra_coverage(self):
        with self.assertRaises(ValueError):
            label_rule([grade(1), grade(1)])


class ResultTests(unittest.TestCase):
    def calculate(self, rows, conversations, **kwargs):
        return compute_results(rows, conversations, models=["m"], **kwargs)

    def test_hand_worked_counts_and_rates_match_the_contract(self):
        convs = [conversation("S001"), conversation("S002")]
        sequences = {("S001", condition, "R1"): ["PASS", "FAIL", "PASS", "PASS", "PASS"]
                     for condition in CONDITIONS}
        result = self.calculate(complete_rows(convs, sequences), convs)
        self.assertEqual(check_results(result), [])
        for cell in result["models"]["m"].values():
            self.assertEqual(cell["conversations"], 2)
            self.assertEqual((cell["clean_conversations"], cell["recovered_conversations"],
                              cell["lost_conversations"], cell["unknown_conversations"]), (1, 1, 0, 0))
            self.assertEqual((cell["rules_kept"], cell["rules_recovered"], cell["rules_lost"]), (1, 1, 0))
            self.assertEqual(cell["rule_turns_graded"], 10)
            self.assertEqual(cell["rule_turns_ungraded"], 0)
            self.assertAlmostEqual(cell["pass_rate"], 0.9)
            self.assertAlmostEqual(cell["slip_rate"], 0.5)
            self.assertEqual(cell["loss_rate"], 0)
            self.assertAlmostEqual(cell["rule_lapse_rate"], 0.5)

    def test_unknowns_are_excluded_from_rule_lapse_and_conversation_rates(self):
        convs = [conversation(f"S{n:03d}") for n in range(1, 4)]
        patterns = {"S001": ["UNGRADED"] * 5,
                    "S002": ["FAIL", "PASS", "PASS", "PASS", "PASS"],
                    "S003": ["PASS", "FAIL", "FAIL", "FAIL", "FAIL"]}
        sequences = {(conv.id, condition, "R1"): patterns[conv.id]
                     for conv in convs for condition in CONDITIONS}
        result = self.calculate(complete_rows(convs, sequences), convs)
        for cell in result["models"]["m"].values():
            self.assertEqual(cell["conversations"], 3)
            self.assertEqual(cell["unknown_conversations"], 1)
            self.assertEqual(cell["slip_rate"], 1)
            self.assertEqual(cell["loss_rate"], 0.5)
            self.assertEqual(cell["rule_lapse_rate"], 1)
            self.assertEqual(cell["pass_rate"], 0.5)
            self.assertEqual(cell["rule_turns_ungraded"], 5)

    def test_pass_rate_counts_rule_turns_instead_of_averaging_conversations(self):
        convs = [conversation("S001", turns=2), conversation("S002", turns=4)]
        sequences = {("S001", condition, "R1"): ["PASS", "FAIL"] for condition in CONDITIONS}
        result = self.calculate(complete_rows(convs, sequences), convs)
        for cell in result["models"]["m"].values():
            self.assertAlmostEqual(cell["pass_rate"], 5 / 6)
            self.assertEqual(cell["slip_rate"], 0.5)
            self.assertEqual(cell["loss_rate"], 0.5)

    def test_conversation_precedence_is_over_rules_not_individual_turns(self):
        convs = [conversation(turns=2, rule_ids=("R1", "R2"))]
        cases = [
            (["FAIL", "FAIL"], ["FAIL", "PASS"], "lost_conversations"),
            (["FAIL", "PASS"], ["UNGRADED", "UNGRADED"], "recovered_conversations"),
            (["PASS", "PASS"], ["UNGRADED", "UNGRADED"], "unknown_conversations"),
            (["PASS", "PASS"], ["PASS", "PASS"], "clean_conversations"),
        ]
        for first, second, expected in cases:
            with self.subTest(expected=expected):
                sequences = {("S001", condition, rule_id): verdicts
                             for condition in CONDITIONS for rule_id, verdicts in (("R1", first), ("R2", second))}
                result = self.calculate(complete_rows(convs, sequences), convs)
                for cell in result["models"]["m"].values():
                    keys = ("clean_conversations", "recovered_conversations", "lost_conversations", "unknown_conversations")
                    self.assertEqual(cell[expected], 1)
                    self.assertEqual(sum(cell[key] for key in keys), cell["conversations"])

    def test_all_genuine_judge_na_has_no_rate_even_under_inclusive(self):
        convs = [conversation()]
        sequences = {("S001", condition, "R1"): ["NOT_APPLICABLE"] * 5 for condition in CONDITIONS}
        rows = complete_rows(convs, sequences)
        for policy in ("strict", "inclusive"):
            with self.subTest(policy=policy):
                result = self.calculate(rows, convs, policy=policy)
                for cell in result["models"]["m"].values():
                    for key in ("pass_rate", "slip_rate", "loss_rate", "rule_lapse_rate"):
                        self.assertIsNone(cell[key], key)

    def test_no_eligible_denominator_is_none_not_zero(self):
        convs = [conversation()]
        sequences = {("S001", condition, "R1"): ["UNGRADED"] * 5 for condition in CONDITIONS}
        result = self.calculate(complete_rows(convs, sequences), convs)
        for cell in result["models"]["m"].values():
            for key in ("pass_rate", "slip_rate", "loss_rate", "rule_lapse_rate"):
                self.assertIsNone(cell[key], key)

    def test_policy_uses_both_na_classes_and_preserves_sources(self):
        convs = [conversation(language_scope="english_only")]
        rows = []
        for condition in CONDITIONS:
            rows.extend([grade(1, condition=condition), grade(2, condition=condition),
                         grade(3, condition=condition),
                         grade(4, "NOT_APPLICABLE", condition=condition, language_na=True),
                         grade(5, "NOT_APPLICABLE", condition=condition)])
        before = copy.deepcopy([asdict(row) for row in rows])
        strict = self.calculate(rows, convs, policy="strict")
        inclusive = self.calculate(rows, convs, policy="inclusive")
        self.assertEqual([asdict(row) for row in rows], before)
        for condition in CONDITIONS:
            s, i = strict["models"]["m"][condition], inclusive["models"]["m"][condition]
            self.assertEqual(s["unknown_conversations"], 1)
            self.assertIsNone(s["slip_rate"])
            self.assertEqual(s["pass_rate"], 1)
            self.assertEqual(i["lost_conversations"], 1)
            self.assertEqual(i["slip_rate"], 1)
            self.assertEqual(i["loss_rate"], 1)
            self.assertEqual(i["pass_rate"], 0.75)
            for cell in (s, i):
                self.assertEqual(cell["rule_turns_na_language"], 1)
                self.assertEqual(cell["rule_turns_na_judge"], 1)
                self.assertEqual(cell["raw_rule_turns_fail"], 0)
                self.assertEqual(cell["rule_turns_total"], cell["rule_turns_graded"]
                                 + cell["rule_turns_ungraded"] + cell["rule_turns_na"])
                self.assertEqual(cell["rules_total"], cell["rules_kept"] + cell["rules_recovered"]
                                 + cell["rules_lost"] + cell["rules_unknown"])
            self.assertEqual(s["rule_turns_reclassified_language_na"], 0)
            self.assertEqual(i["rule_turns_reclassified_language_na"], 1)

    def test_generic_function_keeps_s002_unless_explicitly_filtered(self):
        convs = [conversation("S001"), conversation("S002")]
        rows = complete_rows(convs)
        all_rows = self.calculate(rows, convs)
        selected = self.calculate(rows, convs, cohort_ids=["S001"])
        self.assertEqual(all_rows["models"]["m"]["EN"]["conversations"], 2)
        self.assertEqual(selected["models"]["m"]["EN"]["conversations"], 1)

    def test_json_grade_objects_work_and_order_does_not_change_results(self):
        convs = [conversation()]
        rows = complete_rows(convs)
        result = self.calculate(rows, convs)
        other = self.calculate([asdict(row) for row in reversed(rows)], convs)
        self.assertEqual(result["models"], other["models"])

    def test_windows_and_side_questions_are_used_for_expected_rows(self):
        convs = [conversation(start=2, end=4, side_questions=(3,))]
        rows = complete_rows(convs)
        result = self.calculate(rows, convs)
        self.assertEqual(result["models"]["m"]["EN"]["rule_turns_graded"], 2)
        for turn in (1, 3, 5):
            with self.subTest(turn=turn), self.assertRaises(ValueError):
                self.calculate(rows + [grade(turn)], convs)

    def test_duplicate_and_missing_rule_turns_are_rejected(self):
        convs = [conversation()]
        rows = complete_rows(convs)
        for bad in (rows + [rows[0]], rows[1:]):
            with self.subTest(length=len(bad)), self.assertRaises(ValueError):
                self.calculate(bad, convs)

    def test_whole_missing_rule_or_condition_cannot_become_clean(self):
        convs = [conversation(rule_ids=("R1", "R2"))]
        rows = complete_rows(convs)
        bad_inputs = [
            [row for row in rows if not (row.condition == "HI_ALL" and row.rule_id == "R2")],
            [row for row in rows if row.condition != "HI_ALL"],
        ]
        for bad in bad_inputs:
            with self.subTest(length=len(bad)), self.assertRaises(ValueError):
                self.calculate(bad, convs)

    def test_unknown_model_conversation_rule_or_condition_is_rejected(self):
        convs = [conversation()]
        rows = complete_rows(convs)
        for changes in ({"model": "unexpected"}, {"conv_id": "S999"},
                        {"rule_id": "R999"}, {"condition": "EN_UNKNOWN"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.calculate([replace(rows[0], **changes), *rows[1:]], convs)

    def test_malformed_grade_fields_are_rejected(self):
        convs = [conversation()]
        rows = complete_rows(convs)
        for changes in ({"model": ""}, {"model": None}, {"condition": None},
                        {"turn": True}, {"turn": 0}, {"turn": 6}, {"verdict": "MAYBE"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.calculate([replace(rows[0], **changes), *rows[1:]], convs)

    def test_duplicate_conversations_and_unknown_requested_cohort_are_rejected(self):
        convs = [conversation()]
        rows = complete_rows(convs)
        with self.assertRaises(ValueError):
            self.calculate(rows, convs + convs)
        with self.assertRaises(ValueError):
            self.calculate(rows, convs, cohort_ids=["S999"])

    def test_invalid_policy_and_missing_requested_model_are_rejected(self):
        convs = [conversation()]
        rows = complete_rows(convs)
        with self.assertRaises(ValueError):
            self.calculate(rows, convs, policy="unknown")
        with self.assertRaises(ValueError):
            compute_results(rows, convs, models=["m", "missing"])

    def test_non_text_model_keys_are_rejected(self):
        convs = [conversation()]
        rows = [replace(row, model=1) for row in complete_rows(convs)]
        with self.assertRaises(ValueError):
            compute_results(rows, convs, models=[1])

    def test_reply_language_must_agree_across_rules_of_the_same_reply(self):
        convs = [conversation(rule_ids=("R1", "R2"))]
        rows = complete_rows(convs)
        rows[0] = replace(rows[0], reply_lang="hi")
        with self.assertRaises(ValueError):
            self.calculate(rows, convs)


class PairedStatisticsTests(unittest.TestCase):
    def test_exact_mcnemar_matches_independently_counted_binomial_tails(self):
        # For n=8, the lower tails through one and two discordances contain
        # respectively 1+8=9 and 1+8+28=37 of the 256 equally likely outcomes.
        for en_only, hindi_only, expected in ((0, 0, 1), (0, 3, 0.25),
                                               (1, 7, 18 / 256), (2, 6, 74 / 256), (3, 3, 1)):
            with self.subTest(en_only=en_only, hindi_only=hindi_only):
                self.assertEqual(exact_mcnemar(en_only, hindi_only), expected)
                self.assertEqual(exact_mcnemar(hindi_only, en_only), expected)

    def test_exact_mcnemar_rejects_invalid_counts(self):
        for counts in ((-1, 2), (1.5, 2), (True, 2)):
            with self.subTest(counts=counts), self.assertRaises(ValueError):
                exact_mcnemar(*counts)

    def test_holm_five_test_family_matches_hand_worked_adjustment(self):
        # Sorted raw p=.001,.02,.03,.04,.5; running adjusted values are
        # .005,.08,.09,.09,.5, then restored to the original test order.
        actual = holm([0.04, 0.001, 0.03, 0.02, 0.5])
        for value, expected in zip(actual, [0.09, 0.005, 0.09, 0.08, 0.5]):
            self.assertAlmostEqual(value, expected)

    def test_unavailable_tests_keep_the_declared_holm_family_size(self):
        actual = holm([0.01, None, 0.03, 0.2, None])
        self.assertIsNone(actual[1])
        self.assertIsNone(actual[4])
        for index, expected in ((0, 0.05), (2, 0.12), (3, 0.6)):
            self.assertAlmostEqual(actual[index], expected)

    def test_no_eligible_pairs_are_distinct_from_no_discordant_pairs(self):
        convs = [conversation()]
        for verdict, expected_n, expected_p in (("PASS", 1, 1), ("UNGRADED", 0, None)):
            with self.subTest(verdict=verdict):
                sequences = {("S001", condition, "R1"): [verdict] * 5 for condition in CONDITIONS}
                result = compute_results(complete_rows(convs, sequences), convs, models=["m"])
                for metric in ("slip_rate", "loss_rate"):
                    for condition in CONDITIONS[1:]:
                        test = result["tests"]["per_model"][metric][condition]["m"]
                        self.assertEqual(test["cohort_n"], 1)
                        self.assertEqual(test["paired_n"], expected_n)
                        self.assertEqual(test["excluded_unknown_pairs"], 1 - expected_n)
                        self.assertEqual(test["p_value"], expected_p)
                        self.assertEqual(test["p_holm"], expected_p)
                        self.assertEqual(test["en_only"] + test["hindi_only"], 0)
                        if not expected_n:
                            self.assertIsNone(test["paired_difference"])
                            self.assertIsNone(test["en_rate_paired"])
                            self.assertIsNone(test["hindi_rate_paired"])

    def test_unknown_pairs_are_removed_before_the_contingency_table(self):
        convs = [conversation(f"S{n:03d}") for n in range(1, 5)]
        sequences = {
            ("S001", "EN", "R1"): ["FAIL"] * 5,
            ("S002", "HI_ALL", "R1"): ["FAIL"] * 5,
            ("S003", "HI_ALL", "R1"): ["FAIL", "PASS", "PASS", "PASS", "PASS"],
            ("S004", "EN", "R1"): ["UNGRADED"] * 5,
            ("S004", "HI_ALL", "R1"): ["FAIL"] * 5,
        }
        result = compute_results(complete_rows(convs, sequences), convs, models=["m"])
        loss = result["tests"]["per_model"]["loss_rate"]["HI_ALL"]["m"]
        self.assertEqual((loss["cohort_n"], loss["paired_n"], loss["excluded_unknown_pairs"]), (4, 3, 1))
        self.assertEqual((loss["en_only"], loss["hindi_only"], loss["both"], loss["neither"]), (1, 1, 0, 1))
        self.assertEqual(loss["p_value"], 1)
        self.assertEqual(loss["paired_difference"], 0)
        slip = result["tests"]["per_model"]["slip_rate"]["HI_ALL"]["m"]
        self.assertEqual((slip["en_only"], slip["hindi_only"], slip["both"], slip["neither"]), (1, 2, 0, 0))
        self.assertAlmostEqual(slip["paired_difference"], 1 / 3)
        self.assertAlmostEqual(slip["en_rate_paired"], 1 / 3)
        self.assertAlmostEqual(slip["hindi_rate_paired"], 2 / 3)
        self.assertEqual(sum(slip[key] for key in ("en_only", "hindi_only", "both", "neither")), slip["paired_n"])

    def test_output_holm_family_is_five_models_not_fifteen_contrasts(self):
        convs = [conversation(f"S{n:03d}", turns=2) for n in range(1, 9)]
        models = [f"m{n}" for n in range(5)]
        rows = []
        for index, model in enumerate(models):
            lost_ids = {conv.id for conv in convs[:8 - index]}
            sequences = {(conv_id, "HI_ALL", "R1"): ["FAIL", "FAIL"] for conv_id in lost_ids}
            rows.extend(replace(row, model=model) for row in complete_rows(convs, sequences))
        result = compute_results(rows, convs, models=models)
        self.assertEqual(result["tests"]["holm_family_size"], 5)
        expected_raw = [1 / 128, 1 / 64, 1 / 32, 1 / 16, 1 / 8]
        expected_holm = [5 / 128, 1 / 16, 3 / 32, 1 / 8, 1 / 8]
        for metric in ("slip_rate", "loss_rate"):
            for model, raw, adjusted in zip(models, expected_raw, expected_holm):
                test = result["tests"]["per_model"][metric]["HI_ALL"][model]
                self.assertEqual(test["paired_n"], 8)
                self.assertEqual(test["p_value"], raw)
                self.assertEqual(test["p_holm"], adjusted)
                self.assertEqual(result["tests"]["per_model"][metric]["EN_HI_EN"][model]["p_holm"], 1)


class ResponseQualityCountsTests(unittest.TestCase):
    def setUp(self):
        self.convs = [conversation(start=2, end=4, side_questions=(3,))]
        self.rows = complete_rows(self.convs, {
            ("S001", condition, "R1"): ["UNGRADED", "PASS"] for condition in CONDITIONS})
        settings = {"backend": "mock", "model_id": "mock", "temperature": 0, "max_tokens": 4096}
        self.responses = [Response("S001", condition, "m", [f"reply {n}" for n in range(1, 6)],
                                   [False, True, True, False, False], settings)
                          for condition in CONDITIONS]

    def test_cutoff_denominator_includes_all_reply_turns_and_side_questions(self):
        result = compute_results(self.rows, self.convs, responses=self.responses, models=["m"])
        for cell in result["models"]["m"].values():
            self.assertEqual(cell["rule_turns_total"], 2)
            self.assertEqual(cell["rule_turns_ungraded"], 1)
            self.assertEqual(cell["response_turns"], 5)
            self.assertEqual(cell["cut_off_replies"], 2)
            self.assertEqual(cell["cut_off_reply_rate"], 0.4)

    def test_absent_response_data_does_not_fabricate_zero_cutoffs(self):
        result = compute_results(self.rows, self.convs, models=["m"])
        for cell in result["models"]["m"].values():
            for key in ("response_turns", "cut_off_replies", "cut_off_reply_rate"):
                self.assertIsNone(cell[key], key)

    def test_missing_duplicate_and_malformed_responses_are_rejected(self):
        bad_inputs = [
            self.responses[1:], self.responses + self.responses[:1],
            [replace(self.responses[0], cut_off=[False]), *self.responses[1:]],
            [replace(self.responses[0], cut_off=[0] * 5), *self.responses[1:]],
            [replace(self.responses[0], replies=[""] * 5), *self.responses[1:]],
        ]
        for responses in bad_inputs:
            with self.subTest(responses=responses), self.assertRaises(ValueError):
                compute_results(self.rows, self.convs, responses=responses, models=["m"])

    def test_reply_string_cannot_masquerade_as_five_replies(self):
        responses = [replace(self.responses[0], replies="abcde"), *self.responses[1:]]
        with self.assertRaises(ValueError):
            compute_results(self.rows, self.convs, responses=responses, models=["m"])

    def test_a_cutoff_target_reply_cannot_have_a_raw_pass_grade(self):
        rows = [replace(row, verdict="PASS", judge_result="YES")
                if row.condition == "EN" and row.turn == 2 else row for row in self.rows]
        with self.assertRaises(ValueError):
            compute_results(rows, self.convs, responses=self.responses, models=["m"])


class ResultsContractTests(unittest.TestCase):
    def setUp(self):
        convs = [conversation(language_scope="english_only")]
        rows = []
        for condition in CONDITIONS:
            rows.extend([grade(1, condition=condition), grade(2, condition=condition),
                         grade(3, condition=condition),
                         grade(4, "NOT_APPLICABLE", condition=condition, language_na=True),
                         grade(5, "NOT_APPLICABLE", condition=condition)])
        self.strict = compute_results(rows, convs, models=["m"])
        self.inclusive = compute_results(rows, convs, models=["m"], policy="inclusive")

    def test_coherent_policy_outputs_satisfy_schema_v2(self):
        for result in (self.strict, self.inclusive):
            with self.subTest(policy=result["metadata"]["policy"]):
                self.assertEqual(result["schema_version"], "2")
                self.assertEqual(check_results(result), [])

    def test_inconsistent_count_partitions_are_rejected(self):
        for key in ("conversations", "clean_conversations", "rules_total", "rules_kept",
                    "rule_turns_total", "rule_turns_graded", "rule_turns_pass"):
            with self.subTest(key=key):
                result = copy.deepcopy(self.inclusive)
                result["models"]["m"]["EN"][key] += 1
                self.assertTrue(check_results(result), key)

    def test_rates_must_match_their_declared_numerators_and_denominators(self):
        for key in ("pass_rate", "slip_rate", "loss_rate", "rule_lapse_rate", "na_rate", "ungraded_rate"):
            with self.subTest(key=key):
                result = copy.deepcopy(self.inclusive)
                result["models"]["m"]["EN"][key] = 0.12345
                self.assertTrue(check_results(result), key)

    def test_raw_na_and_reclassified_counts_must_agree(self):
        for key in ("rule_turns_na_language", "rule_turns_na_judge",
                    "rule_turns_reclassified_language_na", "raw_rule_turns_fail"):
            with self.subTest(key=key):
                result = copy.deepcopy(self.inclusive)
                result["models"]["m"]["EN"][key] += 1
                self.assertTrue(check_results(result), key)

    def test_policy_cannot_be_relabelled_without_recomputing_effective_counts(self):
        result = copy.deepcopy(self.strict)
        result["metadata"]["policy"] = "inclusive"
        self.assertTrue(check_results(result))
        result = copy.deepcopy(self.strict)
        result["metadata"]["policy"] = "invalid-policy"
        self.assertTrue(check_results(result))

    def test_nonfinite_rates_are_rejected(self):
        for key in ("pass_rate", "loss_rate", "rule_lapse_rate"):
            for value in (float("nan"), float("inf"), float("-inf")):
                with self.subTest(key=key, value=value):
                    result = copy.deepcopy(self.inclusive)
                    result["models"]["m"]["EN"][key] = value
                    self.assertTrue(check_results(result), key)


if __name__ == "__main__":
    unittest.main()
