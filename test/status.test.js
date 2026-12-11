import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleMessage } from '../src/commands.js';
import { sectionMarkdown, describe } from '../src/format.js';
import { localToUtc } from '../src/dates.js';
import { makeEnv } from './fake-d1.js';

// Fake Google (token, Drive file contents, Calendar) and Telegram, recording what the bot does.
let files;
let calls;
let replies;
let patches;
const realFetch = globalThis.fetch;

beforeEach(() => {
  files = new Map();
  calls = [];
  replies = [];
  patches = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const json = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'T' });
    if (u.startsWith('https://api.telegram.org/')) {
      replies.push(JSON.parse(opts.body).text);
      return json({ ok: true });
    }
    if (u.includes('?alt=media')) {
      const id = u.split('/files/')[1].split('?')[0];
      return new Response(files.get(id), { status: 200 });
    }
    if (opts.method === 'PATCH' && u.includes('/upload/drive/v3/files/')) {
      const id = u.split('/files/')[1].split('?')[0];
      files.set(id, String(opts.body));
      return json({ id });
    }
    if (u.includes('/calendar/v3/')) {
      calls.push(`${opts.method} calendar`);
      if (opts.method === 'PATCH') patches.push(JSON.parse(opts.body));
      if (u.includes('/GONE')) return new Response('gone', { status: 410 });
      if (opts.method === 'DELETE') return new Response(null, { status: 204 });
      return json({ id: 'EV-NEW' });
    }
    return new Response('unexpected ' + u, { status: 500 });
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const msg = (text) => ({ chat: { id: 1 }, from: { id: 1 }, text });

// One item stored in a topic file part, the way saveItem leaves it.
function setup(item, rowExtra = {}) {
  const id = 'ABC123';
  const env = makeEnv({
    folders: { [item.category]: 'FOLDER' },
    topic_parts: [{ category: item.category, topic_key: 'errands', part: 1, display_name: 'Errands', drive_file_id: 'F1', item_count: 1, size_bytes: 100 }],
    items: [{ id, category: item.category, title: item.title, data: JSON.stringify(item), drive_file_id: null, event_id: 'EV1', created_at: 1, ...rowExtra }],
  });
  env.store.item_locations.set(id, { item_id: id, category: item.category, topic_key: 'errands', part: 1 });
  files.set('F1', '# Errands\n\n' + sectionMarkdown(item, id, rowExtra.done_at || null));
  return { env, id, row: () => env.store.items[0] };
}

const future = { category: 'To do', title: 'Renew passport', action: 'Renew the passport', due_date: '2099-01-10', due_time: null, priority: 'High', body: '', comments: null };
const past = { ...future, title: 'Pay rent', due_date: '2020-01-10' };

test('/done marks a to-do done, adds a status line in Drive and puts ✅ on the Calendar event', async () => {
  const { env, row } = setup(future);
  await handleMessage(env, msg('/done abc123'));

  assert.equal(row().status, 'done');
  assert.match(row().done_at, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(row().event_id, 'EV1');
  assert.deepEqual(calls, ['PATCH calendar']);
  assert.deepEqual(patches, [{ summary: '✅ [High] Renew passport' }]);
  assert.match(files.get('F1'), /## \[ABC123\] Renew passport\n- Action: Renew the passport\n- Due: 2099-01-10\n- Priority: High\n- Status: Done \d{4}-\d{2}-\d{2}\n/);
  assert.equal(replies[0], '✔️ Done: [ABC123] Renew passport. Its Calendar event is marked ✅.');
});

test('/done still works when the Calendar event was deleted by hand', async () => {
  const { env, row } = setup(past, { event_id: 'GONE' });
  await handleMessage(env, msg('/done ABC123'));
  assert.equal(row().status, 'done');
  assert.equal(row().event_id, null);
  assert.equal(replies[0], '✔️ Done: [ABC123] Pay rent.');
});

test('/undone takes the ✅ off an existing event', async () => {
  const { env, row } = setup(future, { status: 'done', done_at: '2026-12-09' });
  await handleMessage(env, msg('/undone ABC123'));
  assert.equal(row().status, 'open');
  assert.equal(row().event_id, 'EV1');
  assert.deepEqual(patches, [{ summary: '[High] Renew passport' }]);
  assert.equal(replies[0], '↩️ Reopened [ABC123] Renew passport.');
});

test('/undone reopens a to-do, drops the status line and sets a new reminder when it is still ahead', async () => {
  const { env, row } = setup(future, { status: 'done', done_at: '2026-12-09', event_id: null });
  assert.match(files.get('F1'), /Status: Done 2026-12-09/);

  await handleMessage(env, msg('/undone ABC123'));
  assert.equal(row().status, 'open');
  assert.equal(row().done_at, null);
  assert.equal(row().event_id, 'EV-NEW');
  assert.deepEqual(calls, ['POST calendar']);
  assert.doesNotMatch(files.get('F1'), /Status/);
  assert.equal(replies[0], '↩️ Reopened [ABC123] Renew passport. A new reminder is set.');
});

test('/undone of a past-due to-do sets no reminder', async () => {
  const { env, row } = setup(past, { status: 'done', done_at: '2026-12-09', event_id: null });
  await handleMessage(env, msg('/undone ABC123'));
  assert.equal(row().status, 'open');
  assert.equal(row().event_id, null);
  assert.deepEqual(calls, []);
});

test('/done refuses ideas, unknown IDs, repeats and a missing ID without touching anything', async () => {
  const idea = { category: 'Ideas', title: 'Bike library', body: '', comments: null };
  const a = setup(idea);
  await handleMessage(a.env, msg('/done ABC123'));
  assert.equal(replies.pop(), '[ABC123] is in Ideas. Only to-dos, study items and goals can be marked done.');

  const b = setup(future, { status: 'done', done_at: '2026-12-09' });
  await handleMessage(b.env, msg('/done ABC123'));
  assert.equal(replies.pop(), '[ABC123] Renew passport is already done.');
  await handleMessage(b.env, msg('/done ZZZ999'));
  assert.equal(replies.pop(), 'No item with ID ZZZ999.');
  await handleMessage(b.env, msg('/done'));
  assert.equal(replies.pop(), 'Usage: /done ID');
  await handleMessage(setup(future).env, msg('/undone ABC123'));
  assert.equal(replies.pop(), '[ABC123] Renew passport is already open.');

  assert.deepEqual(calls, []);
});

test('/list and /search reply from the database, with topic names', async () => {
  const { env } = setup(future);
  await handleMessage(env, msg('/list'));
  assert.equal(replies[0], '📋 Open to-dos (1)\n[ABC123] Renew passport · due 2099-01-10 · High');
  await handleMessage(env, msg('/search errands'));
  assert.equal(replies[1], '🔎 1 match for "errands"\n[ABC123] Renew passport · To do · due 2099-01-10 · High');
  await handleMessage(env, msg('/list nonsense'));
  assert.match(replies[2], /^Usage: \/list/);
  await handleMessage(env, msg('/search'));
  assert.equal(replies[3], 'Usage: /search words to find');
  assert.deepEqual(calls, []);
});

test('the confirmation for an edited done to-do shows the done date instead of a reminder', () => {
  const text = describe({ id: 'ABC123', item: future, plan: null, doneAt: '2026-12-09' });
  assert.match(text, /Done 2026-12-09$/);
  assert.doesNotMatch(text, /Reminder/);
});

test('localToUtc sanity for the fixtures', () => {
  assert.ok(localToUtc(future.due_date, '09:00') > Date.now());
});
