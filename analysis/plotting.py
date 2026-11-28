"""Shared presentation helpers for the extended offline study figures."""
from pathlib import Path
import textwrap

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt


MODEL_LABELS = {
    "llama31_8b": "Llama 3.1 · 8B", "llama32_3b": "Llama 3.2 · 3B",
    "llama33_70b": "Llama 3.3 · 70B", "qwen3_4b": "Qwen3 · 4B",
    "qwen3_32b": "Qwen3 · 32B",
}


def model_label(model):
    return MODEL_LABELS.get(model, model)


def context(results):
    meta = results.get("metadata", {})
    policy = meta.get("policy", "strict")
    role = "primary" if policy == "strict" else "sensitivity"
    ids = meta.get("cohort_ids", [])
    return f"{policy.capitalize()} policy ({role}); {len(ids)} fixed conversations; {len(results['models'])} models."


def save_figure(fig, folder, stem, note=None):
    """Export matching PNG/PDF files, placing the note below all plot labels."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    if note:
        fig.canvas.draw()
        height = fig.get_size_inches()[1]
        bottom = fig.get_tightbbox(fig.canvas.get_renderer()).y0 / height
        y = min(-0.015, bottom - .20 / height)
        width = max(65, int(fig.get_size_inches()[0] * 16))
        fig.text(.015, y, textwrap.fill(note, width), va="top", fontsize=8,
                 color="#4B5563")
    path = folder / f"{stem}.png"
    try:
        with matplotlib.rc_context({"pdf.fonttype": 42, "ps.fonttype": 42}):
            fig.savefig(path, dpi=200, bbox_inches="tight", facecolor="white")
            fig.savefig(folder / f"{stem}.pdf", bbox_inches="tight", facecolor="white")
    finally:
        plt.close(fig)
    return str(path)
