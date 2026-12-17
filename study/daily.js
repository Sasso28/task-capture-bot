// Daily study run: pick a document, make the set, save its hashed link token, and send the link. I/O comes in through deps.

import { isSendHour, dayKey } from './schedule.js';
import { pickFile } from './pick.js';
import { isUsableText } from './limits.js';
import { makeToken, hashToken, expiresAtUtc } from './token.js';
import { buildLinkMessage } from './message.js';
import { brusselsDate } from '../src/dates.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 30;

export async function runDaily(env, nowUtc, deps) {
  if (!isSendHour(nowUtc)) return { status: 'skipped' };
  const day = dayKey(nowUtc);
  if (await deps.existing(day)) return { status: 'skipped' };

  const files = await deps.listFiles();
  const lastUsed = await deps.lastUsed();
  const skip = new Set();
  const notes = [];
  let picked = null;
  let source = null;

  // Try files in rotation order until one can be read. A skipped file is marked used for today.
  for (;;) {
    const file = pickFile(files, lastUsed, skip);
    if (!file) break;
    let src = await deps.fetchSource(file);
    if (!src.skip && src.kind !== 'pdf' && !isUsableText(src.text)) src = { skip: 'no readable text' };
    if (src.skip) {
      skip.add(file.id);
      notes.push(`${file.name} (${src.skip})`);
      await deps.markUsed({ fileId: file.id, fileName: file.name, day });
      continue;
    }
    picked = file;
    source = src;
    break;
  }

  if (notes.length) await deps.sendTelegram(`Skipped today: ${notes.join('; ')}`);
  if (!picked) {
    await deps.sendTelegram('Study folder has no usable documents today.');
    return { status: 'nosource' };
  }

  let set;
  try {
    set = await deps.generate(source);
  } catch (err) {
    // The file is not marked used, so the next 18:00 run tries it again.
    await deps.sendTelegram(`⚠️ Study set failed: ${err.message}`);
    return { status: 'failed' };
  }

  // The raw token goes only to linkFor and the message; storage gets its hash.
  const token = makeToken();
  await deps.save({
    day,
    token_hash: await hashToken(token),
    expires_at: expiresAtUtc(day),
    file_id: picked.id,
    file_name: picked.name,
    title: set.title,
    payload: JSON.stringify(set),
    created_at: nowUtc,
  });
  await deps.markUsed({ fileId: picked.id, fileName: picked.name, day });
  await deps.sendTelegram(buildLinkMessage(set.title, deps.linkFor(token)));
  await deps.pruneBefore(brusselsDate(nowUtc - KEEP_DAYS * DAY_MS));
  return { status: 'sent' };
}
