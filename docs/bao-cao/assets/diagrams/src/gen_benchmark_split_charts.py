# -*- coding: utf-8 -*-
"""Generate 3 standalone 300 DPI Benchmark charts from live Production benchmark-prod.json."""
from __future__ import annotations

import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.patches as mpatches
import numpy as np
import seaborn as sns

BENCHMARK_JSON = Path(
    r"C:\Users\admin\.gemini\antigravity\brain\3086cc13-a8e2-424e-8598-620737c8e6a7\scratch\benchmark-prod.json"
)
OUT_DIR = Path(r"d:\projects\apps\project.verune\docs\bao-cao\assets\diagrams")

NAVY = "#0F2B5B"
TEAL = "#0E7490"
EMERALD = "#047857"
AMBER = "#D97706"
CRIMSON = "#DC2626"
SLATE = "#475569"
GRID = "#E2E8F0"

FORMAT_COLORS = {
    "xml": EMERALD,
    "pdf_vector": TEAL,
    "pdf_scan": NAVY,
    "image": AMBER,
}
FORMAT_LABELS = {
    "xml": "XML NĐ123 (n=5)",
    "pdf_vector": "PDF Vector (n=4)",
    "pdf_scan": "PDF Scan (n=1)",
    "image": "PNG Scan (n=2)",
}


def setup_theme() -> None:
    sns.set_theme(
        style="whitegrid",
        rc={
            "font.family": "Segoe UI",
            "axes.edgecolor": "#CBD5E1",
            "axes.linewidth": 1.0,
            "grid.color": GRID,
            "grid.linestyle": "--",
            "grid.linewidth": 0.75,
            "figure.facecolor": "#FFFFFF",
            "axes.facecolor": "#FFFFFF",
        },
    )


def gen_latency(data: dict) -> None:
    fig, ax = plt.subplots(figsize=(10.5, 4.9), dpi=300)
    cases = data["cases"]
    labels = [c["caseId"].split("_")[0] for c in cases]
    latencies = [float(c["latencyMs"]) for c in cases]
    colors = [FORMAT_COLORS[c["format"]] for c in cases]
    x = np.arange(len(cases))

    bars = ax.bar(x, latencies, width=0.62, color=colors, edgecolor="#FFFFFF", linewidth=0.8, zorder=3)
    ax.set_yscale("log")
    ax.set_ylim(0.7, 11000)

    p95_gate = float(data["gates"]["thresholds"]["latencyP95MaxMs"])
    p50_val = float(data["latencyP50Ms"])
    p95_val = float(data["latencyP95Ms"])

    ax.axhline(p95_gate, color=CRIMSON, linestyle="--", linewidth=1.8, zorder=4)
    ax.text(
        11.42, p95_gate * 1.24,
        f"Ngưỡng CI Gate p95 ≤ {p95_gate:.0f} ms",
        color=CRIMSON, fontsize=8.8, fontweight="bold", ha="right", va="bottom",
        bbox=dict(boxstyle="round,pad=0.25", facecolor="#FEF2F2", edgecolor=CRIMSON, linewidth=0.8),
    )

    ax.axhline(p50_val, color=NAVY, linestyle=":", linewidth=1.4, zorder=2, alpha=0.9)
    ax.text(
        2.55, p50_val * 1.22,
        f"Trung vị p50 = {p50_val:.1f} ms",
        color=NAVY, fontsize=8.3, fontweight="bold", ha="center", va="bottom",
        bbox=dict(boxstyle="round,pad=0.22", facecolor="#EFF4FA", edgecolor=NAVY, linewidth=0.6),
    )

    for bar, lat, case in zip(bars, latencies, cases):
        txt = f"{lat:.0f} ms" if lat >= 100 else f"{lat:.1f}"
        if not case["passed"]:
            txt += "*"
        cx = bar.get_x() + bar.get_width() / 2.0
        if lat >= 1000:
            ax.text(cx, lat * 0.72, txt, ha="center", va="top", fontsize=7.6, fontweight="bold", color="#FFFFFF", zorder=5)
        else:
            ax.text(cx, lat * 1.15, txt, ha="center", va="bottom", fontsize=7.8, fontweight="bold", color="#1E293B")

    ax.text(
        0.50, 0.72,
        f"Tổng hợp 12 ca Production\n• p50 = {p50_val:.1f} ms\n• p95 = {p95_val:.1f} ms\n• Smart Skip = {data['smartSkipRatePct']:.0f}%",
        transform=ax.transAxes,
        fontsize=8.6, fontweight="bold", color=NAVY,
        va="top", ha="center",
        bbox=dict(boxstyle="round,pad=0.45", facecolor="#EFF4FA", edgecolor=NAVY, linewidth=1.0),
    )

    ax.set_xticks(x)
    ax.set_xticklabels(labels, fontsize=9.0, fontweight="bold", color="#1E293B")
    ax.set_ylabel("Độ trễ xử lý (ms, thang log₁₀)", fontsize=10.2, fontweight="bold", color=NAVY)
    ax.set_title(
        "Độ trễ xử lý từng ca Benchmark Hóa đơn Việt Nam (BM01 – BM12, Production)",
        fontsize=12.6, fontweight="bold", color=NAVY, pad=14,
    )
    ax.yaxis.grid(True, which="major", linestyle="--", alpha=0.75)
    ax.xaxis.grid(False)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)

    handles = [mpatches.Patch(color=FORMAT_COLORS[k], label=FORMAT_LABELS[k]) for k in ("xml", "pdf_vector", "pdf_scan", "image")]
    ax.legend(handles=handles, loc="upper left", ncol=2, frameon=True, facecolor="#FFFFFF", edgecolor="#CBD5E1", fontsize=8.3)

    fig.text(
        0.5, 0.015,
        "Nguồn: CI Run 52565973127 (29/12/2026) • Đạt tuyệt đối 12/12 ca (96/96 trường, 56/56 BBox, Fraud F1 = 1,00).",
        ha="center", fontsize=8.0, color=SLATE, style="italic",
    )
    fig.tight_layout(rect=[0, 0.04, 1, 1])
    out = OUT_DIR / "fig_3_4a_benchmark_latency.png"
    fig.savefig(out, dpi=300)
    plt.close(fig)
    print(f"SAVED: {out}")


