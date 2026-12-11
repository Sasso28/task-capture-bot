// task-capture-bot: Telegram -> Claude (extraction) -> Google Drive (files) + Google Calendar (reminders); Friday summary cron.
// Bindings and secrets expected on the Worker:
//   D1:      "task-capture-binding"
//   Secrets: TELEGRAM_BOT_TOKEN, TELEGRAM_USER_ID, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
//            GOOGLE_REFRESH_TOKEN, ANTHROPIC_API_KEY, TELEGRAM_WEBHOOK_SECRET
//   TELEGRAM_WEBHOOK_SECRET must match the secret_token passed to Telegram's setWebhook;
//   Telegram sends it back in the X-Telegram-Bot-Api-Secret-Token header on every update.

import { ensureSchema, markProcessed } from './db.js';
import { send } from './telegram.js';
import { handleMessage, sendWeeklySummary } from './commands.js';

export default {
  async fetch(request, env, ctx) {
    if (request.method !== 'POST') {
      return new Response('task-capture-bot is running', { status: 200 });
    }
    // Reject anything that isn't from Telegram before reading the body.
    // With no secret configured, every update is rejected (fail closed).
    if (!hasValidSecret(request, env)) {
      console.log('[update] rejected: missing or wrong webhook secret token');
      return new Response('unauthorized', { status: 401 });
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

  // Cron trigger (wrangler.toml) for the Friday summary. Only the run at 17:00 Brussels sends (see isSummaryTime).
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      ensureSchema(env)
        .then(() => sendWeeklySummary(env))
        .catch((err) => console.error('[summary] failed', err))
    );
  },
};

function hasValidSecret(request, env) {
  const expected = env.TELEGRAM_WEBHOOK_SECRET;
  const given = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
  if (!expected || !given) return false;
  return timingSafeEqual(given, expected);
}

// Constant-time string comparison, so the secret can't be guessed byte by byte from response timing.
function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < y.length; i++) diff |= (x[i] ?? 0) ^ y[i];
  return diff === 0;
}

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
  if (!(await markProcessed(env, update.update_id))) {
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
