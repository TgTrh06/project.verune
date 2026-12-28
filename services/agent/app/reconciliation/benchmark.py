from __future__ import annotations

import argparse
import base64
import io
import json
import os
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Literal

from PIL import Image, ImageDraw, ImageFont
from pydantic import BaseModel, Field
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

from .document_extractor import (
    CORE_FIELD_KEYS,
    extract_document,
)
from .expense_matcher import (
    ExpectedExpenseInput,
    ExpenseMatchRequest,
    ExtractedExpenseInvoiceInput,
    match_expense_invoice,
)
from .models import DocType, ExtractDocumentRequest
from .sample_generator import (
    _build_nd123_xml,
    _build_scanned_png,
    _build_vector_pdf,
    _find_ttf_font_path,
    _get_pdf_font,
    _pdf_text,
)

BenchmarkFormat = Literal["xml", "pdf_vector", "pdf_scan", "image"]

GATE_FIELD_ACCURACY_MIN = 95.0
GATE_BBOX_COVERAGE_MIN = 90.0
GATE_FRAUD_F1_MIN = 1.0
GATE_LATENCY_P95_MAX_MS = 2500.0


class BenchmarkCaseResult(BaseModel):
    caseId: str
    titleVi: str
    format: BenchmarkFormat
    filename: str
    passed: bool
    fieldsMatched: int
    fieldsTotal: int = 8
    bboxFieldsMapped: int = 0
    bboxApplicable: bool = False
    expectedFraudCodes: list[str] = Field(default_factory=list)
    actualFraudCodes: list[str] = Field(default_factory=list)
    expectedMatchStatus: Literal["matched", "mismatch"] = "matched"
    actualMatchStatus: Literal["matched", "mismatch"] = "matched"
    provider: str = ""
    latencyMs: float = 0.0
    mismatchedFields: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class BenchmarkFormatSummary(BaseModel):
    format: BenchmarkFormat
    cases: int
    fieldAccuracyPct: float
    bboxCoveragePct: float | None = None
    latencyP50Ms: float
    latencyP95Ms: float


class BenchmarkGates(BaseModel):
    fieldAccuracyPassed: bool
    bboxCoveragePassed: bool
    fraudF1Passed: bool
    latencyP95Passed: bool
    allPassed: bool
    thresholds: dict[str, float]


class BenchmarkReport(BaseModel):
    ranAtIso: str
    totalCases: int
    passedCases: int
    fieldAccuracyPct: float
    bboxCoveragePct: float
    fraudPrecision: float
    fraudRecall: float
    fraudF1: float
    latencyP50Ms: float
    latencyP95Ms: float
    smartSkipRatePct: float
    byFormat: list[BenchmarkFormatSummary] = Field(default_factory=list)
    gates: BenchmarkGates
    cases: list[BenchmarkCaseResult] = Field(default_factory=list)


@dataclass(frozen=True)
class _GoldenCase:
    case_id: str
    title_vi: str
    fmt: BenchmarkFormat
    filename: str
    mime_type: str
    doc_type: DocType
    content: bytes
    expected_extracted: dict[str, Any]
    expected_expense: ExpectedExpenseInput
    expected_match_status: Literal["matched", "mismatch"]
    expected_fraud_codes: list[str]
    existing_invoice_keys: list[str]
    watchlist_tax_codes: list[str]
    bbox_applicable: bool


