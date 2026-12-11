// D1 storage: schema plus every query the bot runs.

import { brusselsDate } from './dates.js';

export function db(env) {
  return env['task-capture-binding'];
}

let schemaReady = false;
export async function ensureSchema(env) {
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
  await db(env).batch([
    db(env).prepare(
      'CREATE TABLE IF NOT EXISTS topic_parts (category TEXT NOT NULL, topic_key TEXT NOT NULL, part INTEGER NOT NULL, display_name TEXT NOT NULL, drive_file_id TEXT NOT NULL, item_count INTEGER NOT NULL DEFAULT 0, size_bytes INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (category, topic_key, part))'
    ),
    db(env).prepare('CREATE TABLE IF NOT EXISTS item_locations (item_id TEXT PRIMARY KEY, category TEXT NOT NULL, topic_key TEXT NOT NULL, part INTEGER NOT NULL)'),
    db(env).prepare('CREATE TABLE IF NOT EXISTS topic_locks (topic_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)'),
  ]);
  // Status columns came later: add them to an items table created before they existed.
  const cols = ((await db(env).prepare('PRAGMA table_info(items)').all()).results || []).map((c) => c.name);
  const adds = [];
  if (!cols.includes('status')) adds.push(db(env).prepare("ALTER TABLE items ADD COLUMN status TEXT NOT NULL DEFAULT 'open'"));
  if (!cols.includes('done_at')) adds.push(db(env).prepare('ALTER TABLE items ADD COLUMN done_at TEXT'));
  if (adds.length) await db(env).batch(adds);
  if (cols.includes('done')) await migrateDoneColumn(env);
  await ensureGoalColumn(env);
  schemaReady = true;
}

// The first deployed version kept done-ness in items.done (0/1) with done_at in milliseconds.
// Moves each done row to status 'done' with a Brussels done_at date, then clears done so it runs once per row.
// items.done is left in place, unused, because D1 cannot drop a column cheaply.
export async function migrateDoneColumn(env) {
  const rows = (await db(env).prepare('SELECT id, done_at FROM items WHERE done = 1').all()).results || [];
  for (const r of rows) {
    const doneAt = typeof r.done_at === 'number' ? brusselsDate(r.done_at) : r.done_at || null;
    await db(env).prepare("UPDATE items SET status = 'done', done_at = ?, done = 0 WHERE id = ?").bind(doneAt, r.id).run();
  }
  return rows.length;
}

// Items saved before Goals have no goal_id column. Adds it once; existing rows stay unlinked.
async function ensureGoalColumn(env) {
  const cols = (await db(env).prepare('PRAGMA table_info(items)').all()).results || [];
  if (!cols.some((c) => c.name === 'goal_id')) {
    await db(env).prepare('ALTER TABLE items ADD COLUMN goal_id TEXT').run();
  }
  await db(env).prepare('CREATE INDEX IF NOT EXISTS items_goal_id ON items (goal_id)').run();
}

// ---------- processed_updates ----------

// Returns true the first time an update_id is seen, false for a duplicate delivery.
export async function markProcessed(env, updateId) {
  const res = await db(env)
    .prepare('INSERT OR IGNORE INTO processed_updates (update_id, seen_at) VALUES (?, ?)')
    .bind(updateId, Date.now())
    .run();
  return res.meta.changes > 0;
}

// ---------- folders ----------

export async function getFolder(env, category) {
  const row = await db(env).prepare('SELECT folder_id FROM folders WHERE category = ?').bind(category).first();
  return row ? row.folder_id : null;
}

export async function insertFolder(env, category, folderId) {
  await db(env).prepare('INSERT INTO folders (category, folder_id) VALUES (?, ?)').bind(category, folderId).run();
}

// ---------- items ----------

export async function findItem(env, id) {
  return db(env).prepare('SELECT * FROM items WHERE id = ?').bind(id).first();
}

