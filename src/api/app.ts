import express, { type ErrorRequestHandler } from 'express';
import { rateLimit, type Options } from 'express-rate-limit';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { noteInput, type FieldNoteRecord } from '../shared/notes.js';
import type { Caller } from './auth.js';
import { databaseAction, databaseErrorCode, logEvent, requestTelemetry, type LogEvent } from './telemetry.js';

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const columns = 'id, title, body, resolved, owner_id AS "userId"';

function parseCursor(value: unknown): [string, string] {
  const invalid = () => new Error('after must be a valid notes cursor. Refresh to restart pagination.');
  if (typeof value !== 'string' || value.length > 200 || !/^[A-Za-z0-9_-]+$/.test(value)) throw invalid();
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.toString('base64url') !== value) throw invalid();
  let parts: unknown;
  try {
    parts = JSON.parse(decoded.toString('utf8'));
  } catch {
    throw invalid();
  }
  if (!Array.isArray(parts) || parts.length !== 2
    || typeof parts[0] !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(parts[0])
    || typeof parts[1] !== 'string' || !uuid.test(parts[1])) throw invalid();
  const milliseconds = `${parts[0].slice(0, 23)}Z`;
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1 || date.toISOString() !== milliseconds) throw invalid();
  return [parts[0], parts[1]];
}

export function createApp(
  pool: Pool,
  verify: (token: string) => Promise<Caller>,
  auth: { tenantId: string; clientId: string },
  serveFrontend = true,
  log: LogEvent = logEvent,
) {
  const app = express();
  // Container Apps appends the trustworthy client address as the rightmost hop.
  app.set('trust proxy', process.env.CONTAINER_APP_NAME ? 1 : false);
  app.use(requestTelemetry(log));
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });
  const limitOptions: Partial<Options> = {
    windowMs: 60_000,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => {
      const requestId: string = res.locals.requestId;
      log({ event: 'request_throttled', requestId }, 'warn');
      res.status(429).json({ error: 'Too many requests. Try again later.', requestId });
    },
  };
  app.use('/api', rateLimit({ ...limitOptions, limit: 600 }));
  app.get('/health/live', (_req, res) => { res.json({ status: 'alive' }); });
  app.get('/health/ready', rateLimit({ ...limitOptions, limit: 60 }), async (_req, res) => {
    try {
      await pool.query('SELECT id FROM field_notes.note LIMIT 0');
      res.json({ status: 'ready' });
    } catch (error) {
      const code = databaseErrorCode(error);
      log({ event: 'database_readiness_failed', requestId: res.locals.requestId, code, action: databaseAction(code) }, 'error');
      res.status(503).json({ error: 'Database is not ready.' });
    }
  });
  app.get('/api/config', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(auth);
  });
  app.use('/api', async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const match = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization || '');
    if (!match) {
      res.status(401).json({ error: 'A Microsoft Entra bearer token is required.' });
      return;
    }
    try {
      res.locals.caller = await verify(match[1]);
      next();
    } catch {
      log({ event: 'authentication_rejected', requestId: res.locals.requestId }, 'warn');
      res.status(401).json({ error: 'Invalid, expired, or unauthorized access token.' });
    }
  });
  app.use('/api', express.json({ limit: '16kb' }));
  app.get('/api/me', (_req, res) => {
    const caller: Caller = res.locals.caller;
    res.json(caller);
  });
  app.get('/api/notes', async (req, res) => {
    let after: [string, string] | undefined;
    try {
      if (req.query.after !== undefined) after = parseCursor(req.query.after);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid notes cursor.' });
      return;
    }
    const caller: Caller = res.locals.caller;
    // Keep PostgreSQL microseconds intact: JavaScript Date would truncate the cursor.
    const result = await pool.query<FieldNoteRecord & { cursor_time: string }>(
      `SELECT ${columns},
         to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
       FROM field_notes.note
       WHERE owner_id = $1
         AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
       ORDER BY created_at DESC, id DESC LIMIT 26`,
      [caller.owner, after?.[0] ?? null, after?.[1] ?? null],
    );
    const items = result.rows.slice(0, 25);
    const last = items.at(-1);
    res.json({
      items: items.map(({ cursor_time: _time, ...note }) => note),
      nextCursor: result.rows.length > 25 && last
        ? Buffer.from(JSON.stringify([last.cursor_time, last.id])).toString('base64url') : null,
    });
  });
  app.post('/api/notes', async (req, res) => {
    let input: ReturnType<typeof noteInput>;
    try {
      input = noteInput(req.body);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid note.' });
      return;
    }
    const caller: Caller = res.locals.caller;
    const result = await pool.query(
      `INSERT INTO field_notes.note (id, owner_id, title, body)
       VALUES ($1, $2, $3, $4) RETURNING ${columns}`,
      [randomUUID(), caller.owner, input.title, input.body],
    );
    res.status(201).json(result.rows[0]);
  });
  app.param('id', (_req, res, next, id: string) => {
    if (!uuid.test(id)) {
      res.status(400).json({ error: 'A UUID note ID is required.' });
      return;
    }
    next();
  });
  app.patch('/api/notes/:id', async (req, res) => {
    const value: unknown = req.body;
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== 1 || !('resolved' in value) || typeof value.resolved !== 'boolean') {
      res.status(400).json({ error: 'Supply only a boolean resolved value. Ownership cannot be changed.' });
      return;
    }
    const caller: Caller = res.locals.caller;
    const result = await pool.query(
      `UPDATE field_notes.note SET resolved = $1, updated_at = clock_timestamp()
       WHERE id = $2 AND owner_id = $3 RETURNING ${columns}`,
      [value.resolved, req.params.id, caller.owner],
    );
    if (!result.rowCount) {
      res.status(404).json({ error: 'Note not found.' });
      return;
    }
    res.json(result.rows[0]);
  });
  app.delete('/api/notes/:id', async (req, res) => {
    const caller: Caller = res.locals.caller;
    const result = await pool.query(
      'DELETE FROM field_notes.note WHERE id = $1 AND owner_id = $2',
      [req.params.id, caller.owner],
    );
    if (!result.rowCount) {
      res.status(404).json({ error: 'Note not found.' });
      return;
    }
    res.status(204).end();
  });
  app.use('/api', (_req, res) => { res.status(404).json({ error: 'API route not found.' }); });
  if (serveFrontend) app.use(express.static(resolve('dist/web')));
  const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    if (error instanceof SyntaxError && 'body' in error) {
      res.status(400).json({ error: 'Malformed JSON request.' });
      return;
    }
    if (error && typeof error === 'object' && 'type' in error && error.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request body is too large.' });
      return;
    }
    const requestId: string = res.locals.requestId;
    log({ event: 'api_request_failed', requestId, code: databaseErrorCode(error) }, 'error');
    res.status(500).json({ error: 'The request could not be completed.', requestId });
  };
  app.use(errors);
  return app;
}
