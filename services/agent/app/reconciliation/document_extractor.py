from __future__ import annotations

import base64
import copy
import hashlib
import io
import os
import re
import shutil
import threading
import time
import unicodedata
from collections import OrderedDict
from functools import lru_cache
from typing import Any

import pdfplumber
import pymupdf as fitz
import pytesseract
from PIL import Image
from pytesseract import Output, TesseractNotFoundError

from .bbox_mapper import (
    assign_field_keys_to_boxes as _assign_field_keys_to_boxes,
    compute_field_confidences as _compute_field_confidences,
    count_mapped_bbox_fields as _count_mapped_bbox_fields,
    normalize_box as _normalize_box,
    synthesize_fallback_boxes as _synthesize_fallback_boxes,
)
from .expense_matcher import _validate_vn_mst
from .field_parsers import (
    CORE_FIELD_KEYS,
    INFERRED_FIELD_CONFIDENCE,
    LEGAL_VN_VAT_RATES,
    LOW_CONFIDENCE_THRESHOLD,
    REGEX_LOCK_CONFIDENCE,
    apply_safe_vat_inference as _apply_safe_vat_inference,
    clean_ocr_digits as _clean_ocr_digits,
    count_found_core_fields as _count_found_core_fields,
    missing_or_low_confidence_keys as _missing_or_low_confidence_keys,
    normalize_spaced_tax_code as _normalize_spaced_tax_code,
    normalize_vn_date as _normalize_vn_date,
    parse_invoice_text_fields,
    post_validate_llm_value as _post_validate_llm_value,
    strip_accents as _strip_accents,
)
from .image_preprocess import (
    MAX_ALLOWED_IMAGE_PIXELS,
    build_focused_vlm_crops as _build_focused_vlm_crops,
    downscale_image_for_vlm as _downscale_image_for_vlm,
    enhance_blurry_image as _enhance_blurry_image,
    make_thumbnail as _make_thumbnail,
    preprocess_for_tesseract as _preprocess_for_tesseract,
)
from .llm_client import default_llm_client
from .models import (
    ExtractDocumentRequest,
    ExtractDocumentResponse,
    LineItem,
    OcrBoundingBox,
)
from .telemetry import default_telemetry
from .xml_parser import _parse_int_vnd, _parse_number, parse_vn_einvoice_xml

Image.MAX_IMAGE_PIXELS = 40_000_000

MAX_SCAN_PDF_PAGES = 4
EXTRACTION_CACHE_TTL_SEC = 300.0
EXTRACTION_CACHE_MAX_SIZE = 128

_cache_lock = threading.Lock()
_extraction_cache: OrderedDict[tuple[str, str], tuple[float, ExtractDocumentResponse]] = OrderedDict()

__all__ = [
    "CORE_FIELD_KEYS",
    "LOW_CONFIDENCE_THRESHOLD",
    "REGEX_LOCK_CONFIDENCE",
    "INFERRED_FIELD_CONFIDENCE",
    "LEGAL_VN_VAT_RATES",
    "MAX_ALLOWED_IMAGE_PIXELS",
    "clear_extraction_cache",
    "get_extraction_cache_size",
    "resolve_tesseract_cmd",
    "get_tesseract_status",
    "parse_invoice_text_fields",
    "extract_document",
    "_apply_safe_vat_inference",
    "_assign_field_keys_to_boxes",
    "_clean_ocr_digits",
    "_compute_field_confidences",
    "_count_found_core_fields",
    "_count_mapped_bbox_fields",
    "_downscale_image_for_vlm",
    "_enhance_blurry_image",
    "_missing_or_low_confidence_keys",
    "_normalize_box",
    "_normalize_spaced_tax_code",
    "_normalize_vn_date",
    "_post_validate_llm_value",
    "_preprocess_for_tesseract",
    "_strip_accents",
    "_synthesize_fallback_boxes",
]


def clear_extraction_cache() -> None:
    with _cache_lock:
        _extraction_cache.clear()


def get_extraction_cache_size() -> int:
    now = time.monotonic()
    with _cache_lock:
        expired = [k for k, (exp, _) in _extraction_cache.items() if exp <= now]
        for k in expired:
            _extraction_cache.pop(k, None)
        return len(_extraction_cache)


def _cache_get(key: tuple[str, str]) -> ExtractDocumentResponse | None:
    now = time.monotonic()
    with _cache_lock:
        item = _extraction_cache.get(key)
        if item is None:
            return None
        expires_at, response = item
        if expires_at <= now:
            _extraction_cache.pop(key, None)
            return None
        _extraction_cache.move_to_end(key)
        return copy.deepcopy(response)


def _cache_set(key: tuple[str, str], response: ExtractDocumentResponse) -> None:
    expires_at = time.monotonic() + EXTRACTION_CACHE_TTL_SEC
    with _cache_lock:
        _extraction_cache[key] = (expires_at, copy.deepcopy(response))
        _extraction_cache.move_to_end(key)
        while len(_extraction_cache) > EXTRACTION_CACHE_MAX_SIZE:
            _extraction_cache.popitem(last=False)


def resolve_tesseract_cmd() -> str | None:
    env_cmd = os.getenv("TESSERACT_CMD", "").strip()
    if env_cmd and os.path.isfile(env_cmd):
        pytesseract.pytesseract.tesseract_cmd = env_cmd
        return env_cmd
    which_cmd = shutil.which("tesseract")
    if which_cmd:
        pytesseract.pytesseract.tesseract_cmd = which_cmd
        return which_cmd
    win_default = r"C:\Program Files\Tesseract-OCR\tesseract.exe"
    if os.path.isfile(win_default):
        pytesseract.pytesseract.tesseract_cmd = win_default
        return win_default
    return None


@lru_cache(maxsize=1)
def get_tesseract_status() -> tuple[bool, list[str]]:
    cmd = resolve_tesseract_cmd()
    if not cmd:
        return False, []
    try:
        langs = pytesseract.get_languages(config="")
        return True, sorted(langs)
    except Exception:
        return True, []


def _choose_tesseract_lang() -> str:
    available, langs = get_tesseract_status()
    if not available:
        return "vie+eng"
    if "vie" in langs and "eng" in langs:
        return "vie+eng"
    if "vie" in langs:
        return "vie"
    if "eng" in langs:
        return "eng"
    return "vie+eng"


