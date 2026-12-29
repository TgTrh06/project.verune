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
from PIL import Image, ImageFilter, ImageOps
from pytesseract import Output, TesseractNotFoundError

from .expense_matcher import _validate_vn_mst
from .llm_client import default_llm_client
from .models import (
    ExtractDocumentRequest,
    ExtractDocumentResponse,
    LineItem,
    OcrBoundingBox,
)
from .telemetry import default_telemetry
from .xml_parser import _parse_int_vnd, _parse_number, _parse_vat_rate, parse_vn_einvoice_xml

Image.MAX_IMAGE_PIXELS = 40_000_000
MAX_ALLOWED_IMAGE_PIXELS = 25_000_000

LOW_CONFIDENCE_THRESHOLD = 0.85
REGEX_LOCK_CONFIDENCE = 0.90
INFERRED_FIELD_CONFIDENCE = 0.78
MAX_SCAN_PDF_PAGES = 4
EXTRACTION_CACHE_TTL_SEC = 300.0
EXTRACTION_CACHE_MAX_SIZE = 128
LEGAL_VN_VAT_RATES = (0.0, 5.0, 8.0, 10.0)

CORE_FIELD_KEYS = (
    "invoiceNumber",
    "invoiceSeries",
    "issueDate",
    "sellerTaxCode",
    "buyerTaxCode",
    "subtotalVnd",
    "vatAmountVnd",
    "totalVnd",
)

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

_VN_MONTH_YEAR_RE = re.compile(
    r"Ngày\s*(\d{1,2})\s*tháng\s*(\d{1,2})\s*năm\s*(\d{4})",
    re.IGNORECASE,
)

_cache_lock = threading.Lock()
_extraction_cache: OrderedDict[tuple[str, str], tuple[float, ExtractDocumentResponse]] = OrderedDict()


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


def _strip_accents(text: str) -> str:
    nfd = unicodedata.normalize("NFD", (text or "").replace("đ", "d").replace("Đ", "D"))
    return "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn").lower()


def _clean_ocr_digits(raw: str) -> str:
    """Fix common Tesseract digit confusions strictly inside numeric/MST/date slots."""
    return (
        (raw or "")
        .replace("O", "0")
        .replace("o", "0")
        .replace("l", "1")
        .replace("I", "1")
        .replace("|", "1")
        .replace("S", "5")
    )


def _normalize_box(
    x: float, y: float, w: float, h: float, page_w: float, page_h: float
) -> tuple[float, float, float, float]:
    pw = max(1.0, float(page_w))
    ph = max(1.0, float(page_h))
    nx = max(0.0, min(1.0, round(x / pw, 4)))
    ny = max(0.0, min(1.0, round(y / ph, 4)))
    nw = max(0.001, min(1.0 - nx, round(w / pw, 4)))
    nh = max(0.001, min(1.0 - ny, round(h / ph, 4)))
    return (nx, ny, nw, nh)


def _normalize_spaced_tax_code(raw: str) -> str:
    cleaned = re.sub(r"\s+", "", _clean_ocr_digits((raw or "").strip()))
    return cleaned


def _normalize_vn_date(raw: str) -> str:
    val = _clean_ocr_digits(raw.strip())
    m_iso = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", val)
    if m_iso:
        y, mo, d = int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return val
    m_slash = re.fullmatch(r"(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})", val)
    if m_slash:
        day, month, year = int(m_slash.group(1)), int(m_slash.group(2)), int(m_slash.group(3))
        if 1 <= month <= 12 and 1 <= day <= 31:
            return f"{year:04d}-{month:02d}-{day:02d}"
    return val


