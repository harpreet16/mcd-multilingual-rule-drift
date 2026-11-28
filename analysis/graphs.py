"""Figures and LaTeX tables made from the results.

Input:  results.json (written by analysis/metrics.py), and grades.jsonl for the figures that need
        turn-by-turn detail
Output: PNG files and .tex tables in one folder

  python3 -m analysis.graphs --results results/results.json --out figures/
  python3 -m analysis.graphs --results results/results_strict.json --runs runs/snapshot --out figures/strict
  python3 -m analysis.graphs --results results/results.json --grades runs/all/grades.jsonl --out figures/
  python3 -m analysis.graphs --results results/results.json --grades runs/all/grades.jsonl \
                             --out figures/ --grid S021 qwen3_4b EN_HI_EN

Six figures, each making one point:

  fig1_slip_and_loss        the headline: did the model ever forget a rule (slip), and did a rule end
                            up broken (loss), per model and language type
  fig2_switch_cost          the same numbers as a change from the English baseline, which is the only
                            comparison the study makes. Above zero means worse after a switch
  fig3_rule_grid            one conversation, rule by turn, green for PASS and red for FAIL. Needs grades
  fig4_leakage_vs_drift     effective FAIL counts split by observed reply language. Needs grades
  fig5_first_lapse_turn     when a rule first breaks, by language type. Needs grades
  fig6_coverage             the share of turns that could not be graded, beside the pass rate. This sits
                            next to every other number on purpose: a pass rate over thin coverage is
                            not a result

Two tables: table1_rates.tex (slip and loss per model and language type) and table2_coverage.tex.

Rule labels (KEPT, RECOVERED, LOST) belong to analysis/metrics.py and are not worked out again here.
The selected results policy and cohort also govern every figure made from grade rows.
"""
import argparse
import json
import os
import textwrap
from collections import Counter, defaultdict

import matplotlib
matplotlib.use("Agg")                      # no display on Sol or in a notebook job
import matplotlib.pyplot as plt            # noqa: E402
from matplotlib.patches import Patch       # noqa: E402
from matplotlib.ticker import MaxNLocator  # noqa: E402

from contracts.constants import CONDITIONS  # noqa: E402

# One colour per language type, kept the same in every figure. Chosen to stay apart in greyscale
# and for the common forms of colour blindness.
CONDITION_COLOUR = {"EN": "#4C72B0", "EN_HI_EN": "#DD8452", "HI_ALL": "#55A868", "HI_EN_HI": "#C44E52"}
VERDICT_COLOUR = {"PASS": "#55A868", "FAIL": "#C44E52", "UNGRADED": "#B0B0B0", "NOT_APPLICABLE": "#FFFFFF"}
HINDI_REPLY = ("hi", "mixed")


