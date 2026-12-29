import { Injectable } from '@nestjs/common';

const LATENCY_BUCKETS_MS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000] as const;

function escLabel(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
}

function normalizeRoute(rawUrl: string): string {
  const path = rawUrl.split('?')[0] || '/';
  return path
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/\/\d{4,}(?=\/|$)/g, '/:num');
}

@Injectable()
export class ApiMetricsService {
  private readonly reqCounters = new Map<string, number>();
  private readonly histBuckets = new Map<number, number>(LATENCY_BUCKETS_MS.map(b => [b, 0]));
  private histCount = 0;
  private histSum = 0;
  private dbReachable = 1;

  recordRequest(method: string, rawUrl: string, statusCode: number, durationMs: number): void {
    const safeMethod = method.toUpperCase();
    const route = normalizeRoute(rawUrl);
    if (route === '/metrics') return;
    const statusClass = `${Math.floor(statusCode / 100)}xx`;
    const key = `${safeMethod}|${route}|${statusClass}`;
    this.reqCounters.set(key, (this.reqCounters.get(key) ?? 0) + 1);
    if (this.reqCounters.size > 400) {
      const oldest = this.reqCounters.keys().next().value;
      if (oldest) this.reqCounters.delete(oldest);
    }
    const clamped = Math.max(0, durationMs);
    this.histCount += 1;
    this.histSum += clamped;
    for (const b of LATENCY_BUCKETS_MS) {
      if (clamped <= b) this.histBuckets.set(b, (this.histBuckets.get(b) ?? 0) + 1);
    }
  }

  setDbReachable(ok: boolean): void {
    this.dbReachable = ok ? 1 : 0;
  }

  renderPrometheus(): string {
    const mem = process.memoryUsage();
    const lines: string[] = [
      '# HELP verune_api_http_requests_total Total HTTP requests handled by Verune Core API.',
      '# TYPE verune_api_http_requests_total counter',
    ];
    if (this.reqCounters.size === 0) {
      lines.push('verune_api_http_requests_total{method="GET",route="/health/live",status_class="2xx"} 0');
    } else {
      for (const [key, count] of [...this.reqCounters.entries()].sort()) {
        const [method, route, statusClass] = key.split('|');
        lines.push(
          `verune_api_http_requests_total{method="${escLabel(method)}",route="${escLabel(route)}",status_class="${escLabel(statusClass)}"} ${count}`,
        );
      }
    }
    lines.push(
      '# HELP verune_api_http_request_duration_ms HTTP request latency histogram in milliseconds.',
      '# TYPE verune_api_http_request_duration_ms histogram',
    );
    for (const b of LATENCY_BUCKETS_MS) {
      lines.push(`verune_api_http_request_duration_ms_bucket{le="${b}"} ${this.histBuckets.get(b) ?? 0}`);
    }
    lines.push(`verune_api_http_request_duration_ms_bucket{le="+Inf"} ${this.histCount}`);
    lines.push(`verune_api_http_request_duration_ms_sum ${this.histSum.toFixed(2)}`);
    lines.push(`verune_api_http_request_duration_ms_count ${this.histCount}`);
    lines.push(
      '# HELP verune_api_db_reachable Whether PostgreSQL is reachable (1=up, 0=down).',
      '# TYPE verune_api_db_reachable gauge',
      `verune_api_db_reachable ${this.dbReachable}`,
      '# HELP verune_api_process_uptime_seconds Process uptime in seconds.',
      '# TYPE verune_api_process_uptime_seconds gauge',
      `verune_api_process_uptime_seconds ${Math.floor(process.uptime())}`,
      '# HELP verune_api_process_resident_memory_bytes Process RSS memory usage in bytes.',
      '# TYPE verune_api_process_resident_memory_bytes gauge',
      `verune_api_process_resident_memory_bytes ${mem.rss}`,
      '',
    );
    return lines.join('\n');
  }
}

export const sharedApiMetrics = new ApiMetricsService();
