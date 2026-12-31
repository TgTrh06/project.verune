from __future__ import annotations

import base64
import io
import zipfile

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.reconciliation.document_extractor import clear_extraction_cache, extract_document
from app.reconciliation.expense_matcher import (
    ExpectedExpenseInput,
    ExpenseMatchRequest,
    ExtractedExpenseInvoiceInput,
    _validate_vn_mst,
    match_expense_invoice,
)
from app.reconciliation.models import ExtractDocumentRequest
from app.reconciliation.sample_generator import (
    build_demo_samples_zip,
    get_demo_samples,
)

AUTH_SECRET = "sample-library-secret-16c"

# Real PII & certificate fragments from user's original pasted invoice — MUST NEVER appear anywhere.
FORBIDDEN_PII_TOKENS = [
    "TRÍ ANH",
    "0110556015",
    "Nguyễn Gia Huy",
    "0968612580",
    "001204022665",
    "Phạm Tuấn Tài",
    "0045844AA86CDA49D98BDD23F56558CEF1",
    "PMRmrekCAMjp41M4CR",
    "l8sCXL5AhChe",
    "MIIFCDCCA",
    "MIIGWDCCBEC",
]


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENT_LLM_MODE", "deterministic")
    monkeypatch.setenv("AGENT_INTERNAL_SECRET", AUTH_SECRET)
    clear_extraction_cache()


def test_catalog_has_16_samples_4_featured_and_accurate_metadata() -> None:
    samples = get_demo_samples()
    assert len(samples) == 16

    featured = [s for s in samples.values() if s.descriptor.featured]
    assert len(featured) == 4
    assert {s.descriptor.id for s in featured} == {
        "SAMPLE_CLEAN_XML",
        "SAMPLE_AMOUNT_MISMATCH_PDF",
        "SAMPLE_MISSING_SIG_XML",
        "SAMPLE_RISKY_MST_SCAN",
    }

    for sample in samples.values():
        d = sample.descriptor
        assert d.fileSizeBytes == len(sample.content)
        assert d.fileSizeBytes > 0
        assert d.format in ("xml", "pdf", "png")
        assert d.group in ("core", "xml_nd123", "pdf_layout", "scan_hard")
        assert d.difficulty in ("standard", "hard", "extreme")
        assert d.titleEn and d.subtitleEn
        assert d.invoiceNumber and d.invoiceSeries and d.issueDate
        assert d.tags and len(d.tags) >= 1
        if d.category == "clean":
            assert _validate_vn_mst(d.vendorTaxCode), f"Invalid Mod-11 vendor MST on {d.id}"
            assert _validate_vn_mst(d.buyerTaxCode), f"Invalid Mod-11 buyer MST on {d.id}"


def test_zero_real_pii_or_certificates_in_any_sample() -> None:
    samples = get_demo_samples()
    for sample in samples.values():
        text_repr = sample.content.decode("utf-8", errors="ignore")
        meta_repr = sample.descriptor.model_dump_json()
        for token in FORBIDDEN_PII_TOKENS:
            assert token not in text_repr, f"Forbidden token leaked in content of {sample.descriptor.id}"
            assert token not in meta_repr, f"Forbidden token leaked in metadata of {sample.descriptor.id}"


def test_archive_endpoint_auth_dedup_exact_bytes_and_404() -> None:
    client = TestClient(app)

    # Unauthenticated fails closed
    r_unauth = client.post("/internal/v1/demo/samples/archive", json={"sampleIds": ["SAMPLE_CLEAN_XML"]})
    assert r_unauth.status_code == 401

    headers = {"x-agent-internal-secret": AUTH_SECRET}
    r_404 = client.post(
        "/internal/v1/demo/samples/archive",
        headers=headers,
        json={"sampleIds": ["SAMPLE_CLEAN_XML", "UNKNOWN_SAMPLE_999"]},
    )
    assert r_404.status_code == 404

    req_ids = [
        "SAMPLE_CLEAN_XML",
        "SAMPLE_EDU_KCT_B2B_XML",
        "SAMPLE_EDU_DISPLAY_CLEAN_PDF",
        "SAMPLE_EDU_SCAN_CLEAN_PNG",
        "SAMPLE_CLEAN_XML",  # duplicate should be deduplicated
    ]
    r_ok = client.post("/internal/v1/demo/samples/archive", headers=headers, json={"sampleIds": req_ids})
    assert r_ok.status_code == 200
    assert r_ok.headers["content-type"].startswith("application/zip")
    assert "4-files.zip" in r_ok.headers.get("content-disposition", "")

    catalog = get_demo_samples()
    with zipfile.ZipFile(io.BytesIO(r_ok.content), "r") as zf:
        names = zf.namelist()
        assert len(names) == 4
        for sid in req_ids[:4]:
            sample = catalog[sid]
            assert zf.read(sample.descriptor.filename) == sample.content

    zip_bytes, used = build_demo_samples_zip(list(catalog.keys()))
    assert len(used) == 16
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        assert len(zf.namelist()) == 16


