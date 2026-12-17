import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensureStudySchema, insertSet, getSetForDay, getSetByHash, markUsed, getLastUsed } from '../study/db.js';

// Minimal D1 stub: stores rows for the statements used by study/db.js.
function stubDb() {
  const sets = [];
  const used = new Map();
  const db = {
    prepare(sql) {
      let a = [];
      return {
        bind(...x) { a = x; return this; },
        async first() {
          if (/FROM daily_sets WHERE day/.test(sql)) return sets.find((r) => r.day === a[0]) ?? null;
          if (/FROM daily_sets WHERE token_hash/.test(sql)) return sets.find((r) => r.token_hash === a[0]) ?? null;
          return null;
        },
        async all() {
          return { results: [...used].map(([file_id, last_used]) => ({ file_id, last_used })) };
        },
        async run() {
          if (/INSERT INTO daily_sets/.test(sql)) sets.push({ day: a[0], token_hash: a[1], expires_at: a[2], file_id: a[3], file_name: a[4], title: a[5], payload: a[6], created_at: a[7] });
          if (/INSERT OR REPLACE INTO files_used/.test(sql)) used.set(a[0], a[2]);
          return { meta: { changes: 1 } };
        },
      };
    },
  };
  return { db, sets, used };
}

test('a saved set is found by its day and by its token hash', async () => {
  const { db } = stubDb();
  await ensureStudySchema(db);
  await insertSet(db, { day: '2026-12-17', token_hash: 'h1', expires_at: 1, file_id: 'f', file_name: 'n', title: 'T', payload: '{}', created_at: 0 });
  assert.equal((await getSetForDay(db, '2026-12-17')).token_hash, 'h1');
  assert.equal((await getSetByHash(db, 'h1')).title, 'T');
  assert.equal(await getSetByHash(db, 'nope'), null);
});

test('marking a file used is visible to getLastUsed', async () => {
  const { db } = stubDb();
  await markUsed(db, { fileId: 'f1', fileName: 'a.md', day: '2026-12-17' });
  assert.equal((await getLastUsed(db)).get('f1'), '2026-12-17');
});
