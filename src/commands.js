// Message router and command handlers: voice notes, /help, /list, /search, /recap, /overdue, /topic, /week, /done, /undone,
// /edit, /delete, exit//cancel, goal commands, plain captures, and the Friday summary.

import { send } from './telegram.js';
import { CATEGORIES } from './prompt.js';
import { resolveTopic } from './topics.js';
import { todayBrussels, brusselsDate, weekRange, isSummaryTime } from './dates.js';
import { extract } from './extract.js';
import { describe, splitMessage, voicePrefix } from './format.js';
import { voiceMedia, voiceText } from './voice.js';
import { accessToken } from './google/auth.js';
import { saveItem, editItem, deleteItem, setStatus, linkItem } from './items.js';
import { findItem, getPending, setPending, clearPending, listTopicNames, listItemsWithTopics, listActiveGoals, listLinkedItems, setItemData } from './db.js';
import { parseListMode, buildList, buildSearch, buildRecap, buildOverdue, buildTopic, buildWeek } from './listing.js';
import { GOALS, LINKABLE, STATUS_CATEGORIES, activeGoals, cleanGoalLink, goalListLine, goalDetail, refreshGoal } from './goals.js';

const CLARIFY_TTL_MS = 24 * 3600 * 1000;

const HELP = `Send me a task, idea, thing to study or goal, in English or Spanish.
You can also send a voice note.

Goals:
/goals: your active goals and their progress
/goal ID: one goal with its linked items
/link ITEM GOAL: link a to-do or study item to a goal
/unlink ITEM: remove an item's goal link
/progress GOAL 40: set progress by hand, for a goal with nothing linked

Commands:
/list: open to-dos, soonest due first (also /list ideas, study, done or all)
/search words: find saved items that contain all the words
/recap: overdue, next deadlines and what got done this week
/overdue: open to-dos past their due date
/topic NAME: everything saved under one topic
/week: what you saved this week, Monday to Sunday (also sent Fridays at 17:00)
/done ID: mark a to-do, study item or goal done (a to-do's Calendar event gets a ✅)
/doing ID: mark a study item in progress
/undone ID: reopen a to-do, study item or goal
/edit ID instruction: change a saved item
/delete ID: remove an item (the Drive file goes to trash and the reminder is cancelled)
exit (or /cancel): drop a question I'm waiting on, without saving anything`;

// Existing topics per category, for the extraction prompt.
async function topicsByCategory(env) {
  const out = Object.fromEntries(CATEGORIES.map((c) => [c, []]));
  for (const r of await listTopicNames(env)) {
    if (out[r.category]) out[r.category].push({ topic_key: r.topic_key, display_name: r.display_name });
  }
  return out;
}

const bullets = (questions) => questions.map((q) => `• ${q}`).join('\n');

// Sends text that may be longer than one Telegram message, in several messages.
async function sendAll(env, chatId, text) {
  for (const chunk of splitMessage(text)) await send(env, chatId, chunk);
}

export async function handleMessage(env, msg) {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();

  if (voiceMedia(msg)) return handleVoice(env, chatId, msg);
  if (!text) return send(env, chatId, 'Please send text or a voice note.');
  if (text === '/start' || text === '/help') return send(env, chatId, HELP);
  // First word, without a "@botname" suffix Telegram adds in menus.
  const cmd = text.split(/\s+/)[0].toLowerCase().replace(/@\w+$/, '');
  const arg = text.slice(text.split(/\s+/)[0].length).trim();
  if (cmd === '/list') return handleList(env, chatId, arg);
  if (cmd === '/search') return handleSearch(env, chatId, arg);
  if (cmd === '/recap') return handleRecap(env, chatId);
  if (cmd === '/overdue') return handleOverdue(env, chatId);
  if (cmd === '/topic') return handleTopic(env, chatId, arg);
  if (cmd === '/week') return handleWeek(env, chatId);
  if (cmd === '/done') return handleStatus(env, chatId, arg, 'done');
  if (cmd === '/undone') return handleStatus(env, chatId, arg, 'open');
  if (text.startsWith('/delete')) return handleDelete(env, chatId, text);
  if (text.startsWith('/edit')) return handleEdit(env, chatId, text);
  if (/^(exit|\/cancel)$/i.test(text)) return handleCancel(env, chatId);
  if (cmd === '/doing') return handleStatus(env, chatId, arg, 'in_progress');
  if (cmd === '/goals') return handleGoals(env, chatId);
  if (cmd === '/goal') return handleGoal(env, chatId, text);
  if (cmd === '/link') return handleLink(env, chatId, text);
  if (cmd === '/unlink') return handleUnlink(env, chatId, text);
  if (cmd === '/progress') return handleProgress(env, chatId, text);
  return handleCapture(env, chatId, text);
}

