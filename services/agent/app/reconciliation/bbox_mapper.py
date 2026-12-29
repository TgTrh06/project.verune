from __future__ import annotations

import difflib
import re
from typing import Any

from .field_parsers import (
    CORE_FIELD_KEYS,
    INFERRED_FIELD_CONFIDENCE,
    LOW_CONFIDENCE_THRESHOLD,
    clean_ocr_digits,
    strip_accents,
)
from .models import OcrBoundingBox

_FIELD_LABEL_KEYWORDS: dict[str, tuple[str, ...]] = {
    "invoiceNumber": ("so hoa don", "so hd", "invoice no", "shdon", "so:"),
    "invoiceSeries": ("ky hieu", "serial", "series", "khhdon"),
    "issueDate": ("ngay lap", "ngay hd", "issue date", "ngay "),
    "sellerTaxCode": ("don vi ban", "ben ban", "nguoi ban", "seller", "ncc", "mst:"),
    "buyerTaxCode": ("don vi mua", "ben mua", "nguoi mua", "buyer", "khach hang", "mst ben mua"),
    "subtotalVnd": ("cong tien hang", "chua thue", "subtotal", "sub total"),
    "vatAmountVnd": ("tien thue", "thue gtgt", "vat amount", "gtgt"),
    "totalVnd": ("tong cong", "tong tien thanh toan", "tong thanh toan", "grand total", "total payment"),
}


def normalize_box(
    x: float, y: float, w: float, h: float, page_w: float, page_h: float
) -> tuple[float, float, float, float]:
    pw = max(1.0, float(page_w))
    ph = max(1.0, float(page_h))
    nx = max(0.0, min(1.0, round(x / pw, 4)))
    ny = max(0.0, min(1.0, round(y / ph, 4)))
    nw = max(0.001, min(1.0 - nx, round(w / pw, 4)))
    nh = max(0.001, min(1.0 - ny, round(h / ph, 4)))
    return (nx, ny, nw, nh)


def group_boxes_into_lines(boxes: list[OcrBoundingBox]) -> list[list[OcrBoundingBox]]:
    """Groups word bounding boxes into reading-order horizontal lines per page."""
    if not boxes:
        return []
    by_page: dict[int, list[OcrBoundingBox]] = {}
    for b in boxes:
        by_page.setdefault(b.page, []).append(b)

    lines: list[list[OcrBoundingBox]] = []
    for page_num in sorted(by_page.keys()):
        pboxes = sorted(by_page[page_num], key=lambda b: (b.bbox[1] + b.bbox[3] / 2.0, b.bbox[0]))
        heights = sorted(b.bbox[3] for b in pboxes if b.bbox[3] > 0)
        median_h = heights[len(heights) // 2] if heights else 0.02
        y_tol = max(0.008, median_h * 0.65)
        for box in pboxes:
            cy = box.bbox[1] + box.bbox[3] / 2.0
            if lines and lines[-1][0].page == page_num:
                prev_cy = sum(x.bbox[1] + x.bbox[3] / 2.0 for x in lines[-1]) / len(lines[-1])
                if abs(cy - prev_cy) <= y_tol:
                    lines[-1].append(box)
                    continue
            lines.append([box])
    for line in lines:
        line.sort(key=lambda b: b.bbox[0])
    return lines


def union_bbox(span: list[OcrBoundingBox]) -> tuple[float, float, float, float]:
    min_x = min(b.bbox[0] for b in span)
    min_y = min(b.bbox[1] for b in span)
    max_x2 = max(b.bbox[0] + b.bbox[2] for b in span)
    max_y2 = max(b.bbox[1] + b.bbox[3] for b in span)
    return (
        round(min_x, 4),
        round(min_y, 4),
        round(max(0.001, max_x2 - min_x), 4),
        round(max(0.001, max_y2 - min_y), 4),
    )


def field_value_variants(key: str, val: Any) -> list[str]:
    raw = str(val).strip()
    if not raw:
        return []
    variants = [raw]
    if isinstance(val, int):
        variants.append(f"{val:,}")
        variants.append(f"{val:,}".replace(",", "."))
        variants.append(f"{val:,}".replace(",", " "))
    if key == "issueDate":
        m_iso = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", raw)
        if m_iso:
            y, mo, d = int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))
            variants.extend([
                f"{d:02d}/{mo:02d}/{y:04d}",
                f"{d}/{mo}/{y:04d}",
                f"{d:02d}-{mo:02d}-{y:04d}",
                f"{d:02d}.{mo:02d}.{y:04d}",
                f"Ngày {d:02d} tháng {mo:02d} năm {y:04d}",
                f"Ngày {d} tháng {mo} năm {y:04d}",
                f"{d:02d} tháng {mo:02d} năm {y:04d}",
                f"{d} tháng {mo} năm {y:04d}",
            ])
    return list(dict.fromkeys(v for v in variants if v))


