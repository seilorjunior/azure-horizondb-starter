import { isNote, type FieldNoteRecord } from '../shared/notes.js';

export function notesPage(value: unknown): { items: FieldNoteRecord[]; nextCursor: string | null } {
  if (!value || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items)
    || !value.items.every(isNote) || !('nextCursor' in value)
    || !(value.nextCursor === null || typeof value.nextCursor === 'string')) {
    throw new Error('The API returned an invalid notes page.');
  }
  return { items: value.items, nextCursor: value.nextCursor };
}

export async function collectNotebook(read: (path: string) => Promise<unknown>) {
  const notes = new Map<string, FieldNoteRecord>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  let pages = 0;
  do {
    if (pages >= 400) {
      throw new Error('Export exceeds the 10,000-note limit. No partial file was downloaded.');
    }
    const page = notesPage(await read(`/api/notes${cursor ? `?after=${encodeURIComponent(cursor)}` : ''}`));
    pages++;
    for (const note of page.items) notes.set(note.id, note);
    if (notes.size > 10_000) {
      throw new Error('Export exceeds the 10,000-note limit. No partial file was downloaded.');
    }
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error('Export pagination repeated. No partial file was downloaded.');
    if (cursor) seen.add(cursor);
  } while (cursor !== null);
  return [...notes.values()];
}

function markdown(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\`*_{}[\]()#+.!|~-]/g, '\\$&');
}

export function notebookFile(notes: FieldNoteRecord[], format: 'json' | 'markdown'): string {
  const records = notes.map(({ id, title, body, resolved, version }) => ({ id, title, body, resolved, version }));
  if (format === 'json') return JSON.stringify({ notes: records }, null, 2);
  return `# Field Notes\n\n${records.map(note =>
    `## ${markdown(note.title)}\n\nStatus: ${note.resolved ? 'Resolved' : 'Open'}\n\n${markdown(note.body)}\n`).join('\n')}`;
}