def _detect_osd_rotation(prepared: Image.Image) -> int:
    """Runs fast OSD on a 900px grayscale thumbnail; returns clockwise rotation (90/180/270) or 0."""
    try:
        thumb = _make_thumbnail(prepared, max_dim=900)
        osd = pytesseract.image_to_osd(thumb, output_type=Output.DICT, timeout=3)
        deg = int(osd.get("rotate", 0) or 0)
        conf = float(osd.get("orientation_conf", 0.0) or 0.0)
        if deg in (90, 180, 270) and conf >= 0.8:
            return deg
        return 0
    except Exception:
        return 0


def _extract_tesseract_pass(
    prepared: Image.Image,
    *,
    lang: str,
    config: str,
    page: int,
    timeout: int = 6,
) -> tuple[str, list[OcrBoundingBox]]:
    width, height = prepared.size
    data = pytesseract.image_to_data(prepared, lang=lang, config=config, output_type=Output.DICT, timeout=timeout)
    boxes: list[OcrBoundingBox] = []
    n = len(data.get("text", []))
    block_nums = data.get("block_num")
    par_nums = data.get("par_num")
    line_nums = data.get("line_num")
    has_line_structure = (
        isinstance(block_nums, list)
        and isinstance(par_nums, list)
        and isinstance(line_nums, list)
        and len(block_nums) == n
        and len(par_nums) == n
        and len(line_nums) == n
    )

    lines_map: dict[tuple[int, int, int], list[str]] = {}
    line_order: list[tuple[int, int, int]] = []
    flat_words: list[str] = []

    for i in range(n):
        word = (data["text"][i] or "").strip()
        if not word:
            continue
        raw_conf = data["conf"][i]
        try:
            conf_float = float(raw_conf)
        except (TypeError, ValueError):
            conf_float = -1.0
        if conf_float < 0:
            continue
        conf = max(0.0, min(1.0, round(conf_float / 100.0, 4)))
        left = float(data["left"][i])
        top = float(data["top"][i])
        bw = float(data["width"][i])
        bh = float(data["height"][i])

        if has_line_structure:
            key = (int(block_nums[i]), int(par_nums[i]), int(line_nums[i]))
            if key not in lines_map:
                lines_map[key] = []
                line_order.append(key)
            lines_map[key].append(word)
        else:
            flat_words.append(word)

        boxes.append(
            OcrBoundingBox(
                id=f"p{page}_b{len(boxes) + 1}",
                source="measured",
                coordinateSpace="normalized-top-left",
                rotation=0,
                fieldKey="token",
                page=page,
                text=word,
                bbox=_normalize_box(left, top, bw, bh, width, height),
                confidence=conf,
                needsReview=conf < LOW_CONFIDENCE_THRESHOLD,
            )
        )

    joined_text = "\n".join(" ".join(lines_map[key]) for key in line_order) if has_line_structure else " ".join(flat_words)
    return joined_text, boxes


def _ocr_image_with_pytesseract(
    image: Image.Image,
    *,
    page: int = 1,
) -> tuple[str, list[OcrBoundingBox], list[str]]:
    """Preprocessed Tesseract OCR (--oem 3 --psm 6), primary-first with thumbnail OSD & full-res rotation fallback."""
    warnings: list[str] = []
    resolve_tesseract_cmd()
    lang = _choose_tesseract_lang()
    deadline = time.monotonic() + 12.5
    try:
        prepared, prep_warnings = _preprocess_for_tesseract(image)
        warnings.extend(prep_warnings)
    except Image.DecompressionBombError:
        warnings.append("IMAGE_BOMB_BLOCKED: Kích thước ảnh giải nén vượt ngưỡng bảo mật 40MP.")
        return "", [], warnings

    active_image = prepared
    try:
        text_primary, boxes_primary = _extract_tesseract_pass(
            prepared, lang=lang, config="--oem 3 --psm 6", page=page, timeout=6
        )
    except TesseractNotFoundError:
        warnings.append(
            "TESSERACT_UNAVAILABLE: Không tìm thấy binary tesseract OCR cục bộ; cần cài đặt tesseract hoặc bật VLM."
        )
        return "", [], warnings
    except Exception as err:
        warnings.append(f"TESSERACT_OCR_WARNING: {err}")
        return "", [], warnings

    best_text, best_boxes = text_primary, boxes_primary
    fields_primary, _ = parse_invoice_text_fields(text_primary)
    best_found = _count_found_core_fields(fields_primary)

    # Fast early exit when upright scan succeeds cleanly on primary pass (>= 6 core fields).
    if best_found >= 6:
        return best_text, best_boxes, warnings

    # Run thumbnail OSD and full-resolution rotation fallback ONLY when primary pass is weak (< 3 fields).
    if best_found < 3 and time.monotonic() < deadline - 1.8:
        osd_deg = _detect_osd_rotation(_make_thumbnail(prepared, max_dim=900))
        candidates: list[int] = []
        if osd_deg in (90, 180, 270):
            candidates.append(osd_deg)
        for fallback_deg in (180, 90, 270):
            if fallback_deg not in candidates:
                candidates.append(fallback_deg)
        for deg in candidates:
            if time.monotonic() >= deadline - 1.2:
                break
            try:
                rotated = prepared.rotate(-deg, expand=True)
                rem_timeout = max(2, min(5, int(deadline - time.monotonic())))
                r_text, r_boxes = _extract_tesseract_pass(
                    rotated, lang=lang, config="--oem 3 --psm 6", page=page, timeout=rem_timeout
                )
                r_fields, _ = parse_invoice_text_fields(r_text)
                r_found = _count_found_core_fields(r_fields)
                if r_found > best_found or (r_found == best_found and len(r_boxes) > len(best_boxes) + 8):
                    active_image = rotated
                    best_text, best_boxes, best_found = r_text, r_boxes, r_found
                    if r_found >= 4:
                        warnings.append(f"AUTO_ROTATED_{deg}: Đã tự động xoay ảnh {deg}° để tối ưu OCR.")
                        break
            except Exception:
                continue

    # Adaptive blur/low-contrast enhancement pass when still weak (< 3 core fields).
    if best_found < 3 and time.monotonic() < deadline - 1.0:
        try:
            blur_enhanced = _enhance_blurry_image(active_image)
            rem_timeout = max(2, min(4, int(deadline - time.monotonic())))
            b_text, b_boxes = _extract_tesseract_pass(
                blur_enhanced, lang=lang, config="--oem 3 --psm 6", page=page, timeout=rem_timeout
            )
            b_fields, _ = parse_invoice_text_fields(b_text)
            b_found = _count_found_core_fields(b_fields)
            if b_found > best_found or (b_found == best_found and len(b_boxes) > len(best_boxes) + 4):
                best_text, best_boxes, best_found = b_text, b_boxes, b_found
                warnings.append("BLUR_ENHANCED: Đã khử nhiễu và tăng tương phản ảnh mờ trước khi OCR.")
        except Exception:
            pass

    # Retry once with --psm 4 if sparse or <= 5 core fields missing and time permits.
    if (len(best_boxes) < 12 or best_found <= 5) and time.monotonic() < deadline - 1.0:
        try:
            rem_timeout = max(2, min(4, int(deadline - time.monotonic())))
            text_alt, boxes_alt = _extract_tesseract_pass(
                active_image, lang=lang, config="--oem 3 --psm 4", page=page, timeout=rem_timeout
            )
            fields_alt, _ = parse_invoice_text_fields(text_alt)
            alt_found = _count_found_core_fields(fields_alt)
            if alt_found > best_found or (alt_found == best_found and len(boxes_alt) > len(best_boxes)):
                return text_alt, boxes_alt, warnings
        except Exception:
            pass

    return best_text, best_boxes, warnings