def gen_gates(data: dict) -> None:
    fig, ax = plt.subplots(figsize=(10.2, 4.45), dpi=300)
    th = data["gates"]["thresholds"]

    labels = [
        "Smart-Skip Rate\n(0 chi phí LLM)",
        "Fraud Shield F1\n(P=1,00 · R=1,00)",
        "BBox Coverage\n(56/56 trường PDF/ảnh)",
        "Field Accuracy\n(96/96 trường lõi)",
    ]
    values = [
        float(data["smartSkipRatePct"]),
        float(data["fraudF1"]) * 100.0,
        float(data["bboxCoveragePct"]),
        float(data["fieldAccuracyPct"]),
    ]
    bar_colors = [AMBER, EMERALD, NAVY, TEAL]
    gates = [None, float(th["fraudF1Min"]) * 100.0, float(th["bboxCoverageMinPct"]), float(th["fieldAccuracyMinPct"])]
    gate_labels = ["", "Gate = 100%", "Gate ≥ 90%", "Gate ≥ 95%"]

    y = np.arange(len(labels))
    bars = ax.barh(y, values, height=0.52, color=bar_colors, edgecolor="#FFFFFF", linewidth=0.8, zorder=3)

    for yi, val, g, glbl in zip(y, values, gates, gate_labels):
        ax.text(val + 0.55, yi, f"{val:.2f}%", va="center", ha="left", fontsize=9.8, fontweight="bold", color="#0F172A")
        if g is not None:
            ax.plot([g, g], [yi - 0.36, yi + 0.36], color=CRIMSON, linewidth=2.4, zorder=4)
            ax.text(
                g, yi + 0.40, glbl,
                ha="center", va="bottom", fontsize=8.0, fontweight="bold", color=CRIMSON,
                bbox=dict(boxstyle="round,pad=0.16", facecolor="#FEF2F2", edgecolor=CRIMSON, linewidth=0.6),
            )

    ax.set_xlim(75, 108.5)
    ax.set_yticks(y)
    ax.set_yticklabels(labels, fontsize=9.2, fontweight="bold", color="#1E293B")
    ax.set_xlabel("Tỷ lệ đạt được (%)", fontsize=10.2, fontweight="bold", color=NAVY)
    ax.set_title(
        "So sánh Chỉ số Chất lượng Production với 4 Cổng Kiểm định CI (--strict)",
        fontsize=12.4, fontweight="bold", color=NAVY, pad=14,
    )
    ax.xaxis.grid(True, linestyle="--", alpha=0.75)
    ax.yaxis.grid(False)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)

    gate_line = mpatches.Patch(color=CRIMSON, label="Ngưỡng chặn CI Gate (--strict)")
    pass_badge = mpatches.Patch(color=EMERALD, label="Trạng thái tổng thể: 4/4 Gates PASSED")
    ax.legend(
        handles=[gate_line, pass_badge],
        loc="upper center",
        bbox_to_anchor=(0.5, -0.18),
        ncol=2,
        frameon=True, facecolor="#FFFFFF", edgecolor="#CBD5E1", fontsize=8.5,
    )

    iso = str(data.get("ranAtIso", ""))[:10]
    if len(iso) == 10 and iso[4] == "-":
        ran_date = f"{iso[8:10]}/{iso[5:7]}/{iso[0:4]}"
    else:
        ran_date = iso
    fig.text(
        0.5, 0.015,
        f"Nguồn: CI Run 52565973127 ({ran_date}) • Đạt tuyệt đối 12/12 ca (96/96 trường, 56/56 BBox, Fraud F1 = 1,00).",
        ha="center", fontsize=8.0, color=SLATE, style="italic",
    )
    fig.tight_layout(rect=[0, 0.06, 1, 1])
    out = OUT_DIR / "fig_3_4b_benchmark_gates.png"
    fig.savefig(out, dpi=300)
    plt.close(fig)
    print(f"SAVED: {out}")