def _apply_safe_vat_inference(
    fields: dict[str, Any],
    line_items: list[LineItem],
) -> tuple[set[str], list[str]]:
    """Conditionally infer missing VAT/total/subtotal ONLY if math strictly matches VN tax rates or line items."""
    inferred: set[str] = set()
    warnings: list[str] = []

    if line_items and fields.get("subtotalVnd") is None:
        fields["subtotalVnd"] = sum(item.lineTotalVnd for item in line_items)
        inferred.add("subtotalVnd")
        warnings.append("Đã suy luận tiền trước thuế từ tổng chi tiết dòng hàng (cần kiểm tra lại).")

    sub = fields.get("subtotalVnd")
    vat = fields.get("vatAmountVnd")
    tot = fields.get("totalVnd")
    disc = int(fields.get("discountVnd") or 0)
    fee = int(fields.get("feeVnd") or 0)

    if isinstance(sub, int) and sub > 0 and vat is None and isinstance(tot, int) and tot >= sub - disc + fee:
        candidate_vat = tot - (sub - disc + fee)
        implied_rate = (candidate_vat / sub) * 100.0
        matched_rate = next((r for r in LEGAL_VN_VAT_RATES if abs(candidate_vat - round(sub * r / 100.0)) <= 2), None)
        if matched_rate is not None or (line_items and abs(candidate_vat - sum(i.vatAmountVnd for i in line_items)) <= 2):
            fields["vatAmountVnd"] = int(candidate_vat)
            fields.setdefault("vatRate", matched_rate if matched_rate is not None else round(implied_rate, 1))
            inferred.add("vatAmountVnd")
            rate_label = int(matched_rate) if matched_rate is not None else round(implied_rate, 1)
            warnings.append(
                f"Đã suy luận tiền thuế GTGT ({candidate_vat:,}đ) theo thuế suất {rate_label}% từ chênh lệch Tổng - Tiền hàng."
            )

    if isinstance(sub, int) and sub > 0 and isinstance(vat, int) and vat >= 0 and tot is None:
        matched_rate = next((r for r in LEGAL_VN_VAT_RATES if abs(vat - round(sub * r / 100.0)) <= 2), None)
        if matched_rate is not None or vat == 0:
            candidate_total = sub - disc + fee + vat
            fields["totalVnd"] = int(candidate_total)
            inferred.add("totalVnd")
            warnings.append(
                f"Đã suy luận tổng tiền thanh toán ({candidate_total:,}đ) từ Tiền hàng + Thuế GTGT."
            )

    return inferred, warnings