async function handleCancel(env, chatId) {
  const pend = await getPending(env);
  await clearPending(env);
  const live = pend && pend.expires_at > Date.now();
  return send(env, chatId, live ? '🚫 Dropped. Nothing was saved.' : 'There is nothing to drop right now.');
}

async function handleVoice(env, chatId, msg) {
  const res = await voiceText(env, msg);
  if (res.reply) return send(env, chatId, res.reply);
  return handleCapture(env, chatId, res.text, { voice: true });
}

// voice: the text is a Whisper transcript, so Claude rebuilds it and the reply shows what it understood.
async function handleCapture(env, chatId, text, { voice = false } = {}) {
  // If a clarification is pending (and not expired), this message is the answer.
  const pend = await getPending(env);
  let input = text;
  if (pend && pend.expires_at > Date.now()) {
    input = `${pend.original}\n\nClarification from the user: ${text}`;
  }

  const today = todayBrussels();
  const goals = await activeGoals(env);
  const result = await extract(env, input, today, undefined, await topicsByCategory(env), goals, { voice });
  const prefix = voice ? voicePrefix(text, result.understood) : '';

  if (result.status === 'clarify') {
    // Keep the rebuilt text, not the raw transcript, for the follow-up answer.
    const original = voice && result.understood ? input.replace(text, result.understood) : input;
    await setPending(env, original, result.questions, Date.now() + CLARIFY_TTL_MS);
    return sendAll(
      env,
      chatId,
      prefix + 'I need a bit more information:\n' + bullets(result.questions) + '\n\nReply with the details in one message, or send "exit" to drop this.'
    );
  }

  await clearPending(env);
  if (!result.items.length) return sendAll(env, chatId, prefix + "I couldn't find anything to save. Try rephrasing.");

  const token = await accessToken(env);
  const saved = [];
  const goalIds = goals.map((g) => g.id);
  for (const item of result.items) {
    item.goal = cleanGoalLink(item, goalIds);
    const topic = await resolveTopic(env, item.category, item.topic, item.title);
    saved.push(await saveItem(env, token, item, today, topic));
  }
  return sendAll(env, chatId, prefix + saved.map(describe).join('\n\n'));
}

async function handleDelete(env, chatId, text) {
  const [, rawId] = text.split(/\s+/);
  const id = (rawId || '').toUpperCase();
  if (!id) return send(env, chatId, 'Usage: /delete ID');
  const row = await findItem(env, id);
  if (!row) return send(env, chatId, `No item with ID ${id}.`);

  const token = await accessToken(env);
  await deleteItem(env, token, row);
  return send(env, chatId, `🗑️ Deleted [${id}] ${row.title}. The Drive file is in trash and the reminder is cancelled.`);
}

