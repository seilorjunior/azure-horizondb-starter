import { PublicClientApplication, InteractionRequiredAuthError, type AccountInfo } from '@azure/msal-browser';
import { noteInput, isNote, type FieldNoteRecord } from '../shared/notes';
import { ApiError, request } from './request';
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

let client: PublicClientApplication | undefined;
let account: AccountInfo | undefined;
let scopes: string[] = [];
let cursor: string | undefined;
let busy = false;
let authenticated = false;
let notes: FieldNoteRecord[] = [];

function message(text: string, error = false) {
  status.textContent = text;
  status.classList.toggle('error', error);
}

function hasDraft() {
  return title.value.length > 0 || body.value.length > 0;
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
  editor.disabled = busy || !authenticated;
  refresh.disabled = busy || !authenticated;
  more.disabled = busy || !authenticated;
  signIn.disabled = busy || !client;
  signOut.disabled = busy;
  list.querySelectorAll('button').forEach(button => { button.disabled = busy; });
}

async function action(work: () => Promise<void>, focusAfter?: () => HTMLElement | undefined) {
  if (busy) return;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  busy = true;
  updateControls();
  try {
    await work();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) clearSession();
    message(error instanceof Error ? error.message : String(error), true);
  } finally {
    busy = false;
    updateControls();
    // Disabling or replacing the active control can send focus back to the body.
    if (document.activeElement === document.body || document.activeElement === previousFocus) {
      const target = authenticated
        ? focusAfter?.() ?? (previousFocus?.isConnected ? previousFocus : undefined)
        : signIn;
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
    empty.textContent = authenticated ? 'No notes yet. Save your first observation.' : 'Sign in to read your persisted notes.';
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
    toggle.addEventListener('click', () => void action(async () => {
      const changed = await api(`/api/notes/${note.id}`, 'PATCH', { resolved: !note.resolved });
      if (!isNote(changed) || changed.id !== note.id) throw new Error('The API returned an invalid updated note.');
      notes = notes.map(item => item.id === changed.id ? changed : item);
      render();
      message(changed.resolved ? 'Note resolved.' : 'Note reopened.');
    }, () => noteControl(note.id, 'toggle')));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.dataset.noteId = note.id;
    remove.dataset.action = 'delete';
    remove.textContent = 'Delete';
    remove.addEventListener('click', () => {
      if (!window.confirm(`Permanently delete "${note.title}"?`)) return;
      let focusId: string | undefined = note.id;
      void action(async () => {
        await api(`/api/notes/${note.id}`, 'DELETE');
        const index = notes.findIndex(item => item.id === note.id);
        focusId = notes[index + 1]?.id ?? notes[index - 1]?.id;
        notes = notes.filter(item => item.id !== note.id);
        render();
        message('Note deleted.');
      }, () => noteControl(focusId, 'delete') ?? title);
    });
    controls.append(toggle, remove);
    row.append(heading, detail, controls);
    list.append(row);
  }
}

async function load(append = false) {
  if (!client || !authenticated) throw new Error('Sign in before reading notes.');
  if (append && !cursor) throw new Error('No next-page cursor is available.');
  const page = await api(`/api/notes${append ? `?after=${encodeURIComponent(cursor!)}` : ''}`);
  if (!page || typeof page !== 'object' || !('items' in page) || !Array.isArray(page.items)
    || !page.items.every(isNote) || !('nextCursor' in page)
    || !(page.nextCursor === null || typeof page.nextCursor === 'string')) {
    throw new Error('The API returned an invalid notes page.');
  }
  const items: FieldNoteRecord[] = page.items;
  const loadedIds = new Set(notes.map(note => note.id));
  notes = append ? [...notes, ...items.filter(note => !loadedIds.has(note.id))] : items;
  cursor = page.nextCursor ?? undefined;
  more.hidden = !cursor;
  render();
  message(`${notes.length} note(s) loaded${cursor ? '; more are available' : ''}. Ownership is enforced by the API, stored in PostgreSQL.`);
}

async function api(path: string, method = 'GET', body?: unknown): Promise<unknown> {
  if (!client || !account) throw new Error('Sign in before accessing the API.');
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
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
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
void initialize().catch(error => {
  message(error instanceof Error ? error.message : String(error), true);
}).finally(updateControls);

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
    form.reset();
    updateDraftGuard();
    clearSession();
    message('Local session cleared. Notes remain in PostgreSQL. Your organization-wide Entra session may still be active.');
  });
});
form.addEventListener('input', updateDraftGuard);
refresh.addEventListener('click', () => void action(() => load()));
more.addEventListener('click', () => void action(() => load(true)));
form.addEventListener('submit', event => {
  event.preventDefault();
  void action(async () => {
    if (!client || !authenticated) throw new Error('Sign in before saving a note.');
    const created = await api('/api/notes', 'POST', noteInput({ title: title.value, body: body.value }));
    if (!isNote(created)) throw new Error('The API returned an invalid created note. Refresh before submitting again.');
    notes = [created, ...notes];
    form.reset();
    updateDraftGuard();
    render();
    message('Note saved.');
  });
});