def gen_by_format(data: dict) -> None:
    fig, ax = plt.subplots(figsize=(10.2, 4.7), dpi=300)
    fmt_map = {item["format"]: item for item in data["byFormat"]}
    order = ["xml", "pdf_vector", "pdf_scan", "image"]
    disp_names = [
        f"XML NĐ123\n(n={fmt_map['xml']['cases']} · p50={fmt_map['xml']['latencyP50Ms']:.1f}ms)",
        f"PDF Vector\n(n={fmt_map['pdf_vector']['cases']} · p50={fmt_map['pdf_vector']['latencyP50Ms']:.1f}ms)",
        f"PDF Scan\n(n={fmt_map['pdf_scan']['cases']} · p50={fmt_map['pdf_scan']['latencyP50Ms']:.0f}ms)",
        f"PNG Scan\n(n={fmt_map['image']['cases']} · p50={fmt_map['image']['latencyP50Ms']:.0f}ms)",
    ]
    accs = [float(fmt_map[k]["fieldAccuracyPct"]) for k in order]
    bboxes = [0.0 if fmt_map[k]["bboxCoveragePct"] is None else float(fmt_map[k]["bboxCoveragePct"]) for k in order]

    x = np.arange(len(order))
    w = 0.34
    b1 = ax.bar(x - w / 2, accs, width=w, color=NAVY, edgecolor="#FFFFFF", linewidth=0.8, label="Field Accuracy (%)", zorder=3)
    b2 = ax.bar(x + w / 2, bboxes, width=w, color=TEAL, edgecolor="#FFFFFF", linewidth=0.8, label="BBox Coverage (%)", zorder=3)

    for i, bar in enumerate(b1):
        val = accs[i]
        ax.text(bar.get_x() + bar.get_width() / 2, val + 0.55, f"{val:.2f}%" if val % 1 else f"{val:.0f}%",
                ha="center", va="bottom", fontsize=8.8, fontweight="bold", color=NAVY)
    for i, bar in enumerate(b2):
        if fmt_map[order[i]]["bboxCoveragePct"] is None:
            ax.text(bar.get_x() + bar.get_width() / 2, 83.2, "N/A\n(XML có\ncấu trúc)",
                    ha="center", va="center", fontsize=7.8, fontweight="bold", color=SLATE,
                    bbox=dict(boxstyle="round,pad=0.28", facecolor="#F1F5F9", edgecolor="#CBD5E1"))
        else:
            val = bboxes[i]
            ax.text(bar.get_x() + bar.get_width() / 2, val + 0.55, f"{val:.2f}%" if val % 1 else f"{val:.0f}%",
                    ha="center", va="bottom", fontsize=8.8, fontweight="bold", color=TEAL)

    ax.axhline(95, color=CRIMSON, linestyle="--", linewidth=1.3, alpha=0.7, zorder=2)
    ax.text(
        3.46, 97.6, "Mục tiêu Accuracy 95%",
        ha="right", va="bottom", fontsize=7.8, color=CRIMSON, fontweight="bold",
        bbox=dict(boxstyle="round,pad=0.18", facecolor="#FEF2F2", edgecolor=CRIMSON, linewidth=0.6),
    )

    ax.set_ylim(78, 106.5)
    ax.set_xticks(x)
    ax.set_xticklabels(disp_names, fontsize=8.9, fontweight="bold", color="#1E293B")
    ax.set_ylabel("Tỷ lệ (%)", fontsize=10.2, fontweight="bold", color=NAVY)
    ax.set_title(
        "Độ chính xác 8 trường & Độ phủ Bounding Box theo từng Định dạng Hóa đơn",
        fontsize=12.4, fontweight="bold", color=NAVY, pad=14,
    )
    ax.yaxis.grid(True, linestyle="--", alpha=0.75)
    ax.xaxis.grid(False)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.legend(
        loc="upper center",
        bbox_to_anchor=(0.5, -0.17),
        ncol=2,
        frameon=True, facecolor="#FFFFFF", edgecolor="#CBD5E1", fontsize=8.6,
    )

    fig.tight_layout(rect=[0, 0.04, 1, 1])
    out = OUT_DIR / "fig_3_4c_benchmark_by_format.png"
    fig.savefig(out, dpi=300)
    plt.close(fig)
    print(f"SAVED: {out}")


def main() -> None:
    setup_theme()
    data = json.loads(BENCHMARK_JSON.read_text(encoding="utf-8"))
    gen_latency(data)
    gen_gates(data)
    gen_by_format(data)


if __name__ == "__main__":
    main()
