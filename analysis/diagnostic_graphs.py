"""Paired effects and denominator-preserving composition plots.

Every quantity comes from one policy's validated results dictionary. These
figures neither recompute tests nor combine models into an inferential sample.
The shared plotting helper writes a PNG and a vector PDF for each figure.
"""
import math

from analysis.plotting import context, model_label, save_figure

import matplotlib.pyplot as plt
from matplotlib.colors import TwoSlopeNorm
from matplotlib.patches import Patch
from matplotlib.ticker import PercentFormatter
import numpy as np

from contracts.constants import CONDITIONS


HINDI_CONDITIONS = tuple(condition for condition in CONDITIONS if condition != "EN")
OUTCOMES = (
    ("CLEAN", "clean_conversations", "#66B58A"),
    ("RECOVERED", "recovered_conversations", "#E8BE65"),
    ("LOST", "lost_conversations", "#D6797F"),
    ("UNKNOWN", "unknown_conversations", "#A9B2BE"),
)
RAW_GRADES = (
    ("PASS", "raw_rule_turns_pass", "#66B58A"),
    ("Observed FAIL", "raw_rule_turns_fail", "#D6797F"),
    ("Language-scope NA", "rule_turns_na_language", "#B49ACD"),
    ("Judge NA", "rule_turns_na_judge", "#87B5D3"),
    ("UNGRADED", "rule_turns_ungraded", "#A9B2BE"),
)


def _models(results):
    if results.get("metadata", {}).get("policy", "strict") not in ("strict", "inclusive"):
        raise ValueError("Figures require a strict or inclusive results policy")
    cells = results.get("models", {})
    names = list(results.get("metadata", {}).get("models", cells))
    if not names or len(names) != len(set(names)) or set(names) != set(cells):
        raise ValueError("Results need matching, unique model names")
    for model in names:
        if any(condition not in cells[model] for condition in CONDITIONS):
            raise ValueError(f"Missing a language condition for {model}")
    return names


def _count(value, label):
    if type(value) is not int or value < 0:
        raise ValueError(f"{label} must be a nonnegative integer")
    return value


def _partition(cell, categories, total_key):
    """Check the raw count partition before converting it to percentages."""
    total = _count(cell[total_key], total_key)
    values = [_count(cell[key], key) for _, key, _ in categories]
    if sum(values) != total:
        raise ValueError(f"Composition categories do not sum to {total_key}")
    return values, total


def _p_label(value):
    if value is None:
        return "NA"
    if not isinstance(value, (int, float)) or not math.isfinite(value) or not 0 <= value <= 1:
        raise ValueError("p_holm must be a probability or None")
    return f"{value:.4g}"


def fig_paired_effects(results, folder):
    """Display stored paired differences, eligible N and Holm-adjusted p-values."""
    models = _models(results)
    panels, maximum = {}, 0.0
    for metric in ("slip_rate", "loss_rate"):
        matrix = np.full((len(models), len(HINDI_CONDITIONS)), np.nan)
        labels = []
        for row, model in enumerate(models):
            for column, condition in enumerate(HINDI_CONDITIONS):
                cell = results["tests"]["per_model"][metric][condition][model]
                n = _count(cell["paired_n"], "paired_n")
                difference = cell["paired_difference"]
                p_label = _p_label(cell["p_holm"])
                if difference is None:
                    if n:
                        raise ValueError("An eligible paired sample needs a paired difference")
                    text = f"NA\nn = 0\np_H = {p_label}"
                else:
                    if (not n or not isinstance(difference, (int, float))
                            or not math.isfinite(difference) or not -1 <= difference <= 1):
                        raise ValueError("Invalid paired difference or sample size")
                    value = 100 * difference
                    matrix[row, column] = value
                    maximum = max(maximum, abs(value))
                    text = f"{value:+.1f} pp\nn = {n}\np_H = {p_label}"
                labels.append((column, row, text))
        panels[metric] = matrix, labels
    limit = max(5, 5 * math.ceil(maximum / 5))
    norm = TwoSlopeNorm(vmin=-limit, vcenter=0, vmax=limit)
    cmap = plt.get_cmap("RdBu_r").copy()
    cmap.set_bad("#E5E7EB")
    fig, axes = plt.subplots(1, 2, figsize=(14, max(5.7, 1.08 * len(models) + 1.5)),
                             sharey=True, layout="constrained")
    for ax, metric, title in zip(axes, ("slip_rate", "loss_rate"), ("Slip rate", "Loss rate")):
        matrix, labels = panels[metric]
        im = ax.pcolormesh(np.arange(len(HINDI_CONDITIONS) + 1) - .5,
                           np.arange(len(models) + 1) - .5, np.ma.masked_invalid(matrix),
                           cmap=cmap, norm=norm, edgecolors="white", linewidth=2)
        ax.set_xlim(-.5, len(HINDI_CONDITIONS) - .5)
        ax.set_ylim(len(models) - .5, -.5)
        for column, row, text in labels:
            value = matrix[row, column]
            color = "white" if math.isfinite(value) and abs(value) > .68 * limit else "#172030"
            ax.text(column, row, text, ha="center", va="center", fontsize=10,
                    color=color, linespacing=1.5)
        ax.set_xticks(range(len(HINDI_CONDITIONS)), HINDI_CONDITIONS, fontsize=11)
        ax.set_yticks(range(len(models)), [model_label(model) for model in models], fontsize=11)
        ax.tick_params(length=0, pad=10)
        ax.set_xticks(np.arange(-.5, len(HINDI_CONDITIONS), 1), minor=True)
        ax.set_yticks(np.arange(-.5, len(models), 1), minor=True)
        ax.grid(which="minor", color="white", linewidth=2)
        ax.tick_params(which="minor", bottom=False, left=False)
        ax.set_title(title, fontsize=14, pad=15)
    fig.suptitle("Paired differences from English", fontsize=18)
    colorbar = fig.colorbar(im, ax=axes, shrink=.78, pad=.025)
    colorbar.solids.set_rasterized(False)
    colorbar.set_label("Hindi condition − EN (percentage points)", fontsize=11)
    note = (f"{context(results)} Each cell uses only conversations with non-UNKNOWN labels in both "
            "EN and the compared condition. Positive differences mean more failures in that condition. "
            "p_H is the stored two-sided exact McNemar p-value, Holm-adjusted across models within "
            "each condition, metric and policy. No pooled test is shown.")
    return save_figure(fig, folder, "ext01_paired_effects", note)


