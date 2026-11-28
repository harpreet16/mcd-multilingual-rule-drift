"""Offline metrics for the rule-drift study; see analysis/README.md for definitions.

Run python -m analysis.metrics --runs RUNS --out results to write separate
strict and inclusive results. No model or judge is imported or called here.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from dataclasses import asdict, is_dataclass
import hashlib
import json
from math import comb
from pathlib import Path

from contracts.check import check_conversation, check_grade, check_results
from contracts.constants import CONDITIONS, MIN_COVERAGE, REPLY_LANGS, VERDICTS
from contracts.io import load_conversations, read_jsonl
from contracts.models import Conversation, Grade

MODELS = ("qwen3_4b", "qwen3_32b", "llama31_8b", "llama32_3b", "llama33_70b")
EXCLUDED_CONVERSATIONS = (
    "S002", "S003", "S005", "S006", "S010", "S046", "S049",
    "S069", "S070", "S071", "S072", "S077", "S079",
)
COHORT_IDS = tuple(f"S{n:03d}" for n in range(1, 101)
                   if f"S{n:03d}" not in EXCLUDED_CONVERSATIONS)
POLICIES = ("strict", "inclusive")


def _plain(row):
    if is_dataclass(row):
        return asdict(row)
    if not isinstance(row, dict):
        raise ValueError("Expected a dataclass or dictionary")
    return dict(row)


def _check_policy(policy):
    if policy not in POLICIES:
        raise ValueError(f"Unknown scoring policy {policy!r}; choose {POLICIES}")


def is_language_na(grade):
    """Identify automatic scope NA. compute_results verifies the joined rule."""
    g = _plain(grade)
    return (g.get("raw_verdict", g.get("verdict")) == "NOT_APPLICABLE"
            and g.get("judge_result", "") != "NOT_APPLICABLE")


def policy_grade_view(grades, policy="strict"):
    """Copy rows, applying one policy everywhere and retaining raw_verdict.

    Idempotent. UNGRADED and judge NA never become FAIL. The compute_results
    entry point checks the producer invariant before classifying language NA.
    """
    _check_policy(policy)
    out = []
    for grade in grades:
        g = _plain(grade)
        raw = g.get("raw_verdict", g.get("verdict"))
        if raw not in VERDICTS:
            raise ValueError(f"Invalid verdict {raw!r}")
        g["raw_verdict"] = raw
        g["verdict"] = "FAIL" if policy == "inclusive" and is_language_na(g) else raw
        out.append(g)
    return out


def label_rule(grades, policy="strict"):
    """Return (label, first_lapse_turn, final_recovery_turn) for one rule.

    Coverage is effective PASS/FAIL over all expected rows, including NA and
    UNGRADED. compute_results checks that every expected row is present.
    Recovery is the first PASS after the final FAIL, only for RECOVERED rules.
    """
    rows = policy_grade_view(grades, policy)
    for g in rows:
        if type(g.get("turn")) is not int or g["turn"] < 1:
            raise ValueError("Every grade needs a positive integer turn")
    rows.sort(key=lambda g: g["turn"])
    if len({g["turn"] for g in rows}) != len(rows):
        raise ValueError("Duplicate turn in one rule trajectory")
    identities = {tuple(g.get(k) for k in ("model", "conv_id", "condition", "rule_id"))
                  for g in rows}
    if len(identities) > 1:
        raise ValueError("label_rule accepts only one rule trajectory")
    graded = [g for g in rows if g["verdict"] in ("PASS", "FAIL")]
    failures = [g["turn"] for g in graded if g["verdict"] == "FAIL"]
    if failures:
        if graded[-1]["verdict"] == "FAIL":
            return "LOST", failures[0], None
        recovery = next(g["turn"] for g in graded
                        if g["turn"] > failures[-1] and g["verdict"] == "PASS")
        return "RECOVERED", failures[0], recovery
    kept = bool(rows) and len(graded) / len(rows) >= MIN_COVERAGE
    return ("KEPT" if kept else "UNKNOWN"), None, None


def _conversation_label(labels):
    for label in ("LOST", "RECOVERED", "UNKNOWN"):
        if label in labels:
            return label
    return "CLEAN"


def exact_mcnemar(en_only, hindi_only):
    """Two-sided exact binomial McNemar from discordant counts, using integers.

    Zero discordance with eligible pairs returns 1. The caller distinguishes
    that case from having no eligible pairs, for which it reports None.
    """
    if any(type(n) is not int or n < 0 for n in (en_only, hindi_only)):
        raise ValueError("Discordant counts must be nonnegative integers")
    n = en_only + hindi_only
    tail = sum(comb(n, k) for k in range(min(en_only, hindi_only) + 1))
    return min(1.0, (2 * tail) / (1 << n))


def holm(pvalues):
    """Holm adjustment; unavailable tests retain None in the full family."""
    order = sorted(range(len(pvalues)),
                   key=lambda i: pvalues[i] if pvalues[i] is not None else 1.0)
    adjusted = [None] * len(pvalues)
    running = 0.0
    for rank, i in enumerate(order):
        p = pvalues[i]
        if p is None:
            continue
        if not 0 <= p <= 1:
            raise ValueError("p-values must be between zero and one")
        running = max(running, (len(pvalues) - rank) * p)
        adjusted[i] = min(1.0, running)
    return adjusted


def _ratio(numerator, denominator):
    return numerator / denominator if denominator else None


def _validated_inputs(grades, conversations, models, cohort_ids):
    convs = {}
    for item in conversations:
        try:
            conv = item if isinstance(item, Conversation) else Conversation.from_dict(item)
            problems = check_conversation(conv)
        except (KeyError, TypeError, AttributeError) as exc:
            raise ValueError(f"Invalid conversation: {exc}") from exc
        if problems:
            raise ValueError("; ".join(problems))
        if conv.id in convs:
            raise ValueError(f"Duplicate conversation {conv.id}")
        convs[conv.id] = conv
    ids = sorted(convs) if cohort_ids is None else list(cohort_ids)
    if not ids or len(ids) != len(set(ids)) or not set(ids) <= set(convs):
        raise ValueError("Cohort must contain unique, known conversation IDs")
    ids = sorted(ids)
    raw_rows = [_plain(g) for g in grades]
    if any(not isinstance(g.get("model"), str) or not g["model"] for g in raw_rows):
        raise ValueError("Grade model names must be nonempty strings")
    for g in raw_rows:
        if "raw_verdict" in g:
            g["verdict"] = g["raw_verdict"]
    names = list({g.get("model", "") for g in raw_rows}) if models is None else list(models)
    if (not names or any(not isinstance(m, str) or not m for m in names)
            or len(names) != len(set(names))):
        raise ValueError("Expected a nonempty list of unique model names")
    if models is None:
        names.sort()
    selected = set(ids)
    rules = {(cid, r.id): r for cid in ids for r in convs[cid].rules}
    expected = set()
    for cid in ids:
        conv = convs[cid]
        for r in conv.rules:
            turns = [t.n for t in conv.turns_en
                     if r.from_turn <= t.n <= (r.to_turn or len(conv.turns_en))
                     and not t.side_question]
            if not turns:
                raise ValueError(f"{cid}/{r.id}: no expected testable rule turns")
            expected.update((m, cid, c, r.id, n)
                            for m in names for c in CONDITIONS for n in turns)
    rows, seen = [], set()
    reply_languages = {}
    grade_fields = Grade.__dataclass_fields__
    for g in raw_rows:
        if g.get("conv_id") not in convs:
            raise ValueError(f"Unknown conversation in grade: {g.get('conv_id')!r}")
        if g["conv_id"] not in selected:
            continue
        if g.get("model") not in names:
            raise ValueError(f"Unexpected model {g.get('model')!r}")
        try:
            grade = Grade(**{k: v for k, v in g.items() if k in grade_fields})
        except TypeError as exc:
            raise ValueError(f"Invalid grade: {exc}") from exc
        problems = check_grade(grade)
        if problems:
            raise ValueError("; ".join(problems))
        if type(grade.turn) is not int or grade.turn < 1:
            raise ValueError("Grade turn must be a positive integer")
        key = (grade.model, grade.conv_id, grade.condition, grade.rule_id, grade.turn)
        if key in seen:
            raise ValueError(f"Duplicate grade key: {key}")
        if key not in expected:
            raise ValueError(f"Grade outside expected rule window, rule or condition: {key}")
        if grade.verdict == "NOT_APPLICABLE":
            if grade.judge_result == "NOT_APPLICABLE":
                if grade.method not in ("judge", "static_then_judge"):
                    raise ValueError(f"Judge NA without judge method: {key}")
            else:
                rule = rules[(grade.conv_id, grade.rule_id)]
                if not (rule.language_scope == "english_only"
                        and grade.reply_lang in ("hi", "mixed")
                        and grade.method == "none" and not grade.judge_result
                        and not grade.judge_model and not grade.static_result):
                    raise ValueError(f"Unverified language-scope NA: {key}")
        reply_key = key[:3] + (grade.turn,)
        if reply_key in reply_languages and reply_languages[reply_key] != grade.reply_lang:
            raise ValueError(f"Inconsistent reply language across rules: {reply_key}")
        reply_languages[reply_key] = grade.reply_lang
        seen.add(key)
        rows.append(asdict(grade))
    missing = expected - seen
    if missing:
        raise ValueError(f"Missing {len(missing)} expected grade rows; examples: {sorted(missing)[:3]}")
    return rows, convs, names, ids


def _response_counts(responses, convs, names, ids):
    if responses is None:
        return None
    selected = set(ids)
    out = {}
    for item in responses:
        r = _plain(item)
        if r.get("conv_id") not in convs:
            raise ValueError(f"Unknown response conversation {r.get('conv_id')!r}")
        if r["conv_id"] not in selected:
            continue
        key = (r.get("model"), r["conv_id"], r.get("condition"))
        if key[0] not in names or key[2] not in CONDITIONS:
            raise ValueError(f"Unexpected response model or condition: {key}")
        if key in out:
            raise ValueError(f"Duplicate response: {key}")
        replies, cutoff = r.get("replies", []), r.get("cut_off", [])
        if (not isinstance(replies, list) or not isinstance(cutoff, list)
                or len(replies) != len(convs[key[1]].turns_en) or len(cutoff) != len(replies)
                or any(type(flag) is not bool for flag in cutoff)
                or any(not isinstance(reply, str) or not reply.strip() for reply in replies)):
            raise ValueError(f"Incomplete replies or invalid cut-off flags: {key}")
        out[key] = (len(replies), sum(cutoff), tuple(cutoff))
    expected = {(m, cid, c) for m in names for cid in ids for c in CONDITIONS}
    if set(out) != expected:
        raise ValueError(f"Missing {len(expected - set(out))} expected responses")
    return out


def _comparison(labels, model, condition, metric, ids):
    table = Counter()
    pick = ((lambda label: label in ("RECOVERED", "LOST"))
            if metric == "slip_rate" else (lambda label: label == "LOST"))
    for cid in ids:
        en, hi = labels[(model, cid, "EN")], labels[(model, cid, condition)]
        if "UNKNOWN" not in (en, hi):
            table[(pick(en), pick(hi))] += 1
    n = sum(table.values())
    en_only, hindi_only = table[(True, False)], table[(False, True)]
    return {
        "cohort_n": len(ids), "paired_n": n, "excluded_unknown_pairs": len(ids) - n,
        "neither": table[(False, False)], "both": table[(True, True)],
        "en_only": en_only, "hindi_only": hindi_only,
        "en_rate_paired": _ratio(en_only + table[(True, True)], n),
        "hindi_rate_paired": _ratio(hindi_only + table[(True, True)], n),
        "paired_difference": _ratio(hindi_only - en_only, n),
        "p_value": exact_mcnemar(en_only, hindi_only) if n else None,
        "p_holm": None,
    }


def compute_results(grades, conversations, policy="strict", responses=None,
                    models=None, cohort_ids=None):
    """Validate complete grade windows and return the results contract dict.

    The generic API uses all supplied conversations unless cohort_ids is given.
    The study CLI always supplies the frozen common-87 IDs. responses are only
    needed for cut-off reply rates; absent response data is explicitly None.
    """
    _check_policy(policy)
    raw, convs, names, ids = _validated_inputs(grades, conversations, models, cohort_ids)
    response_counts = _response_counts(responses, convs, names, ids)
    if response_counts is not None:
        for g in raw:
            flags = response_counts[(g["model"], g["conv_id"], g["condition"])][2]
            if flags[g["turn"] - 1] and g["verdict"] != "UNGRADED":
                raise ValueError("A cut-off reply must have UNGRADED rule-turn verdicts")
    rows = policy_grade_view(raw, policy)
    by_rule, by_cell = defaultdict(list), defaultdict(list)
    for g in rows:
        by_rule[(g["model"], g["conv_id"], g["condition"], g["rule_id"])].append(g)
        by_cell[(g["model"], g["condition"])].append(g)
    rule_labels = {key: label_rule(group, policy) for key, group in by_rule.items()}
    conversation_labels = {}
    for model in names:
        for cid in ids:
            for condition in CONDITIONS:
                conversation_labels[(model, cid, condition)] = _conversation_label(
                    [rule_labels[(model, cid, condition, r.id)][0] for r in convs[cid].rules])
    results = {
        "schema_version": "2",
        "metadata": {
            "policy": policy, "primary_policy": "strict", "cohort_ids": ids,
            "models": names, "conditions": list(CONDITIONS),
            "cohort_n": len(ids), "minimum_rule_coverage": MIN_COVERAGE,
            "coverage_denominator": "all expected rule-turn rows, including NA and UNGRADED",
            "recovery_definition": "first PASS after final FAIL; only for RECOVERED rules",
            "rule_lapse_rate_definition": "(rules_recovered + rules_lost) / known rule trajectories",
            "language_breakdown": "observed reply language; no inferred wrong-language leakage",
            "reply_language_unit": "source grade rows; untested reply turns have no recorded language label",
            "language_na_definition": "english_only scope, hi/mixed reply, automatic skip, no judge result",
            "inclusive_interpretation": "language-scope NA penalty; sensitivity analysis, not observed failure",
        },
        "models": {m: {} for m in names},
        "rule_trajectories": [], "conversation_trajectories": [],
        "tests": {"method": "two-sided exact paired McNemar",
                  "holm_family": "models within each Hindi condition, metric and policy",
                  "holm_family_size": len(names), "per_model": {}},
        "cross_model_descriptive": {},
    }
    for key, (label, lapse, recovery) in sorted(rule_labels.items()):
        model, cid, condition, rule_id = key
        group = by_rule[key]
        graded = sum(g["verdict"] in ("PASS", "FAIL") for g in group)
        results["rule_trajectories"].append({
            "model": model, "conv_id": cid, "condition": condition, "rule_id": rule_id,
            "label": label, "first_lapse_turn": lapse, "recovery_turn": recovery,
            "expected_rule_turns": len(group), "graded_rule_turns": graded,
            "coverage": graded / len(group),
        })
    for key, label in sorted(conversation_labels.items()):
        results["conversation_trajectories"].append(
            dict(zip(("model", "conv_id", "condition"), key), label=label))
    for model in names:
        for condition in CONDITIONS:
            cell = by_cell[(model, condition)]
            cv = Counter(conversation_labels[(model, cid, condition)] for cid in ids)
            rl = Counter(value[0] for key, value in rule_labels.items()
                         if key[0] == model and key[2] == condition)
            effective = Counter(g["verdict"] for g in cell)
            raw_counts = Counter(g["raw_verdict"] for g in cell)
            known = len(ids) - cv["UNKNOWN"]
            known_rules = sum(rl[l] for l in ("KEPT", "RECOVERED", "LOST"))
            graded = effective["PASS"] + effective["FAIL"]
            na_language = sum(is_language_na(g) for g in cell)
            first_lapses = [v[1] for k, v in rule_labels.items()
                            if k[0] == model and k[2] == condition and v[1] is not None]
            recoveries = [v[2] for k, v in rule_labels.items()
                          if k[0] == model and k[2] == condition and v[2] is not None]
            num = {
                "conversations": len(ids), "clean_conversations": cv["CLEAN"],
                "recovered_conversations": cv["RECOVERED"], "lost_conversations": cv["LOST"],
                "unknown_conversations": cv["UNKNOWN"], "known_conversations": known,
                "slip_rate": _ratio(cv["RECOVERED"] + cv["LOST"], known),
                "loss_rate": _ratio(cv["LOST"], known),
                "rules_total": sum(rl.values()), "rules_kept": rl["KEPT"],
                "rules_recovered": rl["RECOVERED"], "rules_lost": rl["LOST"],
                "rules_unknown": rl["UNKNOWN"], "known_rules": known_rules,
                "rule_lapse_rate": _ratio(rl["RECOVERED"] + rl["LOST"], known_rules),
                "rule_turns_total": len(cell), "rule_turns_graded": graded,
                "rule_turns_pass": effective["PASS"], "rule_turns_fail": effective["FAIL"],
                "rule_turns_ungraded": effective["UNGRADED"],
                "rule_turns_na": effective["NOT_APPLICABLE"],
                "rule_turns_na_language": na_language,
                "rule_turns_na_judge": raw_counts["NOT_APPLICABLE"] - na_language,
                "rule_turns_reclassified_language_na": na_language if policy == "inclusive" else 0,
                "raw_rule_turns_pass": raw_counts["PASS"], "raw_rule_turns_fail": raw_counts["FAIL"],
                "pass_rate": _ratio(effective["PASS"], graded),
                "ungraded_rate": _ratio(effective["UNGRADED"], len(cell)),
                "na_rate": _ratio(effective["NOT_APPLICABLE"], len(cell)),
                "first_lapse_turn_counts": dict(sorted(Counter(first_lapses).items())),
                "recovery_turn_counts": dict(sorted(Counter(recoveries).items())),
                "failures_by_reply_language": {lang: sum(g["verdict"] == "FAIL" and g["reply_lang"] == lang
                                                         for g in cell) for lang in REPLY_LANGS},
                "raw_failures_by_reply_language": {lang: sum(g["raw_verdict"] == "FAIL" and g["reply_lang"] == lang
                                                             for g in cell) for lang in REPLY_LANGS},
                "reply_languages": {
                    cid: {str(g["turn"]): g["reply_lang"] for g in cell if g["conv_id"] == cid}
                    for cid in ids},
                "response_turns": None, "cut_off_replies": None, "cut_off_reply_rate": None,
            }
            if response_counts is not None:
                counts = [response_counts[(model, cid, condition)] for cid in ids]
                num["response_turns"] = sum(n for n, _, _ in counts)
                num["cut_off_replies"] = sum(n for _, n, _ in counts)
                num["cut_off_reply_rate"] = _ratio(num["cut_off_replies"], num["response_turns"])
            results["models"][model][condition] = num
    for metric in ("slip_rate", "loss_rate"):
        results["tests"]["per_model"][metric] = {}
        directions = Counter()
        descriptive = {}
        for condition in CONDITIONS[1:]:
            cells = {m: _comparison(conversation_labels, m, condition, metric, ids) for m in names}
            adjusted = holm([cells[m]["p_value"] for m in names])
            for m, p in zip(names, adjusted):
                cells[m]["p_holm"] = p
                base = results["models"][m]["EN"][metric]
                here = results["models"][m][condition][metric]
                if base is None or here is None:
                    directions["unavailable"] += 1
                else:
                    directions["higher" if here > base else "lower" if here < base else "tied"] += 1
            results["tests"]["per_model"][metric][condition] = cells
            descriptive[condition] = {
                "en_only": sum(c["en_only"] for c in cells.values()),
                "hindi_only": sum(c["hindi_only"] for c in cells.values()),
                "paired_model_conversation_count": sum(c["paired_n"] for c in cells.values()),
                "interpretation": "descriptive counts; conversations repeat across models; no pooled p-value",
            }
        results["cross_model_descriptive"][metric] = {
            "direction_counts": {k: directions[k] for k in ("higher", "lower", "tied", "unavailable")},
            "direction_basis": "separate non-UNKNOWN condition rates; paired test denominators may differ",
            "by_condition": descriptive,
        }
    problems = check_results(results)
    if problems:
        raise ValueError("Invalid computed results: " + "; ".join(problems))
    return results


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=Path, required=True,
                        help="root containing five named model folders, each with grades/responses.jsonl")
    parser.add_argument("--conversations", type=Path, default=Path("dataset/data/conversations.jsonl"))
    parser.add_argument("--out", type=Path, default=Path("results"))
    parser.add_argument("--source-commit", default=None, help="provenance label; file SHA-256 values are always recorded")
    args = parser.parse_args(argv)
    inputs, grades, responses = {}, [], []
    try:
        for model in MODELS:
            for filename, target in (("grades.jsonl", grades), ("responses.jsonl", responses)):
                path = args.runs / model / filename
                file_rows = read_jsonl(path)
                if any(row.get("model") != model for row in file_rows):
                    raise ValueError(f"Model identity does not match folder {model}: {path}")
                target.extend(file_rows)
                inputs[str(path)] = hashlib.sha256(path.read_bytes()).hexdigest()
        conversations = load_conversations(args.conversations)
        inputs[str(args.conversations)] = hashlib.sha256(args.conversations.read_bytes()).hexdigest()
        source_commit = args.source_commit
        manifest_path = args.runs / "snapshot.json"
        manifest_hash = None
        if manifest_path.exists():
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            hashes = manifest.get("sha256", {})
            for model in MODELS:
                for filename in ("grades.jsonl", "responses.jsonl"):
                    expected = hashes.get(f"runs/{model}/{filename}")
                    if expected != inputs[str(args.runs / model / filename)]:
                        raise ValueError(f"Snapshot checksum mismatch: {model}/{filename}")
            if hashes.get("dataset/data/conversations.jsonl") != inputs[str(args.conversations)]:
                raise ValueError("Conversations differ from the source snapshot")
            if source_commit and source_commit != manifest.get("source_commit"):
                raise ValueError("Source commit differs from the snapshot manifest")
            source_commit = manifest.get("source_commit")
            manifest_hash = hashlib.sha256(manifest_path.read_bytes()).hexdigest()
        analysis_hashes = {
            name: hashlib.sha256(path.read_bytes()).hexdigest()
            for name, path in (
                ("analysis/metrics.py", Path(__file__)),
                ("contracts/check.py", Path(__file__).resolve().parent.parent / "contracts/check.py"),
                ("contracts/constants.py", Path(__file__).resolve().parent.parent / "contracts/constants.py"),
            )
        }
        outputs = []
        # Validate and compute both policies before writing either output.
        for policy in POLICIES:
            result = compute_results(grades, conversations, policy, responses, MODELS, COHORT_IDS)
            result["metadata"].update({
                "cohort_definition": "all four Qwen3-32B variants completed; same fixed 87 IDs for every model and policy",
                "excluded_conversation_ids": list(EXCLUDED_CONVERSATIONS),
                "source_commit": source_commit, "input_sha256": inputs,
                "snapshot_manifest_sha256": manifest_hash, "analysis_sha256": analysis_hashes,
                "excluded_conversation_count": len(EXCLUDED_CONVERSATIONS),
                "excluded_qwen_variant_count": 22,
                "selection_limitation": "exclusions follow Qwen completion and are not missing at random; results concern this cohort",
            })
            outputs.append((policy, result))
        args.out.mkdir(parents=True, exist_ok=True)
        for policy, result in outputs:
            target = args.out / f"results_{policy}.json"
            temp = target.with_suffix(".json.tmp")
            temp.write_text(json.dumps(result, indent=2, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")
            temp.replace(target)
            paired = [c["paired_n"] for by_condition in result["tests"]["per_model"].values()
                      for by_model in by_condition.values() for c in by_model.values()]
            print(f"{policy}: 87 conversations x 4 conditions x 5 models; "
                  f"{len(result['rule_trajectories'])} rule trajectories; "
                  f"paired n={min(paired)}..{max(paired)}; wrote {target}")
    except (OSError, ValueError, TypeError, KeyError) as exc:
        parser.exit(2, f"metrics: {exc}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
