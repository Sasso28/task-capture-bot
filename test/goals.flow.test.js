import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { handleMessage } from '../src/commands.js';
import { sectionMarkdown } from '../src/format.js';
import { goalSectionMarkdown } from '../src/goals.js';
import { makeEnv } from './fake-d1.js';

// Fake Google Drive and Telegram. Goals live in file G, study items in file S.
let files;
let replies;
const realFetch = globalThis.fetch;

beforeEach(() => {
  files = new Map();
  replies = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const json = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'T' });
    if (u.startsWith('https://api.telegram.org/')) {
      replies.push(JSON.parse(opts.body).text);
      return json({ ok: true });
    }
    if (u.includes('?alt=media')) return new Response(files.get(u.split('/files/')[1].split('?')[0]), { status: 200 });
    if (opts.method === 'PATCH' && u.includes('/upload/drive/v3/files/')) {
      files.set(u.split('/files/')[1].split('?')[0], String(opts.body));
      return json({ id: 'x' });
    }
    return new Response('unexpected ' + u, { status: 500 });
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const msg = (text) => ({ chat: { id: 1 }, from: { id: 1 }, text });

const goal = { category: 'Goals', title: 'Pass the AWS exam', body: '', comments: null, target_date: '2027-06-30', goal: null };
const study = (title, linked = true) => ({ category: 'Things to study', title, body: '', comments: null, goal: linked ? 'GOAL01' : null });

function setup() {
  const items = [
    { id: 'GOAL01', category: 'Goals', title: goal.title, data: JSON.stringify(goal), created_at: 1, goal_id: null },
    { id: 'STU001', category: 'Things to study', title: 'VPC peering', data: JSON.stringify(study('VPC peering')), created_at: 2, goal_id: 'GOAL01' },
    { id: 'STU002', category: 'Things to study', title: 'IAM policies', data: JSON.stringify(study('IAM policies')), created_at: 3, goal_id: 'GOAL01' },
    { id: 'STU003', category: 'Things to study', title: 'Rust traits', data: JSON.stringify(study('Rust traits', false)), created_at: 4, goal_id: null },
  ];
  const env = makeEnv({
    folders: { Goals: 'FG', 'Things to study': 'FS' },
    topic_parts: [
      { category: 'Goals', topic_key: 'aws', part: 1, display_name: 'AWS', drive_file_id: 'G', item_count: 1, size_bytes: 100 },
      { category: 'Things to study', topic_key: 'aws', part: 1, display_name: 'AWS', drive_file_id: 'S', item_count: 3, size_bytes: 100 },
    ],
    items,
  });
  env.store.item_locations.set('GOAL01', { item_id: 'GOAL01', category: 'Goals', topic_key: 'aws', part: 1 });
  for (const id of ['STU001', 'STU002', 'STU003']) env.store.item_locations.set(id, { item_id: id, category: 'Things to study', topic_key: 'aws', part: 1 });
  const rows = env.store.items;
  files.set('G', '# AWS\n\n' + goalSectionMarkdown(goal, 'GOAL01', rows.filter((r) => r.goal_id === 'GOAL01')));
  files.set('S', '# AWS\n\n' + rows.slice(1).map((r) => sectionMarkdown(JSON.parse(r.data), r.id)).join(''));
  const row = (id) => rows.find((r) => r.id === id);
  return { env, row };
}