async function handleEdit(env, chatId, text) {
  const [, rawId, ...rest] = text.split(/\s+/);
  const id = (rawId || '').toUpperCase();
  const instruction = rest.join(' ').trim();
  if (!id || !instruction) return send(env, chatId, 'Usage: /edit ID what to change');
  const row = await findItem(env, id);
  if (!row) return send(env, chatId, `No item with ID ${id}.`);

  const today = todayBrussels();
  const goals = (await activeGoals(env)).filter((g) => g.id !== id);
  const result = await extract(env, instruction, today, JSON.parse(row.data), await topicsByCategory(env), goals);
  if (result.status === 'clarify') {
    return send(
      env,
      chatId,
      'I need more detail to make that change:\n' + bullets(result.questions) + '\n\nSend /edit again with the details.'
    );
  }
  if (result.items.length !== 1) return send(env, chatId, 'That edit did not produce exactly one item. Try a simpler change.');

  const token = await accessToken(env);
  const updated = result.items[0];
  updated.goal = cleanGoalLink(updated, goals.map((g) => g.id));
  if (row.category === GOALS && updated.category !== GOALS) {
    return send(env, chatId, `[${id}] is a goal. Delete it with /delete ${id} if you no longer need it.`);
  }
  // The manual progress is not part of what Claude returns, so it is kept from the saved goal.
  const before = JSON.parse(row.data);
  if (updated.category === GOALS && Number.isFinite(before.progress)) updated.progress = before.progress;
  const topic = await resolveTopic(env, updated.category, updated.topic, updated.title);
  const saved = await editItem(env, token, row, updated, today, topic);
  return send(env, chatId, '✏️ Updated\n' + describe(saved));
}

async function handleList(env, chatId, arg) {
  const mode = parseListMode(arg);
  if (!mode) return send(env, chatId, 'Usage: /list, or /list ideas, /list study, /list done, /list all');
  return send(env, chatId, buildList(await listItemsWithTopics(env), mode));
}

async function handleSearch(env, chatId, query) {
  if (!query) return send(env, chatId, 'Usage: /search words to find');
  return send(env, chatId, buildSearch(await listItemsWithTopics(env), query));
}

async function handleRecap(env, chatId) {
  const today = todayBrussels();
  return sendAll(env, chatId, buildRecap(await listItemsWithTopics(env), today, weekRange(today)));
}

async function handleOverdue(env, chatId) {
  return sendAll(env, chatId, buildOverdue(await listItemsWithTopics(env), todayBrussels()));
}

async function handleTopic(env, chatId, name) {
  if (!name) return send(env, chatId, 'Usage: /topic NAME');
  return sendAll(env, chatId, buildTopic(await listItemsWithTopics(env), name));
}

async function handleWeek(env, chatId) {
  return sendAll(env, chatId, buildWeek(await listItemsWithTopics(env), weekRange(todayBrussels())));
}

// Cron entry point. Sends the week's saves to the owner, only on the run at Friday 17:00 Brussels.
export async function sendWeeklySummary(env, now = Date.now()) {
  if (!isSummaryTime(now)) return false;
  const text = buildWeek(await listItemsWithTopics(env), weekRange(brusselsDate(now)));
  await sendAll(env, env.TELEGRAM_USER_ID, 'Friday summary\n\n' + text);
  return true;
}

const STATUS_USAGE = { done: 'Usage: /done ID', open: 'Usage: /undone ID', in_progress: 'Usage: /doing ID' };

// status: 'done' for /done, 'open' for /undone, 'in_progress' for /doing.
async function handleStatus(env, chatId, arg, status) {
  const usage = STATUS_USAGE[status];
  const id = (arg.split(/\s+/)[0] || '').toUpperCase();
  if (!id) return send(env, chatId, usage);
  const row = await findItem(env, id);
  if (!row) return send(env, chatId, `No item with ID ${id}.`);
  if (status === 'in_progress' && row.category !== 'Things to study') {
    return send(env, chatId, `[${id}] is in ${row.category}. Only study items can be marked in progress.`);
  }
  if (!STATUS_CATEGORIES.includes(row.category)) {
    return send(env, chatId, `[${id}] is in ${row.category}. Only to-dos, study items and goals can be marked done.`);
  }
  const current = row.status || 'open';
  if (current === status) {
    const word = { done: 'done', open: 'open', in_progress: 'in progress' }[status];
    return send(env, chatId, `[${id}] ${row.title} is already ${word}.`);
  }

  const token = await accessToken(env);
  const today = todayBrussels();
  const updated = await setStatus(env, token, row, status, today);
  let msg;
  if (status === 'done') {
    const note = updated.event_id ? ' Its Calendar event is marked ✅.' : '';
    msg = `✔️ Done: [${id}] ${row.title}.${note}`;
  } else if (status === 'in_progress') {
    msg = `▶️ In progress: [${id}] ${row.title}.`;
  } else {
    const note = updated.event_id && !row.event_id ? ' A new reminder is set.' : '';
    msg = `↩️ Reopened [${id}] ${row.title}.${note}`;
  }
  // A linked item moves its goal's progress, so show where the goal stands now.
  const goal = row.goal_id ? await findGoal(env, row.goal_id) : null;
  if (goal) msg += '\n\n' + goalListLine(goal, await listLinkedItems(env, goal.id));
  return send(env, chatId, msg);
}

