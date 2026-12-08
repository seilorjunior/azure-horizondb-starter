import express, { type ErrorRequestHandler } from 'express';
import { rateLimit, type Options } from 'express-rate-limit';
import type { Pool } from 'pg';
import { resolve } from 'node:path';
import { noteInput, type FieldNoteRecord } from '../shared/notes.js';
import type { Caller } from './auth.js';
import { databaseAction, databaseErrorCode, logEvent, requestTelemetry, type LogEvent } from './telemetry.js';

import { createNote, listNotes, noteFilters, noteColumns as columns, NoteRequestError, NoteQueryError, uuid } from './notes.js';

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
    let filters: ReturnType<typeof noteFilters>;
    try {
      filters = noteFilters(req.query);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid search.' });
      return;
    }
    const caller: Caller = res.locals.caller;
    try {
      res.json(await listNotes(pool, caller.owner, filters, req.query.after));
    } catch (error) {
      if (error instanceof NoteQueryError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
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
    const key = req.get('Idempotency-Key');
    if (key !== undefined && !uuid.test(key)) {
      res.status(400).json({ error: 'Idempotency-Key must be a UUID.' });
      return;
    }
    try {
      const { note, replayed } = await createNote(pool, caller.owner, input, key?.toLowerCase());
      res.setHeader('Idempotency-Replayed', String(replayed));
      res.status(replayed ? 200 : 201).json(note);
    } catch (error) {
      if (!(error instanceof NoteRequestError)) throw error;
      res.status(error.status).json({ error: error.message });
    }
  });
  app.param('id', (_req, res, next, id: string) => {
    if (!uuid.test(id)) {
      res.status(400).json({ error: 'A UUID note ID is required.' });
      return;
    }
    next();
  });
  app.get('/api/notes/:id', async (req, res) => {
    const caller: Caller = res.locals.caller;
    const result = await pool.query<FieldNoteRecord>(
      `SELECT ${columns} FROM field_notes.note WHERE id = $1 AND owner_id = $2`, [req.params.id, caller.owner]);
    if (!result.rowCount) { res.status(404).json({ error: 'Note not found.' }); return; }
    res.json(result.rows[0]);
  });
  app.use('/api/notes/:id', (req, res, next) => {
    if (req.method !== 'PATCH' && req.method !== 'DELETE') { next(); return; }
    const match = /^"([1-9]\d{0,9})"$/.exec(req.get('If-Match') ?? '');
    if (!match || Number(match[1]) > 2_147_483_647) {
      res.status(428).json({ error: 'Supply the note version as a quoted If-Match header. Refresh to load the latest version.' });
      return;
    }
    res.locals.version = Number(match[1]);
    next();
  });
  app.patch('/api/notes/:id', async (req, res) => {
    const value: unknown = req.body;
    let input: { title: string; body: string } | undefined;
    const toggle = !!value && typeof value === 'object' && !Array.isArray(value)
      && Object.keys(value).length === 1 && 'resolved' in value && typeof value.resolved === 'boolean';
    try {
      if (!toggle) input = noteInput(value);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Supply title/body or a boolean resolved value.' });
      return;
    }
    const caller: Caller = res.locals.caller;
    const result = await pool.query(
      `UPDATE field_notes.note SET title = COALESCE($1, title), body = COALESCE($2, body),
         resolved = COALESCE($3, resolved), version = version + 1, updated_at = clock_timestamp()
       WHERE id = $4 AND owner_id = $5 AND version = $6 RETURNING ${columns}`,
      [input?.title ?? null, input?.body ?? null,
        toggle && value && typeof value === 'object' && 'resolved' in value ? value.resolved : null,
        req.params.id, caller.owner, res.locals.version],
    );
    if (!result.rowCount) {
      const exists = await pool.query('SELECT 1 FROM field_notes.note WHERE id = $1 AND owner_id = $2',
        [req.params.id, caller.owner]);
      res.status(exists.rowCount ? 409 : 404).json({ error: exists.rowCount
        ? 'This note changed in another session. Load the latest version before trying again.' : 'Note not found.' });
      return;
    }
    res.json(result.rows[0]);
  });
  app.delete('/api/notes/:id', async (req, res) => {
    const caller: Caller = res.locals.caller;
    const result = await pool.query(
      'DELETE FROM field_notes.note WHERE id = $1 AND owner_id = $2 AND version = $3',
      [req.params.id, caller.owner, res.locals.version],
    );
    if (!result.rowCount) {
      const exists = await pool.query('SELECT 1 FROM field_notes.note WHERE id = $1 AND owner_id = $2',
        [req.params.id, caller.owner]);
      res.status(exists.rowCount ? 409 : 404).json({ error: exists.rowCount
        ? 'This note changed in another session. Refresh before deleting it.' : 'Note not found.' });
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
