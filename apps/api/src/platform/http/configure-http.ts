import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import helmet from 'helmet';
import type { ApiConfig } from '../config/api-config';
import { ApiErrorFilter, safeError } from './api-error.filter';
import { sharedApiMetrics } from '../metrics/metrics.service';

export function configureHttp(app: NestExpressApplication, config: ApiConfig): void {
  app.disable('x-powered-by');
  if (config.API_TRUST_PROXY === 'true') app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      frameguard: { action: 'deny' },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          frameAncestors: ["'self'", config.API_WEB_ORIGIN],
        },
      },
    }),
  );

  app.use((request: Request, response: Response, next: NextFunction) => {
    // Generate at the server boundary, so untrusted input never reaches logs.
    const started = performance.now();
    response.setHeader('X-Request-ID', randomUUID());
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    response.on('finish', () => {
      sharedApiMetrics.recordRequest(
        request.method,
        request.originalUrl || request.url || '/',
        response.statusCode,
        performance.now() - started,
      );
    });
    next();
  });

  app.enableCors({
    origin: config.API_WEB_ORIGIN,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-XSRF-TOKEN', 'X-Request-ID', 'Idempotency-Key'],
    exposedHeaders: ['X-Request-ID']
  });

  app.useBodyParser('json', { limit: '256kb', inflate: false });

  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    const type = (error as { type?: string }).type;
    const status = type === 'entity.parse.failed' ? 400 : type === 'entity.too.large' ? 413 : type === 'encoding.unsupported' || type === 'charset.unsupported' ? 415 : 500;
    response.status(status).json(safeError(status, response.getHeader('X-Request-ID')));
  });

  app.useGlobalFilters(new ApiErrorFilter());
}
