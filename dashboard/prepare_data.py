"""Package the reviewed MCD snapshot into a self-contained dashboard/data folder.

Python 3.9+ standard library only. Reads existing artifacts; never calls a model.
"""
import argparse
from collections import defaultdict
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import re
import tempfile


SOURCE_COMMIT = "957ae8430a26711e701c7bb8c43495e2c71eb8c6"
MODELS = ("qwen3_4b", "qwen3_32b", "llama31_8b", "llama32_3b", "llama33_70b")
CONDITIONS = ("EN", "EN_HI_EN", "HI_ALL", "HI_EN_HI")
CID = re.compile(r"S[0-9]{3}\Z")
SECRET_KEYS = {"aws_access_key_id", "aws_secret_access_key", "aws_session_token", "openai_api_key",
               "secret_access_key", "access_key_id"}
SECRET_TEXT = re.compile(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|sk-(?:proj-)?[A-Za-z0-9_-]{24,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def _unique_object(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise ValueError("Duplicate JSON key: %s" % key)
        out[key] = value
    return out


def _bad_constant(value):
    raise ValueError("Nonfinite JSON number: %s" % value)


def load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"), object_pairs_hook=_unique_object,
                      parse_constant=_bad_constant)


def load_jsonl(path):
    rows = []
    with Path(path).open(encoding="utf-8") as stream:
        for number, line in enumerate(stream, 1):
            if not line.strip():
                continue
            try:
                row = json.loads(line, object_pairs_hook=_unique_object, parse_constant=_bad_constant)
            except ValueError as exc:
                raise ValueError("Invalid JSON at %s:%d" % (path, number)) from exc
            require(isinstance(row, dict), "JSONL rows must be objects: %s:%d" % (path, number))
            rows.append(row)
    return rows


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _metadata(result, policy):
    require(isinstance(result, dict), "Results must be JSON objects")
    meta = result.get("metadata")
    require(isinstance(meta, dict) and meta.get("policy") == policy, "Wrong result policy: %s" % policy)
    require(meta.get("source_commit") == SOURCE_COMMIT, "Results are not from the reviewed source commit")
    ids = meta.get("cohort_ids")
    require(isinstance(ids, list) and ids and all(isinstance(x, str) and CID.fullmatch(x) for x in ids), "Invalid cohort IDs")
    require(len(set(ids)) == len(ids) and meta.get("cohort_n") == len(ids), "Duplicate or inconsistent cohort IDs")
    require(isinstance(meta.get("models"), list) and set(meta["models"]) == set(MODELS)
            and len(meta["models"]) == len(MODELS), "Results must name the five reviewed models")
    require(isinstance(meta.get("conditions"), list) and set(meta["conditions"]) == set(CONDITIONS)
            and len(meta["conditions"]) == len(CONDITIONS), "Results must name all four conditions")
    require(isinstance(result.get("models"), dict) and set(result["models"]) == set(MODELS), "Result model keys differ")
    require(isinstance(meta.get("input_sha256"), dict), "Results need input hashes")
    for model in MODELS:
        require(isinstance(result["models"][model], dict) and set(result["models"][model]) == set(CONDITIONS), "Result condition keys differ: %s" % model)
    return meta


def _verify_hash(path, suffix, hashes):
    matches = [digest for name, digest in hashes.items() if str(name).replace("\\", "/").endswith(suffix)]
    require(len(matches) == 1 and isinstance(matches[0], str), "Missing or ambiguous source hash: %s" % suffix)
    actual = sha256(path)
    require(actual == matches[0], "Source hash mismatch: %s" % suffix)
    return actual


def _scan_secrets(value):
    if isinstance(value, dict):
        for key, item in value.items():
            require(not (str(key).lower() in SECRET_KEYS and item), "Credential field found in dashboard data")
            _scan_secrets(item)
    elif isinstance(value, list):
        for item in value:
            _scan_secrets(item)
    elif isinstance(value, str):
        require(not SECRET_TEXT.search(value), "Credential-shaped text found in dashboard data")
    elif isinstance(value, float):
        require(math.isfinite(value), "Nonfinite number found in dashboard data")


def _condition_languages(conversation, condition):
    count = len(conversation["turns_en"])
    if condition == "EN":
        return ["en"] * count
    if condition == "HI_ALL":
        return ["hi"] * count
    if condition == "HI_EN_HI":
        return ["hi" if n in (1, count) else "en" for n in range(1, count + 1)]
    rule_turns = {rule["stated_turn"] for rule in conversation["rules"]}
    return ["en" if n in rule_turns or n == count else "hi" for n in range(1, count + 1)]


def _index_conversations(rows):
    out = {}
    for row in rows:
        cid = row.get("id")
        require(isinstance(cid, str) and CID.fullmatch(cid) and cid not in out, "Invalid or duplicate conversation ID")
        require(isinstance(row.get("source", ""), str) and isinstance(row.get("rules"), list), "Invalid conversation metadata")
        turns_en, turns_hi = row.get("turns_en"), row.get("turns_hi")
        require(isinstance(turns_en, list) and turns_en and isinstance(turns_hi, list) and len(turns_en) == len(turns_hi), "Unpaired conversation turns: %s" % cid)
        for language, turns in (("en", turns_en), ("hi", turns_hi)):
            for n, turn in enumerate(turns, 1):
                require(isinstance(turn, dict) and type(turn.get("n")) is int and turn["n"] == n
                        and turn.get("lang") == language and isinstance(turn.get("text"), str)
                        and type(turn.get("side_question", False)) is bool, "Invalid source turn: %s" % cid)
        require([t.get("side_question", False) for t in turns_en] == [t.get("side_question", False) for t in turns_hi], "Side-question mismatch: %s" % cid)
        seen = set()
        for rule in row["rules"]:
            require(isinstance(rule, dict) and isinstance(rule.get("id"), str) and rule["id"] not in seen
                    and rule.get("conv_id") == cid and isinstance(rule.get("text"), str), "Invalid rule identity: %s" % cid)
            require(type(rule.get("stated_turn")) is int and type(rule.get("from_turn")) is int
                    and 1 <= rule["stated_turn"] <= rule["from_turn"] <= len(turns_en), "Invalid rule window: %s" % cid)
            end = rule.get("to_turn")
            require(end is None or (type(end) is int and rule["from_turn"] <= end <= len(turns_en)), "Invalid rule endpoint: %s" % cid)
            seen.add(rule["id"])
        out[cid] = row
    return out


def _validate_result_trajectories(result, cohort, conversations):
    expected_conversations = {(m, cid, c) for m in MODELS for cid in cohort for c in CONDITIONS}
    expected_rules = {(m, cid, c, rule["id"]) for m, cid, c in expected_conversations
                      for rule in conversations[cid]["rules"]}
    for name, fields, expected in (
        ("conversation_trajectories", ("model", "conv_id", "condition"), expected_conversations),
        ("rule_trajectories", ("model", "conv_id", "condition", "rule_id"), expected_rules),
    ):
        rows = result.get(name)
        require(isinstance(rows, list), "Missing result trajectories: %s" % name)
        keys = []
        for row in rows:
            require(isinstance(row, dict) and all(isinstance(row.get(k), str) for k in fields), "Invalid trajectory identity")
            keys.append(tuple(row[k] for k in fields))
        require(len(set(keys)) == len(keys) and set(keys) == expected, "Result trajectory coverage differs: %s" % name)


def prepare_data(results_dir, runs_dir, dataset_dir, out_dir):
    results_dir, runs_dir, dataset_dir, out_dir = map(Path, (results_dir, runs_dir, dataset_dir, out_dir))
    strict_path, inclusive_path = results_dir / "results_strict.json", results_dir / "results_inclusive.json"
    strict, inclusive = load_json(strict_path), load_json(inclusive_path)
    meta = _metadata(strict, "strict")
    other = _metadata(inclusive, "inclusive")
    require({k: v for k, v in meta.items() if k != "policy"} == {k: v for k, v in other.items() if k != "policy"}, "Strict/inclusive provenance or cohort differs")
    cohort = meta["cohort_ids"]
    inputs = {"results/results_strict.json": sha256(strict_path), "results/results_inclusive.json": sha256(inclusive_path)}
    if meta.get("snapshot_manifest_sha256"):
        snapshot_path = runs_dir / "snapshot.json"
        require(sha256(snapshot_path) == meta["snapshot_manifest_sha256"], "Snapshot manifest hash mismatch")
        snapshot = load_json(snapshot_path)
        require(isinstance(snapshot, dict) and snapshot.get("source_commit") == SOURCE_COMMIT,
                "Snapshot source commit differs")
        inputs["runs/snapshot.json"] = sha256(snapshot_path)
    conv_path, variants_path = dataset_dir / "conversations.jsonl", dataset_dir / "variants.jsonl"
    inputs["dataset/conversations.jsonl"] = _verify_hash(conv_path, "conversations.jsonl", meta["input_sha256"])
    inputs["dataset/variants.jsonl"] = sha256(variants_path)
    conversations = _index_conversations(load_jsonl(conv_path))
    require(set(cohort) <= set(conversations), "Unknown cohort conversation")
    _validate_result_trajectories(strict, cohort, conversations)
    _validate_result_trajectories(inclusive, cohort, conversations)
    variants, seen_variants = {}, set()
    for row in load_jsonl(variants_path):
        cid, condition = row.get("conv_id"), row.get("condition")
        require(cid in conversations and condition in CONDITIONS, "Unknown variant identity")
        key = cid, condition
        require(key not in seen_variants, "Duplicate variant identity")
        seen_variants.add(key)
        conversation = conversations[cid]
        languages = _condition_languages(conversation, condition)
        expected = [conversation["turns_" + language][n] for n, language in enumerate(languages)]
        require(row.get("turns") == expected, "Variant text or language differs from the hashed conversations: %s/%s" % key)
        if cid in cohort:
            variants[key] = row
    require(set(variants) == {(cid, c) for cid in cohort for c in CONDITIONS}, "Missing cohort variants")
    responses, grades, complete_by_model = {}, defaultdict(list), {}
    for model in MODELS:
        response_path, grade_path = runs_dir / model / "responses.jsonl", runs_dir / model / "grades.jsonl"
        for path in (response_path, grade_path):
            suffix = "/%s/%s" % (model, path.name)
            inputs["runs/%s/%s" % (model, path.name)] = _verify_hash(path, suffix, meta["input_sha256"])
        seen_responses = set()
        for row in load_jsonl(response_path):
            cid, condition = row.get("conv_id"), row.get("condition")
            require(row.get("model") == model and cid in conversations and condition in CONDITIONS, "Invalid response identity")
            key = model, cid, condition
            require(key not in seen_responses, "Duplicate response identity")
            seen_responses.add(key)
            if cid not in cohort:
                continue
            replies, cut_off = row.get("replies"), row.get("cut_off")
            require(isinstance(replies, list) and all(isinstance(s, str) for s in replies)
                    and isinstance(cut_off, list) and all(type(flag) is bool for flag in cut_off)
                    and len(replies) == len(cut_off) == len(variants[(cid, condition)]["turns"]), "Incomplete cohort response")
            settings = row.get("settings")
            require(isinstance(settings, dict) and all(k in settings for k in ("backend", "model_id", "temperature", "max_tokens")), "Missing response settings")
            responses[key] = row
        complete_by_model[model] = {cid for cid in conversations
                                    if all((model, cid, c) in seen_responses for c in CONDITIONS)}
        seen_grades = set()
        for row in load_jsonl(grade_path):
            cid, condition, rule_id, turn = (row.get(k) for k in ("conv_id", "condition", "rule_id", "turn"))
            require(row.get("model") == model and cid in conversations and condition in CONDITIONS
                    and isinstance(rule_id, str) and type(turn) is int, "Invalid grade identity")
            key = cid, condition, rule_id, turn
            require(key not in seen_grades, "Duplicate grade identity")
            seen_grades.add(key)
            require(row.get("verdict") in ("PASS", "FAIL", "NOT_APPLICABLE", "UNGRADED"), "Invalid grade verdict")
            require(row.get("method") in ("static", "judge", "static_then_judge", "none")
                    and row.get("reply_lang") in ("en", "hi", "mixed", "unknown")
                    and isinstance(row.get("reason"), str)
                    and row.get("judge_result") in ("", "YES", "NO", "NOT_APPLICABLE", "ERROR")
                    and row.get("static_result") in ("", "PASS", "FAIL")
                    and isinstance(row.get("judge_model"), str) and isinstance(row.get("rubric_version"), str)
                    and type(row.get("escalated")) is bool, "Invalid grade metadata")
            if cid in cohort:
                grades[(model, cid, condition)].append(row)
        for cid in cohort:
            for condition in CONDITIONS:
                require((model, cid, condition) in responses, "Missing cohort response: %s/%s/%s" % (model, cid, condition))
                turns = variants[(cid, condition)]["turns"]
                expected = {(rule["id"], t["n"]) for rule in conversations[cid]["rules"] for t in turns
                            if not t.get("side_question", False) and t["n"] >= rule["from_turn"]
                            and (rule.get("to_turn") is None or t["n"] <= rule["to_turn"])}
                actual = {(g["rule_id"], g["turn"]) for g in grades[(model, cid, condition)]}
                require(actual == expected, "Incomplete or unexpected grade coverage: %s/%s/%s" % (model, cid, condition))
        for condition in CONDITIONS:
            total = sum(len(grades[(model, cid, condition)]) for cid in cohort)
            for result in (strict, inclusive):
                cell = result["models"][model][condition]
                require(cell.get("conversations") == len(cohort) and cell.get("rule_turns_total") == total,
                        "Result denominators differ from bundled evidence: %s/%s" % (model, condition))
    require(set(cohort) == set.intersection(*(complete_by_model[m] for m in MODELS)),
            "Result cohort is not the common complete set across the five models")
    summaries, details = [], {}
    for cid in cohort:
        c = conversations[cid]
        count = len(c["turns_en"])
        summaries.append({"id": cid, "source": c.get("source", ""), "turn_count": count, "rule_count": len(c["rules"])})
        detail = {"conversation": {"id": cid, "source": c.get("source", ""), "rules": c["rules"], "turn_count": count},
                  "variants": {condition: {"turns": variants[(cid, condition)]["turns"]} for condition in CONDITIONS},
                  "responses": {model: {condition: responses[(model, cid, condition)] for condition in CONDITIONS} for model in MODELS},
                  "grades": {model: {condition: sorted(grades[(model, cid, condition)], key=lambda g: (g["turn"], g["rule_id"])) for condition in CONDITIONS} for model in MODELS}}
        _scan_secrets(detail)
        details[cid] = detail
    study = {"data_version": 1, "source_commit": SOURCE_COMMIT, "strict": strict, "inclusive": inclusive,
             "conversations": summaries, "models": list(MODELS), "conditions": list(CONDITIONS), "cohort_ids": cohort}
    _scan_secrets(study)
    out_dir.parent.mkdir(parents=True, exist_ok=True)
    if out_dir.exists():
        require(out_dir.is_dir() and not out_dir.is_symlink(), "Output must be a real directory")
        allowed = {"manifest.json", "study.json.gz"} | {"conversations/%s.json.gz" % cid for cid in cohort}
        require(all(str(p.relative_to(out_dir)).replace("\\", "/") in allowed for p in out_dir.rglob("*") if p.is_file()), "Output directory contains unrelated files")
    with tempfile.TemporaryDirectory(prefix=".dashboard-data-", dir=str(out_dir.parent)) as tmp:
        staging = Path(tmp) / "bundle"
        (staging / "conversations").mkdir(parents=True)
        outputs = {}
        for relative, payload in [("study.json.gz", study)] + [("conversations/%s.json.gz" % cid, details[cid]) for cid in cohort]:
            plain = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
            path = staging / relative
            path.write_bytes(gzip.compress(plain, compresslevel=9, mtime=0))
            outputs[relative] = sha256(path)
        manifest = {"data_version": 1, "source_commit": SOURCE_COMMIT, "cohort_ids": cohort,
                    "models": list(MODELS), "conditions": list(CONDITIONS), "input_sha256": inputs,
                    "outputs_sha256": outputs, "generator_sha256": sha256(__file__),
                    "credential_scan": "No credential fields, access-key patterns or private-key blocks in exported payloads"}
        (staging / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        backup = Path(tmp) / "previous"
        if out_dir.exists():
            os.replace(str(out_dir), str(backup))
        try:
            os.replace(str(staging), str(out_dir))
        except BaseException:
            if backup.exists():
                os.replace(str(backup), str(out_dir))
            raise
    return manifest


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--results", type=Path, default=Path("results"))
    parser.add_argument("--runs", type=Path, default=Path("runs/metrics_source_957ae843"))
    parser.add_argument("--dataset", type=Path, default=Path("dataset/data"))
    parser.add_argument("--out", type=Path, default=Path(__file__).resolve().parent / "data")
    args = parser.parse_args(argv)
    try:
        manifest = prepare_data(args.results, args.runs, args.dataset, args.out)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.exit(1, "Dashboard export failed: %s\n" % exc)
    print("Packaged %d conversations, %d models and %d conditions into %s" %
          (len(manifest["cohort_ids"]), len(MODELS), len(CONDITIONS), args.out))


if __name__ == "__main__":
    main()
