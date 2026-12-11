// Voice notes: size limits, download and transcription into text for a capture.

import { downloadFile } from './telegram.js';
import { transcribe } from './transcribe.js';

export const MAX_VOICE_SECONDS = 300;
export const MAX_VOICE_BYTES = 5 * 1024 * 1024;

export function voiceMedia(msg) {
  return msg.voice || msg.audio || null;
}

// Returns { text } to capture, or { reply } to send back instead.
export async function voiceText(env, msg, deps = { downloadFile, transcribe }) {
  const media = voiceMedia(msg);
  if (media.duration > MAX_VOICE_SECONDS || media.file_size > MAX_VOICE_BYTES) {
    return { reply: 'That voice note is too long (max 5 minutes).' };
  }
  const bytes = await deps.downloadFile(env, media.file_id);
  const { text } = await deps.transcribe(env, bytes);
  if (!/[\p{L}\p{N}]/u.test(text)) {
    return { reply: "I couldn't hear anything in that voice note." };
  }
  return { text };
}