def _pct(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    n = len(ordered)
    if n == 1:
        return round(ordered[0], 2)
    idx = (p / 100.0) * (n - 1)
    lo = int(idx)
    hi = min(n - 1, lo + 1)
    return round(ordered[lo] + (ordered[hi] - ordered[lo]) * (idx - lo), 2)


def _build_custom_xml_discount_fee() -> bytes:
    """NĐ123 XML 8% VAT with <TTCKTMai> discount and <TPhi> fee."""
    return (
        """<?xml version="1.0" encoding="UTF-8"?>
<HDon>
  <DLHDon>
    <TTChung>
      <KHMSHDon>1</KHMSHDon>
      <KHHDon>1C26TBM</KHHDon>
      <SHDon>00000202</SHDon>
      <NLap>2026-12-20</NLap>
      <DVTTe>VND</DVTTe>
    </TTChung>
    <NDHDon>
      <NBan><Ten>Công ty TNHH Giải Pháp Số ABC</Ten><MST>0312456782</MST></NBan>
      <NMua><Ten>Verune Enterprise</Ten><MST>0101245486</MST></NMua>
      <DSHHDVu>
        <HHDVu><STT>1</STT><THHDVu>Gói bản quyền phần mềm</THHDVu><DVTinh>Gói</DVTinh><SLuong>1</SLuong><DGia>10000000</DGia><ThTien>10000000</ThTien><TSuat>8%</TSuat></HHDVu>
      </DSHHDVu>
      <TToan>
        <TgTCThue>10000000</TgTCThue>
        <TTCKTMai>500000</TTCKTMai>
        <TPhi>100000</TPhi>
        <TgTThue>800000</TgTThue>
        <TgTTTBSo>10400000</TgTTTBSo>
      </TToan>
    </NDHDon>
  </DLHDon>
  <DSCKS><NBan><Signature><SignatureValue>VALID_BM_SIG</SignatureValue><KeyInfo><X509Data><X509Certificate>CERT</X509Certificate></X509Data></KeyInfo></Signature></NBan></DSCKS>
</HDon>"""
    ).encode("utf-8")


def _build_custom_vector_pdf(lines: list[tuple[str, int]]) -> bytes:
    buf = io.BytesIO()
    font_name, unicode_ok = _get_pdf_font()
    c = canvas.Canvas(buf, pagesize=A4)
    _, h = A4
    y = h - 64
    for text, size in lines:
        c.setFont(font_name, size)
        c.drawString(54, y, _pdf_text(text, unicode_ok))
        y -= 24
    c.showPage()
    c.save()
    return buf.getvalue()


def _build_lowres_scan_png() -> bytes:
    """720px-wide scan image exercising the <1200px upscale & UnsharpMask pipeline."""
    img = Image.new("RGB", (720, 480), color=(244, 244, 240))
    draw = ImageDraw.Draw(img)
    ttf = _find_ttf_font_path()
    font_lg = ImageFont.truetype(ttf, 20) if ttf else ImageFont.load_default()
    font_md = ImageFont.truetype(ttf, 16) if ttf else ImageFont.load_default()
    lines = [
        "HÓA ĐƠN GIÁ TRỊ GIA TĂNG (BẢN SCAN NHỎ)",
        "Số hóa đơn: 00000211",
        "Ký hiệu: 1C26TBM",
        "Ngày lập: 2026-12-21",
        "Đơn vị bán hàng: Công ty Minh An",
        "MST: 0312456782",
        "MST bên mua: 0101245486",
        "Cộng tiền hàng: 5,000,000",
        "Tiền thuế GTGT: 500,000",
        "Tổng cộng tiền thanh toán: 5,500,000",
    ]
    draw.text((28, 22), lines[0], fill=(22, 22, 22), font=font_lg)
    y = 60
    for line in lines[1:]:
        draw.text((28, y), line, fill=(28, 28, 28), font=font_md)
        y += 38
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _build_multipage_scanned_pdf() -> bytes:
    """2-page scanned PDF: page 1 holds the invoice, page 2 is an appendix (tests early-stop)."""
    page1_bytes = _build_scanned_png(
        invoice_number="00000212",
        invoice_series="1C26TBM",
        issue_date="2026-12-22",
        seller_name="Công ty Minh An",
        seller_tax_code="0312456782",
        buyer_tax_code="0101245486",
        subtotal_vnd=12_000_000,
        vat_vnd=1_200_000,
        total_vnd=13_200_000,
    )
    page2 = Image.new("RGB", (1100, 720), color=(250, 250, 248))
    draw = ImageDraw.Draw(page2)
    ttf = _find_ttf_font_path()
    font = ImageFont.truetype(ttf, 24) if ttf else ImageFont.load_default()
    draw.text((60, 80), "PHỤ LỤC HỢP ĐỒNG (TRANG 2 - KHÔNG CHỨA TỔNG TIỀN)", fill=(40, 40, 40), font=font)
    draw.text((60, 140), "Ghi chú bàn giao hàng hóa đợt 1 cho phòng hành chính.", fill=(60, 60, 60), font=font)
    page1 = Image.open(io.BytesIO(page1_bytes)).convert("RGB")
    buf = io.BytesIO()
    page1.save(buf, format="PDF", save_all=True, append_images=[page2], resolution=150.0)
    return buf.getvalue()


def _build_golden_cases() -> list[_GoldenCase]:
    return [
        _GoldenCase(
            case_id="BM01_XML_CLEAN_10",
            title_vi="XML NĐ123 chuẩn VAT 10% có chữ ký số",
            fmt="xml",
            filename="bm01-clean-10.xml",
            mime_type="application/xml",
            doc_type="invoice_xml",
            content=_build_nd123_xml(
                invoice_number="00000201",
                invoice_series="1C26TBM",
                issue_date="2026-12-20",
                seller_name="Công ty TNHH Minh An",
                seller_tax_code="0312456782",
                buyer_name="Verune Enterprise",
                buyer_tax_code="0101245486",
                subtotal_vnd=20_000_000,
                vat_vnd=2_000_000,
                total_vnd=22_000_000,
                signed=True,
            ),
            expected_extracted={
                "invoiceNumber": "00000201",
                "invoiceSeries": "1C26TBM",
                "issueDate": "2026-12-20",
                "sellerTaxCode": "0312456782",
                "buyerTaxCode": "0101245486",
                "subtotalVnd": 20_000_000,
                "vatAmountVnd": 2_000_000,
                "totalVnd": 22_000_000,
            },
            expected_expense=ExpectedExpenseInput(
                code="BM01",
                expectedSubtotalVnd=20_000_000,
                expectedVatVnd=2_000_000,
                expectedTotalVnd=22_000_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            expected_match_status="matched",
            expected_fraud_codes=[],
            existing_invoice_keys=[],
            watchlist_tax_codes=["0312345679"],
            bbox_applicable=False,
        ),
        _GoldenCase(
            case_id="BM02_XML_VAT8_DISCOUNT",
            title_vi="XML NĐ123 VAT 8% kèm chiết khấu TTCKTMai & phí TPhi",
            fmt="xml",
            filename="bm02-discount-fee.xml",
            mime_type="application/xml",
            doc_type="invoice_xml",
            content=_build_custom_xml_discount_fee(),
            expected_extracted={
                "invoiceNumber": "00000202",
                "invoiceSeries": "1C26TBM",
                "issueDate": "2026-12-20",
                "sellerTaxCode": "0312456782",
                "buyerTaxCode": "0101245486",
                "subtotalVnd": 10_000_000,
                "vatAmountVnd": 800_000,
                "totalVnd": 10_400_000,
            },
            expected_expense=ExpectedExpenseInput(
                code="BM02",
                expectedSubtotalVnd=10_000_000,
                expectedVatVnd=800_000,
                expectedTotalVnd=10_400_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            expected_match_status="matched",
            expected_fraud_codes=[],
            existing_invoice_keys=[],
            watchlist_tax_codes=["0312345679"],
            bbox_applicable=False,
        ),
        _GoldenCase(
            case_id="BM03_XML_UNSIGNED",
            title_vi="XML NĐ123 thiếu chữ ký số <DSCKS>",
            fmt="xml",
            filename="bm03-unsigned.xml",
            mime_type="application/xml",
            doc_type="invoice_xml",
            content=_build_nd123_xml(
                invoice_number="00000203",
                invoice_series="1C26TBM",
                issue_date="2026-12-20",
                seller_name="Công ty Minh An",
                seller_tax_code="0312456782",
                buyer_name="Verune Enterprise",
                buyer_tax_code="0101245486",
                subtotal_vnd=15_000_000,
                vat_vnd=1_500_000,
                total_vnd=16_500_000,
                signed=False,
            ),
            expected_extracted={
                "invoiceNumber": "00000203",
                "invoiceSeries": "1C26TBM",
                "issueDate": "2026-12-20",
                "sellerTaxCode": "0312456782",
                "buyerTaxCode": "0101245486",
                "subtotalVnd": 15_000_000,
                "vatAmountVnd": 1_500_000,
                "totalVnd": 16_500_000,
            },
            expected_expense=ExpectedExpenseInput(
                code="BM03",
                expectedSubtotalVnd=15_000_000,
                expectedVatVnd=1_500_000,
                expectedTotalVnd=16_500_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            expected_match_status="matched",
            expected_fraud_codes=["MISSING_DIGITAL_SIGNATURE"],
            existing_invoice_keys=[],
            watchlist_tax_codes=["0312345679"],
            bbox_applicable=False,
        ),
        _GoldenCase(
            case_id="BM04_XML_VAT_TAMPER",
            title_vi="XML sửa tổng tiền làm sai công thức VAT",
            fmt="xml",
            filename="bm04-vat-tamper.xml",
            mime_type="application/xml",
            doc_type="invoice_xml",
            content=_build_nd123_xml(
                invoice_number="00000204",
                invoice_series="1C26TBM",
                issue_date="2026-12-21",
                seller_name="Công ty Minh An",
                seller_tax_code="0312456782",
                buyer_name="Verune Enterprise",
                buyer_tax_code="0101245486",
                subtotal_vnd=12_000_000,
                vat_vnd=1_200_000,
                total_vnd=13_900_000,
                signed=True,
            ),
            expected_extracted={
                "invoiceNumber": "00000204",
                "invoiceSeries": "1C26TBM",
                "issueDate": "2026-12-21",
                "sellerTaxCode": "0312456782",
                "buyerTaxCode": "0101245486",
                "subtotalVnd": 12_000_000,
                "vatAmountVnd": 1_200_000,
                "totalVnd": 13_900_000,
            },
            expected_expense=ExpectedExpenseInput(
                code="BM04",
                expectedSubtotalVnd=12_000_000,
                expectedVatVnd=1_200_000,
                expectedTotalVnd=13_200_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            expected_match_status="mismatch",
            expected_fraud_codes=["VAT_FORMULA_MISMATCH"],
            existing_invoice_keys=[],
            watchlist_tax_codes=["0312345679"],
            bbox_applicable=False,
        ),
        _GoldenCase(
            case_id="BM05_XML_DUPLICATE_PAD",
            title_vi="Chống trùng hóa đơn khi lệch số 0 đầu (102 vs 00000102)",
            fmt="xml",
            filename="bm05-duplicate-pad.xml",
            mime_type="application/xml",
            doc_type="invoice_xml",
            content=_build_nd123_xml(
                invoice_number="102",
                invoice_series="1c26tvr",
                issue_date="2026-12-21",
                seller_name="Công ty Minh An",
                seller_tax_code="0312456782",
                buyer_name="Verune Enterprise",
                buyer_tax_code="0101245486",
                subtotal_vnd=9_000_000,
                vat_vnd=900_000,
                total_vnd=9_900_000,
                signed=True,
            ),
            expected_extracted={
                "invoiceNumber": "102",
                "invoiceSeries": "1c26tvr",
                "issueDate": "2026-12-21",
                "sellerTaxCode": "0312456782",
                "buyerTaxCode": "0101245486",
                "subtotalVnd": 9_000_000,
                "vatAmountVnd": 900_000,
                "totalVnd": 9_900_000,
            },
            expected_expense=ExpectedExpenseInput(
                code="BM05",
                expectedSubtotalVnd=9_000_000,
                expectedVatVnd=900_000,
                expectedTotalVnd=9_900_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            expected_match_status="matched",
            expected_fraud_codes=["DUPLICATE_INVOICE"],
            existing_invoice_keys=["0312456782|1C26TVR|00000102"],
            watchlist_tax_codes=["0312345679"],
            bbox_applicable=False,
        ),
        _GoldenCase(
            case_id="BM06_PDF_VECTOR_CLEAN",
            title_vi="PDF vector chuẩn khớp 8/8 trường & BBox",
            fmt="pdf_vector",
            filename="bm06-pdf-clean.pdf",
            mime_type="application/pdf",
            doc_type="invoice_pdf",
            content=_build_vector_pdf(
                invoice_number="00000206",
                invoice_series="1C26TBM",
                issue_date="2026-12-20",
                seller_name="Công ty TNHH Minh An",
                seller_tax_code="0312456782",
                buyer_name="Verune Enterprise",
                buyer_tax_code="0101245486",
                subtotal_vnd=18_000_000,
                vat_vnd=1_800_000,
                total_vnd=19_800_000,
            ),
            expected_extracted={
                "invoiceNumber": "00000206",
                "invoiceSeries": "1C26TBM",
                "issueDate": "2026-12-20",
                "sellerTaxCode": "0312456782",
                "buyerTaxCode": "0101245486",
                "subtotalVnd": 18_000_000,
                "vatAmountVnd": 1_800_000,
                "totalVnd": 19_800_000,
            },
            expected_expense=ExpectedExpenseInput(
                code="BM06",
                expectedSubtotalVnd=18_000_000,
                expectedVatVnd=1_800_000,
                expectedTotalVnd=19_800_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            expected_match_status="matched",
            expected_fraud_codes=[],
            existing_invoice_keys=[],
            watchlist_tax_codes=["0312345679"],
            bbox_applicable=True,
        ),
        _GoldenCase(
            case_id="BM07_PDF_MISMATCH_AMT",
            title_vi="PDF vector lệch tổng tiền vượt ngưỡng dung sai",
            fmt="pdf_vector",
            filename="bm07-pdf-mismatch.pdf",
            mime_type="application/pdf",
            doc_type="invoice_pdf",
            content=_build_vector_pdf(
                invoice_number="00000207",
                invoice_series="1C26TBM",
                issue_date="2026-12-21",
                seller_name="Công ty TNHH Minh An",
                seller_tax_code="0312456782",
                buyer_name="Verune Enterprise",
                buyer_tax_code="0101245486",
                subtotal_vnd=16_500_000,
                vat_vnd=1_650_000,
                total_vnd=18_150_000,
            ),
            expected_extracted={
                "invoiceNumber": "00000207",
                "invoiceSeries": "1C26TBM",
                "issueDate": "2026-12-21",
                "sellerTaxCode": "0312456782",
                "buyerTaxCode": "0101245486",
                "subtotalVnd": 16_500_000,
                "vatAmountVnd": 1_650_000,
                "totalVnd": 18_150_000,
            },
            expected_expense=ExpectedExpenseInput(
                code="BM07",
                expectedSubtotalVnd=15_000_000,
                expectedVatVnd=1_500_000,
                expectedTotalVnd=16_500_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            expected_match_status="mismatch",
            expected_fraud_codes=[],
            existing_invoice_keys=[],
            watchlist_tax_codes=["0312345679"],
            bbox_applicable=True,
        ),
        _GoldenCase(
            case_id="BM08_PDF_VN_LONG_DATE",
            title_vi="PDF ngày dài tiếng Việt & MST có khoảng trắng (union BBox)",
            fmt="pdf_vector",
            filename="bm08-pdf-vn-date.pdf",
            mime_type="application/pdf",
            doc_type="invoice_pdf",
            content=_build_custom_vector_pdf([
                ("HÓA ĐƠN GIÁ TRỊ GIA TĂNG", 14),
                ("Số hóa đơn: 00000208   Ký hiệu: 1C26TBM", 11),
                ("Ngày 20 tháng 12 năm 2026", 11),
                ("Đơn vị bán hàng: Công ty Minh An", 11),
                ("MST: 031 245 6782", 11),
                ("MST bên mua: 0101245486", 11),
                ("Cộng tiền hàng: 10,000,000 VND", 11),
                ("Tiền thuế GTGT (10%): 1,000,000 VND", 11),
                ("Tổng cộng tiền thanh toán: 11,000,000 VND", 12),
            ]),
            expected_extracted={
                "invoiceNumber": "00000208",
                "invoiceSeries": "1C26TBM",
                "issueDate": "2026-12-20",
                "sellerTaxCode": "0312456782",
                "buyerTaxCode": "0101245486",
                "subtotalVnd": 10_000_000,
                "vatAmountVnd": 1_000_000,
                "totalVnd": 11_000_000,
            },
            expected_expense=ExpectedExpenseInput(
                code="BM08",
                expectedSubtotalVnd=10_000_000,
                expectedVatVnd=1_000_000,
                expectedTotalVnd=11_000_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            expected_match_status="matched",
            expected_fraud_codes=[],
            existing_invoice_keys=[],
            watchlist_tax_codes=["0312345679"],
            bbox_applicable=True,
        ),
        _GoldenCase(
            case_id="BM09_PDF_VAT0_DISAMBIG",
            title_vi="PDF VAT 0% kiểm tra tách BBox trùng giá trị tiền",
            fmt="pdf_vector",
            filename="bm09-pdf-vat0.pdf",
            mime_type="application/pdf",
            doc_type="invoice_pdf",
            content=_build_custom_vector_pdf([
                ("HÓA ĐƠN GIÁ TRỊ GIA TĂNG", 14),
                ("Số hóa đơn: 00000209   Ký hiệu: 1C26TBM", 11),
                ("Ngày lập: 2026-12-22", 11),
                ("Đơn vị bán hàng: Công ty Minh An", 11),
                ("MST: 0312456782", 11),
                ("MST bên mua: 0101245486", 11),
                ("Cộng tiền hàng: 10,000,000 VND", 11),
                ("Tiền thuế GTGT (0%): 0 VND", 11),
                ("Tổng cộng tiền thanh toán: 10,000,000 VND", 12),
            ]),
            expected_extracted={
                "invoiceNumber": "00000209",
                "invoiceSeries": "1C26TBM",
                "issueDate": "2026-12-22",
                "sellerTaxCode": "0312456782",
                "buyerTaxCode": "0101245486",
                "subtotalVnd": 10_000_000,
                "vatAmountVnd": 0,
                "totalVnd": 10_000_000,
            },
            expected_expense=ExpectedExpenseInput(
                code="BM09",
                expectedSubtotalVnd=10_000_000,
                expectedVatVnd=0,
                expectedTotalVnd=10_000_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            expected_match_status="matched",
            expected_fraud_codes=[],
            existing_invoice_keys=[],
            watchlist_tax_codes=["0312345679"],
            bbox_applicable=True,
        ),
        _GoldenCase(
            case_id="BM10_SCAN_PNG_RISKY_MST",
            title_vi="Ảnh scan PNG MST sai mod-11 & thuộc Watchlist",
            fmt="image",
            filename="bm10-scan-risky.png",
            mime_type="image/png",
            doc_type="invoice_image",
            content=_build_scanned_png(
                invoice_number="00000210",
                invoice_series="1C26TBM",
                issue_date="2026-12-23",
                seller_name="Doanh nghiệp Rủi Ro Mẫu",
                seller_tax_code="0312345679",
                buyer_tax_code="0101245486",
                subtotal_vnd=8_000_000,
                vat_vnd=800_000,
                total_vnd=8_800_000,
            ),
            expected_extracted={
                "invoiceNumber": "00000210",
                "invoiceSeries": "1C26TBM",
                "issueDate": "2026-12-23",
                "sellerTaxCode": "0312345679",
                "buyerTaxCode": "0101245486",
                "subtotalVnd": 8_000_000,
                "vatAmountVnd": 800_000,
                "totalVnd": 8_800_000,
            },
            expected_expense=ExpectedExpenseInput(
                code="BM10",
                expectedSubtotalVnd=8_000_000,
                expectedVatVnd=800_000,
                expectedTotalVnd=8_800_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            expected_match_status="mismatch",
            expected_fraud_codes=["MST_CHECKSUM_INVALID", "MST_WATCHLIST_HIT"],
            existing_invoice_keys=[],
            watchlist_tax_codes=["0312345679"],
            bbox_applicable=True,
        ),
        _GoldenCase(
            case_id="BM11_SCAN_PNG_LOWRES_UPSCALE",
            title_vi="Ảnh scan PNG nhỏ (720px) kiểm chứng upscale & làm nét",
            fmt="image",
            filename="bm11-scan-lowres.png",
            mime_type="image/png",
            doc_type="invoice_image",
            content=_build_lowres_scan_png(),
            expected_extracted={
                "invoiceNumber": "00000211",
                "invoiceSeries": "1C26TBM",
                "issueDate": "2026-12-21",
                "sellerTaxCode": "0312456782",
                "buyerTaxCode": "0101245486",
                "subtotalVnd": 5_000_000,
                "vatAmountVnd": 500_000,
                "totalVnd": 5_500_000,
            },
            expected_expense=ExpectedExpenseInput(
                code="BM11",
                expectedSubtotalVnd=5_000_000,
                expectedVatVnd=500_000,
                expectedTotalVnd=5_500_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            expected_match_status="matched",
            expected_fraud_codes=[],
            existing_invoice_keys=[],
            watchlist_tax_codes=["0312345679"],
            bbox_applicable=True,
        ),
        _GoldenCase(
            case_id="BM12_SCAN_PDF_MULTIPAGE_EARLYSTOP",
            title_vi="PDF scan 2 trang kiểm chứng dừng sớm (early-stop)",
            fmt="pdf_scan",
            filename="bm12-scan-multipage.pdf",
            mime_type="application/pdf",
            doc_type="invoice_pdf",
            content=_build_multipage_scanned_pdf(),
            expected_extracted={
                "invoiceNumber": "00000212",
                "invoiceSeries": "1C26TBM",
                "issueDate": "2026-12-22",
                "sellerTaxCode": "0312456782",
                "buyerTaxCode": "0101245486",
                "subtotalVnd": 12_000_000,
                "vatAmountVnd": 1_200_000,
                "totalVnd": 13_200_000,
            },
            expected_expense=ExpectedExpenseInput(
                code="BM12",
                expectedSubtotalVnd=12_000_000,
                expectedVatVnd=1_200_000,
                expectedTotalVnd=13_200_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            expected_match_status="matched",
            expected_fraud_codes=[],
            existing_invoice_keys=[],
            watchlist_tax_codes=["0312345679"],
            bbox_applicable=True,
        ),
    ]


def run_benchmark_suite() -> BenchmarkReport:
    """Runs the 12-case golden Vietnamese invoice benchmark deterministically without cache."""
    prev_mode = os.environ.get("AGENT_LLM_MODE")
    os.environ["AGENT_LLM_MODE"] = "deterministic"
    try:
        cases = _build_golden_cases()
        results: list[BenchmarkCaseResult] = []
        tp = fp = fn = 0
        total_fields_matched = 0
        total_fields_count = 0
        total_bbox_mapped = 0
        total_bbox_possible = 0
        all_latencies: list[float] = []
        smart_skipped_count = 0
        by_fmt_buckets: dict[BenchmarkFormat, list[BenchmarkCaseResult]] = {}

        for tc in cases:
            b64 = base64.b64encode(tc.content).decode("ascii")
            req = ExtractDocumentRequest(
                filename=tc.filename,
                mimeType=tc.mime_type,
                docType=tc.doc_type,
                contentBase64=b64,
            )
            t0 = time.perf_counter()
            ext_res = extract_document(req, use_cache=False)
            xml_fields = ext_res.xmlParsedFields
            has_sig = xml_fields.hasDigitalSignature if xml_fields is not None else None
            match_res = match_expense_invoice(
                ExpenseMatchRequest(
                    expected=tc.expected_expense,
                    extracted=ExtractedExpenseInvoiceInput(
                        invoiceNumber=str(ext_res.ocrFields.get("invoiceNumber") or ""),
                        invoiceSeries=str(ext_res.ocrFields.get("invoiceSeries") or ""),
                        issueDate=str(ext_res.ocrFields.get("issueDate") or ""),
                        sellerTaxCode=str(ext_res.ocrFields.get("sellerTaxCode") or ""),
                        buyerTaxCode=str(ext_res.ocrFields.get("buyerTaxCode") or ""),
                        subtotalVnd=int(ext_res.ocrFields.get("subtotalVnd") or 0),
                        discountVnd=int(ext_res.ocrFields.get("discountVnd") or 0),
                        feeVnd=int(ext_res.ocrFields.get("feeVnd") or 0),
                        vatAmountVnd=int(ext_res.ocrFields.get("vatAmountVnd") or 0),
                        totalVnd=int(ext_res.ocrFields.get("totalVnd") or 0),
                    ),
                    runFraudShield=True,
                    hasDigitalSignature=has_sig,
                    existingInvoiceKeys=tc.existing_invoice_keys,
                    watchlistTaxCodes=tc.watchlist_tax_codes,
                )
            )
            latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            all_latencies.append(latency_ms)

            matched_fields = 0
            mismatched_fields: list[str] = []
            for key in CORE_FIELD_KEYS:
                exp_val = tc.expected_extracted.get(key)
                act_val = ext_res.ocrFields.get(key)
                if isinstance(exp_val, int):
                    ok = int(act_val) == exp_val if act_val is not None else False
                else:
                    ok = str(act_val or "").strip().lower() == str(exp_val or "").strip().lower()
                if ok:
                    matched_fields += 1
                else:
                    mismatched_fields.append(f"{key}: expected={exp_val!r} actual={act_val!r}")

            if "+" not in ext_res.extractionProvider:
                smart_skipped_count += 1

            total_fields_matched += matched_fields
            total_fields_count += len(CORE_FIELD_KEYS)

            mapped_bbox_fields = len(
                {b.fieldKey for b in ext_res.boundingBoxes if b.fieldKey in CORE_FIELD_KEYS and b.mapping == "unique"}
            )
            if tc.bbox_applicable:
                total_bbox_mapped += mapped_bbox_fields
                total_bbox_possible += len(CORE_FIELD_KEYS)

            exp_fraud = set(tc.expected_fraud_codes)
            act_fraud = {f.code for f in match_res.fraudFindings}
            tp += len(exp_fraud & act_fraud)
            fp += len(act_fraud - exp_fraud)
            fn += len(exp_fraud - act_fraud)

            case_passed = (
                matched_fields == len(CORE_FIELD_KEYS)
                and match_res.matchStatus == tc.expected_match_status
                and exp_fraud == act_fraud
            )
            item = BenchmarkCaseResult(
                caseId=tc.case_id,
                titleVi=tc.title_vi,
                format=tc.fmt,
                filename=tc.filename,
                passed=case_passed,
                fieldsMatched=matched_fields,
                fieldsTotal=len(CORE_FIELD_KEYS),
                bboxFieldsMapped=mapped_bbox_fields,
                bboxApplicable=tc.bbox_applicable,
                expectedFraudCodes=sorted(exp_fraud),
                actualFraudCodes=sorted(act_fraud),
                expectedMatchStatus=tc.expected_match_status,
                actualMatchStatus=match_res.matchStatus,
                provider=ext_res.extractionProvider,
                latencyMs=latency_ms,
                mismatchedFields=mismatched_fields,
                warnings=list(dict.fromkeys([*ext_res.warnings, *match_res.warnings])),
            )
            results.append(item)
            by_fmt_buckets.setdefault(tc.fmt, []).append(item)

        field_acc = round((total_fields_matched / total_fields_count) * 100.0, 2) if total_fields_count else 0.0
        bbox_cov = round((total_bbox_mapped / total_bbox_possible) * 100.0, 2) if total_bbox_possible else 0.0
        precision = round(tp / (tp + fp), 4) if (tp + fp) > 0 else 1.0
        recall = round(tp / (tp + fn), 4) if (tp + fn) > 0 else 1.0
        f1 = round((2 * precision * recall) / (precision + recall), 4) if (precision + recall) > 0 else 0.0
        p50 = _pct(all_latencies, 50.0)
        p95 = _pct(all_latencies, 95.0)
        smart_skip_pct = round((smart_skipped_count / len(cases)) * 100.0, 2) if cases else 0.0

        by_format: list[BenchmarkFormatSummary] = []
        for fmt_key in ("xml", "pdf_vector", "pdf_scan", "image"):
            bucket = by_fmt_buckets.get(fmt_key, [])
            if not bucket:
                continue
            f_acc = round(
                (sum(c.fieldsMatched for c in bucket) / sum(c.fieldsTotal for c in bucket)) * 100.0,
                2,
            )
            b_items = [c for c in bucket if c.bboxApplicable]
            b_cov = (
                round((sum(c.bboxFieldsMapped for c in b_items) / (len(b_items) * 8)) * 100.0, 2)
                if b_items
                else None
            )
            lats = [c.latencyMs for c in bucket]
            by_format.append(
                BenchmarkFormatSummary(
                    format=fmt_key,
                    cases=len(bucket),
                    fieldAccuracyPct=f_acc,
                    bboxCoveragePct=b_cov,
                    latencyP50Ms=_pct(lats, 50.0),
                    latencyP95Ms=_pct(lats, 95.0),
                )
            )

        gates = BenchmarkGates(
            fieldAccuracyPassed=field_acc >= GATE_FIELD_ACCURACY_MIN,
            bboxCoveragePassed=bbox_cov >= GATE_BBOX_COVERAGE_MIN,
            fraudF1Passed=f1 >= GATE_FRAUD_F1_MIN,
            latencyP95Passed=p95 < GATE_LATENCY_P95_MAX_MS,
            allPassed=(
                field_acc >= GATE_FIELD_ACCURACY_MIN
                and bbox_cov >= GATE_BBOX_COVERAGE_MIN
                and f1 >= GATE_FRAUD_F1_MIN
                and p95 < GATE_LATENCY_P95_MAX_MS
            ),
            thresholds={
                "fieldAccuracyMinPct": GATE_FIELD_ACCURACY_MIN,
                "bboxCoverageMinPct": GATE_BBOX_COVERAGE_MIN,
                "fraudF1Min": GATE_FRAUD_F1_MIN,
                "latencyP95MaxMs": GATE_LATENCY_P95_MAX_MS,
            },
        )

        return BenchmarkReport(
            ranAtIso=datetime.now(timezone.utc).isoformat(),
            totalCases=len(results),
            passedCases=sum(1 for r in results if r.passed),
            fieldAccuracyPct=field_acc,
            bboxCoveragePct=bbox_cov,
            fraudPrecision=precision,
            fraudRecall=recall,
            fraudF1=f1,
            latencyP50Ms=p50,
            latencyP95Ms=p95,
            smartSkipRatePct=smart_skip_pct,
            byFormat=by_format,
            gates=gates,
            cases=results,
        )
    finally:
        if prev_mode is None:
            os.environ.pop("AGENT_LLM_MODE", None)
        else:
            os.environ["AGENT_LLM_MODE"] = prev_mode


def _main() -> int:
    parser = argparse.ArgumentParser(description="Verune 12-case Vietnamese invoice benchmark suite")
    parser.add_argument("--strict", action="store_true", help="Exit non-zero if any CI quality gate fails")
    parser.add_argument("--json", dest="json_path", default="", help="Optional path to save full JSON report")
    args = parser.parse_args()

    report = run_benchmark_suite()
    print(f"=== VERUNE 12-CASE BENCHMARK ({report.ranAtIso}) ===")
    for c in report.cases:
        status_str = "PASS" if c.passed else "FAIL"
        bbox_str = f"{c.bboxFieldsMapped}/8" if c.bboxApplicable else "N/A"
        print(
            f"[{status_str}] {c.caseId:<34} fmt={c.format:<10} "
            f"fields={c.fieldsMatched}/8 bbox={bbox_str:<4} "
            f"fraud={c.actualFraudCodes} lat={c.latencyMs:.1f}ms"
        )
        for m in c.mismatchedFields:
            print(f"       -> mismatch: {m}")
    print(
        f"\nSUMMARY: passed={report.passedCases}/{report.totalCases} | "
        f"FieldAcc={report.fieldAccuracyPct:.2f}% (gate>={GATE_FIELD_ACCURACY_MIN}%) | "
        f"BBoxCov={report.bboxCoveragePct:.2f}% (gate>={GATE_BBOX_COVERAGE_MIN}%) | "
        f"FraudF1={report.fraudF1:.4f} (P={report.fraudPrecision:.2f}, R={report.fraudRecall:.2f}) | "
        f"p50={report.latencyP50Ms:.1f}ms p95={report.latencyP95Ms:.1f}ms (gate<{GATE_LATENCY_P95_MAX_MS}ms)"
    )

    if args.json_path:
        with open(args.json_path, "w", encoding="utf-8") as fh:
            json.dump(report.model_dump(), fh, ensure_ascii=False, indent=2)
        print(f"Saved JSON report to: {args.json_path}")

    if args.strict and not report.gates.allPassed:
        print("BENCHMARK QUALITY GATE FAILED!", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(_main())
