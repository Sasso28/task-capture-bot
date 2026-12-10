// Goals: long-running items that study items and to-dos link to.
// Progress comes from linked items (done / total). A goal with nothing linked uses a manual percentage.

import { sectionMarkdown } from './format.js';
import { findItem, listLinkedItems, listActiveGoals } from './db.js';
import { replaceSection } from './topic-files.js';

export const GOALS = 'Goals';
export const LINKABLE = ['To do', 'Things to study'];
// Categories with a status (/done, /undone). Only study items use 'in_progress' (/doing).
export const STATUS_CATEGORIES = ['To do', 'Things to study', 'Goals'];

export const STATUS_LABELS = { open: 'To start', in_progress: 'In progress', done: 'Done' };

const statusOf = (row) => row.status || 'open';

// goal: the goal's item JSON. linked: item rows with a status column.
export function progressOf(goal, linked) {
  const total = linked.length;
  if (total > 0) {
    const done = linked.filter((r) => statusOf(r) === 'done').length;
    return { done, total, pct: Math.round((done / total) * 100), manual: false };
  }
  const pct = Number.isFinite(goal?.progress) ? Math.max(0, Math.min(100, Math.round(goal.progress))) : 0;
  return { done: 0, total: 0, pct, manual: true };
}

export function bar(pct, width = 10) {
  const filled = Math.round((pct / 100) * width);
  return '▓'.repeat(filled) + '░'.repeat(width - filled);
}

export function progressLine(p) {
  if (p.manual) return `${bar(p.pct)} ${p.pct}%${p.total === 0 ? ' (set by hand)' : ''}`;
  return `${bar(p.pct)} ${p.done}/${p.total} (${p.pct}%)`;
}

// The goal's section in its Drive topic file, with progress and the linked items.
export function goalSectionMarkdown(goal, id, linked, doneAt = null) {
  const p = progressOf(goal, linked);
  const extra = [`- Progress: ${progressLine(p)}`];
  if (linked.length) {
    extra.push('- Linked items:');
    for (const r of linked) extra.push(`  - [${r.id}] ${r.title} (${r.category}, ${STATUS_LABELS[statusOf(r)] || statusOf(r)})`);
  }
  return sectionMarkdown(goal, id, doneAt, extra);
}

// One goal as a line in /goals.
export function goalListLine(row, linked) {
  const goal = JSON.parse(row.data);
  const p = progressOf(goal, linked);
  let s = `🎯 [${row.id}] ${row.title}\n${progressLine(p)}`;
  if (goal.target_date) s += ` · by ${goal.target_date}`;
  return s;
}

// /goal ID: the goal with its linked items grouped by status.
export function goalDetail(row, linked) {
  const goal = JSON.parse(row.data);
  const lines = [goalListLine(row, linked)];
  if (goal.body) lines.push('', goal.body);
  if (!linked.length) {
    lines.push('', `Nothing is linked yet. Link items with /link ITEM ${row.id}, or set progress with /progress ${row.id} 40.`);
    return lines.join('\n');
  }
  for (const status of ['in_progress', 'open', 'done']) {
    const group = linked.filter((r) => statusOf(r) === status);
    if (!group.length) continue;
    lines.push('', `${STATUS_LABELS[status]}:`);
    for (const r of group) lines.push(`• [${r.id}] ${r.title}`);
  }
  return lines.join('\n');
}

// A linked goal id is kept only when it names an existing, active goal and the item can be linked.
export function cleanGoalLink(item, activeGoalIds) {
  const g = String(item.goal || '').trim().toUpperCase();
  return LINKABLE.includes(item.category) && activeGoalIds.includes(g) ? g : null;
}

// Rewrites a goal's Drive section after its linked items or progress changed. Does nothing for a missing goal.
export async function refreshGoal(env, token, goalId) {
  if (!goalId) return;
  const row = await findItem(env, goalId);
  if (!row || row.category !== GOALS) return;
  const linked = await listLinkedItems(env, goalId);
  const doneAt = row.status === 'done' ? row.done_at : null;
  await replaceSection(env, token, { itemId: goalId, section: goalSectionMarkdown(JSON.parse(row.data), goalId, linked, doneAt) });
}

// For the extraction prompt: the goals an item may link to.
export async function activeGoals(env) {
  return (await listActiveGoals(env)).map((r) => ({ id: r.id, title: r.title }));
}