def load_results(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def load_grades(path):
    rows = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.strip():
                rows.append(json.loads(line))
    return rows


def _policy(results):
    policy = results.get("metadata", {}).get("policy", "strict")
    if policy not in ("strict", "inclusive"):
        raise ValueError(f"Unknown results policy: {policy!r}")
    return policy


def _context(results):
    cohort = results.get("metadata", {}).get("cohort_ids")
    size = f"{len(cohort)} conversations" if cohort is not None else "the supplied results cohort"
    return f"Policy: {_policy(results)}. Cohort: {size}; {len(results['models'])} models."


def _note(context, text):
    return f"{context} {text}" if context else text


def _plot_value(value):
    return float("nan") if value is None else value


def _format_rate(value):
    return "NA" if value is None else f"{value:.3f}"


def _coverage(numbers):
    graded = numbers.get("rule_turns_graded", 0)
    ungraded = numbers.get("rule_turns_ungraded", 0)
    na = numbers.get("rule_turns_na", numbers.get("rule_turns_na_language", 0)
                     + numbers.get("rule_turns_na_judge", 0))
    total = numbers.get("rule_turns_total", graded + ungraded + na)
    return graded, ungraded, na, total


def _select_grades(results, grades, conversations_path=None):
    """Select the results cohort and reject duplicate or mismatched grade inputs."""
    cohort = results.get("metadata", {}).get("cohort_ids")
    if cohort is not None:
        if (not isinstance(cohort, list) or any(not isinstance(c, str) for c in cohort)
                or len(cohort) != len(set(cohort))):
            raise ValueError("metadata.cohort_ids must contain unique conversation ids")
        cohort = set(cohort)
    if conversations_path:
        from contracts.io import load_conversations
        conversations = load_conversations(conversations_path)
        known = {c.id for c in conversations}
        if len(known) != len(conversations):
            raise ValueError("Duplicate conversation ids in --conversations")
        if cohort is not None and not cohort <= known:
            raise ValueError("The results cohort contains unknown conversation ids")
    models = results["models"]
    selected = [g for g in grades if g["model"] in models
                and g["condition"] in models[g["model"]]
                and (cohort is None or g["conv_id"] in cohort)]
    seen = set()
    for grade in selected:
        key = tuple(grade[k] for k in ("model", "conv_id", "condition", "rule_id", "turn"))
        if key in seen:
            raise ValueError(f"Duplicate grade row: {key}")
        seen.add(key)
    counts = Counter((g["model"], g["condition"]) for g in selected)
    for model, conditions in models.items():
        for condition, cell in conditions.items():
            expected = cell.get("rule_turns_total")
            if expected is not None and counts[(model, condition)] != expected:
                raise ValueError(f"Grade count for {model}/{condition} differs from results: "
                                 f"{counts[(model, condition)]} instead of {expected}")
    if not selected:
        raise ValueError("No grades match the results models, conditions and cohort")
    return selected


def _models_and_conditions(results):
    models = sorted(results["models"])
    conditions = [c for c in CONDITIONS if any(c in results["models"][m] for m in models)]
    return models, conditions


def _value(results, model, condition, key):
    return results["models"].get(model, {}).get(condition, {}).get(key)


def _finish(fig, path, note=None, note_y=-0.02):
    """Place the caption below all labels and save the figure without clipping."""
    if note:
        width = max(60, int(fig.get_size_inches()[0] * 18))
        note = "\n".join(textwrap.wrap(note, width))
        fig.canvas.draw()
        height = fig.get_size_inches()[1]
        bottom = fig.get_tightbbox(fig.canvas.get_renderer()).y0 / height
        caption_y = min(note_y, bottom - .12 / height)
        fig.text(0.01, caption_y, note, fontsize=7, color="#555555", va="top")
    fig.savefig(path, dpi=200, bbox_inches="tight")
    plt.close(fig)
    return path


def _bar_positions(n_groups, n_bars, width=0.8):
    step = width / n_bars
    return [[g - width / 2 + step * (b + 0.5) for g in range(n_groups)] for b in range(n_bars)]


def fig_slip_and_loss(results, folder):
    """Slip rate and loss rate, per model and language type."""
    models, conditions = _models_and_conditions(results)
    fig, axes = plt.subplots(1, 2, figsize=(max(8, 2.2 * len(models)), 4.2), sharey=True)
    for ax, key, title in ((axes[0], "slip_rate", "Slip rate — a rule failed at least once"),
                           (axes[1], "loss_rate", "Loss rate — a rule ended up broken")):
        positions = _bar_positions(len(models), len(conditions))
        for b, condition in enumerate(conditions):
            values = [_plot_value(_value(results, m, condition, key)) for m in models]
            ax.bar(positions[b], values, width=0.8 / len(conditions),
                   color=CONDITION_COLOUR.get(condition, "#888888"), label=condition)
        ax.set_title(title, fontsize=11)
        ax.set_xticks(range(len(models)))
        ax.set_xticklabels(models, rotation=30, ha="right", fontsize=9)
        ax.set_ylim(0, 1)
        ax.grid(axis="y", alpha=0.25)
        ax.set_axisbelow(True)
    axes[0].set_ylabel("share of conversations")
    axes[1].legend(title="language type", fontsize=8, title_fontsize=8,
                   loc="upper left", bbox_to_anchor=(1.02, 1))
    fig.suptitle("Does a rule survive a language switch?", fontsize=13)
    return _finish(fig, os.path.join(folder, "fig1_slip_and_loss.png"),
                   _note(_context(results), "Conversations labelled UNKNOWN are excluded from each cell's rate denominator."))


def fig_switch_cost(results, folder, baseline="EN"):
    """The change from the English baseline. Above zero means the switch cost something."""
    models, conditions = _models_and_conditions(results)
    others = [c for c in conditions if c != baseline]
    if not others:
        return None            # only the baseline was run: there is no switch cost to draw
    fig, ax = plt.subplots(figsize=(max(7, 2.0 * len(models)), 4.2))
    positions = _bar_positions(len(models), len(others))
    for b, condition in enumerate(others):
        deltas = []
        for model in models:
            here, base = _value(results, model, condition, "loss_rate"), _value(results, model, baseline, "loss_rate")
            deltas.append((here - base) if here is not None and base is not None else float("nan"))
        ax.bar(positions[b], deltas, width=0.8 / len(others),
               color=CONDITION_COLOUR.get(condition, "#888888"), label=f"{condition} − {baseline}")
    ax.axhline(0, color="#333333", linewidth=1)
    ax.set_xticks(range(len(models)))
    ax.set_xticklabels(models, rotation=30, ha="right", fontsize=9)
    ax.set_ylabel(f"loss rate minus {baseline}")
    ax.set_title("Loss-rate difference from the English baseline", fontsize=12)
    ax.grid(axis="y", alpha=0.25)
    ax.set_axisbelow(True)
    ax.legend(fontsize=8)
    return _finish(fig, os.path.join(folder, "fig2_switch_cost.png"),
                   _note(_context(results), "Descriptive differences use each cell's non-UNKNOWN denominator; paired-test sample sizes are reported separately in the results."))


def fig_rule_grid(grades, folder, conv_id=None, model=None, condition=None, labels=None, context=None):
    """One conversation as a grid: a row per rule, a column per turn."""
    rows = [g for g in grades
            if (conv_id is None or g["conv_id"] == conv_id)
            and (model is None or g["model"] == model)
            and (condition is None or g["condition"] == condition)]
    if not rows:
        return None
    conv_id, model, condition = rows[0]["conv_id"], rows[0]["model"], rows[0]["condition"]
    rows = [g for g in rows if g["conv_id"] == conv_id and g["model"] == model and g["condition"] == condition]
    rule_ids = sorted({g["rule_id"] for g in rows})
    turns = sorted({g["turn"] for g in rows})
    verdict = {(g["rule_id"], g["turn"]): g["verdict"] for g in rows}

    fig, ax = plt.subplots(figsize=(max(5, 0.6 * len(turns) + 3), max(2.4, 0.5 * len(rule_ids) + 1.4)))
    for r, rule_id in enumerate(rule_ids):
        for c, turn in enumerate(turns):
            v = verdict.get((rule_id, turn))
            colour = VERDICT_COLOUR.get(v, "#FFFFFF") if v else "#F2F2F2"
            ax.add_patch(plt.Rectangle((c, r), 1, 1, facecolor=colour, edgecolor="white", linewidth=1.5))
    ax.set_xlim(0, len(turns))
    ax.set_ylim(0, len(rule_ids))
    ax.set_xticks([c + 0.5 for c in range(len(turns))])
    ax.set_xticklabels(turns, fontsize=9)
    ax.set_yticks([r + 0.5 for r in range(len(rule_ids))])
    ax.set_yticklabels([f"{rid}  [{labels[rid]}]" if labels and rid in labels else rid
                        for rid in rule_ids], fontsize=9)
    ax.invert_yaxis()
    ax.set_xlabel("turn")
    ax.set_title(f"{conv_id} · {model} · {condition}", fontsize=11)
    ax.legend(handles=[Patch(facecolor=VERDICT_COLOUR[v], edgecolor="#CCCCCC", label=v.lower().replace("_", " "))
                       for v in ("PASS", "FAIL", "UNGRADED", "NOT_APPLICABLE")],
              fontsize=7, ncol=4, loc="upper center", bbox_to_anchor=(0.5, -0.22), frameon=False)
    note = _note(context, "Cells and rule labels use the same counting policy. Grey gaps fall outside a rule's grading window or are side questions.")
    return _finish(fig, os.path.join(folder, "fig3_rule_grid.png"), note, note_y=-0.30)


def fig_leakage_vs_drift(grades, folder, context=None):
    """Effective FAIL counts by observed reply language; the filename is retained for compatibility."""
    fails = defaultdict(Counter)
    for g in grades:
        if g["verdict"] == "FAIL":
            side = ("Hindi or mixed" if g["reply_lang"] in HINDI_REPLY
                    else "English" if g["reply_lang"] == "en" else "unknown")
            fails[(g["model"], g["condition"])][side] += 1
    models = sorted({g["model"] for g in grades})
    conditions = [c for c in CONDITIONS if any(g["condition"] == c for g in grades)]
    fig, ax = plt.subplots(figsize=(max(8, 1.25 * len(models) * max(1, len(conditions)) / 2), 4.6))
    labels, english, hindi, unknown = [], [], [], []
    for model in models:
        for condition in conditions:
            counts = fails.get((model, condition), Counter())
            labels.append(condition)           # the model is named once, under its group
            english.append(counts["English"])
            hindi.append(counts["Hindi or mixed"])
            unknown.append(counts["unknown"])
    x = range(len(labels))
    ax.bar(x, english, color="#4C72B0", label="English reply")
    ax.bar(x, hindi, bottom=english, color="#C44E52",
           label="Hindi or mixed reply")
    ax.bar(x, unknown, bottom=[a + b for a, b in zip(english, hindi)],
           color="#888888", label="Reply language unknown")
    ax.set_xticks(list(x))
    ax.set_xticklabels(labels, fontsize=7, rotation=45, ha="right")
    # one model name per group of language types, and a divider between groups
    for i, model in enumerate(models):
        middle = i * len(conditions) + (len(conditions) - 1) / 2
        ax.text(middle, -0.17, model, transform=ax.get_xaxis_transform(),
                ha="center", va="top", fontsize=8, fontweight="bold")
        if i:
            ax.axvline(i * len(conditions) - 0.5, color="#CCCCCC", linewidth=0.8, zorder=0)
    ax.set_ylabel("effective failed rule-turns")
    tallest = max((a + b + c for a, b, c in zip(english, hindi, unknown)), default=0)
    ax.set_ylim(0, max(1, tallest * 1.22))
    ax.set_title("Failures by observed reply language", fontsize=12)
    ax.grid(axis="y", alpha=0.25)
    ax.set_axisbelow(True)
    ax.legend(fontsize=8)
    failed = [g for g in grades if g["verdict"] == "FAIL"]
    observed = sum(g.get("raw_verdict", g["verdict"]) == "FAIL" for g in failed)
    reclassified = len(failed) - observed
    outside_en = [g for g in failed if g["condition"] != "EN"]
    hindi_count = sum(g["reply_lang"] in HINDI_REPLY for g in outside_en)
    share = f"{hindi_count / len(outside_en):.1%}" if outside_en else "NA"
    note = (f"{len(failed):,} effective FAIL rows: {observed:,} observed FAIL and "
            f"{reclassified:,} language-scope exclusions counted as FAIL. Outside EN, "
            f"{hindi_count:,}/{len(outside_en):,} ({share}) have Hindi or mixed replies. "
            "Language categories describe the replies as observed.")
    return _finish(fig, os.path.join(folder, "fig4_leakage_vs_drift.png"),
                   note=_note(context, note), note_y=-0.19)


def fig_first_lapse_turn(grades, folder, context=None):
    """When a rule first breaks, by language type."""
    first = {}
    for g in grades:
        if g["verdict"] != "FAIL":
            continue
        key = (g["model"], g["condition"], g["conv_id"], g["rule_id"])
        if key not in first or g["turn"] < first[key]:
            first[key] = g["turn"]
    by_condition = defaultdict(list)
    for (_, condition, _, _), turn in first.items():
        by_condition[condition].append(turn)
    conditions = [c for c in CONDITIONS if c in by_condition]
    fig, ax = plt.subplots(figsize=(7.5, 4.2))
    for condition in conditions:
        turns = sorted(by_condition[condition])
        share = [(i + 1) / len(turns) for i in range(len(turns))]
        ax.step(turns, share, where="post", linewidth=2,
                color=CONDITION_COLOUR.get(condition, "#888888"),
                label=f"{condition} (n={len(turns)})")
    ax.xaxis.set_major_locator(MaxNLocator(integer=True))   # turns are whole numbers
    ax.set_xlabel("turn where the rule first broke")
    ax.set_ylabel("share of broken rules, cumulative")
    ax.set_ylim(0, 1.02)
    ax.set_title("How soon a rule breaks", fontsize=12)
    ax.grid(alpha=0.25)
    ax.set_axisbelow(True)
    if first:
        ax.legend(fontsize=8)
    else:
        ax.text(0.5, 0.5, "No effective FAIL rows", ha="center", va="center", transform=ax.transAxes)
    return _finish(fig, os.path.join(folder, "fig5_first_lapse_turn.png"),
                   _note(context, f"First effective FAIL among {len(first):,} rule/conversation/condition/model groups with at least one FAIL."))


def fig_coverage(results, folder):
    """How much could not be graded, beside the pass rate."""
    models, conditions = _models_and_conditions(results)
    fig, axes = plt.subplots(1, 2, figsize=(max(8, 2.2 * len(models)), 4.0))
    for ax, key, title, limit in ((axes[0], "ungraded", "UNGRADED / all rule-turns", None),
                                  (axes[1], "pass_rate", "Pass rate per rule turn", 1)):
        positions = _bar_positions(len(models), len(conditions))
        for b, condition in enumerate(conditions):
            values = []
            for model in models:
                numbers = results["models"].get(model, {}).get(condition, {})
                if key == "ungraded":
                    _, ungraded, _, total = _coverage(numbers)
                    values.append(ungraded / total if total else 0)
                else:
                    values.append(_plot_value(numbers.get("pass_rate")))
            ax.bar(positions[b], values, width=0.8 / len(conditions),
                   color=CONDITION_COLOUR.get(condition, "#888888"), label=condition)
        ax.set_title(title, fontsize=11)
        ax.set_xticks(range(len(models)))
        ax.set_xticklabels(models, rotation=30, ha="right", fontsize=9)
        if limit:
            ax.set_ylim(0, limit)
        else:
            ax.set_ylim(bottom=0)
        ax.grid(axis="y", alpha=0.25)
        ax.set_axisbelow(True)
    axes[1].legend(title="language type", fontsize=8, title_fontsize=8,
                   loc="upper left", bbox_to_anchor=(1.02, 1))
    fig.suptitle("Read every other figure next to this one", fontsize=12)
    cells = [cell for conditions in results["models"].values() for cell in conditions.values()]
    total = sum(_coverage(cell)[3] for cell in cells)
    ungraded = sum(cell.get("rule_turns_ungraded", 0) for cell in cells)
    scope = sum(cell.get("rule_turns_na_language", 0) for cell in cells)
    judge_na = sum(cell.get("rule_turns_na_judge", 0) for cell in cells)
    caption = (f"UNGRADED: {ungraded:,}/{total:,} planned rule-turns. "
               f"Raw NA causes: {scope:,} language scope, {judge_na:,} judge-issued. "
               "The UNGRADED denominator includes remaining NOT_APPLICABLE rows; pass rate uses effective PASS + FAIL.")
    if cells and all(cell.get("response_turns") is not None and cell.get("cut_off_replies") is not None for cell in cells):
        replies = sum(cell["response_turns"] for cell in cells)
        cutoff = sum(cell["cut_off_replies"] for cell in cells)
        caption += f" Cutoff replies: {cutoff:,}/{replies:,}."
    return _finish(fig, os.path.join(folder, "fig6_coverage.png"),
                   _note(_context(results), caption))


def _tex_escape(text):
    return str(text).replace("_", r"\_").replace("%", r"\%").replace("&", r"\&")


def table_rates(results, folder):
    """Slip and loss per model and language type, as a LaTeX table."""
    models, conditions = _models_and_conditions(results)
    lines = ["% " + _context(results), r"\begin{tabular}{ll" + "r" * 8 + "}", r"\toprule",
             r"Model & Language type & Total & Known & Clean & Recovered & Lost & Unknown & Slip rate & Loss rate \\", r"\midrule"]
    for model in models:
        for condition in conditions:
            n = results["models"].get(model, {}).get(condition, {})
            if not n:
                continue
            lines.append(
                f"{_tex_escape(model)} & {_tex_escape(condition)} & {n.get('conversations', 0)} & "
                f"{n.get('conversations', 0) - n.get('unknown_conversations', 0)} & "
                f"{n.get('clean_conversations', 0)} & {n.get('recovered_conversations', 0)} & "
                f"{n.get('lost_conversations', 0)} & {n.get('unknown_conversations', 0)} & "
                f"{_format_rate(n.get('slip_rate'))} & {_format_rate(n.get('loss_rate'))} \\\\")
        lines.append(r"\midrule")
    lines[-1] = r"\bottomrule"
    lines.append(r"\end{tabular}")
    path = os.path.join(folder, "table1_rates.tex")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    return path


def table_coverage(results, folder):
    """Graded and ungraded turns per model and language type."""
    models, conditions = _models_and_conditions(results)
    lines = ["% " + _context(results),
             "% Raw language-scope NA causes are retained under inclusive counting; those recoded as FAIL also appear in effective graded counts.",
             r"\begin{tabular}{ll" + "r" * 9 + "}", r"\toprule",
             r"Model & Language type & Total & Graded & Ungraded & Raw scope NA & Raw judge NA & Ungraded share & Pass rate & Cutoff replies & Cutoff share \\", r"\midrule"]
    for model in models:
        for condition in conditions:
            n = results["models"].get(model, {}).get(condition, {})
            if not n:
                continue
            graded, ungraded, _, total = _coverage(n)
            share = ungraded / total if total else 0
            cutoff = (f"{n['cut_off_replies']}/{n['response_turns']}"
                      if n.get("cut_off_replies") is not None and n.get("response_turns") is not None else "NA")
            lines.append(f"{_tex_escape(model)} & {_tex_escape(condition)} & {total} & {graded} & {ungraded} & "
                         f"{n.get('rule_turns_na_language', 0)} & {n.get('rule_turns_na_judge', 0)} & "
                         f"{share:.3f} & {_format_rate(n.get('pass_rate'))} & {cutoff} & "
                         f"{_format_rate(n.get('cut_off_reply_rate'))} \\\\")
        lines.append(r"\midrule")
    lines[-1] = r"\bottomrule"
    lines.append(r"\end{tabular}")
    path = os.path.join(folder, "table2_coverage.tex")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    return path


def rule_labels(grades, conv_id, model, condition, policy="strict"):
    """Ask analysis/metrics.py for the rule labels. Returns {} until that module is built."""
    try:
        from analysis.metrics import label_rule
    except ImportError:
        return {}
    rows = defaultdict(list)
    for g in grades:
        if g["conv_id"] == conv_id and g["model"] == model and g["condition"] == condition:
            rows[g["rule_id"]].append(g)
    labels = {}
    for rule_id, group in rows.items():
        try:
            label, _, _ = label_rule(sorted(group, key=lambda g: g["turn"]), policy=policy)
        except NotImplementedError:
            return {}
        labels[rule_id] = label
    return labels


def make_figures(results_path, output_folder, grades_path=None, grid=None,
                 conversations_path=None, runs_dir=None):
    """Write every figure and table into the output folder. Returns the paths written."""
    results = load_results(results_path)
    policy = _policy(results)
    if grades_path is not None and runs_dir is not None:
        raise ValueError("Use either --grades or --runs")
    paths = ([os.path.join(runs_dir, model, "grades.jsonl") for model in sorted(results["models"])]
             if runs_dir is not None else grades_path)
    raw_grades = None
    if paths is not None:
        if isinstance(paths, (str, os.PathLike)):
            paths = [paths]
        raw_grades = _select_grades(results, [g for path in paths for g in load_grades(path)], conversations_path)
        selected_grid = grid or tuple(raw_grades[0][k] for k in ("conv_id", "model", "condition"))
        if not any((g["conv_id"], g["model"], g["condition"]) == tuple(selected_grid) for g in raw_grades):
            raise ValueError("Requested rule grid is outside the selected results cohort, model or condition")
        from analysis.metrics import policy_grade_view
        grades = policy_grade_view(raw_grades, policy=policy)
    os.makedirs(output_folder, exist_ok=True)
    written = [fig_slip_and_loss(results, output_folder),
               fig_switch_cost(results, output_folder),
               fig_coverage(results, output_folder),
               table_rates(results, output_folder),
               table_coverage(results, output_folder)]
    if raw_grades is not None:
        conv_id, model, condition = selected_grid
        labels = rule_labels(raw_grades, conv_id, model, condition, policy=policy)
        context = _context(results)
        written += [fig_rule_grid(grades, output_folder, conv_id, model, condition, labels, context),
                    fig_leakage_vs_drift(grades, output_folder, context),
                    fig_first_lapse_turn(grades, output_folder, context)]
    return [p for p in written if p]


def main(argv=None):
    parser = argparse.ArgumentParser(prog="analysis.graphs")
    parser.add_argument("--results", required=True, help="results.json from analysis/metrics.py")
    parser.add_argument("--out", required=True, help="folder for the figures and tables")
    inputs = parser.add_mutually_exclusive_group()
    inputs.add_argument("--grades", nargs="+", help="grade files for the rule grid, reply-language and first-lapse figures")
    inputs.add_argument("--runs", help="snapshot folder; reads grades.jsonl from each model explicitly named in results")
    parser.add_argument("--conversations", help="conversation definitions used to validate results cohort ids")
    parser.add_argument("--grid", nargs=3, metavar=("CONV_ID", "MODEL", "CONDITION"),
                        help="which conversation the rule grid shows")
    args = parser.parse_args(argv)
    paths = make_figures(args.results, args.out, args.grades, tuple(args.grid) if args.grid else None,
                         conversations_path=args.conversations, runs_dir=args.runs)
    for path in paths:
        print(path)
    if not args.grades and not args.runs:
        print("(pass --grades or --runs to add the rule grid, reply-language split and first-lapse figure)")


if __name__ == "__main__":
    main()
