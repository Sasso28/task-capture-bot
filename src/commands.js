// Message router and command handlers: /help, /list, /search, /done, /undone, /edit, /delete, exit//cancel, and plain captures.

import { send } from './telegram.js';
import { CATEGORIES } from './prompt.js';
import { resolveTopic } from './topics.js';
import { todayBrussels } from './dates.js';
import { extract } from './extract.js';
import { describe } from './format.js';
import { accessToken } from './google/auth.js';
import { saveItem, editItem, deleteItem, setStatus } from './items.js';
import { findItem, getPending, setPending, clearPending, listTopicNames, listItemsWithTopics } from './db.js';
import { parseListMode, buildList, buildSearch } from './listing.js';

const CLARIFY_TTL_MS = 24 * 3600 * 1000;

const HELP = `Send me a task, idea or thing to study, in English or Spanish.

Commands:
/list: open to-dos, soonest due first (also /list ideas, study, done or all)
/search words: find saved items that contain all the words
/done ID: mark a to-do done (an upcoming reminder is removed)
/undone ID: reopen a to-do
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

export async function handleMessage(env, msg) {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();

  if (!text) return send(env, chatId, 'Please send text. Voice notes are not supported yet.');
  if (text === '/start' || text === '/help') return send(env, chatId, HELP);
  // First word, without a "@botname" suffix Telegram adds in menus.
  const cmd = text.split(/\s+/)[0].toLowerCase().replace(/@\w+$/, '');
  const arg = text.slice(text.split(/\s+/)[0].length).trim();
  if (cmd === '/list') return handleList(env, chatId, arg);
  if (cmd === '/search') return handleSearch(env, chatId, arg);
  if (cmd === '/done') return handleStatus(env, chatId, arg, 'done');
  if (cmd === '/undone') return handleStatus(env, chatId, arg, 'open');
  if (text.startsWith('/delete')) return handleDelete(env, chatId, text);
  if (text.startsWith('/edit')) return handleEdit(env, chatId, text);
  if (/^(exit|\/cancel)$/i.test(text)) return handleCancel(env, chatId);
  return handleCapture(env, chatId, text);
}

async function handleCancel(env, chatId) {
  const pend = await getPending(env);
  await clearPending(env);
  const live = pend && pend.expires_at > Date.now();
  return send(env, chatId, live ? '🚫 Dropped. Nothing was saved.' : 'There is nothing to drop right now.');
}

async function handleCapture(env, chatId, text) {
  // If a clarification is pending (and not expired), this message is the answer.
  const pend = await getPending(env);
  let input = text;
  if (pend && pend.expires_at > Date.now()) {
    input = `${pend.original}\n\nClarification from the user: ${text}`;
  }

  const today = todayBrussels();
  const result = await extract(env, input, today, undefined, await topicsByCategory(env));

  if (result.status === 'clarify') {
    await setPending(env, input, result.questions, Date.now() + CLARIFY_TTL_MS);
    return send(
      env,
      chatId,
      'I need a bit more information:\n' + bullets(result.questions) + '\n\nReply with the details in one message, or send "exit" to drop this.'
    );
  }

  await clearPending(env);
  if (!result.items.length) return send(env, chatId, "I couldn't find anything to save. Try rephrasing.");

  const token = await accessToken(env);
  const saved = [];
  for (const item of result.items) {
    const topic = await resolveTopic(env, item.category, item.topic, item.title);
    saved.push(await saveItem(env, token, item, today, topic));
  }
  return send(env, chatId, saved.map(describe).join('\n\n'));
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
  const result = await extract(env, instruction, today, JSON.parse(row.data), await topicsByCategory(env));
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

// status: 'done' for /done, 'open' for /undone.
async function handleStatus(env, chatId, arg, status) {
  const usage = status === 'done' ? 'Usage: /done ID' : 'Usage: /undone ID';
  const id = (arg.split(/\s+/)[0] || '').toUpperCase();
  if (!id) return send(env, chatId, usage);
  const row = await findItem(env, id);
  if (!row) return send(env, chatId, `No item with ID ${id}.`);
  if (row.category !== 'To do') return send(env, chatId, `[${id}] is in ${row.category}. Only to-dos can be marked done.`);
  const current = row.status || 'open';
  if (current === status) {
    return send(env, chatId, status === 'done' ? `[${id}] ${row.title} is already done.` : `[${id}] ${row.title} is already open.`);
  }

  const token = await accessToken(env);
  const today = todayBrussels();
  const updated = await setStatus(env, token, row, status, today);
  if (status === 'done') {
    const note = row.event_id && !updated.event_id ? ' The upcoming reminder is removed.' : '';
    return send(env, chatId, `✔️ Done: [${id}] ${row.title}.${note}`);
  }
  const note = updated.event_id && !row.event_id ? ' A new reminder is set.' : '';
  return send(env, chatId, `↩️ Reopened [${id}] ${row.title}.${note}`);
}