def parse_invoice_text_fields(raw_text: str) -> tuple[dict[str, Any], list[LineItem]]:
    """Deterministic line-aware regex & tabular parser for Vietnamese/English B2B invoices."""
    text = unicodedata.normalize("NFC", raw_text or "")
    fields: dict[str, Any] = {}

    # Invoice number / SHDon (supports single-line, multiline, and Tesseract vie OCR quirks like "S6 hoa don" / "hoá đơn")
    m_inv = re.search(
        r"(?:S[ốôồổỗộóòỏõọo6]\s*h[oóòỏõọ][aáàảãạ]\s*[đd][ơờởỡợo]n|S[ốôo6]\s*H[ĐD]|S[ốôo]\s*\(No\.?\)|Invoice\s*No\.?|SHDon|So\s*hoa\s*don)\s*[:#.;]?\s*[\r\n \t]*([A-Z0-9\-/]{2,24})",
        text,
        re.IGNORECASE,
    )
    if m_inv:
        candidate = m_inv.group(1).strip()
        if not re.fullmatch(r"(?:GTGT|VAT|HD|HĐ|NO)", candidate, re.IGNORECASE):
            fields["invoiceNumber"] = candidate
    if not fields.get("invoiceNumber"):
        m_inv_line = re.search(
            r"(?:^|\n)\s*S[ốôo6]\s*[:#]\s*([0-9][A-Z0-9\-/]{2,23})",
            text,
            re.IGNORECASE,
        )
        if m_inv_line:
            fields["invoiceNumber"] = m_inv_line.group(1).strip()

    # Invoice series / KHHDon
    m_series = re.search(
        r"(?:Ký\s*hiệu\s*(?:\(Serial(?:\s*No\.?)?\))?|KHHDon|Series)\s*[:#]?\s*[\r\n \t]*([A-Z0-9\-/]{3,16})",
        text,
        re.IGNORECASE,
    )
    if m_series:
        fields["invoiceSeries"] = m_series.group(1).strip()

    # Issue date: ISO, DD/MM/YYYY, or Vietnamese long form "Ngày dd tháng mm năm yyyy"
    m_date = re.search(
        r"(?:Ngày\s*lập|Ngày\s*HĐ|Issue\s*Date|Date)\s*[:#]?\s*[\r\n \t]*([0-9OlI|]{4}-[0-9OlI|]{2}-[0-9OlI|]{2}|[0-9OlI|]{1,2}[/.-][0-9OlI|]{1,2}[/.-][0-9OlI|]{4})",
        text,
        re.IGNORECASE,
    )
    if m_date:
        fields["issueDate"] = _normalize_vn_date(m_date.group(1))
    else:
        m_vn_date = _VN_MONTH_YEAR_RE.search(text)
        if m_vn_date:
            d_i = int(_clean_ocr_digits(m_vn_date.group(1)))
            m_i = int(_clean_ocr_digits(m_vn_date.group(2)))
            y_i = int(_clean_ocr_digits(m_vn_date.group(3)))
            if 1 <= m_i <= 12 and 1 <= d_i <= 31:
                fields["issueDate"] = f"{y_i:04d}-{m_i:02d}-{d_i:02d}"

    # Tax ID (MST) — supports spaced digits like "0 3 1 2 4 5 6 7 8 2", bilingual "(Tax code)", and "MST bên bán/mua"
    mst_value_pat = r"((?:[0-9OlI|]\s*){10}(?:-\s*(?:[0-9OlI|]\s*){3})?)"
    mst_label_pat = r"(?:MST|Mã\s*số\s*thuế(?:\s*\(Tax\s*(?:code|ID)\))?|Tax\s*(?:Code|ID))(?:\s*(?:bên\s*(?:bán|mua)|người\s*(?:bán|mua)|NCC|seller|buyer))?"

    m_seller_mst = re.search(
        rf"(?:Đơn\s*vị\s*bán(?:\s*hàng)?|Người\s*bán|Bên\s*bán|Seller|NCC).*?{mst_label_pat}\s*[:#]?\s*[\r\n \t]*{mst_value_pat}",
        text,
        re.IGNORECASE | re.DOTALL,
    )
    all_msts = [
        _normalize_spaced_tax_code(m.group(1))
        for m in re.finditer(
            rf"{mst_label_pat}\s*[:#]?\s*[\r\n \t]*{mst_value_pat}",
            text,
            re.IGNORECASE,
        )
    ]
    all_msts = [mst for mst in all_msts if re.fullmatch(r"\d{10}(?:-\d{3})?", mst)]

    if m_seller_mst:
        normalized_seller = _normalize_spaced_tax_code(m_seller_mst.group(1))
        if re.fullmatch(r"\d{10}(?:-\d{3})?", normalized_seller):
            fields["sellerTaxCode"] = normalized_seller
            fields["vendorTaxCode"] = normalized_seller
    if "sellerTaxCode" not in fields and all_msts:
        fields["sellerTaxCode"] = all_msts[0]
        fields["vendorTaxCode"] = all_msts[0]

    m_buyer_mst = re.search(
        rf"(?:Đơn\s*vị\s*mua(?:\s*hàng)?|Người\s*mua|Bên\s*mua|Buyer|Khách\s*hàng).*?{mst_label_pat}\s*[:#]?\s*[\r\n \t]*{mst_value_pat}",
        text,
        re.IGNORECASE | re.DOTALL,
    )
    if m_buyer_mst:
        normalized_buyer = _normalize_spaced_tax_code(m_buyer_mst.group(1))
        if re.fullmatch(r"\d{10}(?:-\d{3})?", normalized_buyer):
            fields["buyerTaxCode"] = normalized_buyer
    elif len(all_msts) >= 2:
        seller_mst = fields.get("sellerTaxCode")
        distinct_buyer = next((mst for mst in all_msts if mst != seller_mst), None)
        if distinct_buyer:
            fields["buyerTaxCode"] = distinct_buyer

    # Explicit "MST bên bán:" / "MST bên mua:" override if present directly on label
    m_explicit_seller = re.search(rf"MST\s*(?:bên|người)\s*bán\s*[:#]?\s*{mst_value_pat}", text, re.IGNORECASE)
    if m_explicit_seller:
        val = _normalize_spaced_tax_code(m_explicit_seller.group(1))
        if re.fullmatch(r"\d{10}(?:-\d{3})?", val):
            fields["sellerTaxCode"] = val
            fields["vendorTaxCode"] = val
    m_explicit_buyer = re.search(rf"MST\s*(?:bên|người)\s*mua\s*[:#]?\s*{mst_value_pat}", text, re.IGNORECASE)
    if m_explicit_buyer:
        val = _normalize_spaced_tax_code(m_explicit_buyer.group(1))
        if re.fullmatch(r"\d{10}(?:-\d{3})?", val):
            fields["buyerTaxCode"] = val

    # Seller name
    m_seller_name = re.search(
        r"(?:Đơn\s*vị\s*bán\s*hàng(?:\s*\(Seller\))?|Người\s*bán|Seller)\s*[:#]?\s*([^\n\r]{3,120})",
        text,
        re.IGNORECASE,
    )
    if m_seller_name:
        fields["sellerName"] = m_seller_name.group(1).strip()

    # Bank account
    m_bank = re.search(
        r"(?:Số\s*tài\s*khoản(?:\s*\(A/C\))?|STK|Bank\s*Account|Account\s*No\.?)\s*[:#]?\s*([0-9OlI|]{6,22})",
        text,
        re.IGNORECASE,
    )
    if m_bank:
        fields["sellerBankAccount"] = _clean_ocr_digits(m_bank.group(1).strip())

    # Currency
    m_curr = re.search(r"(?:Loại\s*tiền|Currency)\s*[:#]?\s*(VND|USD|EUR)", text, re.IGNORECASE)
    fields["currency"] = m_curr.group(1).upper() if m_curr else "VND"

    # Helper pattern for numeric VND amounts (supports OCR digit fixes & spaced thousands)
    amt_pat = r"(-?[0-9OlI|][0-9OlI|.,]*(?:\s+[0-9OlI|]{3})*)"

    # Subtotal, Discount, Fee, VAT, Total (supports single-line & multiline label->value)
    m_sub = re.search(
        rf"(?:Cộng\s*tiền\s*hàng(?:\s*\([^)]*\))?|Tiền\s*hàng\s*chưa\s*thuế|Subtotal|Sub\s*total)\s*[:#]?\s*[\r\n \t]*{amt_pat}",
        text,
        re.IGNORECASE,
    )
    if m_sub:
        fields["subtotalVnd"] = _parse_int_vnd(_clean_ocr_digits(m_sub.group(1)), 0)

    m_disc = re.search(
        rf"(?:Chiết\s*khấu(?:\s*thương\s*mại)?|Discount)\s*[:#]?\s*[\r\n \t]*{amt_pat}",
        text,
        re.IGNORECASE,
    )
    if m_disc:
        fields["discountVnd"] = abs(_parse_int_vnd(_clean_ocr_digits(m_disc.group(1)), 0))

    m_fee = re.search(
        rf"(?:Phí\s*(?:khác|dịch\s*vụ|vận\s*chuyển)|Tổng\s*phí|Other\s*Fee)\s*[:#]?\s*[\r\n \t]*{amt_pat}",
        text,
        re.IGNORECASE,
    )
    if m_fee:
        fields["feeVnd"] = abs(_parse_int_vnd(_clean_ocr_digits(m_fee.group(1)), 0))

    m_vat_rate = re.search(
        r"(?:Thuế\s*suất\s*GTGT(?:\s*\([^)]*\))?|VAT\s*Rate)\s*[:#]?\s*(\d{1,2}(?:[.,]\d+)?)\s*%?",
        text,
        re.IGNORECASE,
    )
    if m_vat_rate:
        fields["vatRate"] = _parse_vat_rate(m_vat_rate.group(1), 10.0)

    m_vat_amt = re.search(
        rf"(?:Tiền\s*thuế\s*GTGT(?:\s*\([^)]*\))?|Thuế\s*GTGT(?:\s*\([^)]*\))?|VAT\s*Amount)\s*[:#]?\s*[\r\n \t]*{amt_pat}",
        text,
        re.IGNORECASE,
    )
    if m_vat_amt:
        fields["vatAmountVnd"] = _parse_int_vnd(_clean_ocr_digits(m_vat_amt.group(1)), 0)

    m_total = re.search(
        rf"(?:Tổng\s*cộng\s*tiền\s*thanh\s*toán(?:\s*\([^)]*\))?|Tổng\s*tiền\s*thanh\s*toán(?:\s*\([^)]*\))?|Tổng\s*thanh\s*toán|Grand\s*Total|Total\s*(?:Payment|Amount))\s*[:#]?\s*[\r\n \t]*{amt_pat}",
        text,
        re.IGNORECASE,
    )
    if m_total:
        fields["totalVnd"] = _parse_int_vnd(_clean_ocr_digits(m_total.group(1)), 0)

    # Line items pattern: "<idx> | <desc> | <unit> | <qty> | <price> | <total>" or spaced columns
    line_items: list[LineItem] = []
    for line in text.splitlines():
        clean = line.strip()
        if not clean:
            continue
        m_pipe = re.match(
            r"^(\d{1,2})\s*\|\s*(.+?)\s*\|\s*([^\s|]+)\s*\|\s*(-?[0-9.,]+)\s*\|\s*(-?[0-9.,]+)\s*\|\s*(-?[0-9.,]+)$",
            clean,
        )
        if m_pipe:
            idx = int(m_pipe.group(1))
            desc = m_pipe.group(2).strip()
            unit = m_pipe.group(3).strip()
            qty = _parse_number(m_pipe.group(4), 1.0)
            unit_price = _parse_int_vnd(m_pipe.group(5), 0)
            line_total = _parse_int_vnd(m_pipe.group(6), int(round(qty * unit_price)))
            vat_rate = float(fields.get("vatRate", 10.0))
            line_items.append(
                LineItem(
                    lineNo=idx,
                    description=desc,
                    unit=unit,
                    quantity=qty,
                    unitPriceVnd=unit_price,
                    vatRate=vat_rate,
                    vatAmountVnd=int(round(line_total * vat_rate / 100.0)),
                    lineTotalVnd=line_total,
                    confidence=0.95,
                )
            )
            continue

        m_space = re.match(
            r"^(\d{1,2})\s+([A-Za-zÀ-ỹ0-9\s\-/,().]{4,80}?)\s{2,}([A-Za-zÀ-ỹ]{1,12})\s+(-?[0-9.,]+)\s+(-?[0-9.,]{4,})\s+(-?[0-9.,]{4,})$",
            clean,
        )
        if m_space:
            idx = int(m_space.group(1))
            desc = m_space.group(2).strip()
            unit = m_space.group(3).strip()
            qty = _parse_number(m_space.group(4), 1.0)
            unit_price = _parse_int_vnd(m_space.group(5), 0)
            line_total = _parse_int_vnd(m_space.group(6), int(round(qty * unit_price)))
            vat_rate = float(fields.get("vatRate", 10.0))
            line_items.append(
                LineItem(
                    lineNo=idx,
                    description=desc,
                    unit=unit,
                    quantity=qty,
                    unitPriceVnd=unit_price,
                    vatRate=vat_rate,
                    vatAmountVnd=int(round(line_total * vat_rate / 100.0)),
                    lineTotalVnd=line_total,
                    confidence=0.9,
                )
            )

    if line_items and "subtotalVnd" not in fields:
        fields["subtotalVnd"] = sum(item.lineTotalVnd for item in line_items)

    return fields, line_items


