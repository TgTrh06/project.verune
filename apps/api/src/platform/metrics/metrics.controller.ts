import { Controller, Get, Optional, Res } from '@nestjs/common';
import type { Response } from 'express';
import { DatabaseService } from '../database/database.service';
import { Public } from '../security/public.decorator';
import { sharedApiMetrics } from './metrics.service';

@Controller('metrics')
export class MetricsController {
  constructor(@Optional() private readonly database?: DatabaseService) {}

  @Public()
  @Get()
  async prometheus(@Res() res: Response): Promise<void> {
    if (this.database) {
      try {
        const ok = await this.database.isReachable();
        sharedApiMetrics.setDbReachable(ok);
      } catch {
        sharedApiMetrics.setDbReachable(false);
      }
    }
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(sharedApiMetrics.renderPrometheus());
  }
}
