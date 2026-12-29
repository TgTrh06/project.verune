from __future__ import annotations

import re
import unicodedata
from typing import Any

from .models import LineItem
from .xml_parser import _parse_int_vnd, _parse_number, _parse_vat_rate

LOW_CONFIDENCE_THRESHOLD = 0.85
REGEX_LOCK_CONFIDENCE = 0.90
INFERRED_FIELD_CONFIDENCE = 0.78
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

_VN_MONTH_YEAR_RE = re.compile(
    r"Ngày\s*(\d{1,2})\s*tháng\s*(\d{1,2})\s*năm\s*(\d{4})",
    re.IGNORECASE,
)


def strip_accents(text: str) -> str:
    nfd = unicodedata.normalize("NFD", (text or "").replace("đ", "d").replace("Đ", "D"))
    return "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn").lower()


def clean_ocr_digits(raw: str) -> str:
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


def normalize_spaced_tax_code(raw: str) -> str:
    return re.sub(r"\s+", "", clean_ocr_digits((raw or "").strip()))


def normalize_vn_date(raw: str) -> str:
    val = clean_ocr_digits(raw.strip())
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


def count_found_core_fields(fields: dict[str, Any]) -> int:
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


def missing_or_low_confidence_keys(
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


def post_validate_llm_value(key: str, value: Any) -> Any | None:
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
        norm = normalize_vn_date(str(value))
        return norm if re.fullmatch(r"\d{4}-\d{2}-\d{2}", norm) else None
    if key in ("sellerTaxCode", "buyerTaxCode"):
        norm = normalize_spaced_tax_code(str(value))
        if not re.fullmatch(r"\d{10}(?:-\d{3})?", norm):
            return None
        return norm
    return str(value).strip()[:120]


def apply_safe_vat_inference(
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

    m_series = re.search(
        r"(?:Ký\s*hiệu\s*(?:\(Serial(?:\s*No\.?)?\))?|KHHDon|Series)\s*[:#]?\s*[\r\n \t]*([A-Z0-9\-/]{3,16})",
        text,
        re.IGNORECASE,
    )
    if m_series:
        fields["invoiceSeries"] = m_series.group(1).strip()

    m_date = re.search(
        r"(?:Ngày\s*lập|Ngày\s*HĐ|Issue\s*Date|Date)\s*[:#]?\s*[\r\n \t]*([0-9OlI|]{4}-[0-9OlI|]{2}-[0-9OlI|]{2}|[0-9OlI|]{1,2}[/.-][0-9OlI|]{1,2}[/.-][0-9OlI|]{4})",
        text,
        re.IGNORECASE,
    )
    if m_date:
        fields["issueDate"] = normalize_vn_date(m_date.group(1))
    else:
        m_vn_date = _VN_MONTH_YEAR_RE.search(text)
        if m_vn_date:
            d_i = int(clean_ocr_digits(m_vn_date.group(1)))
            m_i = int(clean_ocr_digits(m_vn_date.group(2)))
            y_i = int(clean_ocr_digits(m_vn_date.group(3)))
            if 1 <= m_i <= 12 and 1 <= d_i <= 31:
                fields["issueDate"] = f"{y_i:04d}-{m_i:02d}-{d_i:02d}"

    mst_value_pat = r"((?:[0-9OlI|]\s*){10}(?:-\s*(?:[0-9OlI|]\s*){3})?)"
    mst_label_pat = r"(?:MST|Mã\s*số\s*thuế(?:\s*\(Tax\s*(?:code|ID)\))?|Tax\s*(?:Code|ID))(?:\s*(?:bên\s*(?:bán|mua)|người\s*(?:bán|mua)|NCC|seller|buyer))?"

    m_seller_mst = re.search(
        rf"(?:Đơn\s*vị\s*bán(?:\s*hàng)?|Người\s*bán|Bên\s*bán|Seller|NCC).*?{mst_label_pat}\s*[:#]?\s*[\r\n \t]*{mst_value_pat}",
        text,
        re.IGNORECASE | re.DOTALL,
    )
    all_msts = [
        normalize_spaced_tax_code(m.group(1))
        for m in re.finditer(
            rf"{mst_label_pat}\s*[:#]?\s*[\r\n \t]*{mst_value_pat}",
            text,
            re.IGNORECASE,
        )
    ]
    all_msts = [mst for mst in all_msts if re.fullmatch(r"\d{10}(?:-\d{3})?", mst)]

    if m_seller_mst:
        normalized_seller = normalize_spaced_tax_code(m_seller_mst.group(1))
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
        normalized_buyer = normalize_spaced_tax_code(m_buyer_mst.group(1))
        if re.fullmatch(r"\d{10}(?:-\d{3})?", normalized_buyer):
            fields["buyerTaxCode"] = normalized_buyer
    elif len(all_msts) >= 2:
        seller_mst = fields.get("sellerTaxCode")
        distinct_buyer = next((mst for mst in all_msts if mst != seller_mst), None)
        if distinct_buyer:
            fields["buyerTaxCode"] = distinct_buyer

    m_explicit_seller = re.search(rf"MST\s*(?:bên|người)\s*bán\s*[:#]?\s*{mst_value_pat}", text, re.IGNORECASE)
    if m_explicit_seller:
        val = normalize_spaced_tax_code(m_explicit_seller.group(1))
        if re.fullmatch(r"\d{10}(?:-\d{3})?", val):
            fields["sellerTaxCode"] = val
            fields["vendorTaxCode"] = val
    m_explicit_buyer = re.search(rf"MST\s*(?:bên|người)\s*mua\s*[:#]?\s*{mst_value_pat}", text, re.IGNORECASE)
    if m_explicit_buyer:
        val = normalize_spaced_tax_code(m_explicit_buyer.group(1))
        if re.fullmatch(r"\d{10}(?:-\d{3})?", val):
            fields["buyerTaxCode"] = val

    m_seller_name = re.search(
        r"(?:Đơn\s*vị\s*bán\s*hàng(?:\s*\(Seller\))?|Người\s*bán|Seller)\s*[:#]?\s*([^\n\r]{3,120})",
        text,
        re.IGNORECASE,
    )
    if m_seller_name:
        fields["sellerName"] = m_seller_name.group(1).strip()

    m_bank = re.search(
        r"(?:Số\s*tài\s*khoản(?:\s*\(A/C\))?|STK|Bank\s*Account|Account\s*No\.?)\s*[:#]?\s*([0-9OlI|]{6,22})",
        text,
        re.IGNORECASE,
    )
    if m_bank:
        fields["sellerBankAccount"] = clean_ocr_digits(m_bank.group(1).strip())

    m_curr = re.search(r"(?:Loại\s*tiền|Currency)\s*[:#]?\s*(VND|USD|EUR)", text, re.IGNORECASE)
    fields["currency"] = m_curr.group(1).upper() if m_curr else "VND"

    amt_pat = r"(-?[0-9OlI|][0-9OlI|.,]*(?:\s+[0-9OlI|]{3})*)"

    m_sub = re.search(
        rf"(?:Cộng\s*tiền\s*hàng(?:\s*\([^)]*\))?|Tiền\s*hàng\s*chưa\s*thuế|Subtotal|Sub\s*total)\s*[:#]?\s*[\r\n \t]*{amt_pat}",
        text,
        re.IGNORECASE,
    )
    if m_sub:
        fields["subtotalVnd"] = _parse_int_vnd(clean_ocr_digits(m_sub.group(1)), 0)

    m_disc = re.search(
        rf"(?:Chiết\s*khấu(?:\s*thương\s*mại)?|Discount)\s*[:#]?\s*[\r\n \t]*{amt_pat}",
        text,
        re.IGNORECASE,
    )
    if m_disc:
        fields["discountVnd"] = abs(_parse_int_vnd(clean_ocr_digits(m_disc.group(1)), 0))

    m_fee = re.search(
        rf"(?:Phí\s*(?:khác|dịch\s*vụ|vận\s*chuyển)|Tổng\s*phí|Other\s*Fee)\s*[:#]?\s*[\r\n \t]*{amt_pat}",
        text,
        re.IGNORECASE,
    )
    if m_fee:
        fields["feeVnd"] = abs(_parse_int_vnd(clean_ocr_digits(m_fee.group(1)), 0))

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
        fields["vatAmountVnd"] = _parse_int_vnd(clean_ocr_digits(m_vat_amt.group(1)), 0)

    m_total = re.search(
        rf"(?:Tổng\s*cộng\s*tiền\s*thanh\s*toán(?:\s*\([^)]*\))?|Tổng\s*tiền\s*thanh\s*toán(?:\s*\([^)]*\))?|Tổng\s*thanh\s*toán|Grand\s*Total|Total\s*(?:Payment|Amount))\s*[:#]?\s*[\r\n \t]*{amt_pat}",
        text,
        re.IGNORECASE,
    )
    if m_total:
        fields["totalVnd"] = _parse_int_vnd(clean_ocr_digits(m_total.group(1)), 0)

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