def _group_boxes_into_lines(boxes: list[OcrBoundingBox]) -> list[list[OcrBoundingBox]]:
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


def _union_bbox(span: list[OcrBoundingBox]) -> tuple[float, float, float, float]:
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


def _field_value_variants(key: str, val: Any) -> list[str]:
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


def _compact_cmp(text: str, *, is_numeric: bool = False) -> str:
    cleaned = re.sub(r"[:;,]+$", "", (text or "").strip())
    if is_numeric:
        return re.sub(r"\s+", "", _clean_ocr_digits(cleaned))
    return re.sub(r"\s+", " ", _strip_accents(cleaned))


def _score_line_label_match(key: str, line_prefix_norm: str, line_full_norm: str) -> int:
    keywords = _FIELD_LABEL_KEYWORDS.get(key, ())
    score = 0
    for kw in keywords:
        if kw in line_prefix_norm:
            score += 4
        elif kw in line_full_norm:
            score += 2
    # Prevent mis-tagging total vs subtotal or buyer vs seller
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


def _assign_field_keys_to_boxes(
    boxes: list[OcrBoundingBox],
    fields: dict[str, Any],
) -> list[OcrBoundingBox]:
    """Tags single-token and multi-token union bounding boxes with line-label disambiguation."""
    if not boxes:
        return boxes

    lines = _group_boxes_into_lines(boxes)
    # Reset previous tags on raw word boxes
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
        is_numeric = key in ("subtotalVnd", "vatAmountVnd", "totalVnd", "sellerTaxCode", "buyerTaxCode", "sellerBankAccount")
        variants = _field_value_variants(key, val)
        variant_cmps = [_compact_cmp(v, is_numeric=is_numeric) for v in variants]
        variant_cmps = [v for v in variant_cmps if v]
        if not variant_cmps:
            continue

        candidates: list[tuple[int, int, list[OcrBoundingBox]]] = []
        for line in lines:
            line_full_norm = _strip_accents(" ".join(b.text for b in line))
            n = len(line)
            for i in range(n):
                prefix_norm = _strip_accents(" ".join(b.text for b in line[:i]))
                max_span = min(n - i, 7 if key == "issueDate" else 5)
                for length in range(1, max_span + 1):
                    span = line[i : i + length]
                    joined_raw = " ".join(b.text for b in span)
                    joined_cmp = _compact_cmp(joined_raw, is_numeric=is_numeric)
                    # Reject multi-token merges that contain stray punctuation/letters for numeric fields
                    if is_numeric and length > 1 and not re.fullmatch(r"[\d.,\-OlI|:\s]+", joined_raw.rstrip(":;,")):
                        continue
                    if joined_cmp in variant_cmps:
                        # Penalize reusing an already uniquely-claimed single box for another field
                        already_claimed = length == 1 and span[0].id in used_single_ids
                        # Prefer exact right-side match (after label) and shorter clean spans
                        label_score = _score_line_label_match(key, prefix_norm, line_full_norm)
                        # Bonus for matching VND formatted string with separator over bare "0"
                        exact_fmt_bonus = 2 if (is_numeric and length == 1 and re.search(r"[.,]", span[0].text)) else 0
                        # Date bonus for longer full Vietnamese date span
                        date_bonus = 2 if (key == "issueDate" and length >= 4) else 0
                        reuse_penalty = -6 if (already_claimed and label_score > 0) else 0
                        total_score = label_score + reuse_penalty + exact_fmt_bonus + date_bonus
                        candidates.append((total_score, -length, span))

        if not candidates:
            continue

        candidates.sort(key=lambda item: (item[0], item[1]), reverse=True)
        best_score = candidates[0][0]
        top_candidates = [c for c in candidates if c[0] == best_score]

        # If multiple identical spans tie at the exact same score with no label disambiguation,
        # mark them ambiguous rather than arbitrarily picking one.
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
            # Mark constituent tokens subtly so UI knows they're covered, and emit a clean union box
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
                    bbox=_union_bbox(chosen_span),
                    confidence=round(min_conf, 4),
                    needsReview=min_conf < LOW_CONFIDENCE_THRESHOLD,
                    mapping="unique",
                )
            )
            for b in chosen_span:
                used_single_ids.add(b.id)

    if synthetic_unions:
        boxes.extend(synthetic_unions)
    return boxes


