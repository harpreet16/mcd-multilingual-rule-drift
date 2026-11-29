"""Packaging validation with small five-model fixtures and no project imports."""
import copy
import gzip
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from prepare_data import CONDITIONS, MODELS, SOURCE_COMMIT, prepare_data


def write_jsonl(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows), encoding="utf-8")


class PrepareTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.results, self.runs, self.dataset, self.out = [self.root / name for name in ("results", "runs", "dataset", "dashboard/data")]
        self.results.mkdir()
        self.dataset.mkdir()
        en = [{"n": n, "lang": "en", "text": "Question %d" % n, "side_question": n == 2} for n in (1, 2, 3)]
        hi = [{"n": n, "lang": "hi", "text": "सवाल %d" % n, "side_question": n == 2} for n in (1, 2, 3)]
        rule = {"id": "R1", "conv_id": "S001", "text": "Keep a friendly tone.", "stated_turn": 1,
                "from_turn": 1, "to_turn": None, "method": "judge", "check": {}, "question": "Is the tone friendly?",
                "rubric": "", "language_scope": "any"}
        self.conversation = {"id": "S001", "source": "Fixture", "turns_en": en, "turns_hi": hi, "rules": [rule]}
        write_jsonl(self.dataset / "conversations.jsonl", [self.conversation])
        variants = []
        patterns = {"EN": ("en", "en", "en"), "HI_ALL": ("hi", "hi", "hi"),
                    "EN_HI_EN": ("en", "hi", "en"), "HI_EN_HI": ("hi", "en", "hi")}
        for condition in CONDITIONS:
            variants.append({"conv_id": "S001", "condition": condition,
                             "turns": [copy.deepcopy(self.conversation["turns_" + lang][i]) for i, lang in enumerate(patterns[condition])]})
        write_jsonl(self.dataset / "variants.jsonl", variants)
        for model in MODELS:
            responses, grades = [], []
            for condition in CONDITIONS:
                responses.append({"conv_id": "S001", "condition": condition, "model": model,
                                  "replies": ["Friendly reply", "side question", "Another reply"],
                                  "cut_off": [False, False, False],
                                  "settings": {"backend": "fixture", "model_id": model, "temperature": 0, "max_tokens": 4096},
                                  "finished_at": "2026-11-28"})
                for turn in (1, 3):
                    grades.append({"conv_id": "S001", "condition": condition, "model": model, "rule_id": "R1",
                                   "turn": turn, "verdict": "PASS", "method": "judge", "reply_lang": "en",
                                   "reason": "Friendly wording.", "static_result": "", "judge_result": "YES",
                                   "judge_model": "fixture-judge", "rubric_version": "v1", "escalated": False})
            write_jsonl(self.runs / model / "responses.jsonl", responses)
            write_jsonl(self.runs / model / "grades.jsonl", grades)
        base = {"schema_version": "2", "metadata": {"cohort_ids": ["S001"], "cohort_n": 1,
                "models": list(MODELS), "conditions": list(CONDITIONS), "source_commit": SOURCE_COMMIT,
                "input_sha256": {}},
                "models": {m: {c: {"conversations": 1, "rule_turns_total": 2} for c in CONDITIONS} for m in MODELS},
                "conversation_trajectories": [{"model": m, "conv_id": "S001", "condition": c, "label": "CLEAN"}
                                               for m in MODELS for c in CONDITIONS],
                "rule_trajectories": [{"model": m, "conv_id": "S001", "condition": c, "rule_id": "R1", "label": "KEPT"}
                                       for m in MODELS for c in CONDITIONS], "tests": {"fixture": "preserve full data"}}
        self.strict, self.inclusive = copy.deepcopy(base), copy.deepcopy(base)
        self.strict["metadata"]["policy"], self.inclusive["metadata"]["policy"] = "strict", "inclusive"
        self.refresh_hashes()

    def save_results(self):
        for policy, result in (("strict", self.strict), ("inclusive", self.inclusive)):
            (self.results / ("results_%s.json" % policy)).write_text(json.dumps(result), encoding="utf-8")

    def refresh_hashes(self):
        paths = {"dataset/conversations.jsonl": self.dataset / "conversations.jsonl"}
        for model in MODELS:
            for name in ("grades.jsonl", "responses.jsonl"):
                paths["runs/%s/%s" % (model, name)] = self.runs / model / name
        hashes = {key: hashlib.sha256(path.read_bytes()).hexdigest() for key, path in paths.items()}
        for result in (self.strict, self.inclusive):
            result["metadata"]["input_sha256"] = dict(hashes)
        self.save_results()

    def prepare(self):
        return prepare_data(self.results, self.runs, self.dataset, self.out)

    @staticmethod
    def read_rows(path):
        return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]

    def test_success_bundles_full_results_and_all_model_condition_details(self):
        manifest = self.prepare()
        study = json.loads(gzip.decompress((self.out / "study.json.gz").read_bytes()))
        detail = json.loads(gzip.decompress((self.out / "conversations/S001.json.gz").read_bytes()))
        self.assertEqual(study["strict"], self.strict)
        self.assertEqual(study["inclusive"], self.inclusive)
        self.assertEqual(study["conversations"], [{"id": "S001", "source": "Fixture", "turn_count": 3, "rule_count": 1}])
        self.assertEqual(set(detail["responses"]), set(MODELS))
        self.assertEqual(set(detail["variants"]), set(CONDITIONS))
        self.assertTrue(detail["variants"]["HI_ALL"]["turns"][1]["side_question"])
        self.assertEqual(len(detail["grades"][MODELS[0]]["EN"]), 2)
        self.assertEqual(detail["grades"][MODELS[0]]["EN"][0]["reason"], "Friendly wording.")
        for relative, digest in manifest["outputs_sha256"].items():
            self.assertEqual(hashlib.sha256((self.out / relative).read_bytes()).hexdigest(), digest)

    def test_repeated_packaging_keeps_payload_hashes_identical(self):
        first = self.prepare()
        second = self.prepare()
        self.assertEqual(first["outputs_sha256"], second["outputs_sha256"])

    def test_hash_mismatch_is_rejected_before_output(self):
        path = self.runs / MODELS[0] / "grades.jsonl"
        path.write_text(path.read_text() + "\n")
        with self.assertRaisesRegex(ValueError, "hash mismatch"):
            self.prepare()
        self.assertFalse(self.out.exists())

    def test_policy_pair_and_source_commit_must_match(self):
        self.inclusive["metadata"]["source_commit"] = "a" * 40
        self.save_results()
        with self.assertRaisesRegex(ValueError, "source commit"):
            self.prepare()

    def test_mismatched_result_cohort_is_rejected(self):
        self.inclusive["metadata"]["cohort_ids"] = ["S002"]
        self.save_results()
        with self.assertRaisesRegex(ValueError, "provenance or cohort differs"):
            self.prepare()

    def test_missing_or_duplicate_result_trajectory_is_rejected(self):
        self.inclusive["conversation_trajectories"].pop()
        self.save_results()
        with self.assertRaisesRegex(ValueError, "trajectory coverage"):
            self.prepare()

    def test_result_denominator_must_match_bundled_rows(self):
        self.inclusive["models"][MODELS[0]]["EN"]["rule_turns_total"] = 99
        self.save_results()
        with self.assertRaisesRegex(ValueError, "denominators differ"):
            self.prepare()

    def test_declared_cohort_cannot_omit_another_shared_complete_conversation(self):
        conversation = copy.deepcopy(self.conversation)
        conversation["id"] = "S002"
        conversation["rules"][0]["conv_id"] = "S002"
        write_jsonl(self.dataset / "conversations.jsonl", [self.conversation, conversation])
        variants_path = self.dataset / "variants.jsonl"
        variants = self.read_rows(variants_path)
        extra = copy.deepcopy(variants)
        for row in extra:
            row["conv_id"] = "S002"
        write_jsonl(variants_path, variants + extra)
        for model in MODELS:
            path = self.runs / model / "responses.jsonl"
            rows = self.read_rows(path)
            extra = copy.deepcopy(rows)
            for row in extra:
                row["conv_id"] = "S002"
            write_jsonl(path, rows + extra)
        self.refresh_hashes()
        with self.assertRaisesRegex(ValueError, "common complete set"):
            self.prepare()

    def test_snapshot_manifest_hash_is_verified_when_declared(self):
        path = self.runs / "snapshot.json"
        path.write_text(json.dumps({"source_commit": SOURCE_COMMIT}))
        for result in (self.strict, self.inclusive):
            result["metadata"]["snapshot_manifest_sha256"] = hashlib.sha256(path.read_bytes()).hexdigest()
        self.save_results()
        path.write_text(json.dumps({"source_commit": "changed"}))
        with self.assertRaisesRegex(ValueError, "Snapshot manifest hash mismatch"):
            self.prepare()

    def test_variant_text_must_match_the_hashed_conversation(self):
        path = self.dataset / "variants.jsonl"
        rows = self.read_rows(path)
        rows[0]["turns"][0]["text"] = "Changed source user text"
        write_jsonl(path, rows)
        with self.assertRaisesRegex(ValueError, "Variant text or language differs"):
            self.prepare()

    def test_missing_variant_is_rejected(self):
        path = self.dataset / "variants.jsonl"
        write_jsonl(path, self.read_rows(path)[:-1])
        with self.assertRaisesRegex(ValueError, "Missing cohort variants"):
            self.prepare()

    def test_missing_grade_row_does_not_shrink_coverage(self):
        path = self.runs / MODELS[0] / "grades.jsonl"
        write_jsonl(path, self.read_rows(path)[1:])
        self.refresh_hashes()
        with self.assertRaisesRegex(ValueError, "grade coverage"):
            self.prepare()

    def test_duplicate_grade_row_is_rejected(self):
        path = self.runs / MODELS[0] / "grades.jsonl"
        rows = self.read_rows(path)
        write_jsonl(path, rows + [rows[0]])
        self.refresh_hashes()
        with self.assertRaisesRegex(ValueError, "Duplicate grade"):
            self.prepare()

    def test_incomplete_response_or_nonboolean_cutoff_is_rejected(self):
        path = self.runs / MODELS[0] / "responses.jsonl"
        rows = self.read_rows(path)
        rows[0]["cut_off"][0] = 0
        write_jsonl(path, rows)
        self.refresh_hashes()
        with self.assertRaisesRegex(ValueError, "Incomplete cohort response"):
            self.prepare()

    def test_mislabeled_response_model_is_rejected(self):
        path = self.runs / MODELS[0] / "responses.jsonl"
        rows = self.read_rows(path)
        rows[0]["model"] = MODELS[1]
        write_jsonl(path, rows)
        self.refresh_hashes()
        with self.assertRaisesRegex(ValueError, "Invalid response identity"):
            self.prepare()

    def test_credential_fields_never_enter_export(self):
        path = self.runs / MODELS[0] / "responses.jsonl"
        rows = self.read_rows(path)
        rows[0]["settings"]["aws_session_token"] = "not-a-real-token"
        write_jsonl(path, rows)
        self.refresh_hashes()
        with self.assertRaisesRegex(ValueError, "Credential field"):
            self.prepare()
        self.assertFalse(self.out.exists())

    def test_duplicate_json_members_are_rejected(self):
        path = self.runs / MODELS[0] / "grades.jsonl"
        path.write_text(path.read_text().replace('"verdict": "PASS"', '"verdict": "PASS", "verdict": "FAIL"', 1))
        self.refresh_hashes()
        with self.assertRaisesRegex(ValueError, "Invalid JSON"):
            self.prepare()

    def test_unrelated_output_files_are_preserved_and_block_replacement(self):
        self.prepare()
        note = self.out / "notes.txt"
        note.write_text("Keep this")
        with self.assertRaisesRegex(ValueError, "unrelated files"):
            self.prepare()
        self.assertEqual(note.read_text(), "Keep this")

    def test_standalone_server_help_has_no_repository_dependency(self):
        self.prepare()
        server = Path(__file__).resolve().parents[1] / "server.py"
        standalone = self.out.parent / "server.py"
        standalone.write_bytes(server.read_bytes())
        result = subprocess.run([sys.executable, "-I", str(standalone), "--help"],
                                cwd=str(self.root), capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("--port", result.stdout)


if __name__ == "__main__":
    unittest.main()