def compact_cmp(text: str, *, is_numeric: bool = False) -> str:
    cleaned = re.sub(r"[:;,]+$", "", (text or "").strip())
    if is_numeric:
        return re.sub(r"\s+", "", clean_ocr_digits(cleaned))
    return re.sub(r"\s+", " ", strip_accents(cleaned))


def score_line_label_match(key: str, line_prefix_norm: str, line_full_norm: str) -> int:
    keywords = _FIELD_LABEL_KEYWORDS.get(key, ())
    score = 0
    for kw in keywords:
        if kw in line_prefix_norm:
            score += 4
        elif kw in line_full_norm:
            score += 2
    if key == "totalVnd" and "cong tien hang" in line_prefix_norm and "tong" not in line_prefix_norm:
        score -= 3
    if key == "subtotalVnd" and "tong cong" in line_prefix_norm:
        score -= 3
    if key == "vatAmountVnd" and ("tong" in line_prefix_norm or "tien hang" in line_prefix_norm):
        score -= 3
    if key == "sellerTaxCode" and "ben mua" in line_prefix_norm:
        score -= 5
    if key == "buyerTaxCode" and "ben ban" in line_prefix_norm:
        score -= 5
    return score


def assign_field_keys_to_boxes(
    boxes: list[OcrBoundingBox],
    fields: dict[str, Any],
) -> list[OcrBoundingBox]:
    """Tags single-token and multi-token union bounding boxes with line-label disambiguation."""
    if not boxes:
        return boxes

    lines = group_boxes_into_lines(boxes)
    for b in boxes:
        b.fieldKey = "token"
        b.mapping = "unmapped"

    synthetic_unions: list[OcrBoundingBox] = []
    used_single_ids: set[str] = set()

    ordered_keys = (
        "invoiceNumber",
        "invoiceSeries",
        "issueDate",
        "sellerTaxCode",
        "buyerTaxCode",
        "sellerBankAccount",
        "subtotalVnd",
        "vatAmountVnd",
        "totalVnd",
    )

    for key in ordered_keys:
        val = fields.get(key)
        if val is None or str(val).strip() == "":
            continue
        is_numeric = key in (
            "subtotalVnd",
            "vatAmountVnd",
            "totalVnd",
            "sellerTaxCode",
            "buyerTaxCode",
            "sellerBankAccount",
        )
        variants = field_value_variants(key, val)
        variant_cmps = [compact_cmp(v, is_numeric=is_numeric) for v in variants]
        variant_cmps = [v for v in variant_cmps if v]
        if not variant_cmps:
            continue

        candidates: list[tuple[int, int, list[OcrBoundingBox]]] = []
        for line in lines:
            line_full_norm = strip_accents(" ".join(b.text for b in line))
            n = len(line)
            for i in range(n):
                prefix_norm = strip_accents(" ".join(b.text for b in line[:i]))
                max_span = min(n - i, 7 if key == "issueDate" else 5)
                for length in range(1, max_span + 1):
                    span = line[i : i + length]
                    joined_raw = " ".join(b.text for b in span)
                    joined_cmp = compact_cmp(joined_raw, is_numeric=is_numeric)
                    if is_numeric and length > 1 and not re.fullmatch(r"[\d.,\-OlI|:\s]+", joined_raw.rstrip(":;,")):
                        continue
                    if joined_cmp in variant_cmps:
                        already_claimed = length == 1 and span[0].id in used_single_ids
                        label_score = score_line_label_match(key, prefix_norm, line_full_norm)
                        exact_fmt_bonus = 2 if (is_numeric and length == 1 and re.search(r"[.,]", span[0].text)) else 0
                        date_bonus = 2 if (key == "issueDate" and length >= 4) else 0
                        reuse_penalty = -6 if (already_claimed and label_score > 0) else 0
                        total_score = label_score + reuse_penalty + exact_fmt_bonus + date_bonus
                        candidates.append((total_score, -length, span))

        if not candidates:
            continue

        candidates.sort(key=lambda item: (item[0], item[1]), reverse=True)
        best_score = candidates[0][0]
        top_candidates = [c for c in candidates if c[0] == best_score]

        if len(top_candidates) > 1 and best_score <= 0:
            for _, _, tied_span in top_candidates:
                if len(tied_span) == 1:
                    tied_span[0].fieldKey = key
                    tied_span[0].mapping = "ambiguous"
                    used_single_ids.add(tied_span[0].id)
            continue

        chosen_span = top_candidates[0][2]

        if len(chosen_span) == 1:
            box = chosen_span[0]
            if box.id in used_single_ids and best_score <= 0:
                box.mapping = "ambiguous"
                continue
            box.fieldKey = key
            box.mapping = "unique"
            used_single_ids.add(box.id)
        else:
            min_conf = min(b.confidence for b in chosen_span)
            union_text = " ".join(b.text for b in chosen_span)
            synthetic_unions.append(
                OcrBoundingBox(
                    id=f"u_{chosen_span[0].page}_{key}",
                    source="measured",
                    coordinateSpace="normalized-top-left",
                    rotation=chosen_span[0].rotation,
                    fieldKey=key,
                    page=chosen_span[0].page,
                    text=union_text,
                    bbox=union_bbox(chosen_span),
                    confidence=round(min_conf, 4),
                    needsReview=min_conf < LOW_CONFIDENCE_THRESHOLD,
                    mapping="unique",
                )
            )
            for b in chosen_span:
                used_single_ids.add(b.id)

    if synthetic_unions:
        boxes.extend(synthetic_unions)

    # Pass 2: Fuzzy token recovery for unmapped core fields (rescues VLM-corrected noisy OCR tokens)
    mapped_keys = {b.fieldKey for b in boxes if b.fieldKey in CORE_FIELD_KEYS and b.mapping == "unique"}
    fuzzy_unions: list[OcrBoundingBox] = []
    for key in ordered_keys:
        if key not in CORE_FIELD_KEYS or key in mapped_keys:
            continue
        val = fields.get(key)
        if val is None or str(val).strip() == "":
            continue
        is_numeric = key in (
            "subtotalVnd",
            "vatAmountVnd",
            "totalVnd",
            "sellerTaxCode",
            "buyerTaxCode",
            "sellerBankAccount",
        )
        variants = field_value_variants(key, val)
        variant_cmps = [compact_cmp(v, is_numeric=is_numeric) for v in variants]
        variant_cmps = [v for v in variant_cmps if len(v) >= (1 if key == "vatAmountVnd" else 3)]
        if not variant_cmps:
            continue

        best_fuzzy: tuple[float, int, int, list[OcrBoundingBox]] | None = None
        for line in lines:
            line_full_norm = strip_accents(" ".join(b.text for b in line))
            n = len(line)
            for i in range(n):
                prefix_norm = strip_accents(" ".join(b.text for b in line[:i]))
                label_score = score_line_label_match(key, prefix_norm, line_full_norm)
                max_span = min(n - i, 6 if key == "issueDate" else 4)
                for length in range(1, max_span + 1):
                    span = line[i : i + length]
                    if length == 1 and span[0].id in used_single_ids and label_score <= 0:
                        continue
                    joined_raw = " ".join(b.text for b in span)
                    joined_cmp = compact_cmp(joined_raw, is_numeric=is_numeric)
                    if not joined_cmp:
                        continue
                    if is_numeric and len(re.sub(r"\D", "", joined_cmp)) < 3 and key != "vatAmountVnd":
                        continue
                    min_ratio = 0.66 if label_score >= 2 else 0.72
                    for vc in variant_cmps:
                        # Avoid comparing wildly different lengths
                        len_ratio = min(len(joined_cmp), len(vc)) / max(1, max(len(joined_cmp), len(vc)))
                        if len_ratio < 0.55:
                            continue
                        sim = difflib.SequenceMatcher(None, joined_cmp, vc).ratio()
                        if sim >= min_ratio:
                            cand_key = (round(sim, 4), label_score, -length)
                            if best_fuzzy is None or cand_key > (best_fuzzy[0], best_fuzzy[1], best_fuzzy[2]):
                                best_fuzzy = (round(sim, 4), label_score, -length, span)

        if best_fuzzy is None:
            continue
        chosen_span = best_fuzzy[3]
        if len(chosen_span) == 1:
            box = chosen_span[0]
            box.fieldKey = key
            box.mapping = "unique"
            used_single_ids.add(box.id)
        else:
            min_conf = min(b.confidence for b in chosen_span)
            union_text = " ".join(b.text for b in chosen_span)
            fuzzy_unions.append(
                OcrBoundingBox(
                    id=f"uf_{chosen_span[0].page}_{key}",
                    source="measured",
                    coordinateSpace="normalized-top-left",
                    rotation=chosen_span[0].rotation,
                    fieldKey=key,
                    page=chosen_span[0].page,
                    text=union_text,
                    bbox=union_bbox(chosen_span),
                    confidence=round(max(min_conf, 0.78), 4),
                    needsReview=False,
                    mapping="unique",
                )
            )
            for b in chosen_span:
                used_single_ids.add(b.id)
        mapped_keys.add(key)

    if fuzzy_unions:
        boxes.extend(fuzzy_unions)
    return boxes