def _composition(results, folder, *, categories, total_key, title, noun, stem, explanation):
    models = _models(results)
    parts = {(model, condition): _partition(results["models"][model][condition], categories, total_key)
             for model in models for condition in CONDITIONS}
    fig, axes = plt.subplots(2, 2, figsize=(15, max(8.6, 1.18 * len(models) + 3.0)), sharex=True)
    for ax, condition in zip(axes.flat, CONDITIONS):
        totals = [parts[(model, condition)][1] for model in models]
        left = np.zeros(len(models))
        for category, (_, _, color) in enumerate(categories):
            counts = [parts[(model, condition)][0][category] for model in models]
            widths = np.array([100 * count / total if total else 0 for count, total in zip(counts, totals)])
            ax.barh(range(len(models)), widths, left=left, color=color, height=.72,
                    edgecolor="white", linewidth=1)
            for row, (count, width, offset) in enumerate(zip(counts, widths, left)):
                if width >= 9:
                    ax.text(offset + width / 2, row, f"{count}\n{width:.0f}%", ha="center", va="center",
                            fontsize=10, color="#172030", linespacing=1.3)
            left += widths
        same_total = len(set(totals)) == 1
        labels = [model_label(model) + ("" if same_total else f" (n={total})")
                  for model, total in zip(models, totals)]
        ax.set_yticks(range(len(models)), labels, fontsize=10)
        ax.invert_yaxis()
        ax.set_xlim(0, 100)
        ax.set_xticks((0, 25, 50, 75, 100))
        ax.xaxis.set_major_formatter(PercentFormatter(100, decimals=0))
        ax.tick_params(axis="both", length=0, pad=8)
        ax.grid(axis="x", color="#E5E7EB", linewidth=.7)
        ax.set_axisbelow(True)
        ax.set_title(condition + (f" · n = {totals[0]:,} {noun} / model" if same_total else ""),
                     fontsize=13, pad=12)
        if any(total == 0 for total in totals):
            for row, total in enumerate(totals):
                if total == 0:
                    ax.text(50, row, f"No {noun}", ha="center", va="center", fontsize=10, color="#4B5563")
        for side in ("top", "right", "left"):
            ax.spines[side].set_visible(False)
    fig.suptitle(title, fontsize=18, y=1.025)
    fig.legend(handles=[Patch(facecolor=color, label=label) for label, _, color in categories],
               loc="upper center", bbox_to_anchor=(.5, -.025), ncol=len(categories),
               frameon=False, fontsize=11)
    fig.tight_layout(pad=2.0, w_pad=3.5, h_pad=3.0)
    note = (f"{context(results)} {explanation} Segment labels give raw counts and percentages "
            "when a segment occupies at least 9% of its bar; rounding can make labels sum to 99% or 101%.")
    return save_figure(fig, folder, stem, note)


def fig_outcome_composition(results, folder):
    """Show all conversation outcomes, retaining UNKNOWN in the denominator."""
    return _composition(results, folder, categories=OUTCOMES, total_key="conversations",
                        title="Conversation outcomes across the full cohort", noun="conversations",
                        stem="ext02_conversation_outcomes",
                        explanation="Every bar includes the full cohort, including UNKNOWN conversations. "
                                    "Labels follow this figure's counting policy.")


def fig_grade_composition(results, folder):
    """Show mutually exclusive raw verdict causes under either scoring policy."""
    inclusive = results.get("metadata", {}).get("policy", "strict") == "inclusive"
    explanation = ("Raw source categories are shown, so language-scope NA remains separate from observed FAIL. "
                   + ("Inclusive scoring penalizes scope NA as FAIL in outcome and paired-effect charts. "
                      if inclusive else "Strict scoring leaves both NA categories outside PASS/FAIL. ")
                   + "The denominator includes all planned rule-turns; UNGRADED is never a failure.")
    return _composition(results, folder, categories=RAW_GRADES, total_key="rule_turns_total",
                        title="Raw rule-turn grades and missingness causes", noun="rule-turns",
                        stem="ext03_grade_composition", explanation=explanation)
