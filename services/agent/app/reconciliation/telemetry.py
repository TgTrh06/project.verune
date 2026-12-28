from __future__ import annotations

import threading
from collections import deque
from datetime import datetime, timezone
from typing import Any

from pydantic import BaseModel, Field


class LatencyPercentiles(BaseModel):
    count: int = 0
    avgMs: float = 0.0
    p50Ms: float = 0.0
    p95Ms: float = 0.0


class ExtractionTraceSummary(BaseModel):
    at: str
    filename: str
    docType: str
    format: str
    provider: str
    latencyMs: float
    cacheHit: bool = False
    smartSkipped: bool = False
    fieldsExtracted: int = 0
    fieldsMappedBbox: int = 0
    overallConfidence: float = 0.0
    warningsCount: int = 0


class CircuitBreakerState(BaseModel):
    status: str = "closed"
    consecutiveFailures: int = 0
    retryAfterSec: float = 0.0


class AgentMonitorMetricsResponse(BaseModel):
    status: str = "ok"
    service: str = "verune-invoice-agent"
    contractVersion: str = "2.1.0"
    startedAtIso: str
    capturedAtIso: str
    tesseractAvailable: bool = False
    tesseractLanguages: list[str] = Field(default_factory=list)
    llmMode: str = "auto"
    llmLiveConfigured: bool = False
    circuitBreakers: dict[str, CircuitBreakerState] = Field(default_factory=dict)
    cacheSize: int = 0
    cacheMaxSize: int = 128
    counters: dict[str, int] = Field(default_factory=dict)
    cacheHitRatePct: float = 0.0
    smartSkipRatePct: float = 0.0
    latencyOverall: LatencyPercentiles = Field(default_factory=LatencyPercentiles)
    latencyByFormat: dict[str, LatencyPercentiles] = Field(default_factory=dict)
    recentTraces: list[ExtractionTraceSummary] = Field(default_factory=list)


def _compute_percentiles(values: list[float]) -> LatencyPercentiles:
    if not values:
        return LatencyPercentiles()
    ordered = sorted(values)
    n = len(ordered)
    avg_val = sum(ordered) / n

    def _pct(p: float) -> float:
        if n == 1:
            return ordered[0]
        idx = (p / 100.0) * (n - 1)
        lo = int(idx)
        hi = min(n - 1, lo + 1)
        frac = idx - lo
        return ordered[lo] + (ordered[hi] - ordered[lo]) * frac

    return LatencyPercentiles(
        count=n,
        avgMs=round(avg_val, 2),
        p50Ms=round(_pct(50.0), 2),
        p95Ms=round(_pct(95.0), 2),
    )


