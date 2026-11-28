"""Descriptive policy comparisons and complete-cohort conversation matrices.

These figures use saved results only. They neither score replies nor run new
statistical tests. Trajectories are aligned by identity, never by row position.
"""
from collections import Counter, defaultdict
import math

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.colors import ListedColormap
from matplotlib.lines import Line2D
from matplotlib.patches import Patch, Rectangle

from analysis.plotting import context, model_label, save_figure
from contracts.constants import CONDITIONS

STRICT_COLOUR = "#183B56"
INCLUSIVE_COLOUR = "#B4643C"
RULE_LABELS = ("KEPT", "RECOVERED", "LOST", "UNKNOWN")
CONVERSATION_LABELS = ("CLEAN", "RECOVERED", "LOST", "UNKNOWN")
LABEL_COLOURS = ("#66B58A", "#E8BE65", "#D6797F", "#A9B2BE")


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _index(rows, fields, labels, name):
    _require(isinstance(rows, list), f"{name} must be a list")
    out = {}
    for row in rows:
        _require(isinstance(row, dict), f"{name} rows must be objects")
        key = tuple(row.get(field) for field in fields)
        _require(all(isinstance(value, str) and value for value in key), f"Invalid {name} identity: {key}")
        _require(key not in out, f"Duplicate {name} identity: {key}")
        _require(row.get("label") in labels, f"Invalid {name} label for {key}")
        out[key] = row
    return out


def _validated_result(results):
    _require(isinstance(results, dict), "Results must be an object")
    meta = results.get("metadata", {})
    _require(isinstance(meta, dict), "metadata must be an object")
    _require(meta.get("policy") in ("strict", "inclusive"), "Results need an explicit strict/inclusive policy")
    cells = results.get("models")
    _require(isinstance(cells, dict) and cells, "Results need model cells")
    _require(all(isinstance(name, str) and name for name in cells), "Invalid model name")
    models = meta.get("models", list(cells))
    _require(isinstance(models, list) and all(isinstance(m, str) for m in models)
             and len(models) == len(set(models)) and set(models) == set(cells), "Model metadata does not match cells")
    ids = meta.get("cohort_ids")
    _require(isinstance(ids, list) and ids and all(isinstance(cid, str) and cid for cid in ids)
             and len(ids) == len(set(ids)), "Cohort IDs must be a nonempty unique list")
    ids = sorted(ids)
    _require(meta.get("cohort_n", len(ids)) == len(ids), "Cohort count differs from its IDs")
    conditions = list(CONDITIONS)
    declared = meta.get("conditions", conditions)
    _require(isinstance(declared, list) and len(declared) == len(conditions)
             and set(declared) == set(conditions), "Results must use the four study conditions")
    for model in models:
        _require(isinstance(cells[model], dict) and set(cells[model]) == set(conditions),
                 f"Missing or unexpected condition cells for {model}")

    conv = _index(results.get("conversation_trajectories"), ("model", "conv_id", "condition"),
                  CONVERSATION_LABELS, "conversation trajectory")
    expected_conv = {(m, cid, c) for m in models for cid in ids for c in conditions}
    _require(set(conv) == expected_conv, "Missing or unexpected conversation trajectories")
    rules = _index(results.get("rule_trajectories"), ("model", "conv_id", "condition", "rule_id"),
                   RULE_LABELS, "rule trajectory")
    rule_ids = defaultdict(set)
    for model, cid, condition, rule_id in rules:
        _require((model, cid, condition) in expected_conv, "Rule trajectory lies outside the results cohort")
        rule_ids[cid].add(rule_id)
    _require(all(rule_ids[cid] for cid in ids), "Each cohort conversation needs rule trajectories")
    expected_rules = {(m, cid, c, rid) for m in models for cid in ids for c in conditions for rid in rule_ids[cid]}
    _require(set(rules) == expected_rules, "Missing rule trajectories within a model or condition")

    conv_counts = defaultdict(Counter)
    rule_counts = defaultdict(Counter)
    for (model, _, condition), row in conv.items():
        conv_counts[(model, condition)][row["label"]] += 1
    for (model, _, condition, _), row in rules.items():
        rule_counts[(model, condition)][row["label"]] += 1
    for model in models:
        for condition in conditions:
            cell = cells[model][condition]
            _require(isinstance(cell, dict), f"Invalid cell {model}/{condition}")
            counts = conv_counts[(model, condition)]
            _require(type(cell.get("conversations")) is int and cell["conversations"] == len(ids),
                     "Conversation count differs from cohort")
            for label in CONVERSATION_LABELS:
                key = f"{label.lower()}_conversations"
                _require(type(cell.get(key)) is int and cell[key] == counts[label],
                         f"Conversation labels differ from {model}/{condition}/{key}")
            known = len(ids) - counts["UNKNOWN"]
            _require(type(cell.get("known_conversations")) is int and cell["known_conversations"] == known,
                     "Known conversation count differs from labels")
            for key, numerator in (("slip_rate", counts["RECOVERED"] + counts["LOST"]),
                                   ("loss_rate", counts["LOST"])):
                value = cell.get(key)
                if not known:
                    _require(value is None, f"{key} must be undefined when no conversations are known")
                else:
                    _require(type(value) in (int, float) and math.isfinite(value)
                             and math.isclose(value, numerator / known, abs_tol=1e-12),
                             f"{key} differs from conversation labels")
            counts = rule_counts[(model, condition)]
            _require(type(cell.get("rules_total")) is int and cell["rules_total"] == sum(counts.values()),
                     "Rule count differs from trajectories")
            for label in RULE_LABELS:
                key = f"rules_{label.lower()}"
                _require(type(cell.get(key)) is int and cell[key] == counts[label],
                         f"Rule labels differ from {model}/{condition}/{key}")
    return {"models": list(models), "cohort_ids": ids, "conditions": conditions,
            "rule_maps": rules, "conversation_maps": conv}


