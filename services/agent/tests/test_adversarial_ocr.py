from __future__ import annotations

import base64
import io

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from app.main import app
from app.reconciliation.document_extractor import (
    clear_extraction_cache,
    extract_document,
    get_tesseract_status,
)
from app.reconciliation.models import ExtractDocumentRequest
from app.reconciliation.sample_generator import _find_ttf_font_path

AUTH_SECRET = "adv-ocr-internal-secret-16c"


def _load_fonts(lg: int = 30, md: int = 24) -> tuple[ImageFont.ImageFont, ImageFont.ImageFont]:
    ttf = _find_ttf_font_path()
    if ttf:
        try:
            return ImageFont.truetype(ttf, lg), ImageFont.truetype(ttf, md)
        except Exception:
            pass
    default = ImageFont.load_default()
    return default, default


def _build_base_invoice_image(
    *,
    size: tuple[int, int] = (1240, 1600),
    invoice_number: str = "00007701",
    invoice_series: str = "1C26TAV",
    issue_date: str = "2026-12-26",
    subtotal_vnd: int = 10_000_000,
    vat_vnd: int = 1_000_000,
    total_vnd: int = 11_000_000,
    bg_color: tuple[int, int, int] = (248, 248, 246),
    fg_color: tuple[int, int, int] = (20, 20, 20),
    lg_size: int = 32,
    md_size: int = 24,
    line_gap: int = 62,
    margin_x: int = 64,
    margin_y: int = 80,
) -> Image.Image:
    img = Image.new("RGB", size, color=bg_color)
    draw = ImageDraw.Draw(img)
    font_lg, font_md = _load_fonts(lg_size, md_size)

    lines = [
        ("HÓA ĐƠN GIÁ TRỊ GIA TĂNG", font_lg),
        (f"Số hóa đơn: {invoice_number}", font_md),
        (f"Ký hiệu: {invoice_series}", font_md),
        (f"Ngày lập: {issue_date}", font_md),
        ("Đơn vị bán hàng: Công ty TNHH Minh An", font_md),
        ("MST: 0312456782", font_md),
        ("MST bên mua: 0101245486", font_md),
        (f"Cộng tiền hàng: {subtotal_vnd:,}", font_md),
        (f"Tiền thuế GTGT (10%): {vat_vnd:,}", font_md),
        (f"Tổng cộng tiền thanh toán: {total_vnd:,}", font_md),
    ]
    y = margin_y
    for idx, (text, font) in enumerate(lines):
        draw.text((margin_x, y), text, fill=fg_color, font=font)
        y += line_gap + (18 if idx == 0 else 0)
    return img


