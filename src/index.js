// task-capture-bot: Telegram -> Claude (extraction) -> Google Drive (files) + Google Calendar (reminders)
// Bindings and secrets expected on the Worker:
//   D1:      "task-capture-binding"
//   Secrets: TELEGRAM_BOT_TOKEN, TELEGRAM_USER_ID, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
//            GOOGLE_REFRESH_TOKEN, ANTHROPIC_API_KEY

const CATEGORIES = ['Ideas', 'To do', 'Things to study'];
const MODEL = 'claude-haiku-5-5';
const TZ = 'Europe/Brussels';
const CLARIFY_TTL_MS = 24 * 3600 * 1000;
const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';

const HELP = `Send me a task, idea or thing to study, in English or Spanish.

Commands:
/edit ID instruction: change a saved item
/delete ID: remove an item (the Drive file goes to trash and the reminder is cancelled)
exit (or /cancel): drop a question I'm waiting on, without saving anything`;

// ---------- entry point ----------

export default {
  async fetch(request, env, ctx) {
    if (request.method !== 'POST') {
      return new Response('task-capture-bot is running', { status: 200 });
    }
    let update;
    try {
      update = await request.json();
    } catch {
      return new Response('bad request', { status: 400 });
    }
    // Answer Telegram immediately; do the work in the background.
    ctx.waitUntil(processUpdate(env, update).catch((err) => console.error(err)));
    return new Response('ok');
  },
};

async function processUpdate(env, update) {
  await ensureSchema(env);
  const msg = update.message;
  console.log('[update]', update.update_id, 'has message:', !!msg, 'from:', msg?.from?.id, 'expected owner set:', !!env.TELEGRAM_USER_ID);
  // Only the owner can use the bot. Everyone else is ignored silently.
  if (!msg || !msg.from || String(msg.from.id) !== String(env.TELEGRAM_USER_ID)) {
    console.log('[update] ignored: not the owner or not a message');
    return;
  }

  // Ignore duplicate Telegram deliveries.
  const seen = await db(env)
    .prepare('INSERT OR IGNORE INTO processed_updates (update_id, seen_at) VALUES (?, ?)')
    .bind(update.update_id, Date.now())
    .run();
  if (seen.meta.changes === 0) {
    console.log('[update] duplicate, skipped');
    return;
  }

  try {
    console.log('[update] handling message:', String(msg.text || '').slice(0, 80));
    await handleMessage(env, msg);
    console.log('[update] done');
  } catch (err) {
    console.error('[update] failed at:', err.stack || err);
    await send(env, msg.chat.id, `⚠️ Something went wrong: ${String(err.message).slice(0, 300)}`).catch(() => {});
  }
}

// ---------- storage ----------

function db(env) {
  return env['task-capture-binding'];
}

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await db(env).batch([
    db(env).prepare('CREATE TABLE IF NOT EXISTS processed_updates (update_id INTEGER PRIMARY KEY, seen_at INTEGER)'),
    db(env).prepare('CREATE TABLE IF NOT EXISTS folders (category TEXT PRIMARY KEY, folder_id TEXT NOT NULL)'),
    db(env).prepare(
      'CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, category TEXT NOT NULL, title TEXT, data TEXT NOT NULL, drive_file_id TEXT, event_id TEXT, created_at INTEGER)'
    ),
    db(env).prepare(
      'CREATE TABLE IF NOT EXISTS pending (id INTEGER PRIMARY KEY CHECK (id = 1), original TEXT NOT NULL, questions TEXT NOT NULL, expires_at INTEGER NOT NULL)'
    ),
  ]);
  schemaReady = true;
}

// ---------- Telegram ----------

