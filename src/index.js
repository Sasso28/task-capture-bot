// task-capture-bot: Telegram -> Claude (extraction) -> Google Drive (files) + Google Calendar (reminders)
// Bindings and secrets expected on the Worker:
//   D1:      "task-capture-binding"
//   Secrets: TELEGRAM_BOT_TOKEN, TELEGRAM_USER_ID, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
//            GOOGLE_REFRESH_TOKEN, ANTHROPIC_API_KEY

import { ensureSchema, markProcessed } from './db.js';
import { send } from './telegram.js';
import { handleMessage } from './commands.js';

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
