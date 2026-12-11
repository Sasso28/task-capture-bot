import { test } from 'node:test';
import assert from 'node:assert/strict';
import { progressOf, bar, progressLine, goalSectionMarkdown, goalDetail, goalListLine, cleanGoalLink } from '../src/goals.js';
import { CATEGORIES } from '../src/prompt.js';

const goal = { category: 'Goals', title: 'Pass the AWS exam', body: '', target_date: '2027-06-30', comments: null };
const linked = [
  { id: 'A1', title: 'VPC peering', category: 'Things to study', status: 'done' },
  { id: 'B2', title: 'IAM policies', category: 'Things to study', status: 'in_progress' },
  { id: 'C3', title: 'Book the exam', category: 'To do', status: 'open' },
  { id: 'D4', title: 'S3 storage classes', category: 'Things to study' }, // saved before status existed
];

test('Goals is a category', () => {
  assert.ok(CATEGORIES.includes('Goals'));
});

test('progress counts done linked items out of all linked items', () => {
  assert.deepEqual(progressOf(goal, linked), { done: 1, total: 4, pct: 25, manual: false });
});

test('a goal with nothing linked uses its manual progress, clamped to 0..100', () => {
  assert.equal(progressOf({ ...goal, progress: 40 }, []).pct, 40);
  assert.equal(progressOf({ ...goal, progress: 140 }, []).pct, 100);
  assert.equal(progressOf(goal, []).pct, 0);
  assert.equal(progressOf(goal, []).manual, true);
});

test('linked items override a manual progress', () => {
  assert.equal(progressOf({ ...goal, progress: 90 }, linked).pct, 25);
});

test('bar fills in proportion', () => {
  assert.equal(bar(0), '░░░░░░░░░░');
  assert.equal(bar(60), '▓▓▓▓▓▓░░░░');
  assert.equal(bar(100), '▓▓▓▓▓▓▓▓▓▓');
  assert.equal(progressLine(progressOf(goal, linked)), '▓▓▓░░░░░░░ 1/4 (25%)');
});

test('a goal section has its target date, progress and linked items', () => {
  const md = goalSectionMarkdown(goal, 'G00001', linked);
  assert.match(md, /^## \[G00001\] Pass the AWS exam\n/);
  assert.match(md, /- Target date: 2027-06-30/);
  assert.match(md, /- Progress: ▓▓▓░░░░░░░ 1\/4 \(25%\)/);
  assert.match(md, /  - \[B2\] IAM policies \(Things to study, In progress\)/);
  assert.match(md, /  - \[D4\] S3 storage classes \(Things to study, To start\)/);
  assert.ok(md.endsWith('\n\n'));
});

test('goal detail groups linked items by status', () => {
  const row = { id: 'G00001', title: goal.title, data: JSON.stringify(goal) };
  const text = goalDetail(row, linked);
  assert.ok(text.indexOf('In progress:') < text.indexOf('To start:'));
  assert.ok(text.indexOf('To start:') < text.indexOf('Done:'));
  assert.match(goalListLine(row, linked), /by 2027-06-30/);
  assert.match(goalDetail(row, []), /Nothing is linked yet/);
});

test('a goal link is kept only for an active goal and a linkable item', () => {
  const ids = ['K3P9QA'];
  assert.equal(cleanGoalLink({ category: 'Things to study', goal: 'k3p9qa' }, ids), 'K3P9QA');
  assert.equal(cleanGoalLink({ category: 'To do', goal: 'K3P9QA' }, ids), 'K3P9QA');
  assert.equal(cleanGoalLink({ category: 'Ideas', goal: 'K3P9QA' }, ids), null);
  assert.equal(cleanGoalLink({ category: 'Goals', goal: 'K3P9QA' }, ids), null);
  assert.equal(cleanGoalLink({ category: 'To do', goal: 'NOPE00' }, ids), null);
  assert.equal(cleanGoalLink({ category: 'To do', goal: null }, ids), null);
});
