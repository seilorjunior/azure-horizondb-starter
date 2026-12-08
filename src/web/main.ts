import { PublicClientApplication, InteractionRequiredAuthError, type AccountInfo } from '@azure/msal-browser';
import { noteInput, isNote, type FieldNoteRecord } from '../shared/notes';
import { ApiError, request } from './request';
import { collectNotebook, notebookFile, notesPage } from './export';
import './style.css';

function element<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`Missing UI element: ${selector}`);
  return node;
}

const status = element<HTMLParagraphElement>('#status');
const identity = element<HTMLSpanElement>('#identity');
const signIn = element<HTMLButtonElement>('#sign-in');
const signOut = element<HTMLButtonElement>('#sign-out');
const editor = element<HTMLFieldSetElement>('#editor');
const refresh = element<HTMLButtonElement>('#refresh');
const more = element<HTMLButtonElement>('#more');
const list = element<HTMLUListElement>('#notes');
const form = element<HTMLFormElement>('#note-form');
const title = element<HTMLInputElement>('#title');
const body = element<HTMLTextAreaElement>('#body');
const save = element<HTMLButtonElement>('#save-note');
const cancelEdit = element<HTMLButtonElement>('#cancel-edit');
const search = element<HTMLInputElement>('#search');
const filterStatus = element<HTMLSelectElement>('#filter-status');
const applyFilters = element<HTMLButtonElement>('#apply-filters');
const exportButton = element<HTMLButtonElement>('#export');
const exportFormat = element<HTMLSelectElement>('#export-format');
const recover = element<HTMLButtonElement>('#recover');

let client: PublicClientApplication | undefined;
let account: AccountInfo | undefined;
let scopes: string[] = [];
let cursor: string | undefined;
let busy = false;
let authenticated = false;
let notes: FieldNoteRecord[] = [];
let filters = { q: '', status: 'all' };
let editing: FieldNoteRecord | undefined;
let pendingCreate: { key: string; content: string; startedAt: number } | undefined;
let retryAt = 0;
let recovery: (() => Promise<void>) | undefined;
let recoveryDiscardsDraft = false;

function message(text: string, error = false) {
  status.textContent = text;
  status.classList.toggle('error', error);
}

function hasDraft() {
  if (editing) return title.value !== editing.title || body.value !== editing.body;
  return title.value.length > 0 || body.value.length > 0;
}

function resetEditor() {
  editing = undefined;
  pendingCreate = undefined;
  form.reset();
  cancelEdit.hidden = true;
  save.textContent = 'Save note';
  updateDraftGuard();
}

function editNote(note: FieldNoteRecord) {
  editing = { ...note };
  title.value = note.title;
  body.value = note.body;
  cancelEdit.hidden = false;
  save.textContent = 'Save changes';
  updateDraftGuard();
}

function matchesFilter(note: FieldNoteRecord) {
  return (filters.status === 'all' || note.resolved === (filters.status === 'resolved'))
    && (note.title.toLowerCase().includes(filters.q.toLowerCase())
      || note.body.toLowerCase().includes(filters.q.toLowerCase()));
}

function resumeWhenAllowed() {
  updateControls();
  const remaining = retryAt - Date.now();
  if (remaining > 0) window.setTimeout(resumeWhenAllowed, Math.min(remaining + 1, 2_147_483_647));
}

function warnBeforeUnload(event: BeforeUnloadEvent) {
  if (!hasDraft()) return;
  event.preventDefault();
  event.returnValue = '';
}

function updateDraftGuard() {
  if (hasDraft()) window.addEventListener('beforeunload', warnBeforeUnload);
  else window.removeEventListener('beforeunload', warnBeforeUnload);
}

function noteControl(id: string | undefined, action: 'toggle' | 'delete') {
  return Array.from(list.querySelectorAll<HTMLButtonElement>('button'))
    .find(button => button.dataset.noteId === id && button.dataset.action === action);
}

function updateControls() {
  const limited = Date.now() < retryAt;
  editor.disabled = busy || !authenticated;
  save.disabled = limited;
  refresh.disabled = more.disabled = applyFilters.disabled = exportButton.disabled
    = busy || !authenticated || limited;
  recover.disabled = busy || limited || !recovery;
  search.disabled = filterStatus.disabled = exportFormat.disabled = busy || !authenticated;
  signIn.disabled = busy || !client || limited;
  signOut.disabled = busy;
  list.querySelectorAll('button').forEach(button => { button.disabled = busy || limited; });
}