def _img_to_png_b64(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _assert_valid_normalized_boxes(boxes: list[dict]) -> None:
    for b in boxes:
        x, y, w, h = b["bbox"]
        assert 0.0 <= x <= 1.0
        assert 0.0 <= y <= 1.0
        assert 0.0 <= w <= 1.0
        assert 0.0 <= h <= 1.0
        assert 0.0 <= b["confidence"] <= 1.0


@pytest.fixture(autouse=True)
def _force_deterministic_ocr(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENT_LLM_MODE", "deterministic")
    monkeypatch.setenv("AGENT_INTERNAL_SECRET", AUTH_SECRET)
    clear_extraction_cache()


def test_tesseract_vie_eng_available() -> None:
    ok, langs = get_tesseract_status()
    assert ok is True, "Tesseract binary must be installed inside agent container"
    assert "eng" in langs
    assert "vie" in langs


@pytest.mark.parametrize("angle_deg", [90, 180])
def test_adversarial_rotation_90_and_180(angle_deg: int) -> None:
    """90° and 180° rotated invoices must auto-recover or fail safely with HTTP 200 and zero crash."""
    base = _build_base_invoice_image(invoice_number=f"000077{angle_deg}")
    rotated = base.rotate(angle_deg, expand=True, fillcolor=(248, 248, 246))

    client = TestClient(app)
    resp = client.post(
        "/internal/v1/reconciliation/extract",
        headers={"X-Agent-Internal-Secret": AUTH_SECRET},
        json={
            "filename": f"adv-rot-{angle_deg}.png",
            "mimeType": "image/png",
            "docType": "invoice_image",
            "contentBase64": _img_to_png_b64(rotated),
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["extractionProvider"] == "tesseract_ocr"
    _assert_valid_normalized_boxes(body["boundingBoxes"])
    # Assert core fields recovered after auto-rotation
    assert body["ocrFields"].get("sellerTaxCode") == "0312456782"
    assert body["ocrFields"].get("buyerTaxCode") == "0101245486"
    assert body["ocrFields"].get("totalVnd") == 11_000_000


def test_adversarial_tilt_minus_3_5_deg_and_crease_shadow() -> None:
    """-3.5° tilt + crease shadow gradient triggers ILLUMINATION_FLATTENED & AUTO_DESKEWED_* flags."""
    base = _build_base_invoice_image(invoice_number="00007735", bg_color=(242, 240, 235))
    arr = np.asarray(base, dtype=np.float32)
    h, w, _ = arr.shape
    # Apply heavy vertical fold/crease shadow across the invoice
    x = np.linspace(0, 1, w, dtype=np.float32)
    crease_shadow = 0.58 + 0.42 * np.abs(np.sin((x - 0.15) * np.pi * 1.4))
    y = np.linspace(0, 1, h, dtype=np.float32)
    vignette = 0.85 + 0.15 * np.sin(y * np.pi)
    shade = crease_shadow[None, :] * vignette[:, None]
    creased = np.clip(arr * shade[:, :, None], 0, 255).astype(np.uint8)
    creased_img = Image.fromarray(creased, mode="RGB")
    tilted = creased_img.rotate(-3.5, resample=Image.Resampling.BICUBIC, expand=True, fillcolor=(180, 178, 175))

    client = TestClient(app)
    resp = client.post(
        "/internal/v1/reconciliation/extract",
        headers={"X-Agent-Internal-Secret": AUTH_SECRET},
        json={
            "filename": "adv-tilt-crease.png",
            "mimeType": "image/png",
            "docType": "invoice_image",
            "contentBase64": _img_to_png_b64(tilted),
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    warnings = body["warnings"]
    assert any("ILLUMINATION_FLATTENED" in w for w in warnings), f"Expected illumination flatten flag, got: {warnings}"
    assert any("AUTO_DESKEWED_" in w for w in warnings), f"Expected deskew flag, got: {warnings}"
    _assert_valid_normalized_boxes(body["boundingBoxes"])
    assert body["ocrFields"].get("sellerTaxCode") == "0312456782"


def test_adversarial_extreme_low_contrast_blur() -> None:
    """Extreme low-contrast + Gaussian blur must return HTTP 200 cleanly without crashing."""
    base = _build_base_invoice_image(
        invoice_number="00007740",
        bg_color=(215, 215, 215),
        fg_color=(150, 150, 150),
    )
    blurred = base.filter(ImageFilter.GaussianBlur(radius=2.2))

    client = TestClient(app)
    resp = client.post(
        "/internal/v1/reconciliation/extract",
        headers={"X-Agent-Internal-Secret": AUTH_SECRET},
        json={
            "filename": "adv-low-contrast-blur.png",
            "mimeType": "image/png",
            "docType": "invoice_image",
            "contentBase64": _img_to_png_b64(blurred),
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["extractionProvider"] == "tesseract_ocr"
    _assert_valid_normalized_boxes(body["boundingBoxes"])
    assert isinstance(body["ocrFields"], dict)
    assert 0.0 <= body["overallConfidence"] <= 1.0


def test_adversarial_narrow_aspect_ratio_420x1600() -> None:
    """Extreme narrow thermal-receipt aspect ratio (420x1600) must return HTTP 200 with safe bboxes."""
    img = _build_base_invoice_image(
        size=(420, 1600),
        invoice_number="00007750",
        lg_size=22,
        md_size=17,
        line_gap=70,
        margin_x=20,
        margin_y=60,
    )
    client = TestClient(app)
    resp = client.post(
        "/internal/v1/reconciliation/extract",
        headers={"X-Agent-Internal-Secret": AUTH_SECRET},
        json={
            "filename": "adv-narrow-420x1600.png",
            "mimeType": "image/png",
            "docType": "invoice_image",
            "contentBase64": _img_to_png_b64(img),
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["extractionProvider"] == "tesseract_ocr"
    _assert_valid_normalized_boxes(body["boundingBoxes"])
    assert body["ocrFields"].get("sellerTaxCode") == "0312456782"
    assert body["ocrFields"].get("totalVnd") == 11_000_000


def test_adversarial_multipage_scanned_pdf_early_stop() -> None:
    """6-page scanned PDF with complete invoice on page 1 must early-stop and never merge page-2 decoy totals."""
    page1 = _build_base_invoice_image(
        invoice_number="00007760",
        subtotal_vnd=12_000_000,
        vat_vnd=1_200_000,
        total_vnd=13_200_000,
    )
    extra_pages: list[Image.Image] = []
    font_lg, font_md = _load_fonts(28, 22)
    for page_num in range(2, 7):
        p = Image.new("RGB", (1240, 1600), color=(250, 250, 248))
        d = ImageDraw.Draw(p)
        d.text((60, 80), f"PHỤ LỤC TRANG {page_num}", fill=(25, 25, 25), font=font_lg)
        d.text((60, 160), "Tổng cộng tiền thanh toán: 999,999,999", fill=(25, 25, 25), font=font_md)
        extra_pages.append(p)

    buf = io.BytesIO()
    page1.save(buf, format="PDF", save_all=True, append_images=extra_pages, resolution=150.0)
    pdf_b64 = base64.b64encode(buf.getvalue()).decode("ascii")

    res = extract_document(
        ExtractDocumentRequest(
            filename="adv-multipage-6p.pdf",
            mimeType="application/pdf",
            docType="invoice_pdf",
            contentBase64=pdf_b64,
        ),
        use_cache=False,
    )
    pages_scanned = {b.page for b in res.boundingBoxes}
    assert pages_scanned == {1}, f"Expected early-stop on page 1, scanned pages: {pages_scanned}"
    assert res.ocrFields.get("totalVnd") == 13_200_000
    assert res.ocrFields.get("sellerTaxCode") == "0312456782"
    assert res.ocrFields.get("invoiceNumber") == "00007760"