test('marking a linked study item done moves its goal, in Drive and in the reply', async () => {
  const { env, row } = setup();
  assert.match(files.get('G'), /- Progress: ░░░░░░░░░░ 0\/2 \(0%\)/);

  await handleMessage(env, msg('/done stu001'));
  assert.equal(row('STU001').status, 'done');
  assert.match(files.get('G'), /- Progress: ▓▓▓▓▓░░░░░ 1\/2 \(50%\)/);
  assert.match(files.get('G'), /\[STU001\] VPC peering \(Things to study, Done\)/);
  assert.match(files.get('S'), /## \[STU001\] VPC peering\n- Goal: \[GOAL01\]\n- Status: Done \d{4}-\d{2}-\d{2}\n/);
  assert.equal(replies[0], '✔️ Done: [STU001] VPC peering.\n\n🎯 [GOAL01] Pass the AWS exam\n▓▓▓▓▓░░░░░ 1/2 (50%) · by 2027-06-30');
});

test('/doing marks a study item in progress and refuses other categories', async () => {
  const { env, row } = setup();
  await handleMessage(env, msg('/doing STU002'));
  assert.equal(row('STU002').status, 'in_progress');
  assert.match(files.get('S'), /## \[STU002\] IAM policies\n- Goal: \[GOAL01\]\n- Status: In progress/);
  assert.match(files.get('G'), /\[STU002\] IAM policies \(Things to study, In progress\)/);
  assert.match(replies[0], /^▶️ In progress: \[STU002\] IAM policies\./);

  await handleMessage(env, msg('/doing GOAL01'));
  assert.equal(replies[1], '[GOAL01] is in Goals. Only study items can be marked in progress.');
});

test('/link and /unlink change the goal total and the item section', async () => {
  const { env, row } = setup();
  await handleMessage(env, msg('/link STU003 GOAL01'));
  assert.equal(row('STU003').goal_id, 'GOAL01');
  assert.match(files.get('G'), /0\/3 \(0%\)/);
  assert.match(files.get('S'), /## \[STU003\] Rust traits\n- Goal: \[GOAL01\]/);
  assert.equal(replies[0], '🔗 Linked [STU003] Rust traits → Goal [GOAL01] Pass the AWS exam');

  await handleMessage(env, msg('/unlink STU003'));
  assert.equal(row('STU003').goal_id, null);
  assert.match(files.get('G'), /0\/2 \(0%\)/);
  assert.doesNotMatch(files.get('S'), /## \[STU003\] Rust traits\n- Goal/);
});

test('/link refuses ideas and unknown goals', async () => {
  const { env } = setup();
  await handleMessage(env, msg('/link STU003 NOPE00'));
  assert.equal(replies[0], 'No goal with ID NOPE00. /goals lists them.');
  await handleMessage(env, msg('/link GOAL01 GOAL01'));
  assert.equal(replies[1], 'Only to-dos and study items can be linked to a goal. [GOAL01] is in Goals.');
});

test('/progress is manual only while nothing is linked', async () => {
  const { env, row } = setup();
  await handleMessage(env, msg('/progress GOAL01 40'));
  assert.match(replies[0], /has 2 linked items/);

  await handleMessage(env, msg('/unlink STU001'));
  await handleMessage(env, msg('/unlink STU002'));
  await handleMessage(env, msg('/progress GOAL01 40%'));
  assert.equal(JSON.parse(row('GOAL01').data).progress, 40);
  assert.match(files.get('G'), /- Progress: ▓▓▓▓░░░░░░ 40% \(set by hand\)/);
  assert.equal(replies.at(-1), '🎯 [GOAL01] Pass the AWS exam\n▓▓▓▓░░░░░░ 40% (set by hand) · by 2027-06-30');

  await handleMessage(env, msg('/progress GOAL01 140'));
  assert.match(replies.at(-1), /^Usage: \/progress/);
});

test('/goals lists active goals and /goal groups linked items; a done goal leaves /goals', async () => {
  const { env } = setup();
  await handleMessage(env, msg('/done STU001'));
  await handleMessage(env, msg('/goals'));
  assert.equal(replies[1], '🎯 [GOAL01] Pass the AWS exam\n▓▓▓▓▓░░░░░ 1/2 (50%) · by 2027-06-30');
  await handleMessage(env, msg('/goal goal01'));
  assert.match(replies[2], /To start:\n• \[STU002\] IAM policies\n\nDone:\n• \[STU001\] VPC peering/);

  await handleMessage(env, msg('/done GOAL01'));
  assert.match(files.get('G'), /- Status: Done \S+/);
  await handleMessage(env, msg('/goals'));
  assert.match(replies.at(-1), /^You have no active goals/);
});
