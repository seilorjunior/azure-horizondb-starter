import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { RequestHandler } from 'express';

export type LogEvent = (fields: Record<string, string | number | undefined>, level?: 'info' | 'warn' | 'error') => void;

export const logEvent: LogEvent = (fields, level = 'info') => {
  console[level === 'info' ? 'log' : level](JSON.stringify({ timestamp: new Date().toISOString(), level, ...fields }));
};

export function databaseErrorCode(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : 'unclassified';
}

export function databaseAction(code: string): string {
  if (code === '42P01' || code === '3F000') return 'Apply pending database migrations.';
  if (code === '28P01' || code === '42501') return 'Check the application role, secret and database grants.';
  if (code === 'ENOTFOUND' || code === 'ECONNREFUSED' || code === 'ETIMEDOUT') {
    return 'Check private DNS, endpoint approval and database connectivity.';
  }
  return 'Check database availability, TLS trust and query timeouts.';
}

export function requestTelemetry(log: LogEvent): RequestHandler {
  return (req, res, next) => {
    const requestId = randomUUID();
    const started = performance.now();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-ID', requestId);
    res.once('finish', () => {
      const route: unknown = req.route?.path;
      log({
        event: 'http_request', requestId,
        method: ['GET', 'POST', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(req.method) ? req.method : 'OTHER',
        route: typeof route === 'string' ? route : 'unmatched',
        status: res.statusCode, durationMs: Math.round((performance.now() - started) * 100) / 100,
      });
    });
    next();
  };
}
