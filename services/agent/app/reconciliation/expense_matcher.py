from __future__ import annotations

import re
from datetime import date, timedelta
from typing import Any, Literal

from pydantic import BaseModel, Field

from .models import FraudFlag
from .telemetry import default_telemetry


def _normalize_tax_code(raw: str | None) -> str:
    return re.sub(r"[\s]", "", (raw or "").strip())


def _normalize_invoice_number(raw: str | None) -> str:
    cleaned = re.sub(r"\s+", "", (raw or "").strip()).upper()
    if cleaned.isdigit():
        return cleaned.lstrip("0") or "0"
    return cleaned


def _normalize_invoice_series(raw: str | None) -> str:
    return re.sub(r"[\s\-/_]+", "", (raw or "").strip()).upper()


def _normalize_invoice_key(raw_key: str) -> str:
    parts = [p.strip() for p in (raw_key or "").split("|")]
    if len(parts) != 3:
        return (raw_key or "").strip().upper()
    mst, series, num = parts
    return f"{_normalize_tax_code(mst)}|{_normalize_invoice_series(series)}|{_normalize_invoice_number(num)}"


def _validate_vn_mst(tax_code: str) -> bool:
    cleaned = re.sub(r"\s+", "", (tax_code or "").strip())
    if not re.fullmatch(r"\d{10}(?:-\d{3})?", cleaned):
        return False
    parts = cleaned.split("-")
    if len(parts) == 2 and parts[1] == "000":
        return False
    base = parts[0]
    digits = [int(c) for c in base]
    weights = [31, 29, 23, 19, 17, 13, 7, 5, 3]
    total = sum(d * w for d, w in zip(digits[:9], weights))
    check = 10 - (total % 11)
    return digits[9] == check


class ExpectedExpenseInput(BaseModel):
    code: str = ""
    expectedSubtotalVnd: int = Field(ge=0)
    expectedVatVnd: int = Field(default=0, ge=0)
    expectedTotalVnd: int = Field(ge=0)
    vendorTaxCode: str = ""
    buyerTaxCode: str = ""
    currency: str = "VND"


class ExtractedExpenseInvoiceInput(BaseModel):
    invoiceNumber: str = ""
    invoiceSeries: str = ""
    issueDate: str = ""
    sellerTaxCode: str = ""
    buyerTaxCode: str = ""
    subtotalVnd: int = 0
    discountVnd: int = 0
    feeVnd: int = 0
    vatAmountVnd: int = 0
    totalVnd: int = 0


# Backward-compatible aliases for existing tests and callers
ExpenseExpectedInput = ExpectedExpenseInput
ExpenseExtractedFields = ExtractedExpenseInvoiceInput


class ExpenseMismatchReason(BaseModel):
    code: str
    field: str
    expected: Any = None
    actual: Any = None
    deltaVnd: int | None = None
    messageVi: str


class ExpenseMatchRequest(BaseModel):
    expected: ExpectedExpenseInput
    extracted: ExtractedExpenseInvoiceInput
    tolerancePct: float = Field(default=2.0, ge=0.0)
    toleranceVnd: int = Field(default=50000, ge=0)
    runFraudShield: bool = False
    sha256: str = ""
    existingDocHashes: list[str] = Field(default_factory=list)
    existingInvoiceKeys: list[str] = Field(default_factory=list)
    hasDigitalSignature: bool | None = None
    watchlistTaxCodes: list[str] = Field(default_factory=list)


class ExpenseMatchResponse(BaseModel):
    matchStatus: Literal["matched", "mismatch"]
    mismatchReasons: list[ExpenseMismatchReason] = Field(default_factory=list)
    fraudFindings: list[FraudFlag] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    withinTolerance: bool = True
    deltaTotalVnd: int = 0
    fieldsChecked: int = 8


def _is_within_tolerance(expected: int, actual: int, tol_pct: float, tol_vnd: int) -> bool:
    delta = abs(actual - expected)
    if delta == 0:
        return True
    if expected == 0:
        return delta <= tol_vnd
    pct_cap = abs(expected) * (tol_pct / 100.0)
    effective_cap = min(tol_vnd, pct_cap) if tol_vnd > 0 and tol_pct > 0 else max(tol_vnd, pct_cap)
    return delta <= effective_cap


def _check_advisory_warnings(ext: ExtractedExpenseInvoiceInput, act_seller: str, act_buyer: str) -> list[str]:
    warnings: list[str] = []
    if act_seller and act_buyer and act_seller == act_buyer:
        warnings.append(
            f"Cảnh báo nghiệp vụ: MST bên bán trùng MST bên mua ({act_seller}). Cần xác minh chứng từ nội bộ."
        )
    raw_date = (ext.issueDate or "").strip()
    m_iso = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", raw_date)
    if m_iso:
        try:
            inv_date = date(int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3)))
            today = date.today()
            if inv_date > today + timedelta(days=3):
                warnings.append(
                    f"Cảnh báo ngày lập: Ngày hóa đơn ({raw_date}) nằm trong tương lai quá 3 ngày so với hiện tại."
                )
            elif inv_date < today - timedelta(days=365 * 5):
                warnings.append(
                    f"Cảnh báo ngày lập: Ngày hóa đơn ({raw_date}) cũ hơn 5 năm, vui lòng kiểm tra tính hợp lệ khấu trừ."
                )
        except ValueError:
            warnings.append(f"Cảnh báo ngày lập: Giá trị ngày '{raw_date}' không hợp lệ theo lịch.")
    return warnings


