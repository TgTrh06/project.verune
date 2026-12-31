from __future__ import annotations

import base64
import io
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

# Ensure services/agent is importable when invoked directly
_AGENT_ROOT = Path(__file__).resolve().parents[1]
if str(_AGENT_ROOT) not in sys.path:
    sys.path.insert(0, str(_AGENT_ROOT))

from app.reconciliation.bbox_mapper import count_mapped_bbox_fields
from app.reconciliation.document_extractor import clear_extraction_cache, extract_document
from app.reconciliation.field_parsers import CORE_FIELD_KEYS
from app.reconciliation.llm_client import default_llm_client
from app.reconciliation.models import ExtractDocumentRequest
from app.reconciliation.sample_generator import _find_ttf_font_path
from app.reconciliation.telemetry import default_telemetry

GROUND_TRUTH = {
    "invoiceNumber": "00008899",
    "invoiceSeries": "1C26TSK",
    "issueDate": "2026-12-29",
    "sellerTaxCode": "0312456782",
    "buyerTaxCode": "0101245486",
    "subtotalVnd": 15_000_000,
    "vatAmountVnd": 1_500_000,
    "totalVnd": 16_500_000,
}


def _load_env_value_no_log(env_path: Path, key: str) -> str:
    """Reads a single key from a .env file into memory without printing or logging."""
    if not env_path.is_file():
        return ""
    for line in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        k, v = stripped.split("=", 1)
        if k.strip() == key:
            val = v.strip().strip('"').strip("'")
            return val
    return ""


def _build_degraded_creased_tilted_pdf() -> bytes:
    img = Image.new("RGB", (1240, 1600), color=(238, 234, 224))
    draw = ImageDraw.Draw(img)
    ttf = _find_ttf_font_path()
    font_lg = ImageFont.truetype(ttf, 32) if ttf else ImageFont.load_default()
    font_md = ImageFont.truetype(ttf, 24) if ttf else ImageFont.load_default()

    lines = [
        ("HÓA ĐƠN GIÁ TRỊ GIA TĂNG", font_lg),
        (f"Số hóa đơn: {GROUND_TRUTH['invoiceNumber']}", font_md),
        (f"Ký hiệu: {GROUND_TRUTH['invoiceSeries']}", font_md),
        (f"Ngày lập: {GROUND_TRUTH['issueDate']}", font_md),
        ("Đơn vị bán hàng: Công ty TNHH Minh An", font_md),
        (f"MST: {GROUND_TRUTH['sellerTaxCode']}", font_md),
        ("Đơn vị mua hàng: Verune Enterprise", font_md),
        (f"MST bên mua: {GROUND_TRUTH['buyerTaxCode']}", font_md),
        (f"Cộng tiền hàng: {GROUND_TRUTH['subtotalVnd']:,} VND", font_md),
        (f"Tiền thuế GTGT (10%): {GROUND_TRUTH['vatAmountVnd']:,} VND", font_md),
        (f"Tổng cộng tiền thanh toán: {GROUND_TRUTH['totalVnd']:,} VND", font_md),
    ]
    y = 95
    for idx, (text, font) in enumerate(lines):
        draw.text((70, y), text, fill=(32, 30, 28), font=font)
        y += 66 + (22 if idx == 0 else 0)

    # Apply realistic crease shadow + subtle Gaussian blur + -3.5° tilt
    arr = np.asarray(img, dtype=np.float32)
    h, w, _ = arr.shape
    xs = np.linspace(0, 1, w, dtype=np.float32)
    crease = 0.56 + 0.44 * np.abs(np.sin((xs - 0.12) * np.pi * 1.6))
    ys = np.linspace(0, 1, h, dtype=np.float32)
    vert = 0.80 + 0.20 * np.cos((ys - 0.5) * np.pi * 0.9)
    degraded = np.clip(arr * (crease[None, :] * vert[:, None])[:, :, None], 0, 255).astype(np.uint8)
    degraded_img = Image.fromarray(degraded, mode="RGB").filter(ImageFilter.GaussianBlur(radius=0.8))
    tilted = degraded_img.rotate(-3.5, resample=Image.Resampling.BICUBIC, expand=True, fillcolor=(190, 186, 178))

    buf = io.BytesIO()
    tilted.save(buf, format="PDF", resolution=150.0)
    return buf.getvalue()


def _scrub_secret(value: Any, secret: str) -> Any:
    if not secret:
        return value
    if isinstance(value, str):
        return value.replace(secret, "[REDACTED]")
    if isinstance(value, dict):
        return {k: _scrub_secret(v, secret) for k, v in value.items()}
    if isinstance(value, list):
        return [_scrub_secret(item, secret) for item in value]
    return value


