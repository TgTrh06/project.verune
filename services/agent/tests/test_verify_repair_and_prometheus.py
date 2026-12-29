from __future__ import annotations

import base64
import io
from unittest.mock import patch

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from app.main import app
from app.reconciliation.bbox_mapper import assign_field_keys_to_boxes, compute_field_confidences
from app.reconciliation.document_extractor import clear_extraction_cache, extract_document
from app.reconciliation.image_preprocess import (
    build_focused_vlm_crops,
    deskew_image,
    estimate_skew_angle,
    flatten_illumination,
)
from app.reconciliation.llm_client import LlmCallResult, ReconciliationLlmClient
from app.reconciliation.models import ExtractDocumentRequest, OcrBoundingBox
from app.reconciliation.sample_generator import get_demo_samples
from app.reconciliation.telemetry import default_telemetry


def test_deskew_and_flatten_illumination():
    canvas = Image.new("L", (1000, 600), color=245)
    draw = ImageDraw.Draw(canvas)
    for y in range(60, 540, 46):
        draw.rectangle([80, y, 900, y + 12], fill=25)

    # Rotate by +4.0 deg; deskew should detect negative angle and recover upright orientation
    tilted = canvas.rotate(4.0, resample=Image.Resampling.BICUBIC, expand=True, fillcolor=245)
    est = estimate_skew_angle(tilted, max_angle=10.0, step=0.5)
    assert est < -1.5
    corrected, applied = deskew_image(tilted, max_angle=10.0)
    assert abs(applied) >= 1.5
    assert abs(estimate_skew_angle(corrected, max_angle=10.0, step=0.5)) < 1.5

    # Synthetic crease shadow gradient -> flatten reduces background std
    x = np.linspace(0, 1, 600)
    shade = (170 + 80 * np.sin(x * np.pi)).astype(np.uint8)
    creased_arr = np.tile(shade, (400, 1))
    creased_arr[120:136, 80:520] = 30
    creased_img = Image.fromarray(creased_arr, mode="L")
    flattened = flatten_illumination(creased_img, strength=0.9)
    orig_bg_std = float(np.std(np.asarray(creased_img)[20:60, :]))
    flat_bg_std = float(np.std(np.asarray(flattened)[20:60, :]))
    assert flat_bg_std < orig_bg_std


def test_focused_vlm_crops_returns_header_and_totals():
    img = Image.new("RGB", (1000, 1400), color=(248, 248, 248))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    crops = build_focused_vlm_crops(buf.getvalue())
    names = [c[0] for c in crops]
    assert names == ["header", "totals"]
    assert all(c[2] == "image/jpeg" and len(c[1]) > 100 for c in crops)


def test_fuzzy_bbox_recovery_and_calibrated_vlm_confidence():
    boxes = [
        OcrBoundingBox(
            id="b1",
            fieldKey="token",
            page=1,
            text="MST:",
            bbox=(0.1, 0.2, 0.08, 0.03),
            confidence=0.45,
            source="measured",
            coordinateSpace="normalized-top-left",
            rotation=0,
        ),
        OcrBoundingBox(
            id="b2",
            fieldKey="token",
            page=1,
            text="03124S6782",
            bbox=(0.2, 0.2, 0.16, 0.03),
            confidence=0.48,
            source="measured",
            coordinateSpace="normalized-top-left",
            rotation=0,
        ),
        OcrBoundingBox(
            id="b3",
            fieldKey="token",
            page=1,
            text="Tong",
            bbox=(0.1, 0.7, 0.08, 0.03),
            confidence=0.42,
            source="measured",
            coordinateSpace="normalized-top-left",
            rotation=0,
        ),
        OcrBoundingBox(
            id="b4",
            fieldKey="token",
            page=1,
            text="13.750.008",
            bbox=(0.22, 0.7, 0.16, 0.03),
            confidence=0.44,
            source="measured",
            coordinateSpace="normalized-top-left",
            rotation=0,
        ),
    ]
    fields = {"sellerTaxCode": "0312456782", "totalVnd": 13750000}
    assign_field_keys_to_boxes(boxes, fields)
    mapped = {b.fieldKey for b in boxes if b.mapping == "unique"}
    assert "sellerTaxCode" in mapped
    assert "totalVnd" in mapped

    confs = compute_field_confidences(
        boxes,
        fields,
        default_conf=0.44,
        vlm_verified_fields={"sellerTaxCode", "totalVnd"},
    )
    assert confs["sellerTaxCode"] == 0.90
    assert confs["totalVnd"] == 0.90


def test_beeknoee_only_provider_lock_and_two_tier_models(monkeypatch):
    monkeypatch.setenv("AGENT_LLM_MODE", "auto")
    monkeypatch.setenv("AGENT_LLM_PROVIDER", "beeknoee")
    monkeypatch.setenv("BEEKNOEE_API_KEY", "sk-bee-test")
    monkeypatch.setenv("BEEKNOEE_MODEL", "bee-tok/gemini-3.5-flash")
    monkeypatch.setenv("BEEKNOEE_REPAIR_MODEL", "bee/gemini-4-hydrogen")
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-should-be-ignored")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-oa-should-be-ignored")

    client = ReconciliationLlmClient()
    primary_targets = client._providers(tier="primary")
    repair_targets = client._providers(tier="repair")
    assert all(p.name == "beeknoee" for p in primary_targets)
    assert primary_targets[0].model == "bee-tok/gemini-3.5-flash"
    assert repair_targets[0].name == "beeknoee"
    assert repair_targets[0].model == "bee/gemini-4-hydrogen"
    assert client.active_models_info() == {
        "provider": "beeknoee",
        "primary": "bee-tok/gemini-3.5-flash",
        "repair": "bee/gemini-4-hydrogen",
    }


