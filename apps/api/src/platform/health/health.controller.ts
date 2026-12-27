import { Controller, Get, Inject, Optional, ServiceUnavailableException } from '@nestjs/common';
import { API_CONFIG, type ApiConfig } from '../config/api-config';
import { DatabaseService } from '../database/database.service';
import { Public } from '../security/public.decorator';

const AGENT_HEALTH_TTL_MS = 15_000;

@Controller('health')
export class HealthController {
  private agentCache: { status: 'UP' | 'DEGRADED'; expiresAt: number } | null = null;

  constructor(
    private readonly database: DatabaseService,
    @Optional() @Inject(API_CONFIG) private readonly config?: ApiConfig,
  ) {}

  private async probeAgent(): Promise<'UP' | 'DEGRADED'> {
    const now = Date.now();
    if (this.agentCache && this.agentCache.expiresAt > now) {
      return this.agentCache.status;
    }
    const baseUrl = this.config?.API_AGENT_SERVICE_URL;
    if (!baseUrl) return 'DEGRADED';
    try {
      const url = new URL('/health', baseUrl);
      const res = await fetch(url, {
        method: 'GET',
        signal: AbortSignal.timeout(1500),
      });
      const status: 'UP' | 'DEGRADED' = res.ok ? 'UP' : 'DEGRADED';
      this.agentCache = { status, expiresAt: now + AGENT_HEALTH_TTL_MS };
      return status;
    } catch {
      this.agentCache = { status: 'DEGRADED', expiresAt: now + AGENT_HEALTH_TTL_MS };
      return 'DEGRADED';
    }
  }

  @Public()
  @Get('live')
  live() { return { status: 'UP', service: 'core-api', stage: 'core' }; }

  @Public()
  @Get('ready')
  async ready() {
    if (!await this.database.isReachable()) throw new ServiceUnavailableException();
    if (this.config?.API_AGENT_SERVICE_URL && process.env.NODE_ENV !== 'test') {
      const agent = await this.probeAgent();
      return { status: 'UP', service: 'core-api', stage: 'core', checks: { database: 'UP', agent } };
    }
    return { status: 'UP', service: 'core-api', stage: 'core', checks: { database: 'UP' } };
  }
}
