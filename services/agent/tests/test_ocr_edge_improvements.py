from __future__ import annotations

import base64
import io
from unittest.mock import patch

from PIL import Image, ImageDraw, ImageFilter

from app.reconciliation.document_extractor import (
    _enhance_blurry_image,
    clear_extraction_cache,
    extract_document,
)
from app.reconciliation.image_preprocess import make_thumbnail
from app.reconciliation.llm_client import LlmCallResult
from app.reconciliation.models import ExtractDocumentRequest


def test_make_thumbnail_and_enhance_blurry_image():
    img = Image.new("RGB", (2400, 1600), color=(230, 230, 230))
    draw = ImageDraw.Draw(img)
    draw.rectangle([200, 200, 800, 500], fill=(170, 170, 170))
    blurry = img.filter(ImageFilter.GaussianBlur(radius=3))

    thumb = make_thumbnail(blurry, max_dim=900)
    assert max(thumb.size) == 900
    assert thumb.size[0] > thumb.size[1]

    enhanced = _enhance_blurry_image(Image.new("RGB", (600, 400), color=(200, 200, 200)))
    assert enhanced.mode == "L"
    assert max(enhanced.size) >= 1200


def test_primary_first_falls_back_to_thumbnail_osd_and_fullres_rotation():
    clear_extraction_cache()
    img = Image.new("RGB", (800, 1200), color=(255, 255, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    weak_dict = {"text": ["", " "], "conf": ["-1", "-1"], "left": [0, 0], "top": [0, 0], "width": [10, 10], "height": [10, 10]}
    mock_dict = {
        "text": [
            "Số", "hóa", "đơn:", "00000301",
            "Ký", "hiệu:", "1C26TAA",
            "Ngày", "lập:", "2026-12-20",
            "MST", "bên", "bán:", "0312456782",
            "MST", "bên", "mua:", "0101245486",
            "Cộng", "tiền", "hàng:", "10,000,000",
            "Tiền", "thuế", "GTGT:", "1,000,000",
            "Tổng", "cộng:", "11,000,000",
        ],
        "conf": ["94"] * 30,
        "left": [40 + (i % 4) * 140 for i in range(30)],
        "top": [40 + (i // 4) * 40 for i in range(30)],
        "width": [90] * 30,
        "height": [24] * 30,
        "block_num": [1] * 30,
        "par_num": [1] * 30,
        "line_num": [(i // 4) + 1 for i in range(30)],
    }

    with (
        patch("app.reconciliation.document_extractor.resolve_tesseract_cmd", return_value="/usr/bin/tesseract"),
        patch("app.reconciliation.document_extractor.get_tesseract_status", return_value=(True, ["eng", "vie"])),
        patch(
            "app.reconciliation.document_extractor.pytesseract.image_to_osd",
            return_value={"rotate": 90, "orientation_conf": 4.2},
        ) as mock_osd,
        patch(
            "app.reconciliation.document_extractor.pytesseract.image_to_data",
            side_effect=[weak_dict, mock_dict],
        ) as mock_data,
    ):
        res = extract_document(
            ExtractDocumentRequest(
                filename="rotated90.png",
                mimeType="image/png",
                docType="invoice_image",
                contentBase64=b64,
            ),
            use_cache=False,
        )

    assert mock_osd.call_count == 1
    assert mock_data.call_count == 2  # primary weak -> OSD thumbnail -> full-res 90° pass succeeds!
    assert res.ocrFields.get("invoiceNumber") == "00000301"
    assert any("AUTO_ROTATED_90" in w for w in res.warnings)
    # Full-res rotated pass preserves width/height >= 1200 (never shrunk to 1100 thumbnail)
    rotated_img = mock_data.call_args_list[1].args[0]
    assert max(rotated_img.size) >= 1200


def test_blurry_image_triggers_enhanced_vlm_rescue_with_extended_budget():
    clear_extraction_cache()
    img = Image.new("RGB", (800, 600), color=(220, 220, 220))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    weak_dict = {"text": ["", " "], "conf": ["-1", "-1"], "left": [0, 0], "top": [0, 0], "width": [10, 10], "height": [10, 10]}
    vlm_payload = {
        "invoiceNumber": "00000302",
        "invoiceSeries": "1C26TAA",
        "issueDate": "2026-12-21",
        "sellerTaxCode": "0312456782",
        "buyerTaxCode": "0101245486",
        "subtotalVnd": 5000000,
        "vatAmountVnd": 500000,
        "totalVnd": 5500000,
    }

    with (
        patch("app.reconciliation.document_extractor.resolve_tesseract_cmd", return_value="/usr/bin/tesseract"),
        patch("app.reconciliation.document_extractor.get_tesseract_status", return_value=(True, ["eng", "vie"])),
        patch("app.reconciliation.document_extractor.pytesseract.image_to_osd", return_value={"rotate": 0, "orientation_conf": 0.0}),
        patch("app.reconciliation.document_extractor.pytesseract.image_to_data", return_value=weak_dict),
        patch("app.reconciliation.document_extractor.default_llm_client.is_live_configured", return_value=True),
        patch(
            "app.reconciliation.document_extractor.default_llm_client.chat_json_with_meta",
            return_value=LlmCallResult(
                parsed=vlm_payload,
                provider="beeknoee",
                model="bee-tok/gemini-3.5-flash",
                prompt_tokens=420,
                completion_tokens=110,
            ),
        ) as mock_chat,
    ):
        res = extract_document(
            ExtractDocumentRequest(
                filename="blurry.png",
                mimeType="image/png",
                docType="invoice_image",
                contentBase64=b64,
            ),
            use_cache=False,
        )

    assert res.extractionProvider == "tesseract_ocr+beeknoee"
    assert res.ocrFields.get("invoiceNumber") == "00000302"
    assert res.ocrFields.get("totalVnd") == 5500000
    assert mock_chat.call_count == 1
    kwargs = mock_chat.call_args.kwargs
    assert kwargs.get("budget_seconds") == 28.0
    assert kwargs.get("timeout_seconds") == 24.0
    assert kwargs.get("reasoning_effort") == "low"
    assert kwargs.get("image_detail") == "high"
    assert kwargs.get("tier") == "primary"
    assert kwargs.get("image_base64")
    assert len(res.boundingBoxes) >= 3
    assert res.overallConfidence >= 0.85