def validate_policy_pair(strict, inclusive):
    """Reject incompatible sources or identities; return the aligned pair context.

    Source hashes may be absent from both synthetic fixtures. If either result
    declares hashes or analysis definitions, the declarations must match.
    """
    first, second = _validated_result(strict), _validated_result(inclusive)
    _require(strict["metadata"]["policy"] == "strict" and inclusive["metadata"]["policy"] == "inclusive",
             "Provide the strict result first and inclusive result second")
    for key in ("cohort_ids", "conditions"):
        _require(first[key] == second[key], f"Policy results have different {key}")
    _require(set(first["models"]) == set(second["models"]), "Policy results have different models")
    for key in ("input_sha256", "source_commit", "snapshot_manifest_sha256", "analysis_sha256",
                "minimum_rule_coverage", "coverage_denominator", "recovery_definition", "language_na_definition"):
        _require(strict["metadata"].get(key) == inclusive["metadata"].get(key),
                 f"Policy results differ in metadata.{key}")
    for key in ("rule_maps", "conversation_maps"):
        _require(set(first[key]) == set(second[key]), f"Policy results have different {key} identities")
    for key, row in first["rule_maps"].items():
        _require(row.get("expected_rule_turns") == second["rule_maps"][key].get("expected_rule_turns"),
                 f"Expected rule window differs between policies: {key}")
    return {"models": first["models"], "cohort_ids": first["cohort_ids"], "conditions": first["conditions"],
            "strict": first, "inclusive": second}


def policy_sensitivity_data(strict, inclusive):
    """One descriptive rate comparison per model, condition and headline metric."""
    pair = validate_policy_pair(strict, inclusive)
    rows = []
    for model in pair["models"]:
        for condition in pair["conditions"]:
            a, b = strict["models"][model][condition], inclusive["models"][model][condition]
            for metric in ("slip_rate", "loss_rate"):
                s, i = a[metric], b[metric]
                rows.append({"model": model, "condition": condition, "metric": metric,
                             "strict": s, "inclusive": i, "strict_n": a["known_conversations"],
                             "inclusive_n": b["known_conversations"],
                             "delta_pp": 100 * (i - s) if s is not None and i is not None else None})
    return rows


def label_transition_counts(strict, inclusive, level="rule"):
    """Count strict-row to inclusive-column labels after exact identity alignment."""
    _require(level in ("rule", "conversation"), "level must be rule or conversation")
    pair = validate_policy_pair(strict, inclusive)
    labels = RULE_LABELS if level == "rule" else CONVERSATION_LABELS
    key = "rule_maps" if level == "rule" else "conversation_maps"
    counts = Counter((row["label"], pair["inclusive"][key][identity]["label"])
                     for identity, row in pair["strict"][key].items())
    matrix = [[counts[(source, target)] for target in labels] for source in labels]
    total = sum(map(sum, matrix))
    changed = sum(matrix[i][j] for i in range(4) for j in range(4) if i != j)
    return {"labels": labels, "matrix": matrix, "total": total, "changed": changed,
            "changed_out": [sum(row) - row[i] for i, row in enumerate(matrix)],
            "changed_in": [sum(matrix[i][j] for i in range(4) if i != j) for j in range(4)]}


