// Speech-to-text for voice notes: Whisper on Cloudflare Workers AI (binding AI).

import { WHISPER_MODEL, WHISPER_HINT } from './prompt.js';

export function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  }
  return btoa(binary);
}

// Language stays on auto-detect so Spanish notes still work; the hint steers word choice.
export function whisperInput(bytes) {
  return { audio: toBase64(bytes), vad_filter: true, initial_prompt: WHISPER_HINT };
}

export async function transcribe(env, bytes) {
  const result = await env.AI.run(WHISPER_MODEL, whisperInput(bytes));
  return {
    text: (result.text ?? '').trim(),
    language: result.transcription_info?.language ?? null,
  };
}
