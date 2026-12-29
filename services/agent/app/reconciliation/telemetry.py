from __future__ import annotations

import threading
from collections import deque
from datetime import datetime, timezone
from typing import Any

from pydantic import BaseModel, Field

LATENCY_BUCKETS_MS = (50.0, 100.0, 250.0, 500.0, 1000.0, 2500.0, 5000.0, 15000.0, 30000.0)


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
    model: str = ""
    repairRounds: int = 0
    promptTokens: int = 0
    completionTokens: int = 0
    forceVlm: bool = False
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


class ActiveModelsInfo(BaseModel):
    provider: str = "beeknoee"
    primary: str = "bee-tok/gemini-3.5-flash"
    repair: str = "bee/gemini-4-hydrogen"


class TokenUsageSummary(BaseModel):
    promptTokens: int = 0
    completionTokens: int = 0
    totalTokens: int = 0


class RepairStatsSummary(BaseModel):
    triggered: int = 0
    improved: int = 0
    forceVlmCalls: int = 0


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
    activeModels: ActiveModelsInfo = Field(default_factory=ActiveModelsInfo)
    tokenUsage: TokenUsageSummary = Field(default_factory=TokenUsageSummary)
    modelCalls: dict[str, int] = Field(default_factory=dict)
    repairStats: RepairStatsSummary = Field(default_factory=RepairStatsSummary)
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


def _esc_label(val: str) -> str:
    return (val or "").replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")


class AgentTelemetry:
    """Thread-safe ring-buffer & Prometheus telemetry collector for extraction, VLM repair & fraud shield."""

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
        self._hist_buckets: dict[float, int] = {b: 0 for b in LATENCY_BUCKETS_MS}
        self._hist_count = 0
        self._hist_sum = 0.0
        self._traces: deque[ExtractionTraceSummary] = deque(maxlen=max_traces)
        self._total_extractions = 0
        self._cache_hits = 0
        self._smart_skips = 0
        self._llm_calls = 0
        self._llm_successes = 0
        self._prompt_tokens = 0
        self._completion_tokens = 0
        self._model_calls: dict[str, int] = {}
        self._repair_triggered = 0
        self._repair_improved = 0
        self._force_vlm_calls = 0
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
        model: str = "",
        models_used: list[str] | None = None,
        repair_rounds: int = 0,
        repair_improved: bool = False,
        prompt_tokens: int = 0,
        completion_tokens: int = 0,
        force_vlm: bool = False,
    ) -> None:
        safe_fmt = fmt if fmt in self._latencies_by_format else "image"
        clamped_ms = round(max(0.0, latency_ms), 2)
        trace = ExtractionTraceSummary(
            at=datetime.now(timezone.utc).isoformat(),
            filename=filename[:120],
            docType=doc_type,
            format=safe_fmt,
            provider=provider,
            model=model[:80],
            repairRounds=max(0, repair_rounds),
            promptTokens=max(0, prompt_tokens),
            completionTokens=max(0, completion_tokens),
            forceVlm=force_vlm,
            latencyMs=clamped_ms,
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
            if force_vlm:
                self._force_vlm_calls += 1
            if repair_rounds >= 2:
                self._repair_triggered += 1
                if repair_improved:
                    self._repair_improved += 1
            self._prompt_tokens += max(0, prompt_tokens)
            self._completion_tokens += max(0, completion_tokens)
            for m_name in (models_used or ([model] if model else [])):
                if m_name:
                    self._model_calls[m_name] = self._model_calls.get(m_name, 0) + 1
            self._hist_count += 1
            self._hist_sum += clamped_ms
            for b in LATENCY_BUCKETS_MS:
                if clamped_ms <= b:
                    self._hist_buckets[b] += 1
            self._latencies_all.append(clamped_ms)
            self._latencies_by_format[safe_fmt].append(clamped_ms)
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
            self._hist_buckets = {b: 0 for b in LATENCY_BUCKETS_MS}
            self._hist_count = 0
            self._hist_sum = 0.0
            self._traces.clear()
            self._total_extractions = 0
            self._cache_hits = 0
            self._smart_skips = 0
            self._llm_calls = 0
            self._llm_successes = 0
            self._prompt_tokens = 0
            self._completion_tokens = 0
            self._model_calls.clear()
            self._repair_triggered = 0
            self._repair_improved = 0
            self._force_vlm_calls = 0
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
        active_models: dict[str, str] | None = None,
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
            token_usage = TokenUsageSummary(
                promptTokens=self._prompt_tokens,
                completionTokens=self._completion_tokens,
                totalTokens=self._prompt_tokens + self._completion_tokens,
            )
            model_calls = dict(self._model_calls)
            repair_stats = RepairStatsSummary(
                triggered=self._repair_triggered,
                improved=self._repair_improved,
                forceVlmCalls=self._force_vlm_calls,
            )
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
        am = active_models or {}
        return AgentMonitorMetricsResponse(
            startedAtIso=started_at,
            capturedAtIso=datetime.now(timezone.utc).isoformat(),
            tesseractAvailable=tesseract_ok,
            tesseractLanguages=list(tesseract_langs),
            llmMode=llm_mode,
            llmLiveConfigured=llm_live_configured,
            activeModels=ActiveModelsInfo(
                provider=str(am.get("provider", "beeknoee")),
                primary=str(am.get("primary", "bee-tok/gemini-3.5-flash")),
                repair=str(am.get("repair", "bee/gemini-4-hydrogen")),
            ),
            tokenUsage=token_usage,
            modelCalls=model_calls,
            repairStats=repair_stats,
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

    def render_prometheus(
        self,
        *,
        circuit_breaker_states: dict[str, dict[str, Any]],
        cache_size: int,
        tesseract_ok: bool,
    ) -> str:
        with self._lock:
            lines = [
                "# HELP verune_agent_extractions_total Total document extractions handled by AI Agent.",
                "# TYPE verune_agent_extractions_total counter",
                f"verune_agent_extractions_total {self._total_extractions}",
                "# HELP verune_agent_cache_hits_total SHA-256 LRU cache hits.",
                "# TYPE verune_agent_cache_hits_total counter",
                f"verune_agent_cache_hits_total {self._cache_hits}",
                "# HELP verune_agent_smart_skips_total Extractions skipping LLM via deterministic path.",
                "# TYPE verune_agent_smart_skips_total counter",
                f"verune_agent_smart_skips_total {self._smart_skips}",
                "# HELP verune_agent_extraction_errors_total Total extraction errors.",
                "# TYPE verune_agent_extraction_errors_total counter",
                f"verune_agent_extraction_errors_total {self._extraction_errors}",
                "# HELP verune_agent_llm_calls_total Total LLM/VLM calls by model.",
                "# TYPE verune_agent_llm_calls_total counter",
            ]
            if self._model_calls:
                for m_name, cnt in sorted(self._model_calls.items()):
                    lines.append(f'verune_agent_llm_calls_total{{model="{_esc_label(m_name)}"}} {cnt}')
            else:
                lines.append('verune_agent_llm_calls_total{model="none"} 0')

            lines.extend([
                "# HELP verune_agent_llm_tokens_total Total LLM/VLM tokens consumed.",
                "# TYPE verune_agent_llm_tokens_total counter",
                f'verune_agent_llm_tokens_total{{type="prompt"}} {self._prompt_tokens}',
                f'verune_agent_llm_tokens_total{{type="completion"}} {self._completion_tokens}',
                "# HELP verune_agent_repair_triggered_total Round-2 Verify-and-Repair escalations.",
                "# TYPE verune_agent_repair_triggered_total counter",
                f"verune_agent_repair_triggered_total {self._repair_triggered}",
                "# HELP verune_agent_repair_improved_total Round-2 repairs that resolved/reduced audit errors.",
                "# TYPE verune_agent_repair_improved_total counter",
                f"verune_agent_repair_improved_total {self._repair_improved}",
                "# HELP verune_agent_force_vlm_total Manual deep-scan AI Vision requests.",
                "# TYPE verune_agent_force_vlm_total counter",
                f"verune_agent_force_vlm_total {self._force_vlm_calls}",
                "# HELP verune_agent_fraud_alerts_total Total fraud flags raised by Fraud Shield.",
                "# TYPE verune_agent_fraud_alerts_total counter",
                f"verune_agent_fraud_alerts_total {self._fraud_alerts_triggered}",
                "# HELP verune_agent_matches_total Total expense match evaluations.",
                "# TYPE verune_agent_matches_total counter",
                f"verune_agent_matches_total {self._total_matches}",
                "# HELP verune_agent_cache_size Current entries in SHA-256 LRU extraction cache.",
                "# TYPE verune_agent_cache_size gauge",
                f"verune_agent_cache_size {cache_size}",
                "# HELP verune_agent_tesseract_available Whether local Tesseract binary is available.",
                "# TYPE verune_agent_tesseract_available gauge",
                f"verune_agent_tesseract_available {1 if tesseract_ok else 0}",
                "# HELP verune_agent_extraction_duration_ms Extraction latency histogram in milliseconds.",
                "# TYPE verune_agent_extraction_duration_ms histogram",
            ])
            for b in LATENCY_BUCKETS_MS:
                lines.append(f'verune_agent_extraction_duration_ms_bucket{{le="{int(b)}"}} {self._hist_buckets[b]}')
            lines.append(f'verune_agent_extraction_duration_ms_bucket{{le="+Inf"}} {self._hist_count}')
            lines.append(f"verune_agent_extraction_duration_ms_sum {round(self._hist_sum, 2)}")
            lines.append(f"verune_agent_extraction_duration_ms_count {self._hist_count}")

        lines.append("# HELP verune_agent_circuit_breaker_open Provider circuit breaker state (1=open, 0=closed).")
        lines.append("# TYPE verune_agent_circuit_breaker_open gauge")
        for name, st in sorted(circuit_breaker_states.items()):
            is_open = 1 if st.get("status") == "open" else 0
            lines.append(f'verune_agent_circuit_breaker_open{{provider="{_esc_label(name)}"}} {is_open}')
        lines.append("")
        return "\n".join(lines)


default_telemetry = AgentTelemetry()