def main() -> int:
    out_path = Path(
        os.getenv(
            "SMOKE_OUTPUT_PATH",
            str(_AGENT_ROOT.parents[1] / "docs" / "qa" / "evidence" / "full-suite" / "ai-chaos" / "live-beeknoee-smoke.json"),
        )
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)

    # Read BEEKNOEE_API_KEY strictly from env or apps/api/.env into memory only
    api_key = os.getenv("BEEKNOEE_API_KEY", "").strip()
    if not api_key:
        for candidate in (
            Path("/app/apps_api.env"),
            _AGENT_ROOT.parents[1] / "apps" / "api" / ".env",
        ):
            api_key = _load_env_value_no_log(candidate, "BEEKNOEE_API_KEY")
            if api_key:
                break

    if not api_key or api_key.startswith("replace-") or len(api_key) < 10:
        report = {
            "status": "BLOCKED",
            "reason": "BEEKNOEE_API_KEY missing or placeholder at runtime",
            "ranAtIso": datetime.now(timezone.utc).isoformat(),
        }
        out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        print(json.dumps(report, ensure_ascii=False))
        return 2

    os.environ["AGENT_LLM_MODE"] = "auto"
    os.environ["AGENT_LLM_PROVIDER"] = "beeknoee"
    os.environ["BEEKNOEE_API_KEY"] = api_key
    os.environ.setdefault("BEEKNOEE_BASE_URL", "https://platform.beeknoee.com/v1")
    os.environ.setdefault("BEEKNOEE_MODEL", "bee-tok/gemini-3.5-flash")
    os.environ.setdefault("BEEKNOEE_REPAIR_MODEL", "bee/gemini-4-hydrogen")

    default_llm_client.reset_circuit_breakers()
    clear_extraction_cache()
    default_telemetry.reset()

    pdf_bytes = _build_degraded_creased_tilted_pdf()
    req = ExtractDocumentRequest(
        filename="smoke-degraded-creased-tilted.pdf",
        mimeType="application/pdf",
        docType="invoice_pdf",
        contentBase64=base64.b64encode(pdf_bytes).decode("ascii"),
        forceVlm=True,
    )

    t0 = time.perf_counter()
    res = extract_document(req, use_cache=False)
    latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    snap = default_telemetry.snapshot(
        circuit_breaker_states=default_llm_client.circuit_breaker_states(),
        tesseract_ok=True,
        tesseract_langs=["eng", "vie"],
        llm_mode=default_llm_client.mode(),
        llm_live_configured=default_llm_client.is_live_configured(),
        cache_size=0,
        cache_max=128,
        active_models=default_llm_client.active_models_info(),
    )

    matched_fields = []
    mismatched_fields = []
    for k in CORE_FIELD_KEYS:
        exp = GROUND_TRUTH[k]
        act = res.ocrFields.get(k)
        ok = (int(act) == exp if act is not None else False) if isinstance(exp, int) else str(act or "").strip() == exp
        if ok:
            matched_fields.append(k)
        else:
            mismatched_fields.append({"field": k, "expected": exp, "actual": act})

    latest_trace = snap.recentTraces[0].model_dump() if snap.recentTraces else {}
    report: dict[str, Any] = {
        "status": "PASS" if (len(matched_fields) == 8 and "beeknoee" in res.extractionProvider) else "ISSUES",
        "ranAtIso": datetime.now(timezone.utc).isoformat(),
        "filename": req.filename,
        "forceVlm": True,
        "latencyMs": latency_ms,
        "extractionProvider": res.extractionProvider,
        "model": latest_trace.get("model", ""),
        "modelCalls": snap.modelCalls,
        "repairRounds": latest_trace.get("repairRounds", 0),
        "repairStats": snap.repairStats.model_dump(),
        "tokenUsage": snap.tokenUsage.model_dump(),
        "fieldsExtractedCount": sum(1 for k in CORE_FIELD_KEYS if res.ocrFields.get(k) not in (None, "")),
        "fieldsMatchedCount": len(matched_fields),
        "fieldsTotal": len(CORE_FIELD_KEYS),
        "matchedFields": matched_fields,
        "mismatchedFields": mismatched_fields,
        "bboxTotalCount": len(res.boundingBoxes),
        "bboxFieldsMappedCount": count_mapped_bbox_fields(res.boundingBoxes),
        "overallConfidence": res.overallConfidence,
        "warnings": res.warnings,
        "circuitBreakers": {k: v.model_dump() for k, v in snap.circuitBreakers.items()},
        "apiKeyPresent": True,
    }

    safe_report = _scrub_secret(report, api_key)
    out_path.write_text(json.dumps(safe_report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(safe_report, ensure_ascii=False))
    return 0 if safe_report["status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
