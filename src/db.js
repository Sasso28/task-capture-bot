// D1 storage: schema plus every query the bot runs.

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
  schemaReady = true;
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

export async function deleteItemRow(env, id) {
  await db(env).prepare('DELETE FROM items WHERE id = ?').bind(id).run();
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