def _compute_field_confidences(
    boxes: list[OcrBoundingBox],
    fields: dict[str, Any],
    default_conf: float,
    inferred_fields: set[str] | None = None,
) -> dict[str, float]:
    per_field: dict[str, list[float]] = {}
    for box in boxes:
        if box.fieldKey in CORE_FIELD_KEYS:
            per_field.setdefault(box.fieldKey, []).append(box.confidence)
    result: dict[str, float] = {}
    inferred = inferred_fields or set()
    for key in CORE_FIELD_KEYS:
        if key in inferred and fields.get(key) not in (None, ""):
            result[key] = INFERRED_FIELD_CONFIDENCE
        elif key in per_field:
            result[key] = round(min(per_field[key]), 4)
        elif fields.get(key) not in (None, ""):
            result[key] = round(default_conf, 4)
    return result


def _preprocess_for_tesseract(image: Image.Image) -> tuple[Image.Image, list[str]]:
    """EXIF transpose, bomb guard, upscale small scans (<1200px), autocontrast, and UnsharpMask."""
    warnings: list[str] = []
    oriented = ImageOps.exif_transpose(image)
    w, h = oriented.size
    if w * h > MAX_ALLOWED_IMAGE_PIXELS:
        warnings.append("IMAGE_TOO_LARGE: Ảnh vượt quá 25MP, đã thu gọn an toàn trước khi OCR.")
        scale = (MAX_ALLOWED_IMAGE_PIXELS / float(w * h)) ** 0.5
        oriented = oriented.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.Resampling.LANCZOS)
        w, h = oriented.size

    rgb = oriented.convert("RGB")
    if max(w, h) < 1200 and max(w, h) > 0:
        scale_up = min(2.4, 1600.0 / float(max(w, h)))
        rgb = rgb.resize((max(1, int(round(w * scale_up))), max(1, int(round(h * scale_up)))), Image.Resampling.LANCZOS)
        w, h = rgb.size
    elif min(w, h) < 820 and min(w, h) > 0 and max(w, h) < 2800:
        scale_up = min(2.0, 900.0 / float(min(w, h)), 2800.0 / float(max(w, h)))
        if scale_up > 1.05:
            rgb = rgb.resize((max(1, int(round(w * scale_up))), max(1, int(round(h * scale_up)))), Image.Resampling.LANCZOS)
            w, h = rgb.size
    if max(w, h) > 2800:
        scale_down = 2800.0 / float(max(w, h))
        rgb = rgb.resize((max(1, int(round(w * scale_down))), max(1, int(round(h * scale_down)))), Image.Resampling.LANCZOS)

    gray = ImageOps.grayscale(rgb)
    enhanced = ImageOps.autocontrast(gray, cutoff=1)
    sharpened = enhanced.filter(ImageFilter.UnsharpMask(radius=1.2, percent=135, threshold=3))
    return sharpened, warnings


