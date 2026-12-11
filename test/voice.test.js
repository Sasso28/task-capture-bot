import { test } from 'node:test';
import assert from 'node:assert/strict';
import { voiceMedia, voiceText } from '../src/voice.js';
import { transcribe, whisperInput } from '../src/transcribe.js';
import { buildUserContent, extract } from '../src/extract.js';
import { voicePrefix } from '../src/format.js';
import { WHISPER_HINT, WHISPER_MODEL } from '../src/prompt.js';

const deps = (text) => ({ downloadFile: async () => new Uint8Array([1, 2, 3]), transcribe: async () => ({ text }) });

test('voiceMedia finds voice notes and audio files only', () => {
  assert.ok(voiceMedia({ voice: { file_id: 'a' } }));
  assert.ok(voiceMedia({ audio: { file_id: 'b' } }));
  assert.equal(voiceMedia({ text: 'hi' }), null);
});

test('voiceText refuses notes over 5 minutes without downloading', async () => {
  let downloaded = false;
  const res = await voiceText({}, { voice: { file_id: 'a', duration: 301 } }, { ...deps('x'), downloadFile: async () => { downloaded = true; } });
  assert.match(res.reply, /too long/);
  assert.equal(downloaded, false);
});

test('voiceText says so when nothing was heard', async () => {
  const res = await voiceText({}, { voice: { file_id: 'a', duration: 3 } }, deps(' ... '));
  assert.match(res.reply, /couldn't hear/);
});

test('voiceText returns the transcript', async () => {
  const res = await voiceText({}, { voice: { file_id: 'a', duration: 3 } }, deps('Buy milk tomorrow'));
  assert.deepEqual(res, { text: 'Buy milk tomorrow' });
});

test('Whisper gets the hint and keeps language on auto-detect', async () => {
  const input = whisperInput(new Uint8Array([104, 105]));
  assert.equal(input.audio, 'aGk=');
  assert.equal(input.initial_prompt, WHISPER_HINT);
  assert.equal(input.vad_filter, true);
  assert.equal('language' in input, false);

  let call;
  const env = { AI: { run: async (model, args) => { call = { model, args }; return { text: ' hello ', transcription_info: { language: 'en' } }; } } };
  assert.deepEqual(await transcribe(env, new Uint8Array([1])), { text: 'hello', language: 'en' });
  assert.equal(call.model, WHISPER_MODEL);
  assert.match(WHISPER_HINT, /non-native/);
});

test('only voice captures tell Claude the message is a transcript', () => {
  assert.match(buildUserContent('hi', '2026-12-11', undefined, {}, [], { voice: true }), /SOURCE: voice note transcript\n\nMessage:\nhi/);
  assert.doesNotMatch(buildUserContent('hi', '2026-12-11'), /SOURCE/);
});

function fakeClaude(reply) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: JSON.stringify(reply) }] }) });
  return () => { globalThis.fetch = original; };
}

const idea = { category: 'Ideas', category_clear: true, title: 'Pipeline agent', body: '', priority: null, action: null, due_date: null, due_time: null, comments: null, target_date: null, goal: null, topic: 'agents' };

test('extract returns what Claude understood from a voice note', async () => {
  const restore = fakeClaude({ status: 'ok', understood: ' Build an agent that reads pipeline logs. ', items: [idea] });
  try {
    const res = await extract({}, 'build a agent that reads pipe line lock', '2026-12-11', undefined, {}, [], { voice: true });
    assert.equal(res.status, 'ok');
    assert.equal(res.understood, 'Build an agent that reads pipeline logs.');
    assert.equal(res.items.length, 1);
  } finally {
    restore();
  }
});

test('extract ignores "understood" for typed text', async () => {
  const restore = fakeClaude({ status: 'ok', understood: 'something', items: [idea] });
  try {
    const res = await extract({}, 'Pipeline agent', '2026-12-11');
    assert.equal(res.understood, null);
  } finally {
    restore();
  }
});

test('voice reply shows Understood, or Heard when Claude gave nothing', () => {
  assert.equal(voicePrefix('raw words', 'Clean words.'), '🎙️ Understood: "Clean words."\n\n');
  assert.equal(voicePrefix('raw words', null), '🎙️ Heard: "raw words"\n\n');
});
