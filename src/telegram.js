// Telegram Bot API: sending messages and downloading voice files.

export async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Telegram ${method} failed: ${r.status} ${await r.text()}`);
  return r.json();
}

export async function downloadFile(env, fileId) {
  const { result } = await tg(env, 'getFile', { file_id: fileId });
  const r = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${result.file_path}`);
  if (!r.ok) throw new Error(`Telegram file download failed: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

export function send(env, chatId, text) {
  return tg(env, 'sendMessage', { chat_id: chatId, text: text.slice(0, 4000) });
}