def _detect_osd_rotation(prepared: Image.Image) -> int:
    """Returns clockwise rotation angle (90/180/270) reported by Tesseract OSD, or 0."""
    try:
        osd = pytesseract.image_to_osd(prepared, output_type=Output.DICT, timeout=3)
        deg = int(osd.get("rotate", 0) or 0)
        return deg if deg in (90, 180, 270) else 0
    except Exception:
        return 0


def _extract_tesseract_pass(
    prepared: Image.Image,
    *,
    lang: str,
    config: str,
    page: int,
    timeout: int = 7,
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


def _count_found_core_fields(fields: dict[str, Any]) -> int:
    count = 0
    for key in CORE_FIELD_KEYS:
        val = fields.get(key)
        if key in ("subtotalVnd", "totalVnd"):
            if isinstance(val, (int, float)) and val > 0:
                count += 1
        elif key == "vatAmountVnd":
            if val is not None:
                count += 1
        elif str(val or "").strip():
            count += 1
    return count


def _ocr_image_with_pytesseract(
    image: Image.Image,
    *,
    page: int = 1,
) -> tuple[str, list[OcrBoundingBox], list[str]]:
    """Runs preprocessed Tesseract OCR (--oem 3 --psm 6) with bounded OSD auto-rotation and --psm 4 fallback."""
    warnings: list[str] = []
    resolve_tesseract_cmd()
    lang = _choose_tesseract_lang()
    deadline = time.monotonic() + 12.0
    try:
        prepared, prep_warnings = _preprocess_for_tesseract(image)
        warnings.extend(prep_warnings)
    except Image.DecompressionBombError:
        warnings.append("IMAGE_BOMB_BLOCKED: Kích thước ảnh giải nén vượt ngưỡng bảo mật 40MP.")
        return "", [], warnings

    try:
        text_primary, boxes_primary = _extract_tesseract_pass(
            prepared, lang=lang, config="--oem 3 --psm 6", page=page, timeout=7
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

    # Auto-rotate only when primary pass is very weak (< 3 core fields), avoiding overhead on clean scans.
    if best_found < 3 and time.monotonic() < deadline - 2.0:
        osd_deg = _detect_osd_rotation(prepared)
        candidates: list[int] = []
        if osd_deg in (90, 180, 270):
            candidates.append(osd_deg)
        for fallback_deg in (180, 90, 270):
            if fallback_deg not in candidates:
                candidates.append(fallback_deg)
        for deg in candidates:
            if time.monotonic() >= deadline - 1.5:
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
                    best_text, best_boxes, best_found = r_text, r_boxes, r_found
                    if r_found >= 4:
                        warnings.append(f"AUTO_ROTATED_{deg}: Đã tự động xoay ảnh {deg}° để tối ưu OCR.")
                        break
            except Exception:
                continue

    # Retry once with --psm 4 (single column / variable sizes) if sparse or >= 3 core fields missing
    if (len(best_boxes) < 12 or best_found <= 5) and time.monotonic() < deadline - 1.5:
        try:
            rem_timeout = max(2, min(5, int(deadline - time.monotonic())))
            text_alt, boxes_alt = _extract_tesseract_pass(
                prepared, lang=lang, config="--oem 3 --psm 4", page=page, timeout=rem_timeout
            )
            fields_alt, _ = parse_invoice_text_fields(text_alt)
            alt_found = _count_found_core_fields(fields_alt)
            if alt_found > best_found or (alt_found == best_found and len(boxes_alt) > len(best_boxes)):
                return text_alt, boxes_alt, warnings
        except Exception:
            pass

    return best_text, best_boxes, warnings


def _post_validate_llm_value(key: str, value: Any) -> Any | None:
    if value in (None, ""):
        return None
    if key in ("subtotalVnd", "vatAmountVnd", "totalVnd", "discountVnd", "feeVnd"):
        try:
            n = int(round(float(str(value).replace(",", "").replace(" ", ""))))
            return n if n >= 0 else None
        except Exception:
            return None
    if key == "vatRate":
        try:
            r = float(value)
            return r if 0.0 <= r <= 100.0 else None
        except Exception:
            return None
    if key == "issueDate":
        norm = _normalize_vn_date(str(value))
        return norm if re.fullmatch(r"\d{4}-\d{2}-\d{2}", norm) else None
    if key in ("sellerTaxCode", "buyerTaxCode"):
        norm = _normalize_spaced_tax_code(str(value))
        if not re.fullmatch(r"\d{10}(?:-\d{3})?", norm):
            return None
        return norm
    return str(value).strip()[:120]


def _missing_or_low_confidence_keys(
    fields: dict[str, Any],
    field_confidences: dict[str, float],
) -> list[str]:
    targets: list[str] = []
    for key in CORE_FIELD_KEYS:
        val = fields.get(key)
        is_missing = (
            (key in ("subtotalVnd", "totalVnd") and (val is None or (isinstance(val, (int, float)) and val <= 0)))
            or (key == "vatAmountVnd" and val is None)
            or (key not in ("subtotalVnd", "vatAmountVnd", "totalVnd") and not str(val or "").strip())
        )
        if is_missing or field_confidences.get(key, 0.0) < LOW_CONFIDENCE_THRESHOLD:
            targets.append(key)
    return targets


def _llm_normalize_fields(
    *,
    raw_text: str,
    existing_fields: dict[str, Any],
    field_confidences: dict[str, float],
    missing_or_low_keys: list[str],
    image_base64: str | None = None,
    image_mime: str = "image/png",
) -> tuple[dict[str, Any], list[LineItem] | None, str | None]:
    if not default_llm_client.is_live_configured() or not missing_or_low_keys:
        return existing_fields, None, None

    target_csv = ", ".join(missing_or_low_keys)
    system_prompt = (
        "Bạn là bộ sửa lỗi có mục tiêu (targeted repair) cho hóa đơn B2B Việt Nam. "
        f"CHỈ bổ sung hoặc kiểm tra lại các trường sau dưới dạng JSON hợp lệ: {target_csv}. "
        "Định dạng: issueDate='YYYY-MM-DD', MST gồm 10 hoặc 10-3 chữ số, số tiền VND là số nguyên >= 0. "
        "Không bịa dữ liệu nếu ảnh/văn bản không có."
    )
    user_prompt = (
        f"Trường cần bổ sung/xác minh: {target_csv}\n"
        f"Giá trị regex hiện có: {existing_fields}\n\n"
        f"Văn bản OCR:\n{raw_text[:4000]}"
    )
    parsed, provider = default_llm_client.chat_json(
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        image_base64=image_base64,
        image_mime=image_mime,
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
        # Lock rule: never overwrite high-confidence deterministic regex values (>= 0.90)
        if merged.get(k) not in (None, "") and field_confidences.get(k, 0.0) >= REGEX_LOCK_CONFIDENCE:
            continue
        if k not in missing_or_low_keys and merged.get(k) not in (None, ""):
            continue
        validated = _post_validate_llm_value(k, parsed.get(k))
        if validated is None:
            continue
        if k in ("sellerTaxCode", "buyerTaxCode") and merged.get(k):
            # Prefer mod-11 valid MST over invalid replacement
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
    """Smart Skip: only call external LLM/VLM when a core field is missing or low-confidence."""
    return len(_missing_or_low_confidence_keys(fields, field_confidences)) > 0


def _downscale_image_for_vlm(
    raw_bytes: bytes,
    fallback_mime: str = "image/png",
    max_dim: int = 1280,
    rotate_deg: int = 0,
) -> tuple[str, str]:
    """Resizes large scans to max 1280px JPEG (q=82) and applies detected upright rotation for VLM."""
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            oriented = ImageOps.exif_transpose(img).convert("RGB")
            if rotate_deg in (90, 180, 270):
                oriented = oriented.rotate(-rotate_deg, expand=True)
            if max(oriented.size) > max_dim:
                oriented.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            oriented.save(out, format="JPEG", quality=82, optimize=True)
            return base64.b64encode(out.getvalue()).decode("ascii"), "image/jpeg"
    except Exception:
        return base64.b64encode(raw_bytes).decode("ascii"), fallback_mime


def _synthesize_fallback_boxes(fields: dict[str, Any]) -> list[OcrBoundingBox]:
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


def _count_mapped_bbox_fields(boxes: list[OcrBoundingBox]) -> int:
    return len({b.fieldKey for b in boxes if b.fieldKey in CORE_FIELD_KEYS and b.mapping == "unique"})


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
        fields: dict[str, Any] = {}
        line_items = []
        inferred = set()
        avg_conf = 0.0
        field_confidences: dict[str, float] = {}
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

                # Early-stop check: if all 8 core fields extracted cleanly, skip remaining pages
                partial_text = unicodedata.normalize("NFC", "\n".join(ocr_texts).strip())
                partial_fields, partial_lines = parse_invoice_text_fields(partial_text)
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
            for idx_page, page_bytes in enumerate(rendered_pages_bytes):
                cur_missing = _missing_or_low_confidence_keys(fields, field_confidences)
                if idx_page > 0 and not cur_missing:
                    break
                vlm_b64, vlm_mime = _downscale_image_for_vlm(page_bytes, fallback_mime="image/png")
                fields, llm_lines, page_llm_provider = _llm_normalize_fields(
                    raw_text=raw_text,
                    existing_fields=fields,
                    field_confidences=field_confidences,
                    missing_or_low_keys=cur_missing or missing_keys,
                    image_base64=vlm_b64,
                    image_mime=vlm_mime,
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
        vlm_b64, vlm_mime = _downscale_image_for_vlm(raw_bytes, fallback_mime=fallback_mime, rotate_deg=detected_rot)
        fields, llm_lines, llm_provider = _llm_normalize_fields(
            raw_text=raw_text,
            existing_fields=fields,
            field_confidences=field_confidences,
            missing_or_low_keys=missing_keys,
            image_base64=vlm_b64,
            image_mime=vlm_mime,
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
        overallConfidence=avg_conf,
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
