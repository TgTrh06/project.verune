import { useCallback, useEffect, useState } from 'react';
import type { AgentBenchmarkReport, AgentMonitorMetrics } from '@verune/contracts';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  Gauge,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { expensesApi } from '../../shared/api/expenses';
import { isAbortError } from '../../shared/api/transport';
import { Badge, Button, CopyButton, Skeleton } from '../../shared/components/ui';
import { useI18n } from '../../shared/i18n';
import { cn } from '../../shared/lib/cn';
import { formatDateTimeVi } from '../../shared/lib/format';

const FIELD_LABELS: Record<string, { vi: string; en: string }> = {
  invoiceNumber: { vi: 'Số hóa đơn', en: 'Invoice No.' },
  invoiceSeries: { vi: 'Ký hiệu', en: 'Series' },
  issueDate: { vi: 'Ngày lập', en: 'Issue Date' },
  sellerTaxCode: { vi: 'MST bên bán', en: 'Seller Tax ID' },
  buyerTaxCode: { vi: 'MST bên mua', en: 'Buyer Tax ID' },
  subtotalVnd: { vi: 'Tiền trước thuế', en: 'Subtotal' },
  vatAmountVnd: { vi: 'Thuế GTGT', en: 'VAT Amount' },
  totalVnd: { vi: 'Tổng thanh toán', en: 'Grand Total' },
};

const FORMAT_LABELS: Record<string, string> = {
  xml: 'XML NĐ123',
  pdf_vector: 'PDF Vector',
  pdf_scan: 'PDF Scan',
  image: 'PNG / JPG',
};