def _audit_extracted_fields(fields: dict[str, Any]) -> list[str]:
    """Deterministic auditor checking missing core fields, MST Mod-11, VAT math & date plausibility."""
    issues: list[str] = []
    for key in CORE_FIELD_KEYS:
        val = fields.get(key)
        if key in ("subtotalVnd", "totalVnd"):
            if val is None or (isinstance(val, (int, float)) and val <= 0):
                issues.append(f"Thiếu hoặc bằng 0 trường bắt buộc '{key}'.")
        elif key == "vatAmountVnd":
            if val is None:
                issues.append("Thiếu trường 'vatAmountVnd'.")
        elif not str(val or "").strip():
            issues.append(f"Thiếu trường bắt buộc '{key}'.")

    seller_mst = str(fields.get("sellerTaxCode") or "").strip()
    if seller_mst and not _validate_vn_mst(seller_mst):
        issues.append(f"MST bên bán '{seller_mst}' sai chữ số kiểm tra Mod-11.")

    buyer_mst = str(fields.get("buyerTaxCode") or "").strip()
    if buyer_mst and not _validate_vn_mst(buyer_mst):
        issues.append(f"MST bên mua '{buyer_mst}' sai chữ số kiểm tra Mod-11.")

    issue_date = str(fields.get("issueDate") or "").strip()
    if issue_date:
        m_dt = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", issue_date)
        if not m_dt:
            issues.append(f"Ngày lập '{issue_date}' chưa đúng chuẩn YYYY-MM-DD.")
        else:
            yr, mo, dy = int(m_dt.group(1)), int(m_dt.group(2)), int(m_dt.group(3))
            if not (2015 <= yr <= 2035 and 1 <= mo <= 12 and 1 <= dy <= 31):
                issues.append(f"Ngày lập '{issue_date}' không hợp lý.")

    sub = fields.get("subtotalVnd")
    vat = fields.get("vatAmountVnd")
    tot = fields.get("totalVnd")
    disc = int(fields.get("discountVnd") or 0)
    fee = int(fields.get("feeVnd") or 0)
    if isinstance(sub, (int, float)) and isinstance(vat, (int, float)) and isinstance(tot, (int, float)) and tot > 0:
        if abs((sub - disc + fee + vat) - tot) > 2 and abs((sub + vat) - tot) > 2:
            issues.append(
                f"Sai công thức VAT: tiền trước thuế ({int(sub)}) - chiết khấu ({disc}) + phí ({fee}) + VAT ({int(vat)}) != tổng thanh toán ({int(tot)})."
            )
    return issues


def _merge_vlm_payload(
    existing_fields: dict[str, Any],
    parsed: dict[str, Any],
    field_confidences: dict[str, float],
    target_keys: list[str],
    *,
    force_overwrite: bool = False,
) -> tuple[dict[str, Any], list[LineItem] | None, set[str]]:
    merged = dict(existing_fields)
    verified: set[str] = set()
    all_keys = (
        "invoiceNumber",
        "invoiceSeries",
        "issueDate",
        "sellerName",
        "sellerTaxCode",
        "buyerName",
        "buyerTaxCode",
        "sellerBankAccount",
        "sellerBankName",
        "currency",
        "subtotalVnd",
        "discountVnd",
        "feeVnd",
        "vatRate",
        "vatAmountVnd",
        "totalVnd",
    )
    for k in all_keys:
        if not force_overwrite and merged.get(k) not in (None, "") and field_confidences.get(k, 0.0) >= REGEX_LOCK_CONFIDENCE:
            continue
        if not force_overwrite and k not in target_keys and merged.get(k) not in (None, ""):
            continue
        validated = _post_validate_llm_value(k, parsed.get(k))
        if validated is None:
            continue
        if k in ("sellerTaxCode", "buyerTaxCode") and merged.get(k):
            if _validate_vn_mst(str(merged[k])) and not _validate_vn_mst(str(validated)):
                continue
        merged[k] = validated
        if k in CORE_FIELD_KEYS:
            verified.add(k)

    if merged.get("sellerTaxCode"):
        merged["vendorTaxCode"] = merged["sellerTaxCode"]

    parsed_lines: list[LineItem] | None = None
    raw_lines = parsed.get("lineItems")
    if isinstance(raw_lines, list) and raw_lines:
        items: list[LineItem] = []
        for idx, item in enumerate(raw_lines, start=1):
            if not isinstance(item, dict):
                continue
            try:
                qty = float(item.get("quantity", 1))
                price = int(round(float(str(item.get("unitPriceVnd", 0)).replace(",", "").replace(" ", ""))))
                total = int(round(float(str(item.get("lineTotalVnd", round(qty * price))).replace(",", "").replace(" ", ""))))
                vr = float(item.get("vatRate", merged.get("vatRate", 10.0)))
                items.append(
                    LineItem(
                        lineNo=int(item.get("lineNo", idx)),
                        description=str(item.get("description", f"Dòng {idx}")).strip() or f"Dòng {idx}",
                        unit=str(item.get("unit", "cái")).strip() or "cái",
                        quantity=qty,
                        unitPriceVnd=max(0, price),
                        vatRate=max(0.0, min(100.0, vr)),
                        vatAmountVnd=int(round(max(0, total) * max(0.0, min(100.0, vr)) / 100.0)),
                        lineTotalVnd=max(0, total),
                        confidence=0.9,
                    )
                )
            except Exception:
                continue
        if items:
            parsed_lines = items

    return merged, parsed_lines, verified


