import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { localToUtc, plan, weekRange, isSummaryTime, brusselsDate } from '../src/dates.js';
import { dueText, splitMessage, eventBody, describe, sectionMarkdown } from '../src/format.js';
import { buildRecap, buildOverdue, buildTopic, buildWeek } from '../src/listing.js';
import { validate } from '../src/validate.js';
import { migrateDoneColumn } from '../src/db.js';
import { handleMessage, sendWeeklySummary } from '../src/commands.js';
import { makeEnv } from './fake-d1.js';

// ---------- dates ----------

test('weekRange covers Monday to Sunday in Brussels', () => {
  const w = weekRange('2026-12-11'); // a Friday
  assert.equal(w.startDate, '2026-12-07');
  assert.equal(w.endDate, '2026-12-14');
  assert.equal(w.startUtc, localToUtc('2026-12-07', '00:00'));
  assert.equal(w.endUtc, localToUtc('2026-12-14', '00:00'));
  assert.equal(weekRange('2026-12-07').startDate, '2026-12-07'); // Monday
  assert.equal(weekRange('2026-12-13').startDate, '2026-12-07'); // Sunday
});

test('isSummaryTime is true only on Friday at 17:00 Brussels, winter and summer', () => {
  assert.equal(isSummaryTime(localToUtc('2026-12-11', '17:00')), true);
  assert.equal(isSummaryTime(localToUtc('2026-12-11', '16:00')), false);
  assert.equal(isSummaryTime(localToUtc('2026-12-10', '17:00')), false);
  assert.equal(isSummaryTime(localToUtc('2027-07-02', '17:00')), true); // summer time
});

test('brusselsDate turns a timestamp into the Brussels date', () => {
  assert.equal(brusselsDate(localToUtc('2026-12-11', '00:30')), '2026-12-11');
});

test('a time block spans due_time to end_time with no extra alert', () => {
  const item = { category: 'To do', title: 'Deep work', action: 'Write', priority: 'High', due_date: '2026-12-20', due_time: '10:00', end_time: '12:00' };
  const p = plan(item, '2026-12-11');
  assert.equal(p.isBlock, true);
  assert.equal(p.alertUtc, localToUtc('2026-12-20', '10:00'));
  assert.equal(p.endUtc, localToUtc('2026-12-20', '12:00'));
  assert.deepEqual(eventBody(item, 'X', p).reminders, { useDefault: false, overrides: [] });
  assert.equal(plan({ ...item, end_time: null }, '2026-12-11').isBlock, false);
  assert.equal(eventBody({ ...item, end_time: null }, 'X', plan({ ...item, end_time: null }, '2026-12-11')).reminders, undefined);
});

// ---------- format ----------

test('dueText shows a range for time blocks and 09:00 when no time', () => {
  assert.equal(dueText({ due_date: '2026-12-20', due_time: '10:00', end_time: '12:00' }), '2026-12-20 10:00–12:00');
  assert.equal(dueText({ due_date: '2026-12-20', due_time: null }), '2026-12-20 (09:00)');
  assert.equal(dueText({ due_date: '2026-12-20', due_time: null }, ''), '2026-12-20');
});

test('describe skips the reminder line for a time block; the section shows the range', () => {
  const item = { category: 'To do', title: 'Deep work', action: 'Write', priority: 'High', due_date: '2026-12-20', due_time: '10:00', end_time: '12:00' };
  const text = describe({ id: 'X', item, plan: plan(item, '2026-12-11') });
  assert.match(text, /Due 2026-12-20 10:00–12:00/);
  assert.doesNotMatch(text, /Reminder/);
  assert.match(sectionMarkdown(item, 'X'), /- Due: 2026-12-20 10:00–12:00/);
});

test('splitMessage keeps chunks under the limit and splits at blank lines', () => {
  const blocks = Array.from({ length: 10 }, (_, i) => `${i}`.repeat(50));
  const chunks = splitMessage(blocks.join('\n\n'), 120);
  assert.ok(chunks.every((c) => c.length <= 120));
  assert.equal(chunks.join('\n\n'), blocks.join('\n\n'));
  assert.deepEqual(splitMessage('x'.repeat(250), 100).map((c) => c.length), [100, 100, 50]);
});

// ---------- validate ----------

test('validate asks for a start or a later end on a time block', () => {
  const base = { category: 'To do', category_clear: true, title: 'Gym', action: 'Go', priority: 'Low', due_date: '2026-12-20' };
  assert.match(validate({ status: 'ok', items: [{ ...base, end_time: '12:00' }] }).questions[0], /start/);
  assert.match(validate({ status: 'ok', items: [{ ...base, due_time: '12:00', end_time: '11:00' }] }).questions[0], /end/);
  assert.equal(validate({ status: 'ok', items: [{ ...base, due_time: '10:00', end_time: '11:00' }] }).status, 'ok');
});

// ---------- listing ----------

let seq = 0;
function todo(id, due_date, extra = {}) {
  const { status = 'open', done_at = null, topic = 'Errands', created_at = ++seq, drive_file_id = null, ...more } = extra;
  const item = { category: 'To do', title: `Task ${id}`, action: 'Do it', due_date, due_time: null, priority: 'Medium', ...more };
  return { id, category: 'To do', title: item.title, data: JSON.stringify(item), status, done_at, created_at, topic, drive_file_id };
}

test('buildOverdue lists open to-dos due before today, oldest first', () => {
  const rows = [todo('B', '2026-12-09'), todo('A', '2026-12-01'), todo('C', '2026-12-11'), todo('D', '2026-12-02', { status: 'done', done_at: '2026-12-03' })];
  const text = buildOverdue(rows, '2026-12-11');
  assert.match(text, /^⚠️ Overdue \(2\)\n\[A\].*\n\[B\]/);
  assert.equal(buildOverdue([todo('C', '2026-12-11')], '2026-12-11'), 'Nothing overdue.');
});