async function action(work: () => Promise<void>, focusAfter?: () => HTMLElement | undefined) {
  if (busy) return;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  busy = true;
  recover.hidden = true;
  recovery = undefined;
  recoveryDiscardsDraft = false;
  updateControls();
  try {
    await work();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) clearSession();
    if (error instanceof ApiError && error.status === 429) {
      retryAt = Math.max(retryAt, Date.now() + error.retryAfterMs);
      resumeWhenAllowed();
    }
    if (authenticated) {
      const conflicted = error instanceof ApiError && error.status === 409 && editing;
      recover.textContent = conflicted ? 'Load latest note' : 'Refresh notebook';
      recoveryDiscardsDraft = !!conflicted;
      recovery = conflicted ? async () => {
        const latest = await api(`/api/notes/${editing!.id}`);
        if (!isNote(latest)) throw new Error('The API returned an invalid note.');
        editNote(latest);
        await load();
        message('Latest version loaded. Review it before saving again.');
      } : () => load();
      recover.hidden = false;
    } else if (!client) {
      recover.textContent = 'Retry configuration';
      recovery = initialize;
      recover.hidden = false;
    }
    message(error instanceof Error ? error.message : String(error), true);
  } finally {
    busy = false;
    updateControls();
    // Disabling or replacing the active control can send focus back to the body.
    if (document.activeElement === document.body || document.activeElement === previousFocus) {
      const target = authenticated
        ? focusAfter?.() ?? (previousFocus?.isConnected ? previousFocus : undefined)
        : client ? signIn : recover;
      target?.focus();
    }
  }
}

function clearSession() {
  account = undefined;
  authenticated = false;
  notes = [];
  cursor = undefined;
  more.hidden = true;
  signIn.hidden = false;
  signOut.hidden = true;
  identity.textContent = 'Not signed in';
  render();
}

