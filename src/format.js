// Turning an item into text: the Drive markdown file, its filename, the calendar event,
// and the Telegram confirmation line.

import { TZ, fmtBrussels } from './dates.js';

// One row per item, fields as columns. The title is shown once, as the heading.
const TABLE_COLUMNS = ['Id', 'Category', 'Goal', 'Due date', 'Priority', 'Comments'];

// doneAt (optional): the Brussels date a To do was marked done. Adds a status line.
export function markdown(item, id, doneAt = null) {
  const isTodo = item.category === 'To do';
  const due = isTodo && item.due_date
    ? `${item.due_date}${item.due_time ? ' ' + item.due_time : ''}`
    : '';
  const cells = [
    id,
    item.category,
    item.action || item.title,
    due,
    isTodo ? item.priority || '' : '',
    item.comments || '',
  ];

  const esc = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ').trim();
  const table = [
    '| ' + TABLE_COLUMNS.join(' | ') + ' |',
    '|' + TABLE_COLUMNS.map(() => ' --- ').join('|') + '|',
    '| ' + cells.map(esc).join(' | ') + ' |',
  ].join('\n');

  const lines = [`# ${item.title}`, '', table, ''];
  if (doneAt) lines.push(`Status: Done ${doneAt}`, '');
  return lines.join('\n');
}

export function slug(title) {
  return (title || 'item').replace(/[\\/:*?"<>|\r\n]/g, '').trim().slice(0, 60) || 'item';
}

// The calendar event title. A done to-do keeps its event, marked with ✅.
export function eventSummary(item, done = false) {
  return `${done ? '✅ ' : ''}[${item.priority}] ${item.title}`;
}

export function eventBody(item, id, p, done = false) {
  return {
    summary: eventSummary(item, done),
    description: `${item.action}\n\n${item.body || ''}\n\nTask ID: ${id}`,
    start: { dateTime: new Date(p.alertUtc).toISOString(), timeZone: TZ },
    end: { dateTime: new Date(p.endUtc).toISOString(), timeZone: TZ },
  };
}

// Confirmation text sent back to Telegram after a save or edit.
export function describe(saved) {
  const i = saved.item;
  let s = `✅ [${saved.id}] ${i.category}: ${i.title}`;
  if (i.category === 'To do') {
    s += `\nDue ${i.due_date}${i.due_time ? ' ' + i.due_time : ' (09:00)'} · ${i.priority} · ${i.action}`;
    if (saved.doneAt) s += `\nDone ${saved.doneAt}`;
    else if (saved.plan) s += `\nReminder: ${fmtBrussels(saved.plan.alertUtc)}`;
  }
  if (i.category === 'Goals' && i.target_date) s += `\nTarget date: ${i.target_date}`;
  if (saved.goal) s += `\n→ Goal [${saved.goal.id}] ${saved.goal.title}`;
  if (i.comments) s += `\nNote: ${i.comments}`;
  return s;
}

// One item as a section inside a topic file. The heading carries the ID so edits and deletes can find it.
// doneAt (optional): the Brussels date the item was marked done.
// extra: more "- ..." lines after the fields, such as a goal's progress.
export function sectionMarkdown(item, id, doneAt = null, extra = []) {
  const lines = [`## [${id}] ${item.title}`];
  if (item.category === 'To do') {
    lines.push(`- Action: ${item.action || item.title}`);
    lines.push(`- Due: ${item.due_date}${item.due_time ? ' ' + item.due_time : ''}`);
    lines.push(`- Priority: ${item.priority || ''}`);
  }
  if (item.category === 'Goals' && item.target_date) lines.push(`- Target date: ${item.target_date}`);
  if (item.goal) lines.push(`- Goal: [${item.goal}]`);
  if (doneAt) lines.push(`- Status: Done ${doneAt}`);
  lines.push(...extra);
  if (item.body) lines.push('', item.body);
  if (item.comments) lines.push('', `Comments: ${item.comments}`);
  return lines.join('\n') + '\n\n';
}

// Shown above the reply to a voice note: Claude's rebuilt text, or the raw transcript if there is none.
export function voicePrefix(heard, understood) {
  return understood ? `🎙️ Understood: "${understood}"\n\n` : `🎙️ Heard: "${heard}"\n\n`;
}