def _run_verify_and_repair_vlm(
    *,
    raw_text: str,
    existing_fields: dict[str, Any],
    field_confidences: dict[str, float],
    missing_or_low_keys: list[str],
    image_base64: str | None = None,
    image_mime: str = "image/png",
    crop_images: list[tuple[str, str, str]] | None = None,
    rescue_blur: bool = False,
    force_vlm: bool = False,
) -> tuple[dict[str, Any], list[LineItem] | None, str | None, set[str], dict[str, Any]]:
    """2-round Verify-and-Repair VLM Agent: primary extraction -> deterministic audit -> escalated repair."""
    meta: dict[str, Any] = {
        "model": "",
        "modelsUsed": [],
        "repairRounds": 0,
        "repairImproved": False,
        "promptTokens": 0,
        "completionTokens": 0,
    }
    if not default_llm_client.is_live_configured():
        return existing_fields, None, None, set(), meta

    target_keys = list(CORE_FIELD_KEYS) if force_vlm else missing_or_low_keys
    if not target_keys and not force_vlm:
        return existing_fields, None, None, set(), meta

    target_csv = ", ".join(
        list(dict.fromkeys([*target_keys, "sellerName", "buyerName", "sellerBankAccount", "sellerBankName", "lineItems"]))
    )
    sys_r1 = (
        "Bạn là chuyên gia trích xuất hóa đơn GTGT Việt Nam (chuẩn NĐ123/TT78). "
        "Hãy đọc TRỰC TIẾP TỪ ẢNH (ưu tiên thị giác nếu OCR bị nhiễu/nếp gấp/mờ). "
        f"Trả về JSON duy nhất chứa các khóa: {target_csv}. "
        "Quy tắc: issueDate='YYYY-MM-DD'; MST gồm đúng 10 hoặc 10-3 chữ số; "
        "subtotalVnd/vatAmountVnd/totalVnd/discountVnd/feeVnd là số nguyên VND >= 0; "
        "lineItems là mảng [{lineNo, description, unit, quantity, unitPriceVnd, vatRate, lineTotalVnd}]. "
        "Không bịa giá trị nếu thực sự không thể đọc."
    )
    user_r1 = (
        f"Các trường cần trích xuất/kiểm chứng: {', '.join(target_keys)}\n"
        f"Kết quả OCR sơ bộ: {existing_fields}\n\n"
        f"Văn bản OCR thô:\n{raw_text[:4000]}"
    )

    r1 = default_llm_client.chat_json_with_meta(
        system_prompt=sys_r1,
        user_prompt=user_r1,
        image_base64=image_base64,
        image_mime=image_mime,
        image_detail="high",
        tier="primary",
        reasoning_effort="low",
        max_tokens=2600,
        timeout_seconds=24.0 if (rescue_blur or force_vlm or image_base64) else 12.0,
        budget_seconds=28.0 if (rescue_blur or force_vlm or image_base64) else 15.0,
    )
    if r1.model:
        meta["model"] = r1.model
        meta["modelsUsed"].append(r1.model)
    meta["promptTokens"] += r1.prompt_tokens
    meta["completionTokens"] += r1.completion_tokens

    merged = dict(existing_fields)
    verified: set[str] = set()
    lines_out: list[LineItem] | None = None
    provider_used: str | None = None

    if r1.parsed:
        meta["repairRounds"] = 1
        provider_used = r1.provider
        audit_before = _audit_extracted_fields(existing_fields)
        cand_r1, r1_lines, r1_verified = _merge_vlm_payload(
            existing_fields,
            r1.parsed,
            field_confidences,
            target_keys,
            force_overwrite=force_vlm,
        )
        audit_cand_r1 = _audit_extracted_fields(cand_r1)
        if len(audit_cand_r1) > len(audit_before):
            # Guard against hijacked/degraded forceVlm R1 overwriting valid locked fields.
            safe_r1, safe_lines, safe_verified = _merge_vlm_payload(
                existing_fields,
                r1.parsed,
                field_confidences,
                target_keys,
                force_overwrite=False,
            )
            if len(_audit_extracted_fields(safe_r1)) <= len(audit_before):
                merged = safe_r1
                verified.update(safe_verified)
                if safe_lines:
                    lines_out = safe_lines
        else:
            merged = cand_r1
            verified.update(r1_verified)
            if r1_lines:
                lines_out = r1_lines

    # Deterministic Audit -> escalate to Round-2 Repair if issues remain
    audit_after_r1 = _audit_extracted_fields(merged)
    if audit_after_r1 and (image_base64 or raw_text.strip()):
        sys_r2 = (
            "Bạn là AI Kiểm toán sửa lỗi hóa đơn B2B Việt Nam (Vòng 2 Verify-and-Repair). "
            "Phân tích kỹ ảnh gốc và các ảnh phóng to vùng Header/Tổng tiền để sửa TRIỆT ĐỂ các lỗi kiểm toán bên dưới. "
            "Đảm bảo công thức: subtotalVnd - discountVnd + feeVnd + vatAmountVnd == totalVnd và MST đúng Mod-11. "
            "Trả về JSON duy nhất với đầy đủ 8 trường lõi + sellerName, buyerName, sellerBankAccount, sellerBankName, lineItems."
        )
        issues_bullet = "\n".join(f"- {it}" for it in audit_after_r1)
        user_r2 = (
            f"CÁC LỖI KIỂM TOÁN CẦN SỬA:\n{issues_bullet}\n\n"
            f"Dữ liệu sau Vòng 1:\n{merged}\n\n"
            f"Văn bản OCR:\n{raw_text[:2800]}"
        )
        r2 = default_llm_client.chat_json_with_meta(
            system_prompt=sys_r2,
            user_prompt=user_r2,
            image_base64=image_base64,
            image_mime=image_mime,
            extra_images=crop_images,
            image_detail="high",
            tier="repair",
            reasoning_effort="low",
            max_tokens=3000,
            timeout_seconds=24.0,
            budget_seconds=28.0,
        )
        meta["repairRounds"] = 2
        if r2.model:
            meta["model"] = r2.model
            meta["modelsUsed"].append(r2.model)
        meta["promptTokens"] += r2.prompt_tokens
        meta["completionTokens"] += r2.completion_tokens

        if r2.parsed:
            provider_used = r2.provider or provider_used
            cand_merged, r2_lines, r2_verified = _merge_vlm_payload(
                merged,
                r2.parsed,
                field_confidences,
                list(CORE_FIELD_KEYS),
                force_overwrite=True,
            )
            audit_after_r2 = _audit_extracted_fields(cand_merged)
            # Accept repair strictly if it reduces or preserves error count (preferring resolved errors)
            if len(audit_after_r2) <= len(audit_after_r1):
                if len(audit_after_r2) < len(audit_after_r1):
                    meta["repairImproved"] = True
                merged = cand_merged
                verified.update(r2_verified)
                if r2_lines:
                    lines_out = r2_lines

    return merged, lines_out, provider_used, verified, meta


