from __future__ import annotations

import base64
from datetime import date, timedelta

from fastapi.testclient import TestClient

from app.main import app
from app.reconciliation.benchmark import run_benchmark_suite
from app.reconciliation.document_extractor import (
    _apply_safe_vat_inference,
    _assign_field_keys_to_boxes,
    clear_extraction_cache,
    extract_document,
    parse_invoice_text_fields,
)
from app.reconciliation.expense_matcher import (
    ExpectedExpenseInput,
    ExpenseMatchRequest,
    ExtractedExpenseInvoiceInput,
    match_expense_invoice,
)
from app.reconciliation.llm_client import ReconciliationLlmClient
from app.reconciliation.models import ExtractDocumentRequest, OcrBoundingBox
from app.reconciliation.sample_generator import _build_nd123_xml
from app.reconciliation.telemetry import default_telemetry


def test_discount_and_fee_no_vat_formula_false_positive() -> None:
    res = match_expense_invoice(
        ExpenseMatchRequest(
            expected=ExpectedExpenseInput(
                code="EXP-DISC",
                expectedSubtotalVnd=10_000_000,
                expectedVatVnd=800_000,
                expectedTotalVnd=10_400_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            extracted=ExtractedExpenseInvoiceInput(
                invoiceNumber="00000202",
                invoiceSeries="1C26TBM",
                issueDate=date.today().isoformat(),
                sellerTaxCode="0312456782",
                buyerTaxCode="0101245486",
                subtotalVnd=10_000_000,
                discountVnd=500_000,
                feeVnd=100_000,
                vatAmountVnd=800_000,
                totalVnd=10_400_000,
            ),
            runFraudShield=True,
            hasDigitalSignature=True,
        )
    )
    assert res.matchStatus == "matched"
    assert [f.code for f in res.fraudFindings] == []


def test_duplicate_invoice_normalizes_leading_zeros_and_case() -> None:
    res = match_expense_invoice(
        ExpenseMatchRequest(
            expected=ExpectedExpenseInput(
                code="EXP-DUP",
                expectedSubtotalVnd=1_000_000,
                expectedVatVnd=100_000,
                expectedTotalVnd=1_100_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0101245486",
            ),
            extracted=ExtractedExpenseInvoiceInput(
                invoiceNumber="102",
                invoiceSeries="1c26tvr",
                issueDate=date.today().isoformat(),
                sellerTaxCode="0312456782",
                buyerTaxCode="0101245486",
                subtotalVnd=1_000_000,
                vatAmountVnd=100_000,
                totalVnd=1_100_000,
            ),
            runFraudShield=True,
            hasDigitalSignature=True,
            existingInvoiceKeys=["0312456782|1C26TVR|00000102"],
        )
    )
    assert "DUPLICATE_INVOICE" in [f.code for f in res.fraudFindings]


def test_advisory_warnings_for_future_date_and_same_mst() -> None:
    future_date = (date.today() + timedelta(days=10)).isoformat()
    res = match_expense_invoice(
        ExpenseMatchRequest(
            expected=ExpectedExpenseInput(
                code="EXP-WARN",
                expectedSubtotalVnd=1_000_000,
                expectedVatVnd=100_000,
                expectedTotalVnd=1_100_000,
                vendorTaxCode="0312456782",
                buyerTaxCode="0312456782",
            ),
            extracted=ExtractedExpenseInvoiceInput(
                invoiceNumber="900",
                invoiceSeries="1C26TVR",
                issueDate=future_date,
                sellerTaxCode="0312456782",
                buyerTaxCode="0312456782",
                subtotalVnd=1_000_000,
                vatAmountVnd=100_000,
                totalVnd=1_100_000,
            ),
            runFraudShield=True,
            hasDigitalSignature=True,
        )
    )
    assert res.matchStatus == "matched"
    assert len(res.warnings) == 2


def test_safe_vat_inference_accepts_legal_rate_and_rejects_bad_math() -> None:
    fields_ok = {"subtotalVnd": 10_000_000, "totalVnd": 10_800_000}
    inferred_ok, warnings_ok = _apply_safe_vat_inference(fields_ok, [])
    assert "vatAmountVnd" in inferred_ok
    assert fields_ok["vatAmountVnd"] == 800_000
    assert len(warnings_ok) == 1

    fields_bad = {"subtotalVnd": 10_000_000, "totalVnd": 11_370_000}
    inferred_bad, _ = _apply_safe_vat_inference(fields_bad, [])
    assert "vatAmountVnd" not in inferred_bad
    assert "vatAmountVnd" not in fields_bad


def test_multiline_parser_and_ocr_digit_cleanup() -> None:
    sample = (
        "Số hóa đơn:\n00000777\n"
        "Ký hiệu: 1C26TVR\n"
        "Ngày 05 tháng 12 năm 2026\n"
        "MST bên bán: O312456782\n"
        "MST bên mua: 0101245486\n"
        "Cộng tiền hàng:\n20,000,000\n"
        "Tiền thuế GTGT:\n2,000,000\n"
        "Tổng cộng tiền thanh toán:\n22,000,000\n"
    )
    fields, _ = parse_invoice_text_fields(sample)
    assert fields["invoiceNumber"] == "00000777"
    assert fields["invoiceSeries"] == "1C26TVR"
    assert fields["issueDate"] == "2026-12-05"
    assert fields["sellerTaxCode"] == "0312456782"
    assert fields["buyerTaxCode"] == "0101245486"
    assert fields["subtotalVnd"] == 20_000_000
    assert fields["vatAmountVnd"] == 2_000_000
    assert fields["totalVnd"] == 22_000_000


def test_multi_token_union_bbox_for_vn_long_date_and_spaced_mst() -> None:
    boxes = [
        OcrBoundingBox(id="b1", fieldKey="token", page=1, text="Ngày", bbox=(0.1, 0.2, 0.05, 0.02), confidence=0.95),
        OcrBoundingBox(id="b2", fieldKey="token", page=1, text="20", bbox=(0.16, 0.2, 0.03, 0.02), confidence=0.96),
        OcrBoundingBox(id="b3", fieldKey="token", page=1, text="tháng", bbox=(0.2, 0.2, 0.06, 0.02), confidence=0.94),
        OcrBoundingBox(id="b4", fieldKey="token", page=1, text="12", bbox=(0.27, 0.2, 0.03, 0.02), confidence=0.97),
        OcrBoundingBox(id="b5", fieldKey="token", page=1, text="năm", bbox=(0.31, 0.2, 0.05, 0.02), confidence=0.95),
        OcrBoundingBox(id="b6", fieldKey="token", page=1, text="2026", bbox=(0.37, 0.2, 0.06, 0.02), confidence=0.98),
        OcrBoundingBox(id="b7", fieldKey="token", page=1, text="MST:", bbox=(0.1, 0.3, 0.05, 0.02), confidence=0.99),
        OcrBoundingBox(id="b8", fieldKey="token", page=1, text="031", bbox=(0.16, 0.3, 0.04, 0.02), confidence=0.95),
        OcrBoundingBox(id="b9", fieldKey="token", page=1, text="245", bbox=(0.21, 0.3, 0.04, 0.02), confidence=0.92),
        OcrBoundingBox(id="b10", fieldKey="token", page=1, text="6782", bbox=(0.26, 0.3, 0.05, 0.02), confidence=0.96),
    ]
    _assign_field_keys_to_boxes(
        boxes,
        {"issueDate": "2026-12-20", "sellerTaxCode": "0312456782"},
    )
    date_box = next(b for b in boxes if b.fieldKey == "issueDate" and b.mapping == "unique")
    mst_box = next(b for b in boxes if b.fieldKey == "sellerTaxCode" and b.mapping == "unique")
    assert date_box.bbox[2] >= 0.25
    assert mst_box.bbox[2] > 0.12
    assert date_box.confidence == 0.94
    assert mst_box.confidence == 0.92


def test_circuit_breaker_trips_and_resets() -> None:
    client = ReconciliationLlmClient(circuit_failure_threshold=2, circuit_cooldown_seconds=120.0)
    client.record_failure("beeknoee")
    assert client.circuit_breaker_states()["beeknoee"]["status"] == "closed"
    client.record_failure("beeknoee")
    st = client.circuit_breaker_states()["beeknoee"]
    assert st["status"] == "open"
    assert st["retryAfterSec"] > 0
    client.record_success("beeknoee")
    assert client.circuit_breaker_states()["beeknoee"]["status"] == "closed"


def test_extraction_sha256_cache_hits_and_records_telemetry() -> None:
    clear_extraction_cache()
    default_telemetry.reset()
    xml_bytes = _build_nd123_xml(
        invoice_number="00000555",
        invoice_series="1C26TCX",
        issue_date="2026-12-20",
        seller_name="Minh An",
        seller_tax_code="0312456782",
        buyer_name="Verune",
        buyer_tax_code="0101245486",
        subtotal_vnd=10_000_000,
        vat_vnd=1_000_000,
        total_vnd=11_000_000,
        signed=True,
    )
    req = ExtractDocumentRequest(
        filename="cache-test.xml",
        mimeType="application/xml",
        docType="invoice_xml",
        contentBase64=base64.b64encode(xml_bytes).decode("ascii"),
    )
    first = extract_document(req)
    second = extract_document(req)
    assert first.ocrFields["invoiceNumber"] == second.ocrFields["invoiceNumber"] == "00000555"
    snap = default_telemetry.snapshot(
        circuit_breaker_states={},
        tesseract_ok=True,
        tesseract_langs=["eng", "vie"],
        llm_mode="deterministic",
        llm_live_configured=False,
        cache_size=1,
        cache_max=128,
    )
    assert snap.counters["totalExtractions"] == 2
    assert snap.counters["cacheHits"] == 1
    assert snap.cacheHitRatePct == 50.0


def test_monitor_endpoints_and_12case_benchmark_gates(monkeypatch) -> None:
    monkeypatch.setenv("AGENT_INTERNAL_SECRET", "test-monitor-secret")
    client = TestClient(app)
    m_res = client.get(
        "/internal/v1/monitor/metrics",
        headers={"x-agent-internal-secret": "test-monitor-secret"},
    )
    assert m_res.status_code == 200
    body = m_res.json()
    assert body["service"] == "verune-invoice-agent"
    assert "circuitBreakers" in body
    assert "latencyByFormat" in body

    from app.reconciliation.document_extractor import get_tesseract_status

    report = run_benchmark_suite()
    assert report.totalCases == 12
    tesseract_ok, _ = get_tesseract_status()
    if tesseract_ok:
        assert report.gates.allPassed, f"Benchmark failed: {report.gates.model_dump()} / {report.model_dump()}"
        assert report.fieldAccuracyPct >= 95.0
        assert report.bboxCoveragePct >= 90.0
        assert report.fraudF1 == 1.0
    else:
        non_ocr = [c for c in report.cases if c.format in ("xml", "pdf_vector")]
        assert len(non_ocr) == 9
        assert all(c.passed for c in non_ocr), f"Non-OCR benchmark failed: {[c.model_dump() for c in non_ocr if not c.passed]}"
        pdf_cases = [c for c in non_ocr if c.bboxApplicable]
        assert all(c.bboxFieldsMapped == 8 for c in pdf_cases)


def test_duplicate_invoice_normalizes_series_punctuation() -> None:
    from app.reconciliation.expense_matcher import (
        ExpectedExpenseInput,
        ExtractedExpenseInvoiceInput,
        ExpenseMatchRequest,
        match_expense_invoice,
    )

    req = ExpenseMatchRequest(
        expected=ExpectedExpenseInput(
            code="EXP-DUP-P1",
            expectedSubtotalVnd=10_000_000,
            expectedVatVnd=1_000_000,
            expectedTotalVnd=11_000_000,
            vendorTaxCode="0312456782",
            buyerTaxCode="0101245486",
        ),
        extracted=ExtractedExpenseInvoiceInput(
            invoiceNumber="00000102",
            invoiceSeries="1C26-TVR",
            issueDate="2026-12-28",
            sellerTaxCode="0312456782",
            buyerTaxCode="0101245486",
            subtotalVnd=10_000_000,
            vatAmountVnd=1_000_000,
            totalVnd=11_000_000,
        ),
        existingInvoiceKeys=["0312456782|1C26TVR|102"],
        runFraudShield=True,
        hasDigitalSignature=True,
    )
    res = match_expense_invoice(req)
    assert "DUPLICATE_INVOICE" in [f.code for f in res.fraudFindings]


def test_invoice_number_regex_handles_noisy_vietnamese_ocr_labels() -> None:
    for sample in (
        "S6 hoa don: 00000210\nKý hiệu: 1C26TBM",
        "Số hoá đơn: 00000210\nKý hiệu: 1C26TBM",
        "Sô hóa đơn 00000210\nMST: 0312345679",
        "Số: 00000210\nNgày lập: 23/12/2026",
    ):
        fields, _ = parse_invoice_text_fields(sample)
        assert fields.get("invoiceNumber") == "00000210", f"Failed on {sample!r}: {fields}"