class AgentTelemetry:
    """Thread-safe ring-buffer telemetry collector for extraction & fraud shield calls."""

    def __init__(self, max_samples: int = 200, max_traces: int = 30) -> None:
        self._lock = threading.Lock()
        self._started_at = datetime.now(timezone.utc).isoformat()
        self._max_samples = max_samples
        self._latencies_all: deque[float] = deque(maxlen=max_samples)
        self._latencies_by_format: dict[str, deque[float]] = {
            "xml": deque(maxlen=max_samples),
            "pdf_vector": deque(maxlen=max_samples),
            "pdf_scan": deque(maxlen=max_samples),
            "image": deque(maxlen=max_samples),
        }
        self._traces: deque[ExtractionTraceSummary] = deque(maxlen=max_traces)
        self._total_extractions = 0
        self._cache_hits = 0
        self._smart_skips = 0
        self._llm_calls = 0
        self._llm_successes = 0
        self._extraction_errors = 0
        self._total_matches = 0
        self._fraud_alerts_triggered = 0

    def record_extraction(
        self,
        *,
        filename: str,
        doc_type: str,
        fmt: str,
        provider: str,
        latency_ms: float,
        cache_hit: bool,
        smart_skipped: bool,
        fields_extracted: int,
        fields_mapped_bbox: int,
        overall_confidence: float,
        warnings_count: int,
        llm_called: bool = False,
        llm_succeeded: bool = False,
    ) -> None:
        safe_fmt = fmt if fmt in self._latencies_by_format else "image"
        trace = ExtractionTraceSummary(
            at=datetime.now(timezone.utc).isoformat(),
            filename=filename[:120],
            docType=doc_type,
            format=safe_fmt,
            provider=provider,
            latencyMs=round(max(0.0, latency_ms), 2),
            cacheHit=cache_hit,
            smartSkipped=smart_skipped,
            fieldsExtracted=fields_extracted,
            fieldsMappedBbox=fields_mapped_bbox,
            overallConfidence=round(max(0.0, min(1.0, overall_confidence)), 4),
            warningsCount=warnings_count,
        )
        with self._lock:
            self._total_extractions += 1
            if cache_hit:
                self._cache_hits += 1
            if smart_skipped:
                self._smart_skips += 1
            if llm_called:
                self._llm_calls += 1
            if llm_succeeded:
                self._llm_successes += 1
            self._latencies_all.append(trace.latencyMs)
            self._latencies_by_format[safe_fmt].append(trace.latencyMs)
            self._traces.appendleft(trace)

    def record_extraction_error(self) -> None:
        with self._lock:
            self._extraction_errors += 1

    def record_match(self, *, fraud_count: int) -> None:
        with self._lock:
            self._total_matches += 1
            if fraud_count > 0:
                self._fraud_alerts_triggered += fraud_count

    def reset(self) -> None:
        with self._lock:
            self._latencies_all.clear()
            for bucket in self._latencies_by_format.values():
                bucket.clear()
            self._traces.clear()
            self._total_extractions = 0
            self._cache_hits = 0
            self._smart_skips = 0
            self._llm_calls = 0
            self._llm_successes = 0
            self._extraction_errors = 0
            self._total_matches = 0
            self._fraud_alerts_triggered = 0

    def snapshot(
        self,
        *,
        circuit_breaker_states: dict[str, dict[str, Any]],
        tesseract_ok: bool,
        tesseract_langs: list[str],
        llm_mode: str,
        llm_live_configured: bool,
        cache_size: int,
        cache_max: int,
    ) -> AgentMonitorMetricsResponse:
        with self._lock:
            total_ext = self._total_extractions
            cache_hits = self._cache_hits
            smart_skips = self._smart_skips
            non_cache = max(0, total_ext - cache_hits)
            cache_hit_rate = round((cache_hits / total_ext) * 100.0, 2) if total_ext > 0 else 0.0
            smart_skip_rate = round((smart_skips / non_cache) * 100.0, 2) if non_cache > 0 else 0.0
            counters = {
                "totalExtractions": total_ext,
                "cacheHits": cache_hits,
                "smartSkips": smart_skips,
                "llmCalls": self._llm_calls,
                "llmSuccesses": self._llm_successes,
                "extractionErrors": self._extraction_errors,
                "totalMatches": self._total_matches,
                "fraudAlertsTriggered": self._fraud_alerts_triggered,
            }
            overall_lat = _compute_percentiles(list(self._latencies_all))
            by_fmt = {
                fmt: _compute_percentiles(list(bucket))
                for fmt, bucket in self._latencies_by_format.items()
            }
            traces = list(self._traces)
            started_at = self._started_at

        breakers = {
            name: CircuitBreakerState(
                status=str(st.get("status", "closed")),
                consecutiveFailures=int(st.get("consecutiveFailures", 0)),
                retryAfterSec=round(float(st.get("retryAfterSec", 0.0)), 1),
            )
            for name, st in circuit_breaker_states.items()
        }
        return AgentMonitorMetricsResponse(
            startedAtIso=started_at,
            capturedAtIso=datetime.now(timezone.utc).isoformat(),
            tesseractAvailable=tesseract_ok,
            tesseractLanguages=list(tesseract_langs),
            llmMode=llm_mode,
            llmLiveConfigured=llm_live_configured,
            circuitBreakers=breakers,
            cacheSize=cache_size,
            cacheMaxSize=cache_max,
            counters=counters,
            cacheHitRatePct=cache_hit_rate,
            smartSkipRatePct=smart_skip_rate,
            latencyOverall=overall_lat,
            latencyByFormat=by_fmt,
            recentTraces=traces,
        )


default_telemetry = AgentTelemetry()