async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Telegram ${method} failed: ${r.status} ${await r.text()}`);
  return r.json();
}

function send(env, chatId, text) {
  return tg(env, 'sendMessage', { chat_id: chatId, text: text.slice(0, 4000) });
}

// ---------- dates (Europe/Brussels) ----------

function brusselsParts(utcMs) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(utcMs))
      .map((x) => [x.type, x.value])
  );
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}

function offsetMinutes(utcMs) {
  const p = brusselsParts(utcMs);
  return (Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - utcMs) / 60000;
}

// Convert a Brussels wall-clock date+time into a UTC timestamp (handles DST).
function localToUtc(dateStr, timeStr) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi] = timeStr.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const off = offsetMinutes(guess);
  let utc = guess - off * 60000;
  const off2 = offsetMinutes(utc);
  if (off2 !== off) utc = guess - off2 * 60000;
  return utc;
}

function todayBrussels() {
  const p = brusselsParts(Date.now());
  return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

function fmtBrussels(utcMs) {
  return new Date(utcMs).toLocaleString('en-GB', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' });
}

// Reminder rule: due at least 2 days after today -> alert the day before; otherwise alert 1 hour before.
// No time given -> 09:00. Calendar event lasts 30 minutes.
function plan(item, today) {
  const dueUtc = localToUtc(item.due_date, item.due_time || '09:00');
  const daysAhead = (Date.parse(item.due_date) - Date.parse(today)) / 86400000;
  const alertUtc = daysAhead >= 2 ? dueUtc - 24 * 3600 * 1000 : dueUtc - 3600 * 1000;
  return { dueUtc, alertUtc, endUtc: alertUtc + 30 * 60000 };
}

// ---------- Claude extraction ----------

const SYSTEM = `You turn a short personal message (English or Spanish) into structured items for a task-capture app. The message is already transcribed text.

INPUT
- A line "Today: YYYY-MM-DD", then the message.
- Optionally: EXISTING_ITEM (a JSON item) and INSTRUCTION (a change to make to it). See "Editing an existing item".

OUTPUT
Return ONLY a JSON object, with no other text:
{"status":"ok"|"clarify","items":[{"category":"To do"|"Ideas"|"Things to study","category_clear":true|false,"title":"...","body":"...","priority":null|"High"|"Medium"|"Low","action":null|"...","due_date":null|"YYYY-MM-DD","due_time":null|"HH:MM","comments":null|"..."}]}

Use these category labels exactly. Do not write questions. The app asks for missing information.

CATEGORIES (decide per item)
- "To do": the user must take an action, such as find, buy, call, book, send, renew or check.
  "Find books about climate change" is To do. "Book the dentist before 20 November" is To do.
- "Things to study": learning or reading about a topic, with no action for the user to take.
  "Study how heat pumps work" is Things to study.
- "Ideas": a thought, proposal or question to explore later, with no action for the user to take.
  "What if the office had a bike library?" is Ideas.
- If you are not sure which category fits, pick the most likely one and set category_clear to false.

FIELDS FOR "To do" ITEMS
- action: the concrete step, as a short phrase from the message, lightly tidied. Use null only if the message does not say what to do.
- due_date and priority are required. If the message does not state them clearly, set them to null. Never invent them.
- priority: "High", "Medium" or "Low".
- due_date: YYYY-MM-DD. If no year is given, use the earliest date on or after Today.
- Resolve relative dates ("tomorrow", "next Friday", "mañana", "el viernes") from Today.
- due_time: 24-hour HH:MM, or null.

FIELDS FOR "Ideas" AND "Things to study" ITEMS
- action, due_date, due_time and priority are null.

STATUS
- "clarify" if any item has category_clear false, or any "To do" item has a null due_date or null priority.
- Otherwise "ok".

GENERAL RULES
- One message can contain several items. Make one item per separate task, idea or topic, each with its own category and category_clear.
- The message may contain speech filler ("eh", "um", "o sea", "bueno"). Remove it.
- Polish the wording, but do not add facts. Write title and body in the language of the message.
- title: a short polished label. body: the fuller text, or "" if the title says it all.
- comments: optional extra detail, or null.
- If the message has nothing to capture (a greeting, empty text, or spam), return {"status":"ok","items":[]}.

EDITING AN EXISTING ITEM
- Apply INSTRUCTION to EXISTING_ITEM. Return exactly one item in "items", keeping every field the instruction does not change. Apply the STATUS rules to the result.

