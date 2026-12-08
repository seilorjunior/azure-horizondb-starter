import assert from 'node:assert/strict';
import test from 'node:test';
import { newNote, noteInput } from '../src/shared/notes.ts';

test('normalizes text and binds a new unresolved note to the signed-in subject', () => {
  assert.deepEqual(newNote('  Mirroring  ', '  Check freshness  ', 'subject-1'), {
    title: 'Mirroring', body: 'Check freshness', userId: 'subject-1', resolved: false,
  });
});

test('rejects whitespace-only and overlength content before calling the backend', () => {
  for (const title of [' ', 'x'.repeat(121)]) {
    assert.throws(() => newNote(title, 'details', 'subject-1'), /Title/);
  }
  for (const body of ['\n ', 'x'.repeat(2001)]) {
    assert.throws(() => newNote('title', body, 'subject-1'), /Details/);
  }
  assert.doesNotThrow(() => newNote('x'.repeat(120), 'x'.repeat(2000), 'subject-1'));
});

test('does not silently create ownerless notes', () => {
  for (const owner of ['', 'x'.repeat(256)]) {
    assert.throws(() => newNote('title', 'details', owner), /subject/);
  }
});

test('rejects caller-supplied ownership and invalid API request shapes', () => {
  assert.deepEqual(noteInput({ title: ' Notes ', body: ' Details ' }), { title: 'Notes', body: 'Details' });
  for (const value of [null, [], {}, { title: 1, body: 'text' },
    { title: 'text', body: 'text', userId: 'another-owner' }]) {
    assert.throws(() => noteInput(value));
  }
});
