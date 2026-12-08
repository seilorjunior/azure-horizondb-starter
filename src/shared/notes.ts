export interface FieldNoteRecord {
  id: string;
  title: string;
  body: string;
  resolved: boolean;
  userId: string;
  version: number;
}

export function newNote(title: string, body: string, userId: string): Omit<FieldNoteRecord, 'id' | 'version'> {
  const cleanTitle = title.trim();
  const cleanBody = body.trim();
  if (!cleanTitle || cleanTitle.length > 120) {
    throw new Error('Title must contain 1 to 120 characters.');
  }

  if (!cleanBody || cleanBody.length > 2000) {
    throw new Error('Details must contain 1 to 2000 characters.');
  }
  if (!userId || userId.length > 255) {
    throw new Error('A valid signed-in subject is required.');
  }
  return { title: cleanTitle, body: cleanBody, userId, resolved: false };
}

export function noteInput(value: unknown): { title: string; body: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('A note object is required.');
  }
  const fields = Object.keys(value);
  if (fields.length !== 2 || !('title' in value) || !('body' in value)
    || typeof value.title !== 'string' || typeof value.body !== 'string') {
    throw new Error('Supply only title and body. Ownership is assigned by the API.');
  }
  const note = newNote(value.title, value.body, 'validated-on-server');
  return { title: note.title, body: note.body };
}

export function isNote(value: unknown): value is FieldNoteRecord {
  return !!value && typeof value === 'object'
    && 'id' in value && typeof value.id === 'string'
    && 'title' in value && typeof value.title === 'string'
    && 'body' in value && typeof value.body === 'string'
    && 'userId' in value && typeof value.userId === 'string'
    && 'resolved' in value && typeof value.resolved === 'boolean'
    && 'version' in value && typeof value.version === 'number'
    && Number.isSafeInteger(value.version) && value.version > 0;
}
