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
    """Fast preprocessed Tesseract OCR with thumbnail-first OSD, blur rescue & tight 8.5s budget."""
    warnings: list[str] = []
    resolve_tesseract_cmd()
    lang = _choose_tesseract_lang()
    deadline = time.monotonic() + 8.5
    try:
        prepared, prep_warnings = _preprocess_for_tesseract(image)
        warnings.extend(prep_warnings)
    except Image.DecompressionBombError:
        warnings.append("IMAGE_BOMB_BLOCKED: Kích thước ảnh giải nén vượt ngưỡng bảo mật 40MP.")
        return "", [], warnings

    # Fast thumbnail OSD FIRST so 90/180/270 rotated scans succeed on the very first full-res pass (< 8s).
    active_image = prepared
    osd_deg = _detect_osd_rotation(prepared)
    if osd_deg in (90, 180, 270):
        active_image = prepared.rotate(-osd_deg, expand=True)

    try:
        rem_timeout = max(2, min(6, int(deadline - time.monotonic()) + 1))
        text_primary, boxes_primary = _extract_tesseract_pass(
            active_image, lang=lang, config="--oem 3 --psm 6", page=page, timeout=rem_timeout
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
    if osd_deg in (90, 180, 270) and best_found >= 4:
        warnings.append(f"AUTO_ROTATED_{osd_deg}: Đã tự động xoay ảnh {osd_deg}° để tối ưu OCR.")

    # Early exit when >= 6 core fields extracted cleanly on first pass!
    if best_found >= 6:
        return best_text, best_boxes, warnings

    # If OSD rotated incorrectly or missed, try 0° or remaining candidate angles when weak (< 3 fields).
    if best_found < 3 and time.monotonic() < deadline - 1.2:
        candidates: list[int] = [deg for deg in (0, 180, 90, 270) if deg != osd_deg]
        for deg in candidates:
            if time.monotonic() >= deadline - 1.0:
                break
            try:
                rotated = prepared if deg == 0 else prepared.rotate(-deg, expand=True)
                probe_img = _make_thumbnail(rotated, max_dim=1100) if deg != 0 else rotated
                rem_timeout = max(2, min(4, int(deadline - time.monotonic())))
                r_text, r_boxes = _extract_tesseract_pass(
                    probe_img, lang=lang, config="--oem 3 --psm 6", page=page, timeout=rem_timeout
                )
                r_fields, _ = parse_invoice_text_fields(r_text)
                r_found = _count_found_core_fields(r_fields)
                if r_found > best_found or (r_found == best_found and len(r_boxes) > len(best_boxes) + 8):
                    active_image = rotated
                    best_text, best_boxes, best_found = r_text, r_boxes, r_found
                    if r_found >= 4:
                        if deg != 0:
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
    if not default_llm_client.is_live_configured() or not missing_or_low_keys:
        return existing_fields, None, None

    target_csv = ", ".join(missing_or_low_keys)
    system_prompt = (
        "Bạn là bộ trích xuất & sửa lỗi có mục tiêu (targeted repair) cho hóa đơn B2B Việt Nam. "
        f"Trả về JSON hợp lệ chứa các trường: {target_csv}. "
        "Định dạng: issueDate='YYYY-MM-DD', MST gồm 10 hoặc 10-3 chữ số, số tiền VND là số nguyên >= 0. "
        "Đọc kỹ ảnh hóa đơn (kể cả khi hơi mờ/tương phản thấp), KHÔNG bịa số nếu hoàn toàn không thể đọc."
    )
    user_prompt = (
        f"Trường cần bổ sung/xác minh: {target_csv}\n"
        f"Giá trị regex hiện có: {existing_fields}\n\n"
        f"Văn bản OCR:\n{raw_text[:4000]}"
    )
    extra_kwargs: dict[str, Any] = {}
    if rescue_blur:
        extra_kwargs["timeout_seconds"] = 9.0
        extra_kwargs["budget_seconds"] = 12.0

    parsed, provider = default_llm_client.chat_json(
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        image_base64=image_base64,
        image_mime=image_mime,
        **extra_kwargs,
    )
    if not parsed:
        return existing_fields, None, None

    merged = dict(existing_fields)
    for k in (
        "invoiceNumber",
        "invoiceSeries",
        "issueDate",
        "sellerName",
        "sellerTaxCode",
        "buyerTaxCode",
        "sellerBankAccount",
        "currency",
        "subtotalVnd",
        "vatRate",
        "vatAmountVnd",
        "totalVnd",
    ):
        if merged.get(k) not in (None, "") and field_confidences.get(k, 0.0) >= REGEX_LOCK_CONFIDENCE:
            continue
        if k not in missing_or_low_keys and merged.get(k) not in (None, ""):
            continue
        validated = _post_validate_llm_value(k, parsed.get(k))
        if validated is None:
            continue
        if k in ("sellerTaxCode", "buyerTaxCode") and merged.get(k):
            if _validate_vn_mst(str(merged[k])) and not _validate_vn_mst(str(validated)):
                continue
        merged[k] = validated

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
                price = int(item.get("unitPriceVnd", 0))
                total = int(item.get("lineTotalVnd", round(qty * price)))
                vr = float(item.get("vatRate", merged.get("vatRate", 10.0)))
                items.append(
                    LineItem(
                        lineNo=int(item.get("lineNo", idx)),
                        description=str(item.get("description", f"Dòng {idx}")),
                        unit=str(item.get("unit", "cái")),
                        quantity=qty,
                        unitPriceVnd=price,
                        vatRate=vr,
                        vatAmountVnd=int(round(total * vr / 100.0)),
                        lineTotalVnd=total,
                        confidence=0.9,
                    )
                )
            except Exception:
                continue
        if items:
            parsed_lines = items

    return merged, parsed_lines, provider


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
) -> ExtractDocumentResponse:
    latency_ms = (time.perf_counter() - started_at) * 1000.0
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
    )
    return response


