// /list, /search, /recap, /overdue, /topic and /week (and the Friday summary): pure functions that turn item rows into Telegram text.
// Rows come from listItemsWithTopics: { id, category, title, data (JSON), status, done_at, created_at, topic, drive_file_id }.

import { localToUtc } from './dates.js';
import { dueText } from './format.js';

export const MAX_LIST_ITEMS = 30;
export const MAX_SEARCH_RESULTS = 20;
// Telegram rejects messages over 4096 characters. Leave room for the header and the "more" line.
const MAX_CHARS = 3600;

const LIST_MODES = {
  todo: 'todo', todos: 'todo', 'to-do': 'todo', 'to-dos': 'todo', tasks: 'todo',
  ideas: 'ideas', idea: 'ideas',
  study: 'study', studies: 'study',
  done: 'done',
  all: 'all',
};

// '/list' argument -> mode, or null when it isn't one we know.
export function parseListMode(arg) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return 'todo';
  return LIST_MODES[a] || null;
}

// Lowercase, accents removed, so "Café" matches "cafe".
export function normalize(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

function parse(row) {
  let item = {};
  try {
    item = JSON.parse(row.data || '{}');
  } catch {
    // A broken row still lists with its title.
  }
  return { ...row, item, status: row.status || 'open' };
}

const isTodo = (r) => r.category === 'To do';
const isDone = (r) => r.status === 'done';
const dueUtc = (r) => (r.item.due_date ? localToUtc(r.item.due_date, r.item.due_time || '09:00') : Infinity);
const newestFirst = (a, b) => (b.created_at || 0) - (a.created_at || 0);

function due(r) {
  return r.item.due_date ? `due ${dueText(r.item, '')}` : 'no due date';
}

// One line per item. withCategory: for search results, which mix categories.
export function itemLine(r, now, withCategory = false) {
  const parts = [`[${r.id}] ${r.title || r.item.title || '(untitled)'}`];
  if (withCategory) parts.push(r.category);
  if (isTodo(r)) {
    if (isDone(r)) parts.push(`done ${r.done_at || ''}`.trim());
    else {
      parts.push(due(r));
      if (r.item.priority) parts.push(r.item.priority);
    }
  } else {
    if (r.topic && !withCategory) parts.push(r.topic);
    // Study items and goals have a status too (/doing, /done).
    if (r.status === 'in_progress') parts.push('in progress');
    if (isDone(r)) parts.push(`done ${r.done_at || ''}`.trim());
  }
  let prefix = '';
  if (isDone(r)) prefix = '✔️ ';
  else if (isTodo(r) && dueUtc(r) < now) prefix = '⚠️ ';
  return prefix + parts.join(' · ');
}

// Adds lines until the item cap or the character budget is reached, then says how many were left out.
function fit(header, lines, footer = '', cap = MAX_LIST_ITEMS) {
  const out = [header];
  let used = header.length + footer.length;
  let shown = 0;
  for (const line of lines) {
    if (line.startsWith('\n')) {
      // Section heading in /list all: not counted as an item.
      if (used + line.length + 1 > MAX_CHARS) break;
      out.push(line);
      used += line.length + 1;
      continue;
    }
    if (shown >= cap || used + line.length + 1 > MAX_CHARS) break;
    out.push(line);
    used += line.length + 1;
    shown++;
  }
  const total = lines.filter((l) => !l.startsWith('\n')).length;
  if (shown < total) out.push(`…and ${total - shown} more.`);
  if (footer) out.push('', footer);
  return out.join('\n');
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

const sortTodos = (a, b) => dueUtc(a) - dueUtc(b) || newestFirst(a, b);
const sortDone = (a, b) => String(b.done_at || '').localeCompare(String(a.done_at || '')) || newestFirst(a, b);

export function buildList(rawRows, mode, now = Date.now()) {
  const rows = rawRows.map(parse);
  const open = rows.filter((r) => isTodo(r) && !isDone(r)).sort(sortTodos);
  const done = rows.filter((r) => isTodo(r) && isDone(r)).sort(sortDone);
  const ideas = rows.filter((r) => r.category === 'Ideas').sort(newestFirst);
  const study = rows.filter((r) => r.category === 'Things to study').sort(newestFirst);
  const goals = rows.filter((r) => r.category === 'Goals').sort(newestFirst);
  const lines = (rs) => rs.map((r) => itemLine(r, now));

  if (mode === 'todo') {
    const others = [];
    if (ideas.length) others.push(plural(ideas.length, 'idea', 'ideas'));
    if (study.length) others.push(plural(study.length, 'thing to study', 'things to study'));
    const footer = others.length ? `Also saved: ${others.join(', ')}. Send /list ideas or /list study.` : '';
    if (!open.length) return ['No open to-dos. 🎉', footer].filter(Boolean).join('\n\n');
    return fit(`📋 Open to-dos (${open.length})`, lines(open), footer);
  }
  if (mode === 'ideas') {
    if (!ideas.length) return 'No ideas saved yet.';
    return fit(`💡 Ideas (${ideas.length})`, lines(ideas));
  }
  if (mode === 'study') {
    if (!study.length) return 'No things to study saved yet.';
    return fit(`📚 Things to study (${study.length})`, lines(study));
  }
  if (mode === 'done') {
    if (!done.length) return 'No done to-dos yet.';
    return fit(`✔️ Done to-dos (${done.length})`, lines(done));
  }
  // all
  if (!rows.length) return 'Nothing saved yet.';
  const sections = [
    ['📋 Open to-dos', open],
    ['💡 Ideas', ideas],
    ['📚 Things to study', study],
    ['🎯 Goals', goals],
    ['✔️ Done to-dos', done],
  ].filter(([, rs]) => rs.length);
  const all = sections.flatMap(([name, rs]) => [`\n${name} (${rs.length})`, ...lines(rs)]);
  return fit(`🗂️ Everything (${rows.length})`, all);
}

// Items whose title, action, body, comments, topic or category contain every word of the query.
export function searchItems(rawRows, query) {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return rawRows
    .map(parse)
    .filter((r) => {
      const hay = normalize([r.title, r.item.title, r.item.action, r.item.body, r.item.comments, r.topic, r.category].join(' '));
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => Number(isDone(a)) - Number(isDone(b)) || newestFirst(a, b));
}

export function buildSearch(rawRows, query, now = Date.now()) {
  const found = searchItems(rawRows, query);
  if (!found.length) return `Nothing matches "${query}".`;
  return fit(
    `🔎 ${plural(found.length, 'match', 'matches')} for "${query}"`,
    found.map((r) => itemLine(r, now, true)),
    '',
    MAX_SEARCH_RESULTS
  );
}

// ---------- /recap, /overdue, /topic, /week ----------

const openTodos = (rows) => rows.filter((r) => isTodo(r) && !isDone(r) && r.item.due_date).sort(sortTodos);
const todoLine = (r) => `[${r.id}] ${r.title || r.item.title} · ${dueText(r.item, '')} · ${r.item.priority || '-'}`;

// Open to-dos due before today (Brussels date), oldest first.
export function overdueRows(rawRows, today) {
  return openTodos(rawRows.map(parse)).filter((r) => r.item.due_date < today);
}

export function buildOverdue(rawRows, today) {
  const rows = overdueRows(rawRows, today);
  return rows.length ? `⚠️ Overdue (${rows.length})\n` + rows.map(todoLine).join('\n') : 'Nothing overdue.';
}

// week: weekRange(today). Overdue, the next 10 deadlines, and everything marked done this week.
export function buildRecap(rawRows, today, week, upcomingLimit = 10) {
  const rows = rawRows.map(parse);
  const overdue = overdueRows(rawRows, today);
  const upcoming = openTodos(rows).filter((r) => r.item.due_date >= today).slice(0, upcomingLimit);
  const doneThisWeek = rows
    .filter((r) => isDone(r) && r.done_at && r.done_at >= week.startDate && r.done_at < week.endDate)
    .sort((a, b) => String(a.done_at).localeCompare(String(b.done_at)));
  return [
    `Overdue (${overdue.length})\n` + (overdue.length ? overdue.map(todoLine).join('\n') : 'Nothing overdue.'),
    'Next deadlines\n' + (upcoming.length ? upcoming.map(todoLine).join('\n') : 'Nothing upcoming.'),
    `Done this week (${doneThisWeek.length})\n` +
      (doneThisWeek.length ? doneThisWeek.map((r) => `[${r.id}] ${r.title || r.item.title}`).join('\n') : 'Nothing finished this week.'),
  ].join('\n\n');
}

// Every item under one topic (name matched without case or accents), oldest first.
export function buildTopic(rawRows, name) {
  const rows = rawRows.map(parse);
  const want = normalize(name).trim();
  const hits = rows.filter((r) => r.topic && normalize(r.topic).trim() === want).sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
  if (!hits.length) {
    const topics = [...new Set(rows.map((r) => r.topic).filter(Boolean))].sort();
    return `No items under "${name}".` + (topics.length ? `\nTopics: ${topics.join(', ')}` : '');
  }
  return hits.map((r) => `[${r.id}] ${r.title || r.item.title} (${r.category}${isDone(r) ? ', done' : ''})`).join('\n');
}

// Items saved in [startUtc, endUtc), one block each, with a link to its Drive file.
export function buildWeek(rawRows, week) {
  const rows = rawRows
    .map(parse)
    .filter((r) => r.created_at >= week.startUtc && r.created_at < week.endUtc)
    .sort((a, b) => a.created_at - b.created_at);
  if (!rows.length) return 'Nothing saved this week.';
  return rows
    .map((r) => {
      const lines = [`[${r.id}] ${r.title || r.item.title} (${r.category})`];
      if (isTodo(r) && r.item.due_date) lines.push(`Due ${dueText(r.item, ' 09:00')} · ${r.item.priority || '-'}`);
      if (r.drive_file_id) lines.push(`https://drive.google.com/file/d/${r.drive_file_id}/view`);
      return lines.join('\n');
    })
    .join('\n\n');
}