EXAMPLES
Input: Today: 2026-11-10
Message: Find books about climate change
Output: {"status":"clarify","items":[{"category":"To do","category_clear":true,"title":"Find books about climate change","body":"","priority":null,"action":"Find books about climate change","due_date":null,"due_time":null,"comments":null}]}

Input: Today: 2026-11-10
Message: What if the office had a bike library?
Output: {"status":"ok","items":[{"category":"Ideas","category_clear":true,"title":"Office bike library","body":"What if the office had a bike library?","priority":null,"action":null,"due_date":null,"due_time":null,"comments":null}]}

Input: Today: 2026-11-10
Message: Send the invoice to Marta by 15 January 2027 at 10:00. High priority.
Output: {"status":"ok","items":[{"category":"To do","category_clear":true,"title":"Send invoice to Marta","body":"","priority":"High","action":"Send the invoice to Marta","due_date":"2027-01-15","due_time":"10:00","comments":null}]}`;

async function extract(env, text, today, existing) {
  let userContent = `Today (Europe/Brussels): ${today}\n\nMessage:\n${text}`;
  if (existing) {
    userContent += `\n\nExisting item to update:\n${JSON.stringify(existing)}\n\nApply the instruction above to this item. Return exactly one item in "items".`;
  }
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 2000,
      system: SYSTEM,
      messages: [{ role: 'user', content: userContent }],
    }),
  });
  if (!r.ok) throw new Error(`Anthropic ${r.status}: ${await r.text()}`);
  const data = await r.json();
  const raw = data.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const parsed = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
  console.log('[claude] status:', parsed.status, 'items:', (parsed.items || []).length, 'questions:', (parsed.questions || []).length);
  return validate(parsed);
}

// Code-side checks so a "To do" can never be saved without its required fields.
function validate(p) {
  const items = (p.items || []).filter((i) => CATEGORIES.includes(i.category));
  const questions = [];
  for (const i of items) {
    if (i.category !== 'To do') continue;
    if (!i.due_date) questions.push(`When is "${i.title}" due?`);
    if (!i.priority) questions.push(`What priority is "${i.title}" (High, Medium or Low)?`);
    if (!i.action) questions.push(`What is the action for "${i.title}"?`);
  }
  if (p.category_clear === false) {
    questions.push('Which category should this go in: Ideas, To do, or Things to study?');
  }
  // Model-written questions are a fallback only, so they never duplicate the questions above.
  if (!questions.length && p.questions?.length) questions.push(...p.questions);

  const unique = [...new Set(questions)];
  if (p.status === 'clarify' || unique.length) {
    return { status: 'clarify', questions: unique.length ? unique : ['Can you give me more detail?'] };
  }
  return { status: 'ok', items };
}

// ---------- Google (OAuth refresh token, Drive + Calendar) ----------

async function accessToken(env) {
  console.log('[google] secrets present — client id:', !!env.GOOGLE_CLIENT_ID, 'client secret:', !!env.GOOGLE_CLIENT_SECRET, 'refresh token:', !!env.GOOGLE_REFRESH_TOKEN);
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  console.log('[google] token refresh status:', r.status);
  if (!r.ok) throw new Error(`Google token ${r.status}: ${await r.text()}`);
  console.log('[google] access token obtained');
  return (await r.json()).access_token;
}

async function gapi(token, url, opts = {}) {
  const r = await fetch(url, {
    ...opts,
    headers: { authorization: `Bearer ${token}`, ...(opts.headers || {}) },
  });
  if (!r.ok) {
    const err = new Error(`Google ${r.status} ${url.split('?')[0]}: ${await r.text()}`);
    err.status = r.status;
    throw err;
  }
  return r.status === 204 ? null : r.json();
}

// One Drive folder per category, created on first use and remembered in D1.
async function folderId(env, token, category) {
  const row = await db(env).prepare('SELECT folder_id FROM folders WHERE category = ?').bind(category).first();
  if (row) return row.folder_id;
  const f = await gapi(token, `${DRIVE}?fields=id`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: category, mimeType: 'application/vnd.google-apps.folder' }),
  });
  await db(env).prepare('INSERT INTO folders (category, folder_id) VALUES (?, ?)').bind(category, f.id).run();
  return f.id;
}

// One row per item, fields as columns. The title is shown once, as the heading.
const TABLE_COLUMNS = ['Id', 'Category', 'Goal', 'Due date', 'Priority', 'Comments'];

function markdown(item, id) {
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

  return [`# ${item.title}`, '', table, ''].join('\n');
}