function render() {
  list.replaceChildren();
  if (!notes.length) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = authenticated ? (filters.q || filters.status !== 'all'
      ? 'No notes match these filters.' : 'No notes yet. Save your first observation.') : 'Sign in to read your persisted notes.';
    list.append(empty);
  }
  for (const note of notes) {
    const row = document.createElement('li');
    row.className = note.resolved ? 'note resolved' : 'note';
    const heading = document.createElement('h3');
    heading.textContent = note.title;
    const detail = document.createElement('p');
    detail.textContent = note.body;
    const controls = document.createElement('div');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.dataset.noteId = note.id;
    toggle.dataset.action = 'toggle';
    toggle.textContent = note.resolved ? 'Reopen' : 'Resolve';
    toggle.addEventListener('click', () => {
      let focusId: string | undefined = note.id;
      void action(async () => {
        const changed = await api(`/api/notes/${note.id}`, 'PATCH', { resolved: !note.resolved }, { 'If-Match': `"${note.version}"` });
        if (!isNote(changed) || changed.id !== note.id) throw new Error('The API returned an invalid updated note.');
        if (!matchesFilter(changed)) {
          const index = notes.findIndex(item => item.id === note.id);
          focusId = notes[index + 1]?.id ?? notes[index - 1]?.id;
        }
        notes = notes.map(item => item.id === changed.id ? changed : item).filter(matchesFilter);
        render();
        message(changed.resolved ? 'Note resolved.' : 'Note reopened.');
      }, () => noteControl(focusId, 'toggle') ?? title);
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.dataset.noteId = note.id;
    remove.dataset.action = 'delete';
    remove.textContent = 'Delete';
    remove.addEventListener('click', () => {
      if (!window.confirm(`Permanently delete "${note.title}"?`)) return;
      let focusId: string | undefined = note.id;
      void action(async () => {
        await api(`/api/notes/${note.id}`, 'DELETE', undefined, { 'If-Match': `"${note.version}"` });
        const index = notes.findIndex(item => item.id === note.id);
        focusId = notes[index + 1]?.id ?? notes[index - 1]?.id;
        notes = notes.filter(item => item.id !== note.id);
        render();
        message('Note deleted.');
      }, () => noteControl(focusId, 'delete') ?? title);
    });
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = 'Edit';
    edit.addEventListener('click', () => {
      if (hasDraft() && !window.confirm('Discard your unsaved note and edit this note?')) return;
      editNote(note);
      title.focus();
      message('Editing a saved note. Changes are checked against its saved version.');
    });
    controls.append(toggle, remove, edit);
    row.append(heading, detail, controls);
    list.append(row);
  }
}

async function load(append = false) {
  if (!client || !authenticated) throw new Error('Sign in before reading notes.');
  if (append && !cursor) throw new Error('No next-page cursor is available.');
  const query = new URLSearchParams(filters);
  if (append) query.set('after', cursor!);
  const page = notesPage(await api(`/api/notes?${query}`));
  const items: FieldNoteRecord[] = page.items;
  const loadedIds = new Set(notes.map(note => note.id));
  notes = append ? [...notes, ...items.filter(note => !loadedIds.has(note.id))] : items;
  cursor = page.nextCursor ?? undefined;
  more.hidden = !cursor;
  render();
  message(`${notes.length} note(s) loaded${cursor ? '; more are available' : ''}. Ownership is enforced by the API, stored in PostgreSQL.`);
}

async function api(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}): Promise<unknown> {
  if (!client || !account) throw new Error('Sign in before accessing the API.');
  if (Date.now() < retryAt) throw new ApiError('Please wait before trying again.', 429, undefined, retryAt - Date.now());
  let token: string;
  try {
    token = (await client.acquireTokenSilent({ account, scopes })).accessToken;
  } catch (error) {
    if (error instanceof InteractionRequiredAuthError) {
      throw new ApiError('Your session needs attention. Sign in again to continue.', 401);
    }
    throw error;
  }
  return request(path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function initialize() {
  const config = await request('/api/config');
  const guid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (!config || typeof config !== 'object'
    || !('tenantId' in config) || typeof config.tenantId !== 'string' || !guid.test(config.tenantId)
    || !('clientId' in config) || typeof config.clientId !== 'string' || !guid.test(config.clientId)) {
    throw new Error('Backend Entra configuration is invalid. Follow the Azure lab guide.');
  }
  scopes = [`api://${config.clientId}/access_as_user`];
  const msal = new PublicClientApplication({
    auth: {
      clientId: config.clientId,
      authority: `https://login.microsoftonline.com/${config.tenantId}`,
      redirectUri: window.location.origin,
    },
    cache: { cacheLocation: 'memoryStorage' },
  });
  await msal.initialize();
  client = msal;
  message('Ready for Microsoft Entra sign-in.');
}
updateControls();
void action(initialize);

signIn.addEventListener('click', () => {
  if (!client || busy) return;
  // Start the popup synchronously within the click gesture.
  const pending = client.loginPopup({ scopes, prompt: 'select_account' });
  void action(async () => {
    authenticated = false;
    notes = [];
    cursor = undefined;
    more.hidden = true;
    render();
    const session = await pending;
    if (!session.account) throw new Error('Entra did not return an authenticated account.');
    account = session.account;
    const caller = await api('/api/me');
    if (!caller || typeof caller !== 'object' || !('displayName' in caller) || typeof caller.displayName !== 'string') {
      throw new Error('The API did not validate the signed-in identity.');
    }
    authenticated = true;
    identity.textContent = caller.displayName;
    signIn.hidden = true;
    signOut.hidden = false;
    await load();
  });
});

signOut.addEventListener('click', () => {
  if (!client || busy) return;
  if (hasDraft() && !window.confirm('Discard your unsaved note and sign out?')) return;
  void action(async () => {
    await client!.clearCache({ account });
    resetEditor();
    clearSession();
    message('Local session cleared. Notes remain in PostgreSQL. Your organization-wide Entra session may still be active.');
  });
});
form.addEventListener('input', updateDraftGuard);
cancelEdit.addEventListener('click', () => {
  if (hasDraft() && !window.confirm('Discard your unsaved edits?')) return;
  resetEditor();
  title.focus();
  message('Editing cancelled.');
});
element<HTMLFormElement>('#filters').addEventListener('submit', event => {
  event.preventDefault();
  void action(async () => {
    const next = { q: search.value.trim(), status: filterStatus.value };
    const previous = filters;
    filters = next;
    try { await load(); } catch (error) { filters = previous; throw error; }
  });
});
recover.addEventListener('click', () => {
  const work = recovery;
  if (recoveryDiscardsDraft && hasDraft() && !window.confirm('Replace your unsaved edits with the latest saved version?')) return;
  if (work) void action(work);
});
exportButton.addEventListener('click', () => {
  if (!window.confirm('Export all saved notes, including notes outside the current filters? The downloaded file contains private content. Store it securely.')) return;
  void action(async () => {
    const format = exportFormat.value === 'markdown' ? 'markdown' : 'json';
    const items = await collectNotebook(path => api(path));
    const url = URL.createObjectURL(new Blob([notebookFile(items, format)], {
      type: format === 'json' ? 'application/json' : 'text/markdown;charset=utf-8',
    }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `field-notes.${format === 'json' ? 'json' : 'md'}`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    message(`Exported ${items.length} saved note(s). Keep the downloaded file private.`);
  });
});
refresh.addEventListener('click', () => void action(() => load()));
more.addEventListener('click', () => void action(() => load(true)));
form.addEventListener('submit', event => {
  event.preventDefault();
  void action(async () => {
    if (!client || !authenticated) throw new Error('Sign in before saving a note.');
    const input = noteInput({ title: title.value, body: body.value });
    let changed: unknown;
    if (editing) {
      changed = await api(`/api/notes/${editing.id}`, 'PATCH', input, { 'If-Match': `"${editing.version}"` });
    } else {
      const content = JSON.stringify(input);
      if (!pendingCreate || pendingCreate.content !== content) {
        pendingCreate = { key: crypto.randomUUID(), content, startedAt: Date.now() };
      }
      if (Date.now() - pendingCreate.startedAt >= 86_400_000) {
        throw new Error('This retry key has expired. Refresh and check your notebook before starting a new note.');
      }
      changed = await api('/api/notes', 'POST', input, { 'Idempotency-Key': pendingCreate.key });
    }
    if (!isNote(changed)) throw new Error('The API returned an invalid saved note. Refresh before submitting again.');
    notes = editing
      ? notes.map(note => note.id === changed.id ? changed : note)
      : [changed, ...notes.filter(note => note.id !== changed.id)];
    notes = notes.filter(matchesFilter);
    resetEditor();
    render();
    message('Note saved.');
  });
});
