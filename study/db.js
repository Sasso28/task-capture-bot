// Study storage: D1 schema and every study query (daily sets, the link-token hash, and files already used).

export async function ensureStudySchema(db) {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS daily_sets (
        day TEXT PRIMARY KEY,
        token_hash TEXT UNIQUE,
        expires_at INTEGER,
        file_id TEXT,
        file_name TEXT,
        title TEXT,
        payload TEXT,
        created_at INTEGER
      )`
    )
    .run();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS files_used (
        file_id TEXT PRIMARY KEY,
        file_name TEXT,
        last_used TEXT
      )`
    )
    .run();
}

export async function getSetForDay(db, day) {
  return db.prepare('SELECT * FROM daily_sets WHERE day = ?').bind(day).first();
}

export async function getSetByHash(db, tokenHash) {
  return db.prepare('SELECT * FROM daily_sets WHERE token_hash = ?').bind(tokenHash).first();
}

export async function insertSet(db, row) {
  await db
    .prepare(
      'INSERT INTO daily_sets (day, token_hash, expires_at, file_id, file_name, title, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(row.day, row.token_hash, row.expires_at, row.file_id, row.file_name, row.title, row.payload, row.created_at)
    .run();
}

// Map of Drive file id to the last Brussels day it was used.
export async function getLastUsed(db) {
  const { results } = await db.prepare('SELECT file_id, last_used FROM files_used').all();
  return new Map(results.map((r) => [r.file_id, r.last_used]));
}

export async function markUsed(db, { fileId, fileName, day }) {
  await db
    .prepare('INSERT OR REPLACE INTO files_used (file_id, file_name, last_used) VALUES (?, ?, ?)')
    .bind(fileId, fileName, day)
    .run();
}

export async function deleteSetsBefore(db, day) {
  await db.prepare('DELETE FROM daily_sets WHERE day < ?').bind(day).run();
}
