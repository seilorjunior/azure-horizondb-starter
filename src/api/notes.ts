import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { FieldNoteRecord } from '../shared/notes.js';

export const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const noteColumns = 'id, title, body, resolved, owner_id AS "userId", version';
export interface NoteFilters { q: string; status: 'all' | 'open' | 'resolved' }
export class NoteQueryError extends Error {}

export function noteFilters(query: Record<string, unknown>): NoteFilters {
  const q = query.q ?? '';
  const status = query.status ?? 'all';
  if (typeof q !== 'string' || q.length > 120 || q.includes('\0')) {
    throw new Error('Search must be text of at most 120 characters.');
  }
  if (status !== 'all' && status !== 'open' && status !== 'resolved') {
    throw new Error('Status must be all, open or resolved.');
  }
  return { q: q.trim(), status };
}

function parseCursor(value: unknown, filters: NoteFilters): [string, string] {
  const invalid = () => new NoteQueryError('Invalid or changed search cursor. Refresh to restart pagination.');
  if (typeof value !== 'string' || value.length > 1200 || !/^[A-Za-z0-9_-]+$/.test(value)) throw invalid();
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.toString('base64url') !== value) throw invalid();
  let parts: unknown;
  try { parts = JSON.parse(decoded.toString('utf8')); } catch { throw invalid(); }
  if (!Array.isArray(parts) || parts.length !== 4
    || typeof parts[0] !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(parts[0])
    || typeof parts[1] !== 'string' || !uuid.test(parts[1])
    || parts[2] !== filters.q || parts[3] !== filters.status) throw invalid();
  const milliseconds = `${parts[0].slice(0, 23)}Z`;
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1 || date.toISOString() !== milliseconds) throw invalid();
  return [parts[0], parts[1]];
}

export async function listNotes(pool: Pool, owner: string, filters: NoteFilters, cursor?: unknown) {
  const after = cursor === undefined ? undefined : parseCursor(cursor, filters);
  // Keep PostgreSQL microseconds intact: JavaScript Date would truncate the cursor.
  const result = await pool.query<FieldNoteRecord & { cursor_time: string }>(
    `SELECT ${noteColumns},
       to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
     FROM field_notes.note WHERE owner_id = $1
       AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
       AND ($4::text = '' OR strpos(lower(title), lower($4)) > 0 OR strpos(lower(body), lower($4)) > 0)
       AND ($5::boolean IS NULL OR resolved = $5)
     ORDER BY created_at DESC, id DESC LIMIT 26`,
    [owner, after?.[0] ?? null, after?.[1] ?? null, filters.q,
      filters.status === 'all' ? null : filters.status === 'resolved'],
  );
  const items = result.rows.slice(0, 25);
  const last = items.at(-1);
  return {
    items: items.map(({ cursor_time: _time, ...note }) => note),
    nextCursor: result.rows.length > 25 && last
      ? Buffer.from(JSON.stringify([last.cursor_time, last.id, filters.q, filters.status])).toString('base64url') : null,
  };
}

export class NoteRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function createNote(
  pool: Pool, owner: string, input: { title: string; body: string }, key?: string,
): Promise<{ note: FieldNoteRecord; replayed: boolean }> {
  if (!key) {
    const result = await pool.query<FieldNoteRecord>(
      `INSERT INTO field_notes.note (id, owner_id, title, body) VALUES ($1, $2, $3, $4) RETURNING ${noteColumns}`,
      [randomUUID(), owner, input.title, input.body]);
    return { note: result.rows[0], replayed: false };
  }
  const hash = createHash('sha256').update(JSON.stringify([input.title, input.body])).digest('hex');
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [owner, key]);
    // Lazy, owner-scoped cleanup is bounded; expired inactive owners require an operator sweep.
    await client.query(`DELETE FROM field_notes.note_request
      WHERE owner_id = $1 AND expires_at <= clock_timestamp() AND request_key IN (
      SELECT request_key FROM field_notes.note_request
      WHERE owner_id = $1 AND expires_at <= clock_timestamp()
      ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED)`, [owner]);
    const previous = await client.query<{ request_hash: string; note_id: string }>(
      `SELECT request_hash, note_id FROM field_notes.note_request
       WHERE owner_id = $1 AND request_key = $2 AND expires_at > clock_timestamp()`, [owner, key]);
    const record = previous.rows[0];
    if (record) {
      if (record.request_hash !== hash) throw new NoteRequestError(409, 'This request key belongs to different note content.');
      const saved = await client.query<FieldNoteRecord>(
        `SELECT ${noteColumns} FROM field_notes.note WHERE owner_id = $1 AND id = $2`, [owner, record.note_id]);
      if (!saved.rowCount) throw new NoteRequestError(410, 'This save already completed, but its note was deleted. Refresh before creating another.');
      await client.query('COMMIT');
      return { note: saved.rows[0], replayed: true };
    }
    const result = await client.query<FieldNoteRecord>(
      `INSERT INTO field_notes.note (id, owner_id, title, body) VALUES ($1, $2, $3, $4) RETURNING ${noteColumns}`,
      [randomUUID(), owner, input.title, input.body]);
    await client.query(`INSERT INTO field_notes.note_request (owner_id, request_key, request_hash, note_id, expires_at)
      VALUES ($1, $2, $3, $4, clock_timestamp() + interval '24 hours')
      ON CONFLICT (owner_id, request_key) DO UPDATE SET request_hash = EXCLUDED.request_hash,
        note_id = EXCLUDED.note_id, expires_at = EXCLUDED.expires_at`, [owner, key, hash, result.rows[0].id]);
    await client.query('COMMIT');
    return { note: result.rows[0], replayed: false };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) {
      broken = true;
      throw new AggregateError([error, rollbackError], 'Note transaction and rollback failed.');
    }
    throw error;
  } finally { client.release(broken); }
}