function slug(title) {
  return (title || 'item').replace(/[\\/:*?"<>|\r\n]/g, '').trim().slice(0, 60) || 'item';
}

async function uploadFile(token, name, parent, content) {
  const boundary = 'tc' + crypto.randomUUID();
  const meta = JSON.stringify({ name, parents: [parent], mimeType: 'text/markdown' });
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
    `--${boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n${content}\r\n--${boundary}--`;
  const f = await gapi(token, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'POST',
    headers: { 'content-type': `multipart/related; boundary=${boundary}` },
    body,
  });
  return f.id;
}

async function updateFile(token, fileId, content, newParent, oldParent) {
  let url = `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media&fields=id`;
  if (newParent !== oldParent) url += `&addParents=${newParent}&removeParents=${oldParent}`;
  await gapi(token, url, { method: 'PATCH', headers: { 'content-type': 'text/markdown' }, body: content });
}

async function trashFile(token, fileId) {
  await gapi(token, `${DRIVE}/${fileId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });
}

function eventBody(item, id, p) {
  return {
    summary: `[${item.priority}] ${item.title}`,
    description: `${item.action}\n\n${item.body || ''}\n\nTask ID: ${id}`,
    start: { dateTime: new Date(p.alertUtc).toISOString(), timeZone: TZ },
    end: { dateTime: new Date(p.endUtc).toISOString(), timeZone: TZ },
  };
}

async function createEvent(token, body) {
  return (await gapi(token, `${CAL}?fields=id`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })).id;
}

async function deleteEvent(token, eventId) {
  try {
    await gapi(token, `${CAL}/${eventId}`, { method: 'DELETE' });
  } catch (err) {
    if (err.status !== 404 && err.status !== 410) throw err; // already gone is fine
  }
}

// ---------- item lifecycle ----------

function newId() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

async function saveItem(env, token, item, today) {
  const id = newId();
  console.log('[save] start', id, item.category);
  const parent = await folderId(env, token, item.category);
  console.log('[save] folder ok', parent);
  const fileId = await uploadFile(token, `${id} - ${slug(item.title)}.md`, parent, markdown(item, id));
  console.log('[save] drive file ok', fileId);
  let eventId = null;
  let p = null;
  if (item.category === 'To do') {
    p = plan(item, today);
    eventId = await createEvent(token, eventBody(item, id, p));
    console.log('[save] calendar event ok', eventId);
  }
  await db(env)
    .prepare('INSERT INTO items (id, category, title, data, drive_file_id, event_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, item.category, item.title, JSON.stringify(item), fileId, eventId, Date.now())
    .run();
  return { id, item, plan: p };
}

function describe(saved) {
  const i = saved.item;
  let s = `✅ [${saved.id}] ${i.category}: ${i.title}`;
  if (i.category === 'To do') {
    s += `\nDue ${i.due_date}${i.due_time ? ' ' + i.due_time : ' (09:00)'} · ${i.priority} · ${i.action}`;
    s += `\nReminder: ${fmtBrussels(saved.plan.alertUtc)}`;
  }
  if (i.comments) s += `\nNote: ${i.comments}`;
  return s;
}

// ---------- message handling ----------

async function handleMessage(env, msg) {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();

  if (!text) return send(env, chatId, 'Please send text. Voice notes are not supported yet.');
  if (text === '/start' || text === '/help') return send(env, chatId, HELP);
  if (text.startsWith('/delete')) return deleteItem(env, chatId, text);
  if (text.startsWith('/edit')) return editItem(env, chatId, text);
  if (/^(exit|\/cancel)$/i.test(text)) {
    const pend = await db(env).prepare('SELECT expires_at FROM pending WHERE id = 1').first();
    await db(env).prepare('DELETE FROM pending WHERE id = 1').run();
    const live = pend && pend.expires_at > Date.now();
    return send(env, chatId, live ? '🚫 Dropped. Nothing was saved.' : 'There is nothing to drop right now.');
  }
  
  // If a clarification is pending (and not expired), this message is the answer.
  const pend = await db(env).prepare('SELECT original, expires_at FROM pending WHERE id = 1').first();
  let input = text;
  if (pend && pend.expires_at > Date.now()) {
    input = `${pend.original}\n\nClarification from the user: ${text}`;
  }

  const today = todayBrussels();
  const result = await extract(env, input, today);

  if (result.status === 'clarify') {
    await db(env)
      .prepare('INSERT OR REPLACE INTO pending (id, original, questions, expires_at) VALUES (1, ?, ?, ?)')
      .bind(input, JSON.stringify(result.questions), Date.now() + CLARIFY_TTL_MS)
      .run();
    return send(
      env,
      chatId,
      'I need a bit more information:\n' + result.questions.map((q) => `• ${q}`).join('\n') + '\n\nReply with the details in one message, or send "exit" to drop this.'
    );
  }

  await db(env).prepare('DELETE FROM pending WHERE id = 1').run();
  if (!result.items.length) return send(env, chatId, "I couldn't find anything to save. Try rephrasing.");

  const token = await accessToken(env);
  const saved = [];
  for (const item of result.items) saved.push(await saveItem(env, token, item, today));
  return send(env, chatId, saved.map(describe).join('\n\n'));
}

async function findItem(env, id) {
  return db(env).prepare('SELECT * FROM items WHERE id = ?').bind(id).first();
}

async function deleteItem(env, chatId, text) {
  const [, rawId] = text.split(/\s+/);
  const id = (rawId || '').toUpperCase();
  if (!id) return send(env, chatId, 'Usage: /delete ID');
  const row = await findItem(env, id);
  if (!row) return send(env, chatId, `No item with ID ${id}.`);

  const token = await accessToken(env);
  if (row.drive_file_id) await trashFile(token, row.drive_file_id);
  if (row.event_id) await deleteEvent(token, row.event_id);
  await db(env).prepare('DELETE FROM items WHERE id = ?').bind(id).run();
  return send(env, chatId, `🗑️ Deleted [${id}] ${row.title}. The Drive file is in trash and the reminder is cancelled.`);
}

async function editItem(env, chatId, text) {
  const [, rawId, ...rest] = text.split(/\s+/);
  const id = (rawId || '').toUpperCase();
  const instruction = rest.join(' ').trim();
  if (!id || !instruction) return send(env, chatId, 'Usage: /edit ID what to change');
  const row = await findItem(env, id);
  if (!row) return send(env, chatId, `No item with ID ${id}.`);

  const today = todayBrussels();
  const result = await extract(env, instruction, today, JSON.parse(row.data));
  if (result.status === 'clarify') {
    return send(
      env,
      chatId,
      'I need more detail to make that change:\n' + result.questions.map((q) => `• ${q}`).join('\n') + '\n\nSend /edit again with the details.'
    );
  }
  if (result.items.length !== 1) return send(env, chatId, 'That edit did not produce exactly one item. Try a simpler change.');

  const updated = result.items[0];
  const token = await accessToken(env);
  const newParent = await folderId(env, token, updated.category);
  const oldParent = await folderId(env, token, row.category);
  await updateFile(token, row.drive_file_id, markdown(updated, id), newParent, oldParent);

  let eventId = row.event_id;
  let p = null;
  if (updated.category === 'To do') {
    p = plan(updated, today);
    if (eventId) {
      await gapi(token, `${CAL}/${eventId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(eventBody(updated, id, p)),
      });
    } else {
      eventId = await createEvent(token, eventBody(updated, id, p));
    }
  } else if (eventId) {
    await deleteEvent(token, eventId);
    eventId = null;
  }

  await db(env)
    .prepare('UPDATE items SET category = ?, title = ?, data = ?, event_id = ? WHERE id = ?')
    .bind(updated.category, updated.title, JSON.stringify(updated), eventId, id)
    .run();
  return send(env, chatId, '✏️ Updated\n' + describe({ id, item: updated, plan: p }));
}