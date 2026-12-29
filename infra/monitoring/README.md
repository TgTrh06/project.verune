# Verune Observability Stack (Prometheus + Grafana)

Chạy nhanh bộ giám sát kiểu Grafana cục bộ kết nối với endpoint `/metrics` thật của `apps/api` và `services/agent`:

```bash
docker compose -f infra/monitoring/docker-compose.monitoring.yml up -d
```

- **Grafana:** http://localhost:3005 (`admin` / `verune`, tự động nạp Dashboard *Verune AI & AP Operations*)
- **Prometheus:** http://localhost:9090

## Metrics chính được thu thập
- **AI Agent (`services/agent /metrics`):**
  - `verune_agent_extractions_total`, `verune_agent_cache_hits_total`, `verune_agent_smart_skips_total`
  - `verune_agent_llm_calls_total{model}` (tách theo tầng `bee-tok/gemini-3.5-flash` và `bee/gemini-4-hydrogen`)
  - `verune_agent_llm_tokens_total{type="prompt|completion"}`
  - `verune_agent_repair_triggered_total`, `verune_agent_repair_improved_total`, `verune_agent_force_vlm_total`
  - `verune_agent_extraction_duration_ms_bucket` (Histogram p50/p95)
  - `verune_agent_circuit_breaker_open{provider}`
  - `verune_agent_fraud_alerts_total`
- **Core API (`apps/api /metrics`):**
  - `verune_api_http_requests_total{method,route,status_class}`
  - `verune_api_http_request_duration_ms_bucket` (Histogram)
  - `verune_api_db_reachable`, `verune_api_process_uptime_seconds`, `verune_api_process_resident_memory_bytes`
