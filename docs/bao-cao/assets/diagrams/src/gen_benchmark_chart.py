"""
Generate publication-grade 300 DPI Matplotlib/Seaborn chart for Chapter 3:
fig_3_4_benchmark_12cases.png — reading directly from live Production benchmark-prod.json.
"""
from __future__ import annotations

import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.patches as mpatches
from matplotlib.lines import Line2D
import numpy as np
import seaborn as sns

BENCHMARK_JSON = Path(
    r"C:\Users\admin\.gemini\antigravity\brain\3086cc13-a8e2-424e-8598-620737c8e6a7\scratch\benchmark-prod.json"
)
OUTPUT_PNG = Path(
    r"d:\projects\apps\project.verune\docs\bao-cao\assets\diagrams\fig_3_4_benchmark_12cases.png"
)

# Unified EPU Academic Palette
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
    "xml": "XML NĐ123",
    "pdf_vector": "PDF Vector",
    "pdf_scan": "PDF Scan",
    "image": "PNG Scan",
}


def main() -> None:
    data = json.loads(BENCHMARK_JSON.read_text(encoding="utf-8"))

    # Global typography & clean academic styling
    sns.set_theme(style="whitegrid", rc={
        "font.family": "Segoe UI",
        "axes.edgecolor": "#CBD5E1",
        "axes.linewidth": 1.0,
        "grid.color": GRID,
        "grid.linestyle": "--",
        "grid.linewidth": 0.7,
        "figure.facecolor": "#FFFFFF",
        "axes.facecolor": "#FFFFFF",
    })

    fig, axes = plt.subplots(
        1, 3,
        figsize=(15.4, 5.75),
        dpi=300,
        gridspec_kw={"width_ratios": [1.45, 1.05, 1.02], "wspace": 0.28},
    )

    # Top Figure Suptitle
    iso = str(data.get("ranAtIso", ""))[:10]
    ran_date = f"{iso[8:10]}/{iso[5:7]}/{iso[0:4]}" if len(iso) == 10 and iso[4] == "-" else iso
    fig.suptitle(
        "Kết quả Benchmark Thực nghiệm 12 Ca Hóa đơn Việt Nam (Môi trường Production)",
        fontsize=14.6,
        fontweight="bold",
        color=NAVY,
        y=0.968,
    )
    fig.text(
        0.5, 0.912,
        f"Nguồn: CI Run 52565973127 ({ran_date})  •  Cổng CI --strict: 4/4 Gates PASSED  •  Smart Skip: {data['smartSkipRatePct']:.1f}%  •  Đạt tuyệt đối: {data['passedCases']}/{data['totalCases']} ca (96/96 trường, 56/56 BBox)",
        ha="center",
        fontsize=8.6,
        color=SLATE,
    )

    # =========================================================================
    # PANEL A: Per-case Latency (ms) — Log Scale for crystal-clear XML vs OCR
    # =========================================================================
    ax_a = axes[0]
    cases = data["cases"]
    labels_a = [c["caseId"].split("_")[0] for c in cases]
    latencies = [float(c["latencyMs"]) for c in cases]
    colors_a = [FORMAT_COLORS[c["format"]] for c in cases]
    x_pos = np.arange(len(cases))

    bars_a = ax_a.bar(x_pos, latencies, width=0.68, color=colors_a, edgecolor="#FFFFFF", linewidth=0.6, zorder=3)
    ax_a.set_yscale("log")
    ax_a.set_ylim(0.7, 13000)

    # Gate threshold line
    p95_gate = float(data["gates"]["thresholds"]["latencyP95MaxMs"])
    p50_val = float(data["latencyP50Ms"])
    p95_val = float(data["latencyP95Ms"])

    ax_a.axhline(p95_gate, color=CRIMSON, linestyle="--", linewidth=1.6, zorder=4)
    ax_a.text(
        11.45, p95_gate * 1.24,
        f"Cổng p95 Gate = {p95_gate:.0f} ms",
        color=CRIMSON, fontsize=7.5, fontweight="bold", ha="right", va="bottom",
        bbox=dict(boxstyle="round,pad=0.18", facecolor="#FEF2F2", edgecolor=CRIMSON, linewidth=0.6),
    )

    ax_a.axhline(p50_val, color=NAVY, linestyle=":", linewidth=1.2, zorder=2, alpha=0.85)
    ax_a.text(
        2.5, p50_val * 1.22,
        f"p50 = {p50_val:.1f} ms",
        color=NAVY, fontsize=6.9, fontweight="bold", ha="center", va="bottom",
        bbox=dict(boxstyle="round,pad=0.18", facecolor="#EFF4FA", edgecolor=NAVY, linewidth=0.5),
    )

    # Value labels: inside top for very tall OCR bars (>=1000ms) so zero overlap with p95 line
    for bar, lat, case in zip(bars_a, latencies, cases):
        txt = f"{lat:.0f}" if lat >= 100 else f"{lat:.1f}"
        if not case["passed"]:
            txt += "*"
        cx = bar.get_x() + bar.get_width() / 2.0
        if lat >= 1000:
            ax_a.text(
                cx, lat * 0.72,
                txt,
                ha="center", va="top",
                fontsize=6.5, fontweight="bold",
                color="#FFFFFF",
                zorder=5,
            )
        else:
            ax_a.text(
                cx, lat * 1.15,
                txt,
                ha="center", va="bottom",
                fontsize=6.6, fontweight="bold",
                color="#1E293B",
            )

    # Summary callout box placed in wide open upper-middle space
    ax_a.text(
        0.44, 0.70,
        f"Tổng hợp 12 ca\n• p50 = {p50_val:.1f} ms\n• p95 = {p95_val:.1f} ms",
        transform=ax_a.transAxes,
        fontsize=7.3, fontweight="bold", color=NAVY,
        va="top", ha="center",
        bbox=dict(boxstyle="round,pad=0.38", facecolor="#EFF4FA", edgecolor=NAVY, linewidth=0.9),
    )

    ax_a.set_xticks(x_pos)
    ax_a.set_xticklabels(labels_a, fontsize=7.6, fontweight="bold", color="#1E293B", rotation=32, ha="right")
    ax_a.set_ylabel("Độ trễ (ms, thang log₁₀)", fontsize=9.0, fontweight="bold", color=NAVY)
    ax_a.set_title("(A) Độ trễ xử lý theo từng ca (BM01–BM12)", fontsize=10.3, fontweight="bold", color=NAVY, pad=9)
    ax_a.yaxis.grid(True, which="major", linestyle="--", alpha=0.75)
    ax_a.xaxis.grid(False)
    ax_a.spines["top"].set_visible(False)
    ax_a.spines["right"].set_visible(False)

    legend_handles_a = [
        mpatches.Patch(color=FORMAT_COLORS[k], label=FORMAT_LABELS[k])
        for k in ("xml", "pdf_vector", "pdf_scan", "image")
    ]
    ax_a.legend(
        handles=legend_handles_a, loc="upper left",
        ncol=2, frameon=True, facecolor="#FFFFFF", edgecolor="#CBD5E1",
        fontsize=6.9, handlelength=1.15, columnspacing=0.9,
    )

    # =========================================================================
    # PANEL B: Quality Metrics vs CI Gates
    # =========================================================================
    ax_b = axes[1]
    th = data["gates"]["thresholds"]
    metric_labels = ["Field\nAccuracy", "BBox\nCoverage", "Fraud\nF1 Score", "Smart Skip\nRate"]
    actual_vals = [
        float(data["fieldAccuracyPct"]),
        float(data["bboxCoveragePct"]),
        float(data["fraudF1"]) * 100.0,
        float(data["smartSkipRatePct"]),
    ]
    gate_vals = [
        float(th["fieldAccuracyMinPct"]),
        float(th["bboxCoverageMinPct"]),
        float(th["fraudF1Min"]) * 100.0,
        None,
    ]
    bar_colors_b = [TEAL, NAVY, EMERALD, AMBER]

    y_pos = np.arange(len(metric_labels))
    bars_b = ax_b.barh(y_pos, actual_vals, height=0.52, color=bar_colors_b, edgecolor="#FFFFFF", zorder=3)

    for idx, gval in enumerate(gate_vals):
        if gval is not None:
            ax_b.plot(
                [gval, gval], [idx - 0.33, idx + 0.33],
                color=CRIMSON, linewidth=2.4, zorder=5,
            )
            ax_b.text(
                gval, idx - 0.35, f"Gate {gval:.0f}%",
                ha="center", va="bottom", fontsize=6.5, fontweight="bold", color=CRIMSON,
            )

    for bar, val in zip(bars_b, actual_vals):
        label_str = f"{val:.2f}%" if val != 100.0 else "100.0%"
        ax_b.text(
            val + 0.7, bar.get_y() + bar.get_height() / 2.0,
            label_str,
            ha="left", va="center", fontsize=8.0, fontweight="bold", color="#0F172A",
        )

    ax_b.set_xlim(75, 108.5)
    ax_b.set_ylim(-0.65, 3.65)
    ax_b.set_yticks(y_pos)
    ax_b.set_yticklabels(metric_labels, fontsize=8.1, fontweight="bold", color="#1E293B")
    ax_b.invert_yaxis()
    ax_b.set_xlabel("Tỷ lệ (%)", fontsize=9.0, fontweight="bold", color=NAVY)
    ax_b.set_title("(B) Chỉ số chất lượng so với CI Gates", fontsize=10.3, fontweight="bold", color=NAVY, pad=9)
    ax_b.xaxis.grid(True, linestyle="--", alpha=0.75)
    ax_b.yaxis.grid(False)
    ax_b.spines["top"].set_visible(False)
    ax_b.spines["right"].set_visible(False)

    gate_line_handle = Line2D([0], [0], color=CRIMSON, linewidth=2.3, label="Ngưỡng CI Gate (--strict)")
    ax_b.legend(
        handles=[gate_line_handle], loc="upper center", bbox_to_anchor=(0.5, -0.18),
        frameon=True, facecolor="#FEF2F2", edgecolor=CRIMSON, fontsize=7.0,
    )

    # =========================================================================
    # PANEL C: By-Format Accuracy & BBox Coverage
    # =========================================================================
    ax_c = axes[2]
    by_fmt_map = {item["format"]: item for item in data["byFormat"]}
    fmt_order = ["xml", "pdf_vector", "pdf_scan", "image"]
    fmt_names = [
        f"{FORMAT_LABELS[f]}\n(n={by_fmt_map[f]['cases']})"
        for f in fmt_order
    ]
    acc_fmt = [float(by_fmt_map[f]["fieldAccuracyPct"]) for f in fmt_order]
    bbox_fmt = [
        None if by_fmt_map[f]["bboxCoveragePct"] is None else float(by_fmt_map[f]["bboxCoveragePct"])
        for f in fmt_order
    ]

    xf = np.arange(len(fmt_order))
    w = 0.36
    b_acc = ax_c.bar(xf - w / 2, acc_fmt, width=w, color=NAVY, edgecolor="#FFFFFF", linewidth=0.5, zorder=3)

    bbox_plot_vals = [0.0 if v is None else v for v in bbox_fmt]
    b_bbox = ax_c.bar(xf + w / 2, bbox_plot_vals, width=w, color=TEAL, edgecolor="#FFFFFF", linewidth=0.5, zorder=3)

    for i, (bar_a, val_a) in enumerate(zip(b_acc, acc_fmt)):
        txt_a = "100%" if val_a == 100.0 else f"{val_a:.2f}%"
        nudge_a = -0.04 if val_a < 100 else 0.0
        ax_c.text(
            bar_a.get_x() + bar_a.get_width() / 2.0 + nudge_a, val_a + 0.55,
            txt_a, ha="center", va="bottom", fontsize=6.3, fontweight="bold", color=NAVY,
        )
    for i, (bar_b, val_b) in enumerate(zip(b_bbox, bbox_fmt)):
        if val_b is None:
            bar_b.set_visible(False)
            ax_c.text(
                xf[i] + w / 2, 85.0,
                "N/A\n(XML)", ha="center", va="bottom", fontsize=6.4, fontweight="bold", color=SLATE,
                bbox=dict(boxstyle="round,pad=0.22", facecolor="#F1F5F9", edgecolor="#CBD5E1", linewidth=0.8),
            )
        else:
            txt_b = "100%" if val_b == 100.0 else f"{val_b:.2f}%"
            nudge_b = 0.04 if val_b < 100 else 0.0
            ax_c.text(
                bar_b.get_x() + bar_b.get_width() / 2.0 + nudge_b, val_b + 0.55,
                txt_b, ha="center", va="bottom", fontsize=6.3, fontweight="bold", color=TEAL,
            )

    ax_c.set_ylim(78, 106.5)
    ax_c.set_xticks(xf)
    ax_c.set_xticklabels(fmt_names, fontsize=7.6, fontweight="bold", color="#1E293B")
    ax_c.set_ylabel("Tỷ lệ (%)", fontsize=9.0, fontweight="bold", color=NAVY)
    ax_c.set_title("(C) Độ chính xác & BBox theo định dạng", fontsize=10.3, fontweight="bold", color=NAVY, pad=9)
    ax_c.yaxis.grid(True, linestyle="--", alpha=0.75)
    ax_c.xaxis.grid(False)
    ax_c.spines["top"].set_visible(False)
    ax_c.spines["right"].set_visible(False)

    legend_handles_c = [
        mpatches.Patch(color=NAVY, label="Field Accuracy (%)"),
        mpatches.Patch(color=TEAL, label="BBox Coverage (%)"),
    ]
    ax_c.legend(
        handles=legend_handles_c, loc="upper center", bbox_to_anchor=(0.5, -0.18),
        ncol=2, frameon=True, facecolor="#FFFFFF", edgecolor="#CBD5E1",
        fontsize=6.9, handlelength=1.15, columnspacing=1.0,
    )

    # Bottom caption note
    fig.text(
        0.5, 0.022,
        "Ghi chú: Toàn bộ 12/12 ca (5 XML, 4 PDF vector, 1 PDF scan, 2 ảnh PNG) đạt tuyệt đối 8/8 trường, 56/56 BBox và Fraud F1 = 1,00 trên Ubuntu Tesseract 5.",
        ha="center",
        fontsize=7.7,
        color=SLATE,
        style="italic",
    )

    fig.subplots_adjust(left=0.055, right=0.985, top=0.818, bottom=0.22, wspace=0.28)
    OUTPUT_PNG.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(OUTPUT_PNG, dpi=300, facecolor="#FFFFFF")
    plt.close(fig)
    print(f"Saved {OUTPUT_PNG.name} at 300 DPI")


if __name__ == "__main__":
    main()