def test_verify_and_repair_escalates_round_2_and_force_vlm_bypasses_cache():
    clear_extraction_cache()
    default_telemetry.reset()
    img = Image.new("RGB", (900, 1200), color=(240, 240, 240))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    noisy_dict = {
        "text": ["MST:", "03124S6782", "Tong", "11,000,000"],
        "conf": ["48", "46", "44", "42"],
        "left": [40, 120, 40, 120],
        "top": [40, 40, 900, 900],
        "width": [60, 160, 60, 180],
        "height": [28, 28, 28, 28],
        "block_num": [1, 1, 2, 2],
        "par_num": [1, 1, 1, 1],
        "line_num": [1, 1, 1, 1],
    }

    r1_bad_vat = LlmCallResult(
        parsed={
            "invoiceNumber": "00008801",
            "invoiceSeries": "1C26TVR",
            "issueDate": "2026-12-23",
            "sellerName": "Cong ty TNHH Minh An",
            "sellerTaxCode": "0312456782",
            "buyerName": "Verune Enterprise",
            "buyerTaxCode": "0101245486",
            "subtotalVnd": 10000000,
            "vatAmountVnd": 1000000,
            "totalVnd": 12000000,  # Wrong math -> triggers Round 2 repair!
        },
        provider="beeknoee",
        model="bee-tok/gemini-3.5-flash",
        prompt_tokens=500,
        completion_tokens=150,
    )
    r2_fixed = LlmCallResult(
        parsed={
            "invoiceNumber": "00008801",
            "invoiceSeries": "1C26TVR",
            "issueDate": "2026-12-23",
            "sellerName": "Cong ty TNHH Minh An",
            "sellerTaxCode": "0312456782",
            "buyerName": "Verune Enterprise",
            "buyerTaxCode": "0101245486",
            "subtotalVnd": 10000000,
            "vatAmountVnd": 1000000,
            "totalVnd": 11000000,  # Repaired!
        },
        provider="beeknoee",
        model="bee/gemini-4-hydrogen",
        prompt_tokens=850,
        completion_tokens=190,
    )

    with (
        patch("app.reconciliation.document_extractor.resolve_tesseract_cmd", return_value="/usr/bin/tesseract"),
        patch("app.reconciliation.document_extractor.get_tesseract_status", return_value=(True, ["eng", "vie"])),
        patch("app.reconciliation.document_extractor.pytesseract.image_to_osd", return_value={"rotate": 0, "orientation_conf": 0.0}),
        patch("app.reconciliation.document_extractor.pytesseract.image_to_data", return_value=noisy_dict),
        patch("app.reconciliation.document_extractor.default_llm_client.is_live_configured", return_value=True),
        patch(
            "app.reconciliation.document_extractor.default_llm_client.chat_json_with_meta",
            side_effect=[r1_bad_vat, r2_fixed],
        ) as mock_chat,
    ):
        res = extract_document(
            ExtractDocumentRequest(
                filename="crease.png",
                mimeType="image/png",
                docType="invoice_image",
                contentBase64=b64,
            ),
            use_cache=True,
        )

    assert mock_chat.call_count == 2
    assert mock_chat.call_args_list[0].kwargs["tier"] == "primary"
    assert mock_chat.call_args_list[1].kwargs["tier"] == "repair"
    assert mock_chat.call_args_list[1].kwargs["extra_images"]
    assert res.ocrFields["totalVnd"] == 11000000
    assert res.ocrFields["sellerName"] == "Cong ty TNHH Minh An"
    assert res.overallConfidence >= 0.85

    # Now test forceVlm=True bypasses cache on a clean vector PDF
    pdf_sample = get_demo_samples()["SAMPLE_AMOUNT_MISMATCH_PDF"]
    with (
        patch("app.reconciliation.document_extractor.default_llm_client.is_live_configured", return_value=True),
        patch(
            "app.reconciliation.document_extractor.default_llm_client.chat_json_with_meta",
            return_value=r2_fixed,
        ) as mock_force,
    ):
        extract_document(
            ExtractDocumentRequest(
                filename=pdf_sample.descriptor.filename,
                mimeType=pdf_sample.descriptor.mimeType,
                docType="invoice_pdf",
                contentBase64=base64.b64encode(pdf_sample.content).decode("ascii"),
                forceVlm=True,
            ),
            use_cache=True,
        )
    assert mock_force.call_count >= 1

    # Verify Prometheus /metrics exposition includes new counters & token totals
    client = TestClient(app)
    resp = client.get("/metrics")
    assert resp.status_code == 200
    text = resp.text
    assert "verune_agent_llm_tokens_total{type=\"prompt\"}" in text
    assert "verune_agent_repair_triggered_total 1" in text
    assert "verune_agent_repair_improved_total 1" in text
    assert "verune_agent_force_vlm_total 1" in text
    assert "verune_agent_extraction_duration_ms_bucket" in text
