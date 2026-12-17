// study-cards: daily study set (Drive document -> cards and questions) and the safe link page.

import { accessToken } from '../src/google/auth.js';
import { send } from '../src/telegram.js';
import { runDaily } from './daily.js';
import { isSendHour } from './schedule.js';
import { listStudyFiles, fetchSource } from './drive.js';
import { generateSet } from './generate.js';
import { ensureStudySchema, getSetForDay, insertSet, getLastUsed, markUsed, deleteSetsBefore } from './db.js';

// Wired in the link-page task; until then every request is a plain 404.
async function handleFetch() {
  return new Response('Not found', { status: 404 });
}

// Only the run whose Brussels hour is 18 does work; the other cron run exits before any Google call.
async function runStudy(env) {
  try {
    if (!isSendHour(Date.now())) return;
    const db = env['study-cards-binding'];
    await ensureStudySchema(db);
    const token = await accessToken(env);
    const deps = {
      listFiles: () => listStudyFiles(token, env.STUDY_FOLDER_ID),
      fetchSource: (file) => fetchSource(token, file),
      generate: (source) => generateSet(env, source),
      save: (row) => insertSet(db, row),
      lastUsed: () => getLastUsed(db),
      markUsed: (x) => markUsed(db, x),
      existing: (day) => getSetForDay(db, day),
      pruneBefore: (day) => deleteSetsBefore(db, day),
      sendTelegram: (text) => send(env, env.TELEGRAM_USER_ID, text),
      linkFor: (tok) => `${env.STUDY_BASE_URL}/s/${tok}`,
    };
    const result = await runDaily(env, Date.now(), deps);
    console.log('[study] daily run:', result.status);
  } catch (err) {
    // Never log a link or token; the error message names only the failing step.
    console.error('[study] daily run error:', err.message);
  }
}

export default {
  fetch: handleFetch,
  scheduled(event, env, ctx) {
    ctx.waitUntil(runStudy(env));
  },
};
