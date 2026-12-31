from __future__ import annotations

from fastapi import Depends, FastAPI, HTTPException, Response, status
from pydantic import BaseModel, Field

from .reconciliation.benchmark import BenchmarkReport, run_benchmark_suite
from .reconciliation.document_extractor import (
    EXTRACTION_CACHE_MAX_SIZE,
    extract_document,
    get_extraction_cache_size,
    get_tesseract_status,
)
from .reconciliation.expense_matcher import (
    ExpenseMatchRequest,
    ExpenseMatchResponse,
    match_expense_invoice,
)
from .reconciliation.llm_client import default_llm_client
from .reconciliation.models import (
    ExtractDocumentRequest,
    ExtractDocumentResponse,
)
from .reconciliation.sample_generator import (
    DemoSampleDescriptor,
    build_demo_samples_zip,
    get_demo_samples,
)
from .reconciliation.telemetry import AgentMonitorMetricsResponse, default_telemetry
from .security import verify_internal_secret


class DemoSampleArchiveRequest(BaseModel):
    sampleIds: list[str] = Field(..., min_length=1, max_length=30)

app = FastAPI(
    title="Verune Enterprise Invoice OCR & Fraud Shield Agent",
    version="2.1.0",
)


@app.get("/health")
def health() -> dict:
    tesseract_ok, langs = get_tesseract_status()
    return {
        "status": "ok",
        "service": "verune-invoice-agent",
        "contractVersion": "2.1.0",
        "tesseractAvailable": tesseract_ok,
        "tesseractLanguages": langs,
        "llmMode": default_llm_client.mode(),
        "llmLiveConfigured": default_llm_client.is_live_configured(),
        "activeModels": default_llm_client.active_models_info(),
        "circuitBreakers": default_llm_client.circuit_breaker_states(),
    }


@app.get("/metrics")
def prometheus_metrics() -> Response:
    tesseract_ok, _langs = get_tesseract_status()
    body = default_telemetry.render_prometheus(
        circuit_breaker_states=default_llm_client.circuit_breaker_states(),
        cache_size=get_extraction_cache_size(),
        tesseract_ok=tesseract_ok,
    )
    return Response(
        content=body,
        media_type="text/plain; version=0.0.4; charset=utf-8",
    )


@app.get(
    "/internal/v1/monitor/metrics",
    response_model=AgentMonitorMetricsResponse,
    dependencies=[Depends(verify_internal_secret)],
)
def get_monitor_metrics() -> AgentMonitorMetricsResponse:
    tesseract_ok, langs = get_tesseract_status()
    return default_telemetry.snapshot(
        circuit_breaker_states=default_llm_client.circuit_breaker_states(),
        tesseract_ok=tesseract_ok,
        tesseract_langs=langs,
        llm_mode=default_llm_client.mode(),
        llm_live_configured=default_llm_client.is_live_configured(),
        cache_size=get_extraction_cache_size(),
        cache_max=EXTRACTION_CACHE_MAX_SIZE,
        active_models=default_llm_client.active_models_info(),
    )


@app.post(
    "/internal/v1/monitor/benchmark",
    response_model=BenchmarkReport,
    dependencies=[Depends(verify_internal_secret)],
)
def post_run_benchmark() -> BenchmarkReport:
    return run_benchmark_suite()


@app.post(
    "/internal/v1/reconciliation/extract",
    response_model=ExtractDocumentResponse,
    dependencies=[Depends(verify_internal_secret)],
)
def post_extract_document(req: ExtractDocumentRequest) -> ExtractDocumentResponse:
    try:
        return extract_document(req)
    except ValueError as err:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"code": "DOCUMENT_EXTRACTION_ERROR", "message": str(err)},
        ) from err
    except Exception as err:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": "DOCUMENT_EXTRACTION_ERROR",
                "message": f"Failed to parse document '{req.filename}': {err}",
            },
        ) from err


@app.post(
    "/internal/v1/expenses/match",
    response_model=ExpenseMatchResponse,
    dependencies=[Depends(verify_internal_secret)],
)
def post_match_expense(req: ExpenseMatchRequest) -> ExpenseMatchResponse:
    return match_expense_invoice(req)


@app.get(
    "/internal/v1/demo/samples",
    response_model=list[DemoSampleDescriptor],
    dependencies=[Depends(verify_internal_secret)],
)
def list_demo_samples() -> list[DemoSampleDescriptor]:
    return [item.descriptor for item in get_demo_samples().values()]


@app.get(
    "/internal/v1/demo/samples/{sample_id}/download",
    dependencies=[Depends(verify_internal_secret)],
)
def download_demo_sample(sample_id: str) -> Response:
    sample = get_demo_samples().get(sample_id)
    if sample is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "SAMPLE_NOT_FOUND", "message": f"Unknown demo sample '{sample_id}'"},
        )
    return Response(
        content=sample.content,
        media_type=sample.descriptor.mimeType,
        headers={"Content-Disposition": f'attachment; filename="{sample.descriptor.filename}"'},
    )


@app.post(
    "/internal/v1/demo/samples/archive",
    dependencies=[Depends(verify_internal_secret)],
)
def archive_demo_samples(req: DemoSampleArchiveRequest) -> Response:
    try:
        zip_bytes, used_ids = build_demo_samples_zip(req.sampleIds)
    except KeyError as err:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "SAMPLE_NOT_FOUND", "message": f"Unknown demo sample '{err.args[0]}'"},
        ) from err
    except ValueError as err:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"code": "INVALID_ARCHIVE_REQUEST", "message": str(err)},
        ) from err
    archive_name = f"verune-sample-invoices-{len(used_ids)}-files.zip"
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{archive_name}"'},
    )