export function AgentMonitorPanel({ onNotice }: { onNotice: (text: string) => void }) {
  const { locale, bi } = useI18n();
  const [metrics, setMetrics] = useState<AgentMonitorMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const [benchmark, setBenchmark] = useState<AgentBenchmarkReport | null>(null);
  const [runningBenchmark, setRunningBenchmark] = useState(false);
  const [showCases, setShowCases] = useState(true);

  const loadMetrics = useCallback(async (isManual = false, signal?: AbortSignal) => {
    if (isManual) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const data = await expensesApi.getAdminAgentMonitor(signal);
      if (signal?.aborted) return;
      setMetrics(data);
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) return;
      setError(
        err instanceof Error
          ? err.message
          : bi('Không thể tải dữ liệu giám sát AI Agent.', 'Unable to load AI Agent telemetry.'),
      );
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [bi]);

  useEffect(() => {
    const controller = new AbortController();
    void loadMetrics(false, controller.signal);
    return () => controller.abort();
  }, [loadMetrics]);

  const handleRunBenchmark = async () => {
    if (runningBenchmark) return;
    setRunningBenchmark(true);
    try {
      const report = await expensesApi.runAdminAgentBenchmark();
      setBenchmark(report);
      setShowCases(true);
      onNotice(
        report.gates.allPassed
          ? bi(
              `Benchmark hoàn tất: ${report.passedCases}/${report.totalCases} đạt · Field Accuracy ${report.fieldAccuracyPct.toFixed(1)}%.`,
              `Benchmark passed: ${report.passedCases}/${report.totalCases} · Field Accuracy ${report.fieldAccuracyPct.toFixed(1)}%.`,
            )
          : bi(
              `Benchmark hoàn tất (${report.passedCases}/${report.totalCases}) — có cổng chất lượng chưa đạt.`,
              `Benchmark completed (${report.passedCases}/${report.totalCases}) — some quality gates missed.`,
            ),
      );
      void loadMetrics(true);
    } catch (err) {
      onNotice(
        err instanceof Error
          ? err.message
          : bi('Không thể chạy bộ Benchmark 12 ca.', 'Unable to run 12-case benchmark.'),
      );
    } finally {
      setRunningBenchmark(false);
    }
  };

  const handleExportBenchmarkJson = () => {
    if (!benchmark) return;
    const blob = new Blob([JSON.stringify(benchmark, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `verune-benchmark-12cases-${benchmark.ranAtIso.slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading && !metrics) {
    return (
      <div className="space-y-4 p-4 sm:p-6 lg:p-8" data-testid="agent-monitor-loading">
        <Skeleton className="h-6 w-64" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24 w-full rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-44 w-full rounded-xl" />
      </div>
    );
  }

  const db = metrics?.dbStats;
  const maxOverrideCount = Math.max(
    1,
    ...Object.values(db?.fieldOverrideCounts ?? { invoiceNumber: 0 }),
  );
  const breakers = Object.entries(metrics?.circuitBreakers ?? {});
  const isHealthy = metrics?.status === 'ok';

  return (
    <div className="divide-y divide-border" data-testid="agent-monitor-panel">
      {/* Header & Read-Only Notice */}
      <div className="flex flex-wrap items-start justify-between gap-3 p-4 sm:p-6 lg:p-8">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-primary/12 text-primary">
            <Activity className="size-4" aria-hidden="true" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="m-0 text-[16px] font-semibold text-foreground">
                {bi('Giám sát AI Agent & Benchmark', 'AI Agent Monitor & Benchmark')}
              </h2>
              <Badge variant={isHealthy ? 'success' : 'destructive'}>
                {isHealthy ? bi('Đang hoạt động', 'Online') : bi('Suy giảm', 'Degraded')}
              </Badge>
              <Badge variant="outline" className="text-[11px]">
                {bi('Chỉ đọc (Read-only)', 'Read-only')}
              </Badge>
            </div>
            <p className="m-0 mt-0.5 text-[13px] text-muted-foreground">
              {bi(
                'Theo dõi sức khỏe OCR/VLM, Circuit Breaker, Smart Skip, độ chính xác thực tế từ PostgreSQL và kiểm định bộ 12 ca chuẩn Việt Nam. Tham số được quản lý tập trung qua mã nguồn & biến môi trường.',
                'Monitor OCR/VLM health, circuit breakers, Smart Skip, real DB accuracy, and run the 12-case Vietnamese benchmark. Parameters remain declaratively configured in code/env.',
              )}
            </p>
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={refreshing}
          onClick={() => void loadMetrics(true)}
        >
          <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} aria-hidden="true" />
          <span>{bi('Làm mới', 'Refresh')}</span>
        </Button>
      </div>

      {error && (
        <div className="px-4 py-4 text-[13px] text-rose sm:px-6 lg:px-8" role="alert">
          {error}
        </div>
      )}

      {/* Block 1: Health, Active Beeknoee 2-Tier Models & Circuit Breakers */}
      {metrics && (
        <div className="space-y-4 p-4 sm:p-6 lg:p-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-foreground">
              <Cpu className="size-4 text-primary" aria-hidden="true" />
              <span>{bi('1. Sức khỏe Engine, Model Beeknoee & Circuit Breakers', '1. Engine Health, Beeknoee Models & Circuit Breakers')}</span>
            </div>
            {metrics.activeModels && (
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                <Badge variant="outline">
                  {metrics.activeModels.provider.toUpperCase()} R1: {metrics.activeModels.primary}
                </Badge>
                <Badge variant="secondary">
                  R2 Repair: {metrics.activeModels.repair}
                </Badge>
              </div>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-border bg-background/60 p-3.5 text-xs">
              <div className="text-muted-foreground">Tesseract OCR</div>
              <div className="mt-1 flex items-center gap-1.5 font-semibold text-foreground">
                <span
                  className={cn(
                    'size-2 rounded-full',
                    metrics.tesseractAvailable ? 'bg-emerald' : 'bg-amber',
                  )}
                />
                <span>
                  {metrics.tesseractAvailable
                    ? `${bi('Sẵn sàng', 'Ready')} (${metrics.tesseractLanguages.join('+') || 'ocr'})`
                    : bi('Chưa cài trên host', 'Unavailable on host')}
                </span>
              </div>
              <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                v{metrics.contractVersion} · {metrics.llmMode}
              </div>
            </div>

            <div className="rounded-xl border border-border bg-background/60 p-3.5 text-xs">
              <div className="text-muted-foreground">{bi('Tỷ lệ Smart Skip VLM', 'VLM Smart Skip Rate')}</div>
              <div className="mt-1 font-mono text-[19px] font-bold tabular-nums text-primary">
                {metrics.smartSkipRatePct.toFixed(1)}%
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {metrics.counters.smartSkips ?? 0} {bi('lượt bỏ qua LLM', 'LLM calls skipped')}
              </div>
            </div>

            <div className="rounded-xl border border-border bg-background/60 p-3.5 text-xs">
              <div className="text-muted-foreground">{bi('Cache SHA-256 LRU', 'SHA-256 LRU Cache')}</div>
              <div className="mt-1 font-mono text-[19px] font-bold tabular-nums text-foreground">
                {metrics.cacheHitRatePct.toFixed(1)}%
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                {metrics.cacheSize}/{metrics.cacheMaxSize} · {metrics.counters.cacheHits ?? 0} hits
              </div>
            </div>

            <div className="rounded-xl border border-border bg-background/60 p-3.5 text-xs">
              <div className="text-muted-foreground">{bi('Tổng lượt trích xuất', 'Total Extractions')}</div>
              <div className="mt-1 font-mono text-[19px] font-bold tabular-nums text-foreground">
                {metrics.counters.totalExtractions ?? 0}
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {metrics.counters.fraudAlertsTriggered ?? 0} {bi('cảnh báo Fraud đã bắt', 'fraud alerts caught')}
              </div>
            </div>
          </div>

          {/* Grafana-style Token, Model Calls & Verify-and-Repair Observability Row */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-border bg-card p-3.5 text-xs">
              <div className="text-muted-foreground">{bi('Token đã tiêu thụ', 'LLM Tokens Used')}</div>
              <div className="mt-1 font-mono text-[18px] font-bold tabular-nums text-primary">
                {(metrics.tokenUsage?.totalTokens ?? 0).toLocaleString()}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                In {(metrics.tokenUsage?.promptTokens ?? 0).toLocaleString()} · Out {(metrics.tokenUsage?.completionTokens ?? 0).toLocaleString()}
              </div>
            </div>

            <div className="rounded-xl border border-border bg-card p-3.5 text-xs">
              <div className="text-muted-foreground">{bi('Verify-and-Repair Vòng 2', 'Round-2 Repairs')}</div>
              <div className="mt-1 font-mono text-[18px] font-bold tabular-nums text-foreground">
                {metrics.repairStats?.improved ?? 0} / {metrics.repairStats?.triggered ?? 0}
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {bi('cải thiện lỗi / lượt leo thang', 'improved / escalated')}
              </div>
            </div>

            <div className="rounded-xl border border-border bg-card p-3.5 text-xs">
              <div className="text-muted-foreground">{bi('Quét sâu AI Vision', 'Force AI Vision Scans')}</div>
              <div className="mt-1 font-mono text-[18px] font-bold tabular-nums text-foreground">
                {metrics.repairStats?.forceVlmCalls ?? 0}
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {bi('bỏ qua cache & Smart-Skip', 'bypassed cache & skip')}
              </div>
            </div>

            <div className="rounded-xl border border-border bg-card p-3.5 text-xs">
              <div className="text-muted-foreground">{bi('Phân bổ gọi Model', 'Model Call Breakdown')}</div>
              <div className="mt-1 space-y-0.5 font-mono text-[11px]">
                {Object.keys(metrics.modelCalls ?? {}).length === 0 ? (
                  <span className="text-muted-foreground">{bi('Chưa có lượt gọi VLM', 'No VLM calls yet')}</span>
                ) : (
                  Object.entries(metrics.modelCalls ?? {}).map(([mName, cnt]) => (
                    <div key={mName} className="flex items-center justify-between gap-2">
                      <span className="truncate text-foreground" title={mName}>{mName}</span>
                      <span className="shrink-0 font-bold text-primary">{cnt}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Prometheus + Local Grafana Quick Launch */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/20 px-4 py-2.5 text-xs">
            <div className="min-w-0 space-y-0.5">
              <span className="font-semibold text-foreground">
                {bi('Prometheus /metrics & Grafana Dashboard:', 'Prometheus /metrics & Grafana Dashboard:')}
              </span>
              <span className="ml-2 font-mono text-[11px] text-muted-foreground">
                docker compose -f infra/monitoring/docker-compose.monitoring.yml up -d
              </span>
            </div>
            <CopyButton
              value="docker compose -f infra/monitoring/docker-compose.monitoring.yml up -d"
              label={bi('Sao chép lệnh Grafana', 'Copy Grafana command')}
              compact
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/20 px-4 py-3 text-xs">
            <span className="font-semibold text-foreground">{bi('Circuit Breakers (120s):', 'Circuit Breakers (120s):')}</span>
            {breakers.length === 0 ? (
              <span className="text-muted-foreground">{bi('Chưa có dữ liệu provider.', 'No provider telemetry yet.')}</span>
            ) : (
              breakers.map(([name, st]) => (
                <span
                  key={name}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11.5px]',
                    st.status === 'closed'
                      ? 'border-emerald/30 bg-emerald-soft/45 text-emerald'
                      : 'border-rose/40 bg-rose-soft/60 text-rose',
                  )}
                >
                  <span className={cn('size-1.5 rounded-full', st.status === 'closed' ? 'bg-emerald' : 'bg-rose')} />
                  <span className="font-semibold capitalize">{name}</span>
                  <span>
                    {st.status === 'closed'
                      ? 'CLOSED'
                      : `OPEN (${st.retryAfterSec}s)`}
                  </span>
                </span>
              ))
            )}
          </div>
        </div>
      )}

      {/* Block 2: Latency + Real DB First-Pass Accuracy & 8-Field Override Heatmap */}
      {metrics && db && (
        <div className="space-y-4 p-4 sm:p-6 lg:p-8">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-foreground">
            <Gauge className="size-4 text-primary" aria-hidden="true" />
            <span>
              {bi(
                '2. Độ trễ & Độ chính xác thực tế từ PostgreSQL',
                '2. Latency & Real PostgreSQL Accuracy',
              )}
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-border bg-background/60 p-3.5 text-xs">
              <div className="text-muted-foreground">{bi('Độ trễ p50 / p95', 'Latency p50 / p95')}</div>
              <div className="mt-1 font-mono text-[18px] font-bold tabular-nums text-foreground">
                {metrics.latencyOverall.p50Ms.toFixed(0)} / {metrics.latencyOverall.p95Ms.toFixed(0)} ms
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                avg {metrics.latencyOverall.avgMs.toFixed(0)} ms ({metrics.latencyOverall.count} {bi('mẫu', 'samples')})
              </div>
            </div>

            <div className="rounded-xl border border-border bg-background/60 p-3.5 text-xs">
              <div className="text-muted-foreground">{bi('Đúng ngay lần đầu (0 sửa tay)', 'First-Pass Zero-Override')}</div>
              <div className="mt-1 font-mono text-[18px] font-bold tabular-nums text-emerald">
                {db.firstPassAccuracyPct.toFixed(1)}%
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {db.invoicesWithoutOverride}/{db.totalInvoices} {bi('hóa đơn sạch', 'clean invoices')}
              </div>
            </div>

            <div className="rounded-xl border border-border bg-background/60 p-3.5 text-xs">
              <div className="text-muted-foreground">{bi('Tỷ lệ job trích xuất thành công', 'Job Success Rate')}</div>
              <div className="mt-1 font-mono text-[18px] font-bold tabular-nums text-foreground">
                {db.jobSuccessRatePct.toFixed(1)}%
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                {db.jobCompletedCount} OK · {db.jobFailedCount} fail
              </div>
            </div>

            <div className="rounded-xl border border-border bg-background/60 p-3.5 text-xs">
              <div className="text-muted-foreground">{bi('Thời lượng job TB (DB)', 'Avg Job Duration (DB)')}</div>
              <div className="mt-1 font-mono text-[18px] font-bold tabular-nums text-foreground">
                {db.avgJobDurationMs} ms
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {db.totalOverrides} {bi('lượt kế toán hiệu chỉnh', 'manual overrides')}
              </div>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {/* Latency by format */}
            <div className="rounded-xl border border-border bg-background/60 p-4">
              <div className="mb-3 text-[12.5px] font-semibold text-foreground">
                {bi('Phân rã độ trễ theo định dạng', 'Latency Breakdown by Format')}
              </div>
              <div className="space-y-2 text-xs">
                {['xml', 'pdf_vector', 'pdf_scan', 'image'].map(fmt => {
                  const row = metrics.latencyByFormat[fmt] ?? { count: 0, avgMs: 0, p50Ms: 0, p95Ms: 0 };
                  return (
                    <div key={fmt} className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-border/60 px-3 py-2">
                      <span className="font-medium text-foreground">{FORMAT_LABELS[fmt] ?? fmt}</span>
                      <span className="font-mono text-[11.5px] tabular-nums text-muted-foreground">
                        {row.count > 0
                          ? `p50 ${row.p50Ms.toFixed(0)}ms · p95 ${row.p95Ms.toFixed(0)}ms (n=${row.count})`
                          : bi('Chưa có mẫu', 'No samples')}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 8-field override heatmap */}
            <div className="rounded-xl border border-border bg-background/60 p-4">
              <div className="mb-3 text-[12.5px] font-semibold text-foreground">
                {bi('Tần suất kế toán sửa tay theo 8 trường (DB thật)', 'Human Override Frequency Across 8 Fields')}
              </div>
              <div className="space-y-2 text-xs">
                {Object.entries(FIELD_LABELS).map(([key, labels]) => {
                  const count = db.fieldOverrideCounts[key] ?? 0;
                  const pct = Math.round((count / maxOverrideCount) * 100);
                  return (
                    <div key={key} className="grid grid-cols-[96px_1fr_28px] items-center gap-2 sm:grid-cols-[120px_1fr_36px]">
                      <span className="truncate text-muted-foreground">
                        {locale === 'en' ? labels.en : labels.vi}
                      </span>
                      <div className="h-2 overflow-hidden rounded-full bg-muted">
                        <div
                          className={cn(
                            'h-full rounded-full transition-[width] duration-300',
                            count > 0 ? 'bg-amber' : 'bg-primary/25',
                          )}
                          style={{ width: `${count > 0 ? Math.max(8, pct) : 4}%` }}
                        />
                      </div>
                      <span className="text-right font-mono tabular-nums text-foreground">{count}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Block 3: Recent 30 Extraction Traces */}
      {metrics && (
        <div className="space-y-3 p-4 sm:p-6 lg:p-8">
          <div className="text-[14px] font-semibold text-foreground">
            {bi(
              `3. Nhật ký Trace gần nhất (${metrics.recentTraces.length}/30)`,
              `3. Recent Extraction Traces (${metrics.recentTraces.length}/30)`,
            )}
          </div>
          {metrics.recentTraces.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-muted/20 p-5 text-center text-xs text-muted-foreground">
              {bi(
                'Chưa có trace trích xuất nào trong vòng đời hiện tại của AI Agent.',
                'No extraction traces recorded in the current AI Agent process yet.',
              )}
            </div>
          ) : (
            <div
              tabIndex={0}
              role="region"
              aria-label={bi('Nhật ký trace trích xuất gần nhất', 'Recent extraction traces')}
              className="overflow-x-auto overscroll-x-contain rounded-xl border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:max-h-64 md:overflow-y-auto"
            >
              <div className="border-b border-border/60 bg-muted/20 px-3 py-1.5 text-center text-[11px] font-medium text-muted-foreground md:hidden">
                {bi('← Vuốt ngang xem đủ cột trace →', '← Swipe horizontally for all trace columns →')}
              </div>
              <table className="w-full border-collapse text-left text-[12px]">
                <thead className="sticky top-0 bg-muted/85 backdrop-blur-xs">
                  <tr className="border-b border-border text-[11px] text-muted-foreground">
                    <th className="sticky left-0 z-10 bg-muted/95 px-3 py-2 font-medium">{bi('Thời gian', 'Time')}</th>
                    <th className="px-3 py-2 font-medium">{bi('Tệp', 'File')}</th>
                    <th className="px-3 py-2 font-medium">{bi('Định dạng', 'Format')}</th>
                    <th className="px-3 py-2 font-medium">Provider</th>
                    <th className="px-3 py-2 font-medium">Model</th>
                    <th className="px-3 py-2 text-center font-medium">{bi('Vòng', 'Rds')}</th>
                    <th className="px-3 py-2 font-medium">{bi('Tối ưu', 'Opt')}</th>
                    <th className="px-3 py-2 text-right font-medium">{bi('Trường/BBox', 'Fields/BBox')}</th>
                    <th className="px-3 py-2 text-right font-medium">{bi('Độ trễ', 'Latency')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {metrics.recentTraces.map((tr, i) => (
                    <tr key={`${tr.at}-${i}`} className="hover:bg-muted/25">
                      <td className="sticky left-0 z-10 whitespace-nowrap bg-card px-3 py-1.5 font-mono text-[11px] text-muted-foreground shadow-[2px_0_6px_-2px_rgba(0,0,0,0.06)]">
                        {formatDateTimeVi(tr.at, locale)}
                      </td>
                      <td className="max-w-[180px] truncate px-3 py-1.5 font-medium text-foreground" title={tr.filename}>
                        {tr.filename}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[11px]">
                        {FORMAT_LABELS[tr.format] ?? tr.format}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
                        {tr.provider}
                      </td>
                      <td className="max-w-[140px] truncate px-3 py-1.5 font-mono text-[10.5px] text-muted-foreground" title={tr.model || '—'}>
                        {tr.model || '—'}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-center font-mono text-[11px] tabular-nums">
                        {tr.repairRounds ?? 0}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5">
                        {tr.cacheHit ? (
                          <Badge variant="success" className="text-[10px]">CACHE</Badge>
                        ) : tr.smartSkipped ? (
                          <Badge variant="secondary" className="text-[10px]">SKIP</Badge>
                        ) : (
                          <Badge variant="outline" className="text-[10px]">LLM</Badge>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono tabular-nums">
                        {tr.fieldsExtracted}/8 · {tr.fieldsMappedBbox}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono tabular-nums font-semibold">
                        {tr.latencyMs.toFixed(0)} ms
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Block 4: 1-Click 12-Case Golden Vietnamese Invoice Benchmark */}
      <div className="space-y-4 p-4 sm:p-6 lg:p-8">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-[14px] font-semibold text-foreground">
              <ShieldCheck className="size-4 text-primary" aria-hidden="true" />
              <span>
                {bi(
                  '4. Kiểm định Benchmark 12 ca hóa đơn Việt Nam',
                  '4. 12-Case Vietnamese Invoice Benchmark',
                )}
              </span>
            </div>
            <p className="m-0 mt-0.5 text-[12.5px] text-muted-foreground">
              {bi(
                'Đo định lượng trực tiếp trên AI Agent: Field Accuracy ≥ 95%, BBox Coverage ≥ 90%, Fraud F1 = 100%, p95 < 2.500ms.',
                'Quantitatively verify live AI Agent quality gates: Field Accuracy ≥ 95%, BBox ≥ 90%, Fraud F1 = 100%, p95 < 2,500ms.',
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {benchmark && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleExportBenchmarkJson}
              >
                <Download className="size-3.5" aria-hidden="true" />
                <span>{bi('Xuất JSON', 'Export JSON')}</span>
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              data-testid="run-benchmark-btn"
              disabled={runningBenchmark}
              onClick={() => void handleRunBenchmark()}
            >
              {runningBenchmark ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Play className="size-3.5" aria-hidden="true" />
              )}
              <span>
                {runningBenchmark
                  ? bi('Đang chạy 12 ca…', 'Running 12 cases…')
                  : bi('Chạy Benchmark 12 ca', 'Run 12-Case Benchmark')}
              </span>
            </Button>
          </div>
        </div>

        {benchmark && (
          <div className="space-y-4" data-testid="benchmark-results">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                {
                  label: bi('Độ chính xác trường', 'Field Accuracy'),
                  value: `${benchmark.fieldAccuracyPct.toFixed(1)}%`,
                  gate: '≥ 95%',
                  passed: benchmark.gates.fieldAccuracyPassed,
                },
                {
                  label: bi('Độ phủ Bounding Box', 'BBox Coverage'),
                  value: `${benchmark.bboxCoveragePct.toFixed(1)}%`,
                  gate: '≥ 90%',
                  passed: benchmark.gates.bboxCoveragePassed,
                },
                {
                  label: 'Fraud Shield F1',
                  value: `${(benchmark.fraudF1 * 100).toFixed(1)}%`,
                  gate: '= 100%',
                  passed: benchmark.gates.fraudF1Passed,
                },
                {
                  label: bi('Độ trễ p95', 'Latency p95'),
                  value: `${benchmark.latencyP95Ms.toFixed(0)} ms`,
                  gate: '< 2.500 ms',
                  passed: benchmark.gates.latencyP95Passed,
                },
              ].map(card => (
                <div
                  key={card.label}
                  className={cn(
                    'rounded-xl border p-3.5 text-xs',
                    card.passed
                      ? 'border-emerald/35 bg-emerald-soft/35'
                      : 'border-rose/35 bg-rose-soft/45',
                  )}
                >
                  <div className="flex items-center justify-between gap-1 text-muted-foreground">
                    <span>{card.label}</span>
                    {card.passed ? (
                      <CheckCircle2 className="size-3.5 text-emerald" aria-hidden="true" />
                    ) : (
                      <XCircle className="size-3.5 text-rose" aria-hidden="true" />
                    )}
                  </div>
                  <div className="mt-1 font-mono text-[19px] font-bold tabular-nums text-foreground">
                    {card.value}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                    Gate: {card.gate}
                  </div>
                </div>
              ))}
            </div>

            <div className="rounded-xl border border-border">
              <button
                type="button"
                onClick={() => setShowCases(v => !v)}
                className="flex w-full cursor-pointer items-center justify-between px-4 py-2.5 text-left text-xs font-semibold text-foreground"
              >
                <span className="inline-flex items-center gap-2">
                  {benchmark.gates.allPassed ? (
                    <ShieldCheck className="size-4 text-emerald" aria-hidden="true" />
                  ) : (
                    <ShieldAlert className="size-4 text-rose" aria-hidden="true" />
                  )}
                  <span>
                    {bi(
                      `Chi tiết ${benchmark.passedCases}/${benchmark.totalCases} kịch bản (p50 ${benchmark.latencyP50Ms.toFixed(0)}ms · Smart Skip ${benchmark.smartSkipRatePct.toFixed(0)}%)`,
                      `Case details ${benchmark.passedCases}/${benchmark.totalCases} (p50 ${benchmark.latencyP50Ms.toFixed(0)}ms · Smart Skip ${benchmark.smartSkipRatePct.toFixed(0)}%)`,
                    )}
                  </span>
                </span>
                {showCases ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
              </button>
              {showCases && (
                <div className="overflow-x-auto overscroll-x-contain border-t border-border">
                  <div className="border-b border-border/60 bg-muted/20 px-3 py-1.5 text-center text-[11px] font-medium text-muted-foreground md:hidden">
                    {bi('← Vuốt ngang xem đủ cột Benchmark →', '← Swipe horizontally for benchmark details →')}
                  </div>
                  <table className="w-full border-collapse text-left text-[12px]">
                    <thead>
                      <tr className="border-b border-border bg-muted/35 text-[11px] text-muted-foreground">
                        <th className="sticky left-0 z-10 bg-muted/95 px-3 py-2 font-medium">{bi('Trạng thái', 'Status')}</th>
                        <th className="px-3 py-2 font-medium">{bi('Mã ca', 'Case ID')}</th>
                        <th className="px-3 py-2 font-medium">{bi('Định dạng', 'Format')}</th>
                        <th className="px-3 py-2 text-right font-medium">{bi('Trường', 'Fields')}</th>
                        <th className="px-3 py-2 text-right font-medium">BBox</th>
                        <th className="px-3 py-2 font-medium">Fraud Shield</th>
                        <th className="px-3 py-2 text-right font-medium">{bi('Độ trễ', 'Latency')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {benchmark.cases.map(tc => (
                        <tr key={tc.caseId}>
                          <td className="sticky left-0 z-10 whitespace-nowrap bg-card px-3 py-1.5 shadow-[2px_0_6px_-2px_rgba(0,0,0,0.06)]">
                            <Badge variant={tc.passed ? 'success' : 'destructive'} className="text-[10px]">
                              {tc.passed ? 'PASS' : 'FAIL'}
                            </Badge>
                          </td>
                          <td className="px-3 py-1.5">
                            <div className="font-mono text-[11.5px] font-semibold text-foreground">{tc.caseId}</div>
                            <div className="text-[11px] text-muted-foreground">{tc.titleVi}</div>
                          </td>
                          <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[11px]">
                            {FORMAT_LABELS[tc.format] ?? tc.format}
                          </td>
                          <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono tabular-nums">
                            {tc.fieldsMatched}/{tc.fieldsTotal}
                          </td>
                          <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono tabular-nums text-muted-foreground">
                            {tc.bboxApplicable ? `${tc.bboxFieldsMapped}/8` : '—'}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-[10.5px] text-muted-foreground">
                            {tc.actualFraudCodes.length > 0 ? tc.actualFraudCodes.join(', ') : '—'}
                          </td>
                          <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono tabular-nums">
                            {tc.latencyMs.toFixed(1)} ms
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