def match_expense_invoice(req: ExpenseMatchRequest) -> ExpenseMatchResponse:
    """Reconciles the 8 required fields against an expected expense within tolerance."""
    exp = req.expected
    ext = req.extracted
    reasons: list[ExpenseMismatchReason] = []
    fraud_findings: list[FraudFlag] = []

    if not ext.invoiceNumber.strip():
        reasons.append(
            ExpenseMismatchReason(
                code="MISSING_INVOICE_NUMBER",
                field="invoiceNumber",
                expected="Bắt buộc",
                actual="",
                messageVi="Thiếu số hóa đơn.",
            )
        )
    if not ext.invoiceSeries.strip():
        reasons.append(
            ExpenseMismatchReason(
                code="MISSING_INVOICE_SERIES",
                field="invoiceSeries",
                expected="Bắt buộc",
                actual="",
                messageVi="Thiếu ký hiệu hóa đơn.",
            )
        )
    if not ext.issueDate.strip():
        reasons.append(
            ExpenseMismatchReason(
                code="MISSING_ISSUE_DATE",
                field="issueDate",
                expected="Bắt buộc",
                actual="",
                messageVi="Thiếu ngày lập hóa đơn.",
            )
        )

    # Tax codes
    exp_seller = _normalize_tax_code(exp.vendorTaxCode)
    act_seller = _normalize_tax_code(ext.sellerTaxCode)
    if exp_seller and act_seller and exp_seller != act_seller:
        reasons.append(
            ExpenseMismatchReason(
                code="SELLER_TAX_CODE_MISMATCH",
                field="sellerTaxCode",
                expected=exp_seller,
                actual=act_seller,
                messageVi=f"MST bên bán ({act_seller}) không khớp nhà cung cấp ({exp_seller}).",
            )
        )
    elif not act_seller:
        reasons.append(
            ExpenseMismatchReason(
                code="MISSING_SELLER_TAX_CODE",
                field="sellerTaxCode",
                expected=exp_seller or "Bắt buộc",
                actual="",
                messageVi="Thiếu mã số thuế bên bán.",
            )
        )

    exp_buyer = _normalize_tax_code(exp.buyerTaxCode)
    act_buyer = _normalize_tax_code(ext.buyerTaxCode)
    if not act_buyer:
        reasons.append(
            ExpenseMismatchReason(
                code="MISSING_BUYER_TAX_CODE",
                field="buyerTaxCode",
                expected=exp_buyer or "Bắt buộc",
                actual="",
                messageVi="Thiếu mã số thuế bên mua (doanh nghiệp).",
            )
        )
    elif exp_buyer and act_buyer != exp_buyer:
        reasons.append(
            ExpenseMismatchReason(
                code="BUYER_TAX_CODE_MISMATCH",
                field="buyerTaxCode",
                expected=exp_buyer,
                actual=act_buyer,
                messageVi=f"MST bên mua ({act_buyer}) không khớp doanh nghiệp ({exp_buyer}).",
            )
        )

    # Amounts (strict tolerance check using MIN(pct, vnd))
    if not _is_within_tolerance(exp.expectedSubtotalVnd, ext.subtotalVnd, req.tolerancePct, req.toleranceVnd):
        delta = ext.subtotalVnd - exp.expectedSubtotalVnd
        reasons.append(
            ExpenseMismatchReason(
                code="SUBTOTAL_MISMATCH",
                field="subtotalVnd",
                expected=exp.expectedSubtotalVnd,
                actual=ext.subtotalVnd,
                deltaVnd=delta,
                messageVi=f"Tiền trước thuế ({ext.subtotalVnd:,}đ) lệch dự kiến ({exp.expectedSubtotalVnd:,}đ).",
            )
        )

    if not _is_within_tolerance(exp.expectedVatVnd, ext.vatAmountVnd, req.tolerancePct, req.toleranceVnd):
        delta = ext.vatAmountVnd - exp.expectedVatVnd
        reasons.append(
            ExpenseMismatchReason(
                code="VAT_MISMATCH",
                field="vatAmountVnd",
                expected=exp.expectedVatVnd,
                actual=ext.vatAmountVnd,
                deltaVnd=delta,
                messageVi=f"Tiền thuế GTGT ({ext.vatAmountVnd:,}đ) lệch dự kiến ({exp.expectedVatVnd:,}đ).",
            )
        )

    delta_total = ext.totalVnd - exp.expectedTotalVnd
    if not _is_within_tolerance(exp.expectedTotalVnd, ext.totalVnd, req.tolerancePct, req.toleranceVnd):
        reasons.append(
            ExpenseMismatchReason(
                code="TOTAL_MISMATCH",
                field="totalVnd",
                expected=exp.expectedTotalVnd,
                actual=ext.totalVnd,
                deltaVnd=delta_total,
                messageVi=f"Tổng tiền ({ext.totalVnd:,}đ) lệch chi phí dự kiến ({exp.expectedTotalVnd:,}đ) vượt dung sai {req.tolerancePct:.0f}% / {req.toleranceVnd:,}đ.",
            )
        )

    # Always-on Fraud Shield (exact 5 canonical rule codes)
    if req.runFraudShield:
        if act_seller and not _validate_vn_mst(act_seller):
            fraud_findings.append(
                FraudFlag(
                    code="MST_CHECKSUM_INVALID",
                    severity="high",
                    titleVi="MST bên bán sai chữ số kiểm tra mod-11",
                    detailVi=f"MST '{act_seller}' không hợp lệ theo chuẩn kiểm tra Bộ Tài chính.",
                    evidence={"sellerTaxCode": act_seller},
                )
            )
        clean_watch = {_normalize_tax_code(x).split("-")[0] for x in req.watchlistTaxCodes if x}
        if act_seller and act_seller.split("-")[0] in clean_watch:
            fraud_findings.append(
                FraudFlag(
                    code="MST_WATCHLIST_HIT",
                    severity="critical",
                    titleVi="MST bên bán nằm trong danh sách cảnh báo (Watchlist)",
                    detailVi=f"MST '{act_seller}' trùng danh sách rủi ro.",
                    evidence={"sellerTaxCode": act_seller},
                )
            )
        if ext.subtotalVnd != 0 or ext.vatAmountVnd != 0 or ext.totalVnd != 0 or ext.discountVnd != 0 or ext.feeVnd != 0:
            net_expected = ext.subtotalVnd - ext.discountVnd + ext.feeVnd + ext.vatAmountVnd
            plain_expected = ext.subtotalVnd + ext.vatAmountVnd
            matches_net = abs(net_expected - ext.totalVnd) <= 2
            matches_plain = abs(plain_expected - ext.totalVnd) <= 2
            if not matches_net and not matches_plain:
                detail_formula = (
                    f"{ext.subtotalVnd:,} - {ext.discountVnd:,} + {ext.feeVnd:,} + {ext.vatAmountVnd:,} ≠ {ext.totalVnd:,}."
                    if (ext.discountVnd or ext.feeVnd)
                    else f"{ext.subtotalVnd:,} + {ext.vatAmountVnd:,} ≠ {ext.totalVnd:,}."
                )
                fraud_findings.append(
                    FraudFlag(
                        code="VAT_FORMULA_MISMATCH",
                        severity="high",
                        titleVi="Sai lệch công thức tiền hàng + VAT ≠ tổng tiền",
                        detailVi=detail_formula,
                        evidence={
                            "subtotalVnd": ext.subtotalVnd,
                            "discountVnd": ext.discountVnd,
                            "feeVnd": ext.feeVnd,
                            "vatAmountVnd": ext.vatAmountVnd,
                            "totalVnd": ext.totalVnd,
                        },
                    )
                )
        if req.hasDigitalSignature is False:
            fraud_findings.append(
                FraudFlag(
                    code="MISSING_DIGITAL_SIGNATURE",
                    severity="high",
                    titleVi="Hóa đơn XML thiếu chữ ký số <DSCKS>",
                    detailVi="Tệp hóa đơn điện tử không chứa chữ ký số hợp lệ.",
                    evidence={},
                )
            )
        inv_key = (
            f"{act_seller}|{_normalize_invoice_series(ext.invoiceSeries)}|{_normalize_invoice_number(ext.invoiceNumber)}"
            if act_seller and ext.invoiceNumber.strip()
            else ""
        )
        normalized_existing_keys = {_normalize_invoice_key(k) for k in req.existingInvoiceKeys if k}
        if (req.sha256 and req.sha256 in req.existingDocHashes) or (inv_key and inv_key in normalized_existing_keys):
            fraud_findings.append(
                FraudFlag(
                    code="DUPLICATE_INVOICE",
                    severity="critical",
                    titleVi="Phát hiện hóa đơn trùng lặp",
                    detailVi=f"Hóa đơn {ext.invoiceNumber} hoặc mã băm SHA-256 đã tồn tại trong hệ thống.",
                    evidence={"invoiceKey": inv_key, "sha256": req.sha256},
                )
            )

    advisory_warnings = _check_advisory_warnings(ext, act_seller, act_buyer)
    default_telemetry.record_match(fraud_count=len(fraud_findings))

    match_status: Literal["matched", "mismatch"] = "matched" if not reasons else "mismatch"
    return ExpenseMatchResponse(
        matchStatus=match_status,
        mismatchReasons=reasons,
        fraudFindings=fraud_findings,
        warnings=advisory_warnings,
        withinTolerance=not reasons,
        deltaTotalVnd=delta_total,
        fieldsChecked=8,
    )