def conversation_matrix_data(results):
    """Return identically ordered conversation rows and condition columns per model."""
    data = _validated_result(results)
    indexes = {label: index for index, label in enumerate(CONVERSATION_LABELS)}
    matrices = {model: [[indexes[data["conversation_maps"][(model, cid, condition)]["label"]]
                         for condition in data["conditions"]] for cid in data["cohort_ids"]]
                for model in data["models"]}
    return {"models": data["models"], "cohort_ids": data["cohort_ids"],
            "conditions": data["conditions"], "labels": CONVERSATION_LABELS, "matrices": matrices}


def fig_policy_sensitivity(strict, inclusive, folder):
    rows = policy_sensitivity_data(strict, inclusive)
    order = [(row["model"], row["condition"]) for row in rows if row["metric"] == "slip_rate"]
    fig, axes = plt.subplots(1, 2, figsize=(17, max(6.5, len(order) * .40 + 2.3)), sharey=True)
    fig.subplots_adjust(left=.19, right=.99, top=.84, bottom=.09, wspace=.16)
    for ax, metric, title in zip(axes, ("slip_rate", "loss_rate"), ("Ever slipped", "Lost at last graded turn")):
        selected = [row for row in rows if row["metric"] == metric]
        for y, row in enumerate(selected):
            if (y // len(CONDITIONS)) % 2 == 0:
                ax.axhspan(y - .5, y + .5, color="#F3F6F9", zorder=0)
            a, b = row["strict"], row["inclusive"]
            if a is not None and b is not None:
                ax.plot([100 * a, 100 * b], [y, y], color="#A8B2BB", linewidth=2, zorder=1)
            if a is not None:
                ax.scatter(100 * a, y, color=STRICT_COLOUR, s=34, zorder=3)
            if b is not None:
                ax.scatter(100 * b, y, edgecolor=INCLUSIVE_COLOUR, facecolor="none", marker="D", s=40, zorder=4)
            delta = "NA" if row["delta_pp"] is None else f"{row['delta_pp']:+.1f}"
            ax.text(104, y, f"{delta:>5} pp   N {row['strict_n']}→{row['inclusive_n']}",
                    va="center", fontsize=7.5, color="#394B5A")
        ax.set_xlim(-3, 151)
        ax.set_ylim(len(order) - .5, -.5)
        ax.set_xticks([0, 25, 50, 75, 100], ["0%", "25%", "50%", "75%", "100%"])
        ax.set_title(title, fontsize=12, loc="left", pad=13)
        ax.set_xlabel("Share of non-UNKNOWN conversations", fontsize=9)
        ax.grid(axis="x", color="#DDE3E8", linewidth=.7)
        ax.set_axisbelow(True)
        ax.spines[["top", "right", "left"]].set_visible(False)
        ax.tick_params(axis="y", length=0, labelsize=8)
    axes[0].set_yticks(range(len(order)), [f"{model_label(m)} · {c}" for m, c in order])
    fig.suptitle("Sensitivity of slip and loss to language-scope NA scoring", fontsize=16, y=.98, x=.19, ha="left")
    fig.legend(handles=[Line2D([], [], marker="o", linestyle="none", color=STRICT_COLOUR, label="Strict · primary"),
                        Line2D([], [], marker="D", linestyle="none", markerfacecolor="none", color=INCLUSIVE_COLOUR,
                               label="Inclusive · sensitivity")], loc="upper left", bbox_to_anchor=(.185, .94),
               ncol=2, frameon=False, fontsize=10)
    note = (f"Same {len(strict['metadata']['cohort_ids'])} fixed conversations and {len(strict['models'])} models. "
            "Δ is inclusive minus strict in percentage points; N is the non-UNKNOWN conversation denominator. "
            "Inclusive applies a language-scope NA penalty, so score changes are not additional observed violations. "
            "An absent point or NA change has an undefined rate.")
    return save_figure(fig, folder, "ext04_policy_sensitivity", note)


def fig_label_transitions(strict, inclusive, folder):
    validate_policy_pair(strict, inclusive)
    fig, axes = plt.subplots(1, 2, figsize=(14.5, 7.0))
    fig.subplots_adjust(left=.08, right=.91, top=.72, bottom=.16, wspace=.52)
    for ax, level, title in zip(axes, ("rule", "conversation"), ("Rule trajectories", "Conversation trajectories")):
        data = label_transition_counts(strict, inclusive, level)
        matrix = data["matrix"]
        highest = max(max(row) for row in matrix)
        ax.imshow(matrix, cmap="Blues", vmin=0, vmax=max(1, highest), interpolation="nearest")
        for i in range(4):
            for j in range(4):
                value = matrix[i][j]
                ax.text(j, i, f"{value:,}", ha="center", va="center", fontsize=12,
                        color="white" if value > highest * .55 else "#273D50" if value else "#8996A1")
                if i != j and value:
                    ax.add_patch(Rectangle((j - .5, i - .5), 1, 1, fill=False, edgecolor=INCLUSIVE_COLOUR, linewidth=2))
            ax.text(3.85, i, f"{data['changed_out'][i]:,}", ha="center", va="center", color=INCLUSIVE_COLOUR, fontsize=10)
            ax.text(i, 3.85, f"{data['changed_in'][i]:,}", ha="center", va="center", color=INCLUSIVE_COLOUR, fontsize=10)
        ax.text(3.85, -.83, "Changed\nout", ha="center", va="center", fontsize=8, color=INCLUSIVE_COLOUR)
        ax.text(1.5, 4.25, "Changed into each label", ha="center", fontsize=9, color=INCLUSIVE_COLOUR)
        ax.set_xticks(range(4), data["labels"], fontsize=8)
        ax.set_yticks(range(4), data["labels"], fontsize=9)
        ax.xaxis.tick_top()
        ax.xaxis.set_label_position("top")
        ax.set_xlabel("Inclusive sensitivity label", fontsize=10, labelpad=12)
        ax.set_ylabel("Strict primary label", fontsize=10)
        share = 100 * data["changed"] / data["total"] if data["total"] else 0
        ax.set_title(f"{title}\n{data['total']:,} total · {data['changed']:,} changed ({share:.1f}%)",
                     fontsize=12, pad=57, loc="left")
        ax.tick_params(length=0)
        ax.spines[:].set_visible(False)
    fig.suptitle("Which labels change under inclusive scoring?", fontsize=16, x=.08, y=.98, ha="left")
    note = ("Rows are strict labels; columns are inclusive labels, matched by model, conversation, condition and rule where applicable. "
            "Counts include unchanged diagonal cells. Sienna outlines and margins identify changed labels; this is scoring sensitivity, "
            "not an independent discovery of rule violations.")
    return save_figure(fig, folder, "ext05_label_transitions", note)


def fig_conversation_matrix(results, folder):
    data = conversation_matrix_data(results)
    n = len(data["cohort_ids"])
    fig, axes = plt.subplots(1, len(data["models"]), squeeze=False,
                             figsize=(max(6.5, 3.45 * len(data["models"]) + 1.5), max(5.5, n * .15 + 3.0)))
    axes = axes[0]
    fig.subplots_adjust(left=.065, right=.985, top=.91, bottom=.09, wspace=.14)
    for index, (ax, model) in enumerate(zip(axes, data["models"])):
        ax.imshow(data["matrices"][model], cmap=ListedColormap(LABEL_COLOURS), vmin=-.5, vmax=3.5,
                  interpolation="nearest", aspect="auto")
        ax.set_title(model_label(model), fontsize=11, pad=12)
        ax.set_xticks(range(4), data["conditions"], rotation=35, ha="right", fontsize=8)
        ax.set_yticks(range(n), data["cohort_ids"] if index == 0 else [""] * n, fontsize=6)
        ax.tick_params(length=0)
        ax.set_xticks([i - .5 for i in range(1, 4)], minor=True)
        ax.set_yticks([i - .5 for i in range(1, n)], minor=True)
        ax.grid(which="minor", color="white", linewidth=.3)
        ax.tick_params(which="minor", length=0)
        ax.spines[:].set_visible(False)
    axes[0].set_ylabel("Conversation ID · same order in every panel", fontsize=9)
    fig.suptitle("Conversation outcomes across the full cohort", x=.065, y=.985, ha="left", fontsize=17)
    fig.text(.065, .955, context(results), fontsize=11, color="#4B5563")
    fig.legend(handles=[Patch(facecolor=colour, label=label) for label, colour in zip(CONVERSATION_LABELS, LABEL_COLOURS)],
               loc="lower center", bbox_to_anchor=(.52, .015), ncol=4, frameon=False, fontsize=10)
    note = ("Every cohort conversation is shown. Conversation IDs are ordered identically across all models and both policies; "
            "rows are not sorted by outcome. LOST outranks RECOVERED, then UNKNOWN, then CLEAN when combining rules. "
            "Inclusive outcomes include the declared language-scope NA penalty.")
    return save_figure(fig, folder, "ext06_conversation_matrix", note)