def _llm_normalize_fields(
    *,
    raw_text: str,
    existing_fields: dict[str, Any],
    field_confidences: dict[str, float],
    missing_or_low_keys: list[str],
    image_base64: str | None = None,
    image_mime: str = "image/png",
    rescue_blur: bool = False,
) -> tuple[dict[str, Any], list[LineItem] | None, str | None]:
    """Backward-compatible wrapper around the Verify-and-Repair VLM agent."""
    merged, lines, provider, _verified, _meta = _run_verify_and_repair_vlm(
        raw_text=raw_text,
        existing_fields=existing_fields,
        field_confidences=field_confidences,
        missing_or_low_keys=missing_or_low_keys,
        image_base64=image_base64,
        image_mime=image_mime,
        rescue_blur=rescue_blur,
    )
    return merged, lines, provider


def _calibrated_overall_confidence(
    field_confidences: dict[str, float],
    fallback_avg_conf: float,
) -> float:
    vals = [v for k, v in field_confidences.items() if k in CORE_FIELD_KEYS and v > 0]
    if vals:
        return round(sum(vals) / len(vals), 4)
    return round(fallback_avg_conf, 4)


def _needs_llm_enrichment(
    fields: dict[str, Any],
    field_confidences: dict[str, float],
) -> bool:
    return len(_missing_or_low_confidence_keys(fields, field_confidences)) > 0


def _record_and_return(
    req: ExtractDocumentRequest,
    response: ExtractDocumentResponse,
    *,
    fmt: str,
    started_at: float,
    cache_hit: bool,
    smart_skipped: bool,
    llm_called: bool,
    llm_succeeded: bool,
    llm_meta: dict[str, Any] | None = None,
) -> ExtractDocumentResponse:
    latency_ms = (time.perf_counter() - started_at) * 1000.0
    lm = llm_meta or {}
    default_telemetry.record_extraction(
        filename=req.filename,
        doc_type=req.docType,
        fmt=fmt,
        provider=response.extractionProvider,
        latency_ms=latency_ms,
        cache_hit=cache_hit,
        smart_skipped=smart_skipped,
        fields_extracted=_count_found_core_fields(response.ocrFields),
        fields_mapped_bbox=_count_mapped_bbox_fields(response.boundingBoxes),
        overall_confidence=response.overallConfidence,
        warnings_count=len(response.warnings),
        llm_called=llm_called,
        llm_succeeded=llm_succeeded,
        model=str(lm.get("model") or ""),
        models_used=list(lm.get("modelsUsed") or []),
        repair_rounds=int(lm.get("repairRounds") or 0),
        repair_improved=bool(lm.get("repairImproved") or False),
        prompt_tokens=int(lm.get("promptTokens") or 0),
        completion_tokens=int(lm.get("completionTokens") or 0),
        force_vlm=bool(req.forceVlm),
    )
    return response


def extract_document(
    req: ExtractDocumentRequest,
    *,
    use_cache: bool = True,
) -> ExtractDocumentResponse:
    """Hybrid document extractor across XML, Vector PDF, Scanned PDF, and PNG/JPG images."""
    started_at = time.perf_counter()
    force_vlm = bool(getattr(req, "forceVlm", False))
    try:
        raw_bytes = base64.b64decode(req.contentBase64, validate=False)
    except Exception as err:
        default_telemetry.record_extraction_error()
        raise ValueError(f"Invalid base64 payload: {err}") from err

    sha_key = (hashlib.sha256(raw_bytes).hexdigest(), req.docType)
    if use_cache and not force_vlm:
        cached = _cache_get(sha_key)
        if cached is not None:
            fmt_guess = (
                "xml"
                if "xml" in cached.extractionProvider
                else "pdf_vector"
                if "pdfplumber" in cached.extractionProvider
                else "pdf_scan"
                if "pymupdf" in cached.extractionProvider
                else "image"
            )
            return _record_and_return(
                req,
                cached,
                fmt=fmt_guess,
                started_at=started_at,
                cache_hit=True,
                smart_skipped=True,
                llm_called=False,
                llm_succeeded=False,
            )

    lower_name = req.filename.lower()
    lower_mime = req.mimeType.lower()

    # 1. XML NĐ123/TT78
    if req.docType == "invoice_xml" or lower_name.endswith(".xml") or "xml" in lower_mime:
        xml_fields = parse_vn_einvoice_xml(raw_bytes)
        ocr_fields: dict[str, Any] = {
            "invoiceNumber": xml_fields.invoiceNumber,
            "invoiceSeries": xml_fields.invoiceSeries,
            "templateCode": xml_fields.templateCode,
            "taxAuthorityCode": xml_fields.taxAuthorityCode,
            "issueDate": xml_fields.issueDate,
            "sellerName": xml_fields.sellerName,
            "sellerTaxCode": xml_fields.sellerTaxCode,
            "vendorTaxCode": xml_fields.sellerTaxCode,
            "buyerName": xml_fields.buyerName,
            "buyerTaxCode": xml_fields.buyerTaxCode,
            "sellerBankAccount": xml_fields.sellerBankAccount,
            "sellerBankName": xml_fields.sellerBankName,
            "currency": xml_fields.currency,
            "subtotalVnd": xml_fields.subtotalVnd,
            "discountVnd": xml_fields.discountVnd,
            "feeVnd": xml_fields.feeVnd,
            "vatRate": xml_fields.vatRate,
            "vatAmountVnd": xml_fields.vatAmountVnd,
            "totalVnd": xml_fields.totalVnd,
        }
        field_confidences = {k: 1.0 for k in CORE_FIELD_KEYS if ocr_fields.get(k) not in (None, "")}
        signature_details = {
            "sellerSigned": xml_fields.signatureSellerSigned,
            "cqtSigned": xml_fields.signatureCqtSigned,
            "signatureValid": xml_fields.signatureValid,
            "subject": xml_fields.signatureSubject,
            "digestVerified": xml_fields.signatureDigestVerified,
        }
        warnings: list[str] = []
        if not xml_fields.hasDigitalSignature:
            warnings.append("XML thiếu chữ ký số <DSCKS>.")
        if not xml_fields.vatFormulaValid:
            warnings.append("Công thức tính thuế GTGT trên XML không khớp trong dung sai ±2 VND.")
        response = ExtractDocumentResponse(
            docType=req.docType,
            extractionProvider="xml_nd123_parser",
            rawText=raw_bytes.decode("utf-8", errors="replace"),
            ocrFields=ocr_fields,
            fieldConfidences=field_confidences,
            signatureDetails=signature_details,
            boundingBoxes=[],
            xmlParsedFields=xml_fields,
            lineItems=xml_fields.lineItems,
            overallConfidence=1.0,
            warnings=warnings,
        )
        if use_cache:
            _cache_set(sha_key, response)
        return _record_and_return(
            req,
            response,
            fmt="xml",
            started_at=started_at,
            cache_hit=False,
            smart_skipped=True,
            llm_called=False,
            llm_succeeded=False,
        )

    # 2. PDF (Vector vs Scanned)
    if lower_name.endswith(".pdf") or "pdf" in lower_mime or req.docType in ("invoice_pdf", "po_pdf", "grn_pdf"):
        warnings = []
        vector_text_parts: list[str] = []
        vector_boxes: list[OcrBoundingBox] = []
        table_lines: list[LineItem] = []

        with pdfplumber.open(io.BytesIO(raw_bytes)) as pdf:
            for page_idx, page in enumerate(pdf.pages, start=1):
                txt = page.extract_text() or ""
                if txt.strip():
                    vector_text_parts.append(txt)
                pw = float(page.width or 595.0)
                ph = float(page.height or 842.0)
                for word_obj in page.extract_words() or []:
                    wtxt = str(word_obj.get("text", "")).strip()
                    if not wtxt:
                        continue
                    x0 = float(word_obj.get("x0", 0.0))
                    top = float(word_obj.get("top", 0.0))
                    x1 = float(word_obj.get("x1", x0 + 10.0))
                    bottom = float(word_obj.get("bottom", top + 10.0))
                    vector_boxes.append(
                        OcrBoundingBox(
                            id=f"p{page_idx}_b{len(vector_boxes) + 1}",
                            source="measured",
                            coordinateSpace="normalized-top-left",
                            rotation=int(page.rotation or 0),
                            fieldKey="token",
                            page=page_idx,
                            text=wtxt,
                            bbox=_normalize_box(x0, top, max(1.0, x1 - x0), max(1.0, bottom - top), pw, ph),
                            confidence=0.95,
                            needsReview=False,
                        )
                    )
                for table in page.extract_tables() or []:
                    for row in table:
                        if not row or len(row) < 5:
                            continue
                        first_cell = str(row[0] or "").strip()
                        if not first_cell.isdigit():
                            continue
                        desc = str(row[1] or "").strip()
                        unit = str(row[2] or "cái").strip()
                        qty = _parse_number(str(row[3] or "1"), 1.0)
                        unit_price = _parse_int_vnd(str(row[4] or "0"), 0)
                        line_total = _parse_int_vnd(
                            str(row[5] or "") if len(row) > 5 else "",
                            int(round(qty * unit_price)),
                        )
                        table_lines.append(
                            LineItem(
                                lineNo=int(first_cell),
                                description=desc or f"Mục {first_cell}",
                                unit=unit or "cái",
                                quantity=qty,
                                unitPriceVnd=unit_price,
                                vatRate=10.0,
                                vatAmountVnd=int(round(line_total * 0.10)),
                                lineTotalVnd=line_total,
                                confidence=0.95,
                            )
                        )

        joined_vector = "\n".join(vector_text_parts).strip()
        if len(joined_vector) >= 20:
            fields, regex_lines = parse_invoice_text_fields(joined_vector)
            line_items = table_lines if table_lines else regex_lines
            inferred, inf_warnings = _apply_safe_vat_inference(fields, line_items)
            warnings.extend(inf_warnings)
            _assign_field_keys_to_boxes(vector_boxes, fields)
            field_confidences = _compute_field_confidences(vector_boxes, fields, 0.95, inferred)
            llm_provider: str | None = None
            llm_called = False
            llm_meta: dict[str, Any] = {}
            missing_keys = _missing_or_low_confidence_keys(fields, field_confidences)
            audit_issues = _audit_extracted_fields(fields)
            should_llm = force_vlm or len(missing_keys) > 0 or len(audit_issues) > 0
            smart_skipped = not should_llm
            if should_llm and default_llm_client.is_live_configured():
                llm_called = True
                fields, llm_lines, llm_provider, vlm_verified, llm_meta = _run_verify_and_repair_vlm(
                    raw_text=joined_vector,
                    existing_fields=fields,
                    field_confidences=field_confidences,
                    missing_or_low_keys=missing_keys or list(CORE_FIELD_KEYS),
                    force_vlm=force_vlm,
                )
                if llm_lines and not line_items:
                    line_items = llm_lines
                if llm_provider:
                    _assign_field_keys_to_boxes(vector_boxes, fields)
                    field_confidences = _compute_field_confidences(
                        vector_boxes, fields, 0.95, inferred, vlm_verified_fields=vlm_verified
                    )
            provider = f"pdfplumber_vector+{llm_provider}" if llm_provider else "pdfplumber_vector"
            response = ExtractDocumentResponse(
                docType=req.docType,
                extractionProvider=provider,
                rawText=joined_vector,
                ocrFields=fields,
                fieldConfidences=field_confidences,
                boundingBoxes=vector_boxes,
                xmlParsedFields=None,
                lineItems=line_items,
                overallConfidence=_calibrated_overall_confidence(field_confidences, 0.95),
                warnings=list(dict.fromkeys(warnings)),
            )
            if use_cache and not force_vlm:
                _cache_set(sha_key, response)
            return _record_and_return(
                req,
                response,
                fmt="pdf_vector",
                started_at=started_at,
                cache_hit=False,
                smart_skipped=smart_skipped,
                llm_called=llm_called,
                llm_succeeded=llm_provider is not None,
                llm_meta=llm_meta,
            )

        # Scanned PDF -> render pages at 280 DPI with early-stop once 8/8 core fields are confident
        ocr_texts: list[str] = []
        ocr_boxes: list[OcrBoundingBox] = []
        rendered_pages_bytes: list[bytes] = []
        with fitz.open(stream=raw_bytes, filetype="pdf") as doc:
            for page_idx, page in enumerate(doc, start=1):
                if page_idx > MAX_SCAN_PDF_PAGES:
                    warnings.append(f"PDF có nhiều hơn {MAX_SCAN_PDF_PAGES} trang; chỉ quét OCR {MAX_SCAN_PDF_PAGES} trang đầu.")
                    break
                pix = page.get_pixmap(dpi=280)
                img_bytes = pix.tobytes("png")
                rendered_pages_bytes.append(img_bytes)
                with Image.open(io.BytesIO(img_bytes)) as img:
                    ptxt, pboxes, pwarn = _ocr_image_with_pytesseract(img, page=page_idx)
                if ptxt:
                    ocr_texts.append(ptxt)
                ocr_boxes.extend(pboxes)
                warnings.extend(pwarn)

                partial_text = unicodedata.normalize("NFC", "\n".join(ocr_texts).strip())
                partial_fields, _ = parse_invoice_text_fields(partial_text)
                if _count_found_core_fields(partial_fields) == len(CORE_FIELD_KEYS):
                    partial_confs = _compute_field_confidences(ocr_boxes, partial_fields, 0.85)
                    if all(partial_confs.get(k, 0.0) >= LOW_CONFIDENCE_THRESHOLD for k in CORE_FIELD_KEYS):
                        break

        raw_text = unicodedata.normalize("NFC", "\n".join(ocr_texts).strip())
        fields, line_items = parse_invoice_text_fields(raw_text)
        inferred, inf_warnings = _apply_safe_vat_inference(fields, line_items)
        warnings.extend(inf_warnings)
        _assign_field_keys_to_boxes(ocr_boxes, fields)
        avg_conf = round(sum(b.confidence for b in ocr_boxes) / len(ocr_boxes), 4) if ocr_boxes else 0.0
        field_confidences = _compute_field_confidences(ocr_boxes, fields, avg_conf or 0.72, inferred)
        llm_provider = None
        llm_called = False
        llm_meta = {}
        vlm_verified: set[str] = set()
        missing_keys = _missing_or_low_confidence_keys(fields, field_confidences)
        audit_issues = _audit_extracted_fields(fields)
        any_below_vision_gate = any(field_confidences.get(k, 0.0) < 0.88 for k in CORE_FIELD_KEYS)
        should_llm = force_vlm or len(missing_keys) > 0 or len(audit_issues) > 0 or any_below_vision_gate
        smart_skipped = not should_llm
        if should_llm and default_llm_client.is_live_configured():
            llm_called = True
            rescue_blur = force_vlm or _count_found_core_fields(fields) < 5 or avg_conf < 0.80
            for idx_page, page_bytes in enumerate(rendered_pages_bytes):
                cur_missing = _missing_or_low_confidence_keys(fields, field_confidences)
                if idx_page > 0 and not cur_missing and not _audit_extracted_fields(fields):
                    break
                vlm_b64, vlm_mime = _downscale_image_for_vlm(
                    page_bytes,
                    fallback_mime="image/png",
                    max_dim=1800 if rescue_blur else 1600,
                    enhance_blur=rescue_blur,
                )
                crops = _build_focused_vlm_crops(page_bytes, max_dim=1600)
                fields, llm_lines, page_llm_provider, page_verified, page_meta = _run_verify_and_repair_vlm(
                    raw_text=raw_text,
                    existing_fields=fields,
                    field_confidences=field_confidences,
                    missing_or_low_keys=cur_missing or missing_keys or list(CORE_FIELD_KEYS),
                    image_base64=vlm_b64,
                    image_mime=vlm_mime,
                    crop_images=crops,
                    rescue_blur=rescue_blur,
                    force_vlm=force_vlm and idx_page == 0,
                )
                if page_llm_provider:
                    llm_provider = page_llm_provider
                vlm_verified.update(page_verified)
                if page_meta.get("model"):
                    llm_meta["model"] = page_meta["model"]
                llm_meta["modelsUsed"] = list(llm_meta.get("modelsUsed") or []) + list(page_meta.get("modelsUsed") or [])
                llm_meta["repairRounds"] = max(int(llm_meta.get("repairRounds") or 0), int(page_meta.get("repairRounds") or 0))
                llm_meta["repairImproved"] = bool(llm_meta.get("repairImproved") or page_meta.get("repairImproved"))
                llm_meta["promptTokens"] = int(llm_meta.get("promptTokens") or 0) + int(page_meta.get("promptTokens") or 0)
                llm_meta["completionTokens"] = int(llm_meta.get("completionTokens") or 0) + int(page_meta.get("completionTokens") or 0)
                if llm_lines and not line_items:
                    line_items = llm_lines
                _assign_field_keys_to_boxes(ocr_boxes, fields)
                field_confidences = _compute_field_confidences(
                    ocr_boxes, fields, avg_conf or 0.72, inferred, vlm_verified_fields=vlm_verified
                )
        if not ocr_boxes and fields:
            ocr_boxes = _synthesize_fallback_boxes(fields)
            _assign_field_keys_to_boxes(ocr_boxes, fields)
            field_confidences = _compute_field_confidences(
                ocr_boxes, fields, avg_conf or 0.72, inferred, vlm_verified_fields=vlm_verified
            )
        tesseract_missing = any("TESSERACT_UNAVAILABLE" in w for w in warnings)
        provider = (
            f"{'pymupdf_fallback' if tesseract_missing else 'pymupdf_tesseract_ocr'}+{llm_provider}"
            if llm_provider
            else ("pymupdf_tesseract_ocr" if not tesseract_missing and ocr_boxes else "pymupdf_fallback")
        )
        response = ExtractDocumentResponse(
            docType=req.docType,
            extractionProvider=provider,
            rawText=raw_text,
            ocrFields=fields,
            fieldConfidences=field_confidences,
            boundingBoxes=ocr_boxes,
            xmlParsedFields=None,
            lineItems=line_items,
            overallConfidence=_calibrated_overall_confidence(field_confidences, avg_conf),
            warnings=list(dict.fromkeys(warnings)),
        )
        if use_cache and not force_vlm:
            _cache_set(sha_key, response)
        return _record_and_return(
            req,
            response,
            fmt="pdf_scan",
            started_at=started_at,
            cache_hit=False,
            smart_skipped=smart_skipped,
            llm_called=llm_called,
            llm_succeeded=llm_provider is not None,
            llm_meta=llm_meta,
        )

    # 3. Raster Image (PNG / JPG)
    with Image.open(io.BytesIO(raw_bytes)) as img:
        raw_text, ocr_boxes, warnings = _ocr_image_with_pytesseract(img, page=1)

    raw_text = unicodedata.normalize("NFC", raw_text)
    fields, line_items = parse_invoice_text_fields(raw_text)
    inferred, inf_warnings = _apply_safe_vat_inference(fields, line_items)
    warnings.extend(inf_warnings)
    _assign_field_keys_to_boxes(ocr_boxes, fields)
    avg_conf = round(sum(b.confidence for b in ocr_boxes) / len(ocr_boxes), 4) if ocr_boxes else 0.0
    field_confidences = _compute_field_confidences(ocr_boxes, fields, avg_conf or 0.72, inferred)
    llm_provider = None
    llm_called = False
    llm_meta = {}
    vlm_verified = set()
    missing_keys = _missing_or_low_confidence_keys(fields, field_confidences)
    audit_issues = _audit_extracted_fields(fields)
    any_below_vision_gate = any(field_confidences.get(k, 0.0) < 0.88 for k in CORE_FIELD_KEYS)
    should_llm = force_vlm or len(missing_keys) > 0 or len(audit_issues) > 0 or any_below_vision_gate
    smart_skipped = not should_llm
    if should_llm and default_llm_client.is_live_configured():
        llm_called = True
        fallback_mime = req.mimeType if req.mimeType.startswith("image/") else "image/png"
        detected_rot = 0
        for w_item in warnings:
            m_rot = re.match(r"AUTO_ROTATED_(90|180|270):", w_item)
            if m_rot:
                detected_rot = int(m_rot.group(1))
                break
        rescue_blur = force_vlm or _count_found_core_fields(fields) < 5 or avg_conf < 0.80
        vlm_b64, vlm_mime = _downscale_image_for_vlm(
            raw_bytes,
            fallback_mime=fallback_mime,
            max_dim=1800 if rescue_blur else 1600,
            rotate_deg=detected_rot,
            enhance_blur=rescue_blur,
        )
        crops = _build_focused_vlm_crops(raw_bytes, rotate_deg=detected_rot, max_dim=1600)
        fields, llm_lines, llm_provider, vlm_verified, llm_meta = _run_verify_and_repair_vlm(
            raw_text=raw_text,
            existing_fields=fields,
            field_confidences=field_confidences,
            missing_or_low_keys=missing_keys or list(CORE_FIELD_KEYS),
            image_base64=vlm_b64,
            image_mime=vlm_mime,
            crop_images=crops,
            rescue_blur=rescue_blur,
            force_vlm=force_vlm,
        )
        if llm_lines and not line_items:
            line_items = llm_lines
        if llm_provider:
            _assign_field_keys_to_boxes(ocr_boxes, fields)
            field_confidences = _compute_field_confidences(
                ocr_boxes, fields, avg_conf or 0.72, inferred, vlm_verified_fields=vlm_verified
            )

    if not ocr_boxes and fields:
        ocr_boxes = _synthesize_fallback_boxes(fields)
        _assign_field_keys_to_boxes(ocr_boxes, fields)
        field_confidences = _compute_field_confidences(
            ocr_boxes, fields, avg_conf or 0.72, inferred, vlm_verified_fields=vlm_verified
        )
    provider = (
        f"tesseract_ocr+{llm_provider}"
        if llm_provider
        else ("tesseract_ocr" if not any("TESSERACT_UNAVAILABLE" in w for w in warnings) else "image_fallback")
    )
    response = ExtractDocumentResponse(
        docType=req.docType,
        extractionProvider=provider,
        rawText=raw_text,
        ocrFields=fields,
        fieldConfidences=field_confidences,
        boundingBoxes=ocr_boxes,
        xmlParsedFields=None,
        lineItems=line_items,
        overallConfidence=_calibrated_overall_confidence(field_confidences, avg_conf or (0.72 if fields else 0.0)),
        warnings=list(dict.fromkeys(warnings)),
    )
    if use_cache and not force_vlm:
        _cache_set(sha_key, response)
    return _record_and_return(
        req,
        response,
        fmt="image",
        started_at=started_at,
        cache_hit=False,
        smart_skipped=smart_skipped,
        llm_called=llm_called,
        llm_succeeded=llm_provider is not None,
        llm_meta=llm_meta,
    )
