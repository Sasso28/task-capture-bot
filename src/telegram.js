// Telegram Bot API.

export async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Telegram ${method} failed: ${r.status} ${await r.text()}`);
  return r.json();
}

export function send(env, chatId, text) {
  return tg(env, 'sendMessage', { chat_id: chatId, text: text.slice(0, 4000) });
}