export async function insertItem(env, { id, item, fileId, eventId }) {
  await db(env)
    .prepare('INSERT INTO items (id, category, title, data, drive_file_id, event_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, item.category, item.title, JSON.stringify(item), fileId, eventId, Date.now())
    .run();
}

export async function updateItemRow(env, { id, item, eventId }) {
  await db(env)
    .prepare('UPDATE items SET category = ?, title = ?, data = ?, event_id = ? WHERE id = ?')
    .bind(item.category, item.title, JSON.stringify(item), eventId, id)
    .run();
}

// status: 'open' or 'done'. doneAt: Brussels date (YYYY-MM-DD) when done, else null.
export async function updateItemStatus(env, { id, status, doneAt, eventId }) {
  await db(env)
    .prepare('UPDATE items SET status = ?, done_at = ?, event_id = ? WHERE id = ?')
    .bind(status, doneAt, eventId, id)
    .run();
}

// Every item with its topic name and the Drive file holding it, for /list, /search, /recap, /overdue, /topic and /week.
// A personal bot holds few enough items to filter in memory.
export async function listItemsWithTopics(env) {
  const res = await db(env)
    .prepare(
      'SELECT items.id, items.category, items.title, items.data, items.status, items.done_at, items.created_at, topic_parts.display_name AS topic, COALESCE(own_part.drive_file_id, items.drive_file_id) AS drive_file_id FROM items LEFT JOIN item_locations ON item_locations.item_id = items.id LEFT JOIN topic_parts ON topic_parts.category = item_locations.category AND topic_parts.topic_key = item_locations.topic_key AND topic_parts.part = 1 LEFT JOIN topic_parts AS own_part ON own_part.category = item_locations.category AND own_part.topic_key = item_locations.topic_key AND own_part.part = item_locations.part'
    )
    .all();
  return res.results || [];
}

export async function deleteItemRow(env, id) {
  await db(env).prepare('DELETE FROM items WHERE id = ?').bind(id).run();
}

// ---------- goals ----------

// Goals not marked done, oldest first.
export async function listActiveGoals(env) {
  const res = await db(env)
    .prepare("SELECT * FROM items WHERE category = 'Goals' AND COALESCE(status, 'open') != 'done' ORDER BY created_at")
    .all();
  return res.results || [];
}

// Items linked to one goal, oldest first.
export async function listLinkedItems(env, goalId) {
  const res = await db(env).prepare('SELECT * FROM items WHERE goal_id = ? ORDER BY created_at').bind(goalId).all();
  return res.results || [];
}

// goalId null unlinks. The item's JSON keeps the same link, so edits and Drive sections see it.
export async function setGoalLink(env, id, goalId, data) {
  await db(env).prepare('UPDATE items SET goal_id = ?, data = ? WHERE id = ?').bind(goalId, JSON.stringify(data), id).run();
}

// Unlinks every item from a goal that is being deleted.
export async function unlinkAll(env, goalId) {
  const linked = await listLinkedItems(env, goalId);
  for (const r of linked) {
    const data = JSON.parse(r.data);
    delete data.goal;
    await setGoalLink(env, r.id, null, data);
  }
  return linked;
}

// Saves a goal's manual progress (0 to 100) in its JSON.
export async function setItemData(env, id, data) {
  await db(env).prepare('UPDATE items SET data = ? WHERE id = ?').bind(JSON.stringify(data), id).run();
}

// ---------- pending clarification (single row, id = 1) ----------

export async function getPending(env) {
  return db(env).prepare('SELECT original, questions, expires_at FROM pending WHERE id = 1').first();
}

export async function setPending(env, original, questions, expiresAt) {
  await db(env)
    .prepare('INSERT OR REPLACE INTO pending (id, original, questions, expires_at) VALUES (1, ?, ?, ?)')
    .bind(original, JSON.stringify(questions), expiresAt)
    .run();
}

export async function clearPending(env) {
  await db(env).prepare('DELETE FROM pending WHERE id = 1').run();
}

// ---------- topic_parts (one row per Drive topic file part) ----------

export async function listPartsByCategory(env, category) {
  const res = await db(env).prepare('SELECT * FROM topic_parts WHERE category = ? ORDER BY topic_key, part').bind(category).all();
  return res.results || [];
}

// For the extraction prompt: one entry per topic (part 1 carries the display name).
export async function listTopicNames(env) {
  const res = await db(env).prepare('SELECT category, topic_key, display_name FROM topic_parts WHERE part = 1 ORDER BY category, topic_key').all();
  return res.results || [];
}

export async function upsertPart(env, { category, topicKey, part, displayName, fileId, itemCount, sizeBytes }) {
  await db(env)
    .prepare('INSERT OR REPLACE INTO topic_parts (category, topic_key, part, display_name, drive_file_id, item_count, size_bytes) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(category, topicKey, part, displayName, fileId, itemCount, sizeBytes)
    .run();
}

export async function deletePart(env, category, topicKey, part) {
  await db(env).prepare('DELETE FROM topic_parts WHERE category = ? AND topic_key = ? AND part = ?').bind(category, topicKey, part).run();
}

// ---------- item_locations (which topic part holds each item) ----------

export async function getItemLocation(env, itemId) {
  return db(env).prepare('SELECT * FROM item_locations WHERE item_id = ?').bind(itemId).first();
}

export async function setItemLocation(env, { itemId, category, topicKey, part }) {
  await db(env)
    .prepare('INSERT OR REPLACE INTO item_locations (item_id, category, topic_key, part) VALUES (?, ?, ?, ?)')
    .bind(itemId, category, topicKey, part)
    .run();
}

export async function deleteItemLocation(env, itemId) {
  await db(env).prepare('DELETE FROM item_locations WHERE item_id = ?').bind(itemId).run();
}

// ---------- topic_locks (serializes writes to one topic) ----------

// Returns a token when the lock was taken, or null when another write holds it.
export async function acquireLock(env, topicId, ttlMs = 30000) {
  const now = Date.now();
  await db(env).prepare('DELETE FROM topic_locks WHERE topic_id = ? AND expires_at < ?').bind(topicId, now).run();
  const token = now + ttlMs;
  const res = await db(env)
    .prepare('INSERT OR IGNORE INTO topic_locks (topic_id, expires_at) VALUES (?, ?)')
    .bind(topicId, token)
    .run();
  return res.meta.changes > 0 ? token : null;
}

export async function releaseLock(env, topicId, token) {
  await db(env).prepare('DELETE FROM topic_locks WHERE topic_id = ? AND expires_at = ?').bind(topicId, token).run();
}