def extract_document(
    req: ExtractDocumentRequest,
    *,
    use_cache: bool = True,
) -> ExtractDocumentResponse:
    """Hybrid document extractor across XML, Vector PDF, Scanned PDF, and PNG/JPG images."""
    started_at = time.perf_counter()
    try:
        raw_bytes = base64.b64decode(req.contentBase64, validate=False)
    except Exception as err:
        default_telemetry.record_extraction_error()
        raise ValueError(f"Invalid base64 payload: {err}") from err

    sha_key = (hashlib.sha256(raw_bytes).hexdigest(), req.docType)
    if use_cache:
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
            missing_keys = _missing_or_low_confidence_keys(fields, field_confidences)
            smart_skipped = len(missing_keys) == 0
            if missing_keys and default_llm_client.is_live_configured():
                llm_called = True
                fields, llm_lines, llm_provider = _llm_normalize_fields(
                    raw_text=joined_vector,
                    existing_fields=fields,
                    field_confidences=field_confidences,
                    missing_or_low_keys=missing_keys,
                )
                if llm_lines and not line_items:
                    line_items = llm_lines
                if llm_provider:
                    _assign_field_keys_to_boxes(vector_boxes, fields)
                    field_confidences = _compute_field_confidences(vector_boxes, fields, 0.95, inferred)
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
                overallConfidence=0.95,
                warnings=list(dict.fromkeys(warnings)),
            )
            if use_cache:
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
            )

        # Scanned PDF -> render pages at 200 DPI with early-stop once 8/8 core fields are confident
        ocr_texts: list[str] = []
        ocr_boxes: list[OcrBoundingBox] = []
        rendered_pages_bytes: list[bytes] = []
        with fitz.open(stream=raw_bytes, filetype="pdf") as doc:
            for page_idx, page in enumerate(doc, start=1):
                if page_idx > MAX_SCAN_PDF_PAGES:
                    warnings.append(f"PDF có nhiều hơn {MAX_SCAN_PDF_PAGES} trang; chỉ quét OCR {MAX_SCAN_PDF_PAGES} trang đầu.")
                    break
                pix = page.get_pixmap(dpi=200)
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
        missing_keys = _missing_or_low_confidence_keys(fields, field_confidences)
        smart_skipped = len(missing_keys) == 0
        if missing_keys and default_llm_client.is_live_configured():
            llm_called = True
            rescue_blur = _count_found_core_fields(fields) < 3
            for idx_page, page_bytes in enumerate(rendered_pages_bytes):
                cur_missing = _missing_or_low_confidence_keys(fields, field_confidences)
                if idx_page > 0 and not cur_missing:
                    break
                vlm_b64, vlm_mime = _downscale_image_for_vlm(
                    page_bytes,
                    fallback_mime="image/png",
                    enhance_blur=rescue_blur,
                )
                fields, llm_lines, page_llm_provider = _llm_normalize_fields(
                    raw_text=raw_text,
                    existing_fields=fields,
                    field_confidences=field_confidences,
                    missing_or_low_keys=cur_missing or missing_keys,
                    image_base64=vlm_b64,
                    image_mime=vlm_mime,
                    rescue_blur=rescue_blur,
                )
                if page_llm_provider:
                    llm_provider = page_llm_provider
                if llm_lines and not line_items:
                    line_items = llm_lines
                _assign_field_keys_to_boxes(ocr_boxes, fields)
                field_confidences = _compute_field_confidences(ocr_boxes, fields, avg_conf or 0.72, inferred)
        if not ocr_boxes and fields:
            ocr_boxes = _synthesize_fallback_boxes(fields)
            _assign_field_keys_to_boxes(ocr_boxes, fields)
            field_confidences = _compute_field_confidences(ocr_boxes, fields, avg_conf or 0.72, inferred)
        provider = (
            f"pymupdf_tesseract_ocr+{llm_provider}"
            if llm_provider
            else ("pymupdf_tesseract_ocr" if not any("TESSERACT_UNAVAILABLE" in w for w in warnings) and ocr_boxes else "pymupdf_fallback")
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
            overallConfidence=avg_conf,
            warnings=list(dict.fromkeys(warnings)),
        )
        if use_cache:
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
    missing_keys = _missing_or_low_confidence_keys(fields, field_confidences)
    smart_skipped = len(missing_keys) == 0
    if missing_keys and default_llm_client.is_live_configured():
        llm_called = True
        fallback_mime = req.mimeType if req.mimeType.startswith("image/") else "image/png"
        detected_rot = 0
        for w_item in warnings:
            m_rot = re.match(r"AUTO_ROTATED_(90|180|270):", w_item)
            if m_rot:
                detected_rot = int(m_rot.group(1))
                break
        rescue_blur = _count_found_core_fields(fields) < 3
        vlm_b64, vlm_mime = _downscale_image_for_vlm(
            raw_bytes,
            fallback_mime=fallback_mime,
            rotate_deg=detected_rot,
            enhance_blur=rescue_blur,
        )
        fields, llm_lines, llm_provider = _llm_normalize_fields(
            raw_text=raw_text,
            existing_fields=fields,
            field_confidences=field_confidences,
            missing_or_low_keys=missing_keys,
            image_base64=vlm_b64,
            image_mime=vlm_mime,
            rescue_blur=rescue_blur,
        )
        if llm_lines and not line_items:
            line_items = llm_lines
        if llm_provider:
            _assign_field_keys_to_boxes(ocr_boxes, fields)
            field_confidences = _compute_field_confidences(ocr_boxes, fields, avg_conf or 0.72, inferred)

    if not ocr_boxes and fields:
        ocr_boxes = _synthesize_fallback_boxes(fields)
        _assign_field_keys_to_boxes(ocr_boxes, fields)
        field_confidences = _compute_field_confidences(ocr_boxes, fields, avg_conf or 0.72, inferred)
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
        overallConfidence=avg_conf or (0.72 if fields else 0.0),
        warnings=list(dict.fromkeys(warnings)),
    )
    if use_cache:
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
    )
