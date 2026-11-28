"""Additional descriptive figures from the frozen strict/inclusive study results.

This command reads saved results and grades. It does not change metrics,
generate responses, invoke a judge, or calculate new significance tests.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import csv
import hashlib
import json
from pathlib import Path
import platform

from contracts.check import check_results
from contracts.constants import CONDITIONS
from contracts.io import load_conversations
from analysis.graphs import CONDITION_COLOUR, _select_grades, load_grades, load_results
from analysis.metrics import policy_grade_view
from analysis.plotting import context, model_label, plt, save_figure


def recovery_summary(results):
    """Per model/condition, final recovery conditional on any effective lapse."""
    rows = []
    for model, conditions in results["models"].items():
        for condition in CONDITIONS:
            if condition not in conditions:
                continue
            cell = conditions[condition]
            recovered, lost = cell["rules_recovered"], cell["rules_lost"]
            denominator = recovered + lost
            rows.append({
                "policy": results["metadata"]["policy"], "model": model, "condition": condition,
                "rules_recovered": recovered, "rules_lost": lost, "rules_ever_failed": denominator,
                "rules_kept": cell["rules_kept"], "rules_unknown": cell["rules_unknown"],
                "final_recovery_fraction": recovered / denominator if denominator else None,
            })
    return rows


def fig_final_recovery(results, folder):
    """Recovered/(recovered+lost) among rule trajectories with an observed endpoint."""
    rows = recovery_summary(results)
    models = list(results.get("metadata", {}).get("models", results["models"]))
    fig, axes = plt.subplots(1, 4, figsize=(15, max(3.8, len(models) * .70)), sharex=True, sharey=True)
    lookup = {(r["model"], r["condition"]): r for r in rows}
    for ax, condition in zip(axes, CONDITIONS):
        for i, model in enumerate(models):
            r = lookup[(model, condition)]
            value = r["final_recovery_fraction"]
            if value is not None:
                ax.barh(i, 100 * value, height=.56, color=CONDITION_COLOUR[condition])
            label = (f"{r['rules_recovered']}/{r['rules_ever_failed']}" if value is not None else "no failed rules")
            ax.text(103, i, label, va="center", fontsize=9)
        ax.set_title(condition, fontsize=11, fontweight="bold")
        ax.set_xlim(0, 132)
        ax.set_xticks([0, 25, 50, 75, 100])
        ax.set_xlabel("Finally recovered (%)", fontsize=9)
        ax.grid(axis="x", alpha=.2)
        ax.set_axisbelow(True)
    axes[0].set_yticks(range(len(models)), [model_label(m) for m in models])
    axes[0].invert_yaxis()
    fig.suptitle("After a rule fails, does it finish recovered?", fontsize=15, y=1.02)
    fig.tight_layout()
    return save_figure(fig, folder, "ext07_final_recovery", context(results) +
                       " Bars use RECOVERED / (RECOVERED + LOST) rule trajectories; numbers show that numerator/denominator. "
                       "KEPT and UNKNOWN rules are outside this conditional measure. Final recovery follows the agreed last-FAIL definition.")


def rule_age_summary(grades, conversations, policy):
    """Grade composition by elapsed user turns since the rule was stated.

    Ages include skipped side-question turns in the clock but only expected
    graded rule-turn rows in denominators. Counts are descriptive observations.
    """
    definitions = {(c.id, r.id): r for c in conversations for r in c.rules}
    bins = defaultdict(Counter)
    for g in policy_grade_view(grades, policy):
        key = (g["conv_id"], g["rule_id"])
        if key not in definitions:
            raise ValueError(f"Unknown rule for age profile: {key}")
        age = g["turn"] - definitions[key].stated_turn
        if age < 0:
            raise ValueError(f"Grade before rule was stated: {key}")
        counts = bins[(g["model"], g["condition"], age)]
        counts[g["verdict"]] += 1
        counts["TOTAL"] += 1
        counts["RAW_FAIL"] += g["raw_verdict"] == "FAIL"
        counts["SCOPE_NA"] += (g["raw_verdict"] == "NOT_APPLICABLE"
                              and g.get("judge_result", "") != "NOT_APPLICABLE")
    rows = []
    for (model, condition, age), c in sorted(bins.items()):
        graded = c["PASS"] + c["FAIL"]
        rows.append({
            "policy": policy, "model": model, "condition": condition, "rule_age": age,
            "rule_turns": c["TOTAL"], "graded_rule_turns": graded,
            "effective_pass": c["PASS"], "effective_fail": c["FAIL"],
            "raw_fail": c["RAW_FAIL"], "raw_scope_na": c["SCOPE_NA"],
            "remaining_na": c["NOT_APPLICABLE"], "ungraded": c["UNGRADED"],
            "failure_fraction": c["FAIL"] / graded if graded else None,
        })
    return rows


def fig_rule_age_profile(results, rows, folder):
    """Per-model age profiles paired with the denominator at every age."""
    models = list(results.get("metadata", {}).get("models", results["models"]))
    fig, axes = plt.subplots(len(models), 2, figsize=(13, max(4, 2.55 * len(models))),
                             squeeze=False, sharex=True, gridspec_kw={"width_ratios": [1.5, 1]})
    for i, model in enumerate(models):
        for condition in CONDITIONS:
            selected = sorted((r for r in rows if r["model"] == model and r["condition"] == condition),
                              key=lambda r: r["rule_age"])
            ages = [r["rule_age"] for r in selected]
            rates = [100 * r["failure_fraction"] if r["failure_fraction"] is not None else float("nan")
                     for r in selected]
            axes[i, 0].plot(ages, rates, marker="o", markersize=3, linewidth=1.5,
                            color=CONDITION_COLOUR[condition], label=condition)
            axes[i, 1].plot(ages, [r["graded_rule_turns"] for r in selected], marker="o", markersize=3,
                            linewidth=1.5, color=CONDITION_COLOUR[condition], label=condition)
        axes[i, 0].set_ylim(0, 105)
        axes[i, 1].set_ylim(bottom=0)
        axes[i, 0].set_ylabel(model_label(model) + "\nFAIL / graded (%)", fontsize=10)
        for ax in axes[i]:
            ax.grid(alpha=.2)
            ax.set_axisbelow(True)
    axes[0, 0].set_title("Effective failure share at each rule age", fontsize=12)
    axes[0, 1].set_title("Graded rule-turns supporting each point", fontsize=12)
    axes[0, 1].legend(ncols=2, fontsize=8, frameon=True)
    for ax in axes[-1]:
        ax.set_xlabel("User turns since the rule was stated")
    fig.suptitle("Rule-age profiles with their changing sample counts", fontsize=15, y=1.005)
    fig.tight_layout()
    return save_figure(fig, folder, "ext08_rule_age_profile", context(results) +
                       " Descriptive effective FAIL / (PASS + FAIL), aligned to each rule's stated turn. "
                       "Right panels show graded row counts, not independent conversations. "
                       "Later ages describe the remaining longer trajectories, not a fixed longitudinal population. "
                       "Inclusive failures include language-scope NA penalties; raw counts are supplied in CSV.")


def _write_csv(path, rows):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if not rows:
        raise ValueError(f"No data for CSV export: {path}")
    fields = list(dict.fromkeys(k for row in rows for k in row))
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fields)
        writer.writeheader()
        writer.writerows(rows)
    return str(path)


def _verify_grade_hash(results, model, path):
    hashes = results["metadata"].get("input_sha256", {})
    matches = [digest for name, digest in hashes.items()
               if str(name).replace("\\", "/").endswith(f"/{model}/grades.jsonl")]
    if hashes and (len(matches) != 1 or hashlib.sha256(path.read_bytes()).hexdigest() != matches[0]):
        raise ValueError(f"Grades differ from the result source: {model}")


def generate(strict_path, inclusive_path, runs, conversations_path, out):
    from analysis.diagnostic_graphs import (fig_paired_effects, fig_outcome_composition,
                                          fig_grade_composition)
    from analysis.policy_graphs import (validate_policy_pair, fig_policy_sensitivity,
                                       fig_label_transitions, fig_conversation_matrix)
    strict, inclusive = load_results(strict_path), load_results(inclusive_path)
    for result in (strict, inclusive):
        problems = check_results(result)
        if problems:
            raise ValueError("Invalid results: " + "; ".join(problems))
    validate_policy_pair(strict, inclusive)
    runs, out = Path(runs), Path(out)
    conversations = load_conversations(conversations_path)
    expected_conv_hash = strict["metadata"].get("input_sha256", {})
    wanted = [v for k, v in expected_conv_hash.items() if str(k).replace("\\", "/").endswith("conversations.jsonl")]
    if wanted and (len(wanted) != 1 or hashlib.sha256(Path(conversations_path).read_bytes()).hexdigest() != wanted[0]):
        raise ValueError("Conversations differ from the result source")
    raw, inputs = [], {}
    for model in sorted(strict["models"]):
        path = runs / model / "grades.jsonl"
        _verify_grade_hash(strict, model, path)
        rows = load_grades(path)
        if any(g.get("model") != model for g in rows):
            raise ValueError(f"Model identity differs from grade folder: {model}")
        raw.extend(rows)
        inputs[str(path)] = hashlib.sha256(path.read_bytes()).hexdigest()
    grades = _select_grades(strict, raw, conversations_path)
    out.mkdir(parents=True, exist_ok=True)
    written, csv_rows = [], []
    for result in (strict, inclusive):
        policy = result["metadata"]["policy"]
        folder = out / policy
        for function in (fig_paired_effects, fig_outcome_composition, fig_grade_composition,
                         fig_conversation_matrix, fig_final_recovery):
            written.append(function(result, folder))
        ages = rule_age_summary(grades, conversations, policy)
        written.append(fig_rule_age_profile(result, ages, folder))
        csv_rows.append(_write_csv(folder / "rule_age_profile.csv", ages))
        csv_rows.append(_write_csv(folder / "final_recovery.csv", recovery_summary(result)))
        csv_rows.append(_write_csv(folder / "conversation_labels.csv", result["conversation_trajectories"]))
        cells = []
        for model, conditions in result["models"].items():
            for condition, cell in conditions.items():
                cells.append(dict(policy=policy, model=model, condition=condition,
                                  **{k: v for k, v in cell.items() if not isinstance(v, dict)}))
        csv_rows.append(_write_csv(folder / "model_condition_counts.csv", cells))
        paired = []
        for metric, conditions in result["tests"]["per_model"].items():
            for condition, models in conditions.items():
                for model, cell in models.items():
                    paired.append(dict(policy=policy, metric=metric, condition=condition, model=model, **cell))
        csv_rows.append(_write_csv(folder / "paired_comparisons.csv", paired))
    comparison = out / "policy_comparison"
    written.append(fig_policy_sensitivity(strict, inclusive, comparison))
    written.append(fig_label_transitions(strict, inclusive, comparison))
    transitions = []
    for kind, keys in (("rule", ("model", "conv_id", "condition", "rule_id")),
                       ("conversation", ("model", "conv_id", "condition"))):
        source = {tuple(r[k] for k in keys): r for r in strict[kind + "_trajectories"]}
        target = {tuple(r[k] for k in keys): r for r in inclusive[kind + "_trajectories"]}
        for key, row in source.items():
            transitions.append(dict(zip(keys, key), trajectory=kind, strict=row["label"],
                                    inclusive=target[key]["label"], changed=row["label"] != target[key]["label"]))
    csv_rows.append(_write_csv(comparison / "label_transitions.csv", transitions))
    sensitivity = []
    for model in strict["models"]:
        for condition in CONDITIONS:
            a, b = strict["models"][model][condition], inclusive["models"][model][condition]
            for metric in ("slip_rate", "loss_rate"):
                x, y = a[metric], b[metric]
                sensitivity.append({"model": model, "condition": condition, "metric": metric,
                                    "strict": x, "inclusive": y,
                                    "difference_pp": (y - x) * 100 if x is not None and y is not None else None,
                                    "strict_known_n": a["known_conversations"], "inclusive_known_n": b["known_conversations"]})
    csv_rows.append(_write_csv(comparison / "policy_sensitivity.csv", sensitivity))
    figure_files = written + [str(Path(p).with_suffix(".pdf")) for p in written]
    all_files = figure_files + csv_rows
    import matplotlib
    manifest = {
        "purpose": "Additional descriptive displays of existing metrics; no new statistical tests or judge calls",
        "source_commit": strict["metadata"].get("source_commit"),
        "cohort_ids": strict["metadata"]["cohort_ids"],
        "versions": {"python": platform.python_version(), "matplotlib": matplotlib.__version__},
        "inputs_sha256": {str(p): hashlib.sha256(Path(p).read_bytes()).hexdigest()
                          for p in (strict_path, inclusive_path, conversations_path)},
        "grade_files_sha256": inputs,
        "implementation_sha256": {str(p): hashlib.sha256(p.read_bytes()).hexdigest()
                                  for p in sorted(set(Path(__file__).parent.glob("*graphs.py"))
                                                  | {Path(__file__).parent / "plotting.py",
                                                     Path(__file__).parent / "metrics.py"})},
        "outputs": {str(Path(p).relative_to(out)): hashlib.sha256(Path(p).read_bytes()).hexdigest() for p in all_files},
        "interpretation": "Strict is primary; inclusive is a scoring sensitivity. Age profiles and pooled label transitions are descriptive.",
    }
    manifest_path = out / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return all_files + [str(manifest_path)]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--strict", required=True, type=Path)
    parser.add_argument("--inclusive", required=True, type=Path)
    parser.add_argument("--runs", required=True, type=Path)
    parser.add_argument("--conversations", default=Path("dataset/data/conversations.jsonl"), type=Path)
    parser.add_argument("--out", default=Path("results/figures_extended"), type=Path)
    args = parser.parse_args(argv)
    try:
        paths = generate(args.strict, args.inclusive, args.runs, args.conversations, args.out)
    except (ValueError, OSError, KeyError, TypeError) as exc:
        parser.exit(2, f"extended graphs: {exc}\n")
    print(f"Wrote {len(paths)} figure, data and manifest files under {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
