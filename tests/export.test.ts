import assert from 'node:assert/strict';
import test from 'node:test';
import { collectNotebook, notebookFile } from '../src/web/export.ts';

const note = { id: 'one', title: '<script> [link](https://example.invalid)', body: 'Private **details**\nSecond line',
  resolved: false, userId: 'owner-not-exported', version: 1 };

test('exports every unfiltered page and strips ownership from downloadable files', async () => {
  const paths: string[] = [];
  const notes = await collectNotebook(async path => {
    paths.push(path);
    return paths.length === 1 ? { items: [note], nextCursor: 'next' }
      : { items: [{ ...note, id: 'two' }], nextCursor: null };
  });
  assert.deepEqual(paths, ['/api/notes', '/api/notes?after=next']);
  assert.equal(JSON.parse(notebookFile(notes, 'json')).notes.length, 2);
  for (const format of ['json', 'markdown'] as const) {
    const file = notebookFile(notes, format);
    assert.doesNotMatch(file, /owner-not-exported|userId/);
  }
  const markdown = notebookFile(notes, 'markdown');
  assert.match(markdown, /&lt;script&gt;/);
  assert.ok(markdown.includes('\\[link\\]\\(https://example\\.invalid\\)'));
  assert.ok(markdown.includes('\\*\\*details\\*\\*\nSecond line'));
});

test('export rejects failed, malformed, cyclic and oversized pagination without a partial result', async () => {
  let calls = 0;
  await assert.rejects(collectNotebook(async () => {
    if (++calls === 2) throw new Error('Service unavailable');
    return { items: [note], nextCursor: 'next' };
  }), /Service unavailable/);
  await assert.rejects(collectNotebook(async () => ({ items: [{ ...note, version: 0 }], nextCursor: null })), /invalid notes page/);
  await assert.rejects(collectNotebook(async () => ({ items: [note], nextCursor: 'same' })), /repeated/);
  await assert.rejects(collectNotebook(async () => ({
    items: Array.from({ length: 10_001 }, (_, id) => ({ ...note, id: String(id) })), nextCursor: null,
  })), /10,000-note limit/);
});

test('export can finish on page 400 but never requests page 401', async () => {
  let calls = 0;
  const completed = await collectNotebook(async () => {
    calls++;
    return { items: [{ ...note, id: String(calls) }], nextCursor: calls === 400 ? null : `page-${calls}` };
  });
  assert.equal(calls, 400);
  assert.equal(completed.length, 400);
  calls = 0;
  await assert.rejects(collectNotebook(async () => {
    calls++;
    return { items: [{ ...note, id: String(calls) }], nextCursor: `page-${calls}` };
  }), /10,000-note limit/);
  assert.equal(calls, 400);
});