test('buildRecap shows overdue, next deadlines and done this week', () => {
  const week = weekRange('2026-12-11');
  const rows = [
    todo('OLD', '2026-12-01'),
    todo('NEXT', '2026-12-12'),
    todo('LATER', '2026-12-30'),
    todo('DONE', '2026-12-08', { status: 'done', done_at: '2026-12-09' }),
    todo('LASTWK', '2026-12-01', { status: 'done', done_at: '2026-12-05' }),
    { id: 'STUDY', category: 'Things to study', title: 'Heat pumps', data: '{"category":"Things to study","title":"Heat pumps"}', status: 'done', done_at: '2026-12-10', created_at: 1, topic: 'Energy' },
  ];
  const text = buildRecap(rows, '2026-12-11', week);
  const [overdue, next, done] = text.split('\n\n');
  assert.match(overdue, /^Overdue \(1\)\n\[OLD\]/);
  assert.match(next, /\[NEXT\][\s\S]*\[LATER\]/);
  assert.equal(done, 'Done this week (2)\n[DONE] Task DONE\n[STUDY] Heat pumps');
});

test('buildTopic matches the topic name without case or accents, and lists topics on a miss', () => {
  const rows = [todo('A', '2026-12-20', { topic: 'Café plans' }), todo('B', '2026-12-21', { topic: 'Errands', status: 'done' })];
  assert.equal(buildTopic(rows, 'cafe PLANS'), '[A] Task A (To do)');
  assert.equal(buildTopic(rows, 'errands'), '[B] Task B (To do, done)');
  assert.equal(buildTopic(rows, 'nope'), 'No items under "nope".\nTopics: Café plans, Errands');
});

test('buildWeek lists this week\'s saves with due dates and Drive links', () => {
  const week = weekRange('2026-12-11');
  const rows = [
    todo('IN', '2026-12-20', { created_at: localToUtc('2026-12-08', '10:00'), drive_file_id: 'F1', due_time: '10:00', end_time: '12:00' }),
    todo('OUT', '2026-12-20', { created_at: localToUtc('2026-12-06', '10:00') }),
  ];
  assert.equal(
    buildWeek(rows, week),
    '[IN] Task IN (To do)\nDue 2026-12-20 10:00–12:00 · Medium\nhttps://drive.google.com/file/d/F1/view'
  );
  assert.equal(buildWeek([], week), 'Nothing saved this week.');
});

// ---------- migration of the live items.done column ----------

test('migrateDoneColumn moves done=1 rows to status done with a Brussels date, once', async () => {
  const rows = [
    { id: 'A', done: 1, done_at: localToUtc('2026-12-10', '23:30'), status: 'open' },
    { id: 'B', done: 0, done_at: null, status: 'open' },
  ];
  const sqls = [];
  const env = {
    'task-capture-binding': {
      prepare(sql) {
        let args = [];
        return {
          bind(...a) {
            args = a;
            return this;
          },
          async all() {
            return { results: rows.filter((r) => r.done === 1).map((r) => ({ id: r.id, done_at: r.done_at })) };
          },
          async run() {
            sqls.push(sql);
            const r = rows.find((x) => x.id === args[1]);
            Object.assign(r, { status: 'done', done_at: args[0], done: 0 });
            return { meta: { changes: 1 } };
          },
        };
      },
    },
  };
  assert.equal(await migrateDoneColumn(env), 1);
  assert.deepEqual(rows[0], { id: 'A', done: 0, done_at: '2026-12-10', status: 'done' });
  assert.deepEqual(rows[1], { id: 'B', done: 0, done_at: null, status: 'open' });
  assert.equal(await migrateDoneColumn(env), 0); // nothing left to move
});

// ---------- commands ----------

let replies;
const realFetch = globalThis.fetch;
beforeEach(() => {
  replies = [];
  globalThis.fetch = async (url, opts = {}) => {
    if (String(url).startsWith('https://api.telegram.org/')) {
      replies.push(JSON.parse(opts.body));
      return new Response('{"ok":true}', { status: 200 });
    }
    return new Response('unexpected ' + url, { status: 500 });
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const msg = (text) => ({ chat: { id: 1 }, from: { id: 1 }, text });

test('/overdue, /topic and /recap answer from saved items', async () => {
  const env = makeEnv({ items: [{ ...todo('OLD', '2020-01-01'), topic: undefined }] });
  await handleMessage(env, msg('/overdue'));
  assert.match(replies[0].text, /\[OLD\] Task OLD · 2020-01-01/);
  await handleMessage(env, msg('/topic'));
  assert.equal(replies[1].text, 'Usage: /topic NAME');
  await handleMessage(env, msg('/recap'));
  assert.match(replies[2].text, /^Overdue \(1\)/);
  await handleMessage(env, msg('/week'));
  assert.equal(replies[3].text, 'Nothing saved this week.');
});

test('the Friday summary goes to the owner only at 17:00 Brussels', async () => {
  const env = { ...makeEnv(), TELEGRAM_USER_ID: '42' };
  assert.equal(await sendWeeklySummary(env, localToUtc('2026-12-11', '16:00')), false);
  assert.equal(replies.length, 0);
  assert.equal(await sendWeeklySummary(env, localToUtc('2026-12-11', '17:00')), true);
  assert.equal(replies[0].chat_id, '42');
  assert.equal(replies[0].text, 'Friday summary\n\nNothing saved this week.');
});
