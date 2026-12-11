import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseListMode, buildList, buildSearch, searchItems, normalize, MAX_LIST_ITEMS } from '../src/listing.js';
import { localToUtc } from '../src/dates.js';

const NOW = localToUtc('2026-12-10', '12:00');

let seq = 0;
function todo(id, title, due_date, extra = {}) {
  const { status = 'open', done_at = null, due_time = null, priority = 'Medium', ...more } = extra;
  return {
    id,
    category: 'To do',
    title,
    data: JSON.stringify({ category: 'To do', title, action: title, due_date, due_time, priority, body: '', comments: null, ...more }),
    status,
    done_at,
    created_at: ++seq,
    topic: 'Errands',
  };
}
function note(id, category, title, extra = {}) {
  return { id, category, title, data: JSON.stringify({ category, title, body: extra.body || '', comments: null }), status: 'open', done_at: null, created_at: ++seq, topic: extra.topic || null };
}

test('parseListMode maps arguments and rejects unknown ones', () => {
  assert.equal(parseListMode(''), 'todo');
  assert.equal(parseListMode('Ideas'), 'ideas');
  assert.equal(parseListMode('study'), 'study');
  assert.equal(parseListMode('done'), 'done');
  assert.equal(parseListMode('all'), 'all');
  assert.equal(parseListMode('banana'), null);
});

test('/list shows open to-dos soonest first, flags overdue ones and counts the rest', () => {
  const rows = [
    todo('LATER1', 'Renew passport', '2027-01-20'),
    todo('OVER11', 'Pay rent', '2026-12-01', { priority: 'High' }),
    todo('SOON11', 'Call dentist', '2026-12-11', { due_time: '10:00' }),
    todo('DONE11', 'Buy milk', '2026-12-09', { status: 'done', done_at: '2026-12-09' }),
    note('IDEA11', 'Ideas', 'Bike library'),
    note('STUD11', 'Things to study', 'Heat pumps'),
    note('STUD22', 'Things to study', 'Rust'),
  ];
  const text = buildList(rows, 'todo', NOW);
  const lines = text.split('\n');
  assert.equal(lines[0], '📋 Open to-dos (3)');
  assert.equal(lines[1], '⚠️ [OVER11] Pay rent · due 2026-12-01 · High');
  assert.equal(lines[2], '[SOON11] Call dentist · due 2026-12-11 10:00 · Medium');
  assert.equal(lines[3], '[LATER1] Renew passport · due 2027-01-20 · Medium');
  assert.doesNotMatch(text, /Buy milk/);
  assert.match(text, /Also saved: 1 idea, 2 things to study\./);
});

test('/list with no open to-dos says so', () => {
  assert.equal(buildList([todo('D1', 'x', '2026-12-01', { status: 'done', done_at: '2026-12-02' })], 'todo', NOW), 'No open to-dos. 🎉');
});

test('/list done shows done to-dos, most recently done first', () => {
  const rows = [
    todo('DONEA1', 'Old', '2026-11-01', { status: 'done', done_at: '2026-11-02' }),
    todo('DONEB1', 'New', '2026-12-01', { status: 'done', done_at: '2026-12-09' }),
    todo('OPEN11', 'Open', '2026-12-20'),
  ];
  const lines = buildList(rows, 'done', NOW).split('\n');
  assert.deepEqual(lines, ['✔️ Done to-dos (2)', '✔️ [DONEB1] New · done 2026-12-09', '✔️ [DONEA1] Old · done 2026-11-02']);
});

test('/list ideas shows the topic, newest first', () => {
  const rows = [note('I1', 'Ideas', 'First', { topic: 'Office' }), note('I2', 'Ideas', 'Second', { topic: 'Home' })];
  assert.deepEqual(buildList(rows, 'ideas', NOW).split('\n'), ['💡 Ideas (2)', '[I2] Second · Home', '[I1] First · Office']);
});

test('/list all groups every category', () => {
  const rows = [todo('T1', 'Task', '2026-12-20'), note('I1', 'Ideas', 'Idea'), todo('D1', 'Finished', '2026-12-01', { status: 'done', done_at: '2026-12-02' })];
  const text = buildList(rows, 'all', NOW);
  assert.match(text, /^🗂️ Everything \(3\)/);
  assert.match(text, /📋 Open to-dos \(1\)\n\[T1\] Task/);
  assert.match(text, /💡 Ideas \(1\)\n\[I1\] Idea/);
  assert.match(text, /✔️ Done to-dos \(1\)\n✔️ \[D1\] Finished/);
  assert.doesNotMatch(text, /Things to study/);
});

test('long lists stop at the item cap and say how many are hidden', () => {
  const rows = Array.from({ length: 45 }, (_, i) => todo(`T${i}`, `Task ${i}`, '2027-01-01'));
  const text = buildList(rows, 'todo', NOW);
  assert.equal(text.split('\n').filter((l) => l.startsWith('[T')).length, MAX_LIST_ITEMS);
  assert.match(text, /…and 15 more\.$/);
});

test('long titles stay under the Telegram message limit', () => {
  const rows = Array.from({ length: 30 }, (_, i) => todo(`T${i}`, 'x'.repeat(300), '2027-01-01'));
  const text = buildList(rows, 'todo', NOW);
  assert.ok(text.length < 4000, `length ${text.length}`);
  assert.match(text, /…and \d+ more\.$/);
});

test('search matches every word across fields, ignoring case and accents', () => {
  const rows = [
    note('C1', 'Things to study', 'Café culture', { body: 'Read about Vienna coffee houses' }),
    todo('C2', 'Buy coffee beans', '2026-12-12'),
    note('C3', 'Ideas', 'Tea club', { topic: 'Office coffee' }),
  ];
  assert.deepEqual(searchItems(rows, 'CAFE').map((r) => r.id), ['C1']);
  assert.deepEqual(searchItems(rows, 'coffee').map((r) => r.id).sort(), ['C1', 'C2', 'C3']);
  assert.deepEqual(searchItems(rows, 'coffee vienna').map((r) => r.id), ['C1']);
  assert.equal(normalize('Mañana'), 'manana');
});

test('search lists open items before done ones and names the category', () => {
  const rows = [todo('D1', 'Report draft', '2026-12-01', { status: 'done', done_at: '2026-12-02' }), note('I1', 'Ideas', 'Report format')];
  const lines = buildSearch(rows, 'report', NOW).split('\n');
  assert.equal(lines[0], '🔎 2 matches for "report"');
  assert.equal(lines[1], '[I1] Report format · Ideas');
  assert.equal(lines[2], '✔️ [D1] Report draft · To do · done 2026-12-02');
});

test('search with no matches says so', () => {
  assert.equal(buildSearch([], 'nothing', NOW), 'Nothing matches "nothing".');
});

test('/list all includes goals, so every counted item is shown', () => {
  const rows = [todo('T1', 'Task', '2026-12-20'), note('G1', 'Goals', 'Learn Spanish')];
  const text = buildList(rows, 'all', NOW);
  assert.match(text, /^🗂️ Everything \(2\)/);
  assert.match(text, /🎯 Goals \(1\)\n\[G1\] Learn Spanish/);
});