const idArg = (text, n) => (text.split(/\s+/)[n] || '').toUpperCase();

async function handleGoals(env, chatId) {
  const goals = await listActiveGoals(env);
  if (!goals.length) return send(env, chatId, 'You have no active goals. Send one, like "I want to pass the AWS exam by June".');
  const lines = [];
  for (const g of goals) lines.push(goalListLine(g, await listLinkedItems(env, g.id)));
  return send(env, chatId, lines.join('\n\n'));
}

async function findGoal(env, id) {
  const row = id ? await findItem(env, id) : null;
  return row && row.category === GOALS ? row : null;
}

async function handleGoal(env, chatId, text) {
  const id = idArg(text, 1);
  if (!id) return send(env, chatId, 'Usage: /goal ID');
  const row = await findGoal(env, id);
  if (!row) return send(env, chatId, `No goal with ID ${id}. /goals lists them.`);
  return send(env, chatId, goalDetail(row, await listLinkedItems(env, id)));
}

async function handleLink(env, chatId, text) {
  const itemId = idArg(text, 1);
  const goalId = idArg(text, 2);
  if (!itemId || !goalId) return send(env, chatId, 'Usage: /link ITEM GOAL');
  const row = await findItem(env, itemId);
  if (!row) return send(env, chatId, `No item with ID ${itemId}.`);
  if (!LINKABLE.includes(row.category)) return send(env, chatId, `Only to-dos and study items can be linked to a goal. [${itemId}] is in ${row.category}.`);
  const goal = await findGoal(env, goalId);
  if (!goal) return send(env, chatId, `No goal with ID ${goalId}. /goals lists them.`);
  await linkItem(env, await accessToken(env), row, goal);
  return send(env, chatId, `🔗 Linked [${itemId}] ${row.title} → Goal [${goalId}] ${goal.title}`);
}

async function handleUnlink(env, chatId, text) {
  const itemId = idArg(text, 1);
  if (!itemId) return send(env, chatId, 'Usage: /unlink ITEM');
  const row = await findItem(env, itemId);
  if (!row) return send(env, chatId, `No item with ID ${itemId}.`);
  if (!row.goal_id) return send(env, chatId, `[${itemId}] is not linked to a goal.`);
  await linkItem(env, await accessToken(env), row, null);
  return send(env, chatId, `Unlinked [${itemId}] ${row.title} from its goal.`);
}

async function handleProgress(env, chatId, text) {
  const id = idArg(text, 1);
  const pct = Number(String(text.split(/\s+/)[2] || '').replace('%', ''));
  if (!id || !Number.isFinite(pct) || pct < 0 || pct > 100) return send(env, chatId, 'Usage: /progress GOAL 40 (a number from 0 to 100)');
  const row = await findGoal(env, id);
  if (!row) return send(env, chatId, `No goal with ID ${id}. /goals lists them.`);
  const linked = await listLinkedItems(env, id);
  if (linked.length) {
    return send(env, chatId, `[${id}] has ${linked.length} linked items, so its progress comes from them. Mark them done to move it.`);
  }
  const data = { ...JSON.parse(row.data), progress: Math.round(pct) };
  await setItemData(env, id, data);
  await refreshGoal(env, await accessToken(env), id);
  return send(env, chatId, goalListLine({ ...row, data: JSON.stringify(data) }, []));
}