def _extract_and_match(sample_id: str, *, watchlist: list[str] | None = None):
    sample = get_demo_samples()[sample_id]
    d = sample.descriptor
    doc_type = (
        "invoice_xml"
        if d.format == "xml"
        else "invoice_pdf"
        if d.format == "pdf"
        else "invoice_image"
    )
    ext = extract_document(
        ExtractDocumentRequest(
            filename=d.filename,
            mimeType=d.mimeType,
            docType=doc_type,
            contentBase64=base64.b64encode(sample.content).decode("ascii"),
        ),
        use_cache=False,
    )
    matched = match_expense_invoice(
        ExpenseMatchRequest(
            expected=ExpectedExpenseInput(
                code=d.id,
                expectedSubtotalVnd=d.expectedSubtotalVnd,
                expectedVatVnd=d.expectedVatVnd,
                expectedTotalVnd=d.expectedTotalVnd,
                vendorTaxCode=d.vendorTaxCode,
                buyerTaxCode=d.buyerTaxCode,
                currency="VND",
            ),
            extracted=ExtractedExpenseInvoiceInput(
                **{
                    **ext.ocrFields,
                    "discountVnd": ext.ocrFields.get("discountVnd") or 0,
                    "feeVnd": ext.ocrFields.get("feeVnd") or 0,
                }
            ),
            runFraudShield=True,
            hasDigitalSignature=(
                ext.xmlParsedFields.hasDigitalSignature if ext.xmlParsedFields is not None else None
            ),
            watchlistTaxCodes=watchlist or ["0312345679"],
        )
    )
    return ext, matched


def test_remixed_xml_variants_match_expected_outcomes() -> None:
    ext_b2b, m_b2b = _extract_and_match("SAMPLE_EDU_KCT_B2B_XML")
    assert ext_b2b.xmlParsedFields is not None
    assert ext_b2b.xmlParsedFields.hasDigitalSignature is True
    assert ext_b2b.xmlParsedFields.signatureSellerSigned is True
    assert ext_b2b.xmlParsedFields.signatureCqtSigned is True
    assert m_b2b.matchStatus == "matched"
    assert m_b2b.fraudFindings == []

    ext_b2c, m_b2c = _extract_and_match("SAMPLE_EDU_B2C_CCCD_XML")
    assert ext_b2c.ocrFields.get("buyerTaxCode") in (None, "")
    assert m_b2c.matchStatus == "mismatch"
    assert any(r.field == "buyerTaxCode" for r in m_b2c.mismatchReasons)

    ext_vat8, m_vat8 = _extract_and_match("SAMPLE_EDU_MULTI_LINE_VAT8_XML")
    assert len(ext_vat8.lineItems) == 3
    assert ext_vat8.ocrFields.get("discountVnd") == 1_000_000
    assert m_vat8.matchStatus == "matched"

    _ext_adj, m_adj = _extract_and_match("SAMPLE_EDU_ADJUSTMENT_ND123_XML")
    assert m_adj.matchStatus == "mismatch"

    _ext_fraud, m_fraud = _extract_and_match("SAMPLE_EDU_TAMPERED_VAT_XML")
    fraud_codes = {f.code for f in m_fraud.fraudFindings}
    assert "MISSING_DIGITAL_SIGNATURE" in fraud_codes
    assert "VAT_FORMULA_MISMATCH" in fraud_codes


def test_remixed_pdf_variants_extract_and_map_bboxes() -> None:
    for sid in (
        "SAMPLE_EDU_DISPLAY_CLEAN_PDF",
        "SAMPLE_EDU_MULTI_COURSE_VAT10_PDF",
        "SAMPLE_EDU_VAT0_DISAMBIG_PDF",
    ):
        ext, matched = _extract_and_match(sid)
        assert matched.matchStatus == "matched", f"{sid} mismatched: {matched.mismatchReasons}"
        mapped_fields = {b.fieldKey for b in ext.boundingBoxes if b.fieldKey and b.fieldKey != "token"}
        assert len(mapped_fields) >= 7, f"{sid} mapped only {mapped_fields}"