def compute_field_confidences(
    boxes: list[OcrBoundingBox],
    fields: dict[str, Any],
    default_conf: float,
    inferred_fields: set[str] | None = None,
    vlm_verified_fields: set[str] | None = None,
) -> dict[str, float]:
    per_field: dict[str, list[float]] = {}
    mapped_unique: set[str] = set()
    for box in boxes:
        if box.fieldKey in CORE_FIELD_KEYS:
            per_field.setdefault(box.fieldKey, []).append(box.confidence)
            if box.mapping == "unique":
                mapped_unique.add(box.fieldKey)
    result: dict[str, float] = {}
    inferred = inferred_fields or set()
    vlm_verified = vlm_verified_fields or set()
    for key in CORE_FIELD_KEYS:
        if fields.get(key) in (None, ""):
            continue
        if key in vlm_verified:
            result[key] = 0.90 if key in mapped_unique else 0.86
        elif key in inferred:
            result[key] = INFERRED_FIELD_CONFIDENCE
        elif key in per_field:
            result[key] = round(min(per_field[key]), 4)
        else:
            result[key] = round(default_conf, 4)
    return result


def synthesize_fallback_boxes(fields: dict[str, Any]) -> list[OcrBoundingBox]:
    boxes: list[OcrBoundingBox] = []
    idx = 1
    for k in ("invoiceNumber", "sellerTaxCode", "sellerBankAccount", "totalVnd"):
        if k in fields and fields[k] not in (None, ""):
            boxes.append(
                OcrBoundingBox(
                    id=f"p1_b{idx}",
                    source="synthetic",
                    fieldKey=k,
                    page=1,
                    text=str(fields[k]),
                    bbox=(0.1, round(0.15 + idx * 0.08, 3), 0.35, 0.045),
                    confidence=0.72,
                    needsReview=True,
                )
            )
            idx += 1
    return boxes


def count_mapped_bbox_fields(boxes: list[OcrBoundingBox]) -> int:
    return len({b.fieldKey for b in boxes if b.fieldKey in CORE_FIELD_KEYS and b.mapping == "unique"})
