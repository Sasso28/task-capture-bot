import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDaily } from '../study/daily.js';
import { buildLinkMessage } from '../study/message.js';

const NOON_SEND = Date.parse('2026-07-15T16:00:00Z'); // 18:00 Brussels
const card = { front: 'Q', back: 'A' };
const q = { question: 'Q?', options: ['a', 'b', 'c', 'd'], answer_index: 0, explanation: 'x' };
const set = { title: 'Doc', cards: Array(10).fill(card), questions: Array(10).fill(q) };

function deps(over = {}) {
  const log = { sent: [], saved: [], used: [] };
  const d = {
    listFiles: async () => [{ id: '1', name: 'a.md', mimeType: 'text/markdown' }],
    fetchSource: async (f) => ({ kind: 'text', title: f.name, text: 'body' }),
    generate: async () => set,
    save: async (row) => log.saved.push(row),
    lastUsed: async () => new Map(),
    markUsed: async (x) => log.used.push(x),
    existing: async () => null,
    pruneBefore: async () => {},
    sendTelegram: async (t) => log.sent.push(t),
    linkFor: (token) => `https://study.example/s/${token}`,
    ...over,
  };
  return { d, log };
}

test('outside 18:00 Brussels nothing happens', async () => {
  const { d, log } = deps();
  assert.equal((await runDaily({}, Date.parse('2026-07-15T15:00:00Z'), d)).status, 'skipped');
  assert.equal(log.sent.length, 0);
});

test('a second run on the same day does not create a second set', async () => {
  const { d, log } = deps({ existing: async () => ({ day: '2026-07-15' }) });
  assert.equal((await runDaily({}, NOON_SEND, d)).status, 'skipped');
  assert.equal(log.saved.length, 0);
});

test('an oversized file is skipped, the next one is used, and the owner is told', async () => {
  const files = [{ id: '1', name: 'big.md' }, { id: '2', name: 'small.md' }];
  const { d, log } = deps({
    listFiles: async () => files,
    fetchSource: async (f) => (f.id === '1' ? { skip: 'over 150,000 characters' } : { kind: 'text', title: 'Small', text: 'x' }),
  });
  assert.equal((await runDaily({}, NOON_SEND, d)).status, 'sent');
  assert.deepEqual(log.used.map((u) => u.fileId), ['1', '2']);
  assert.match(log.sent[0], /big\.md/);
});

test('a blank document is skipped the same way as an oversized one', async () => {
  const files = [{ id: '1', name: 'blank.txt' }, { id: '2', name: 'real.md' }];
  const { d, log } = deps({
    listFiles: async () => files,
    fetchSource: async (f) => (f.id === '1' ? { kind: 'export', title: f.name, text: '  \n ' } : { kind: 'text', title: 'Real', text: 'x' }),
  });
  assert.equal((await runDaily({}, NOON_SEND, d)).status, 'sent');
  assert.match(log.sent[0], /blank\.txt/);
  assert.deepEqual(log.used.map((u) => u.fileId), ['1', '2']);
});

test('an empty folder sends the no-source message and saves nothing', async () => {
  const { d, log } = deps({ listFiles: async () => [] });
  assert.equal((await runDaily({}, NOON_SEND, d)).status, 'nosource');
  assert.match(log.sent[0], /no usable documents/);
  assert.equal(log.saved.length, 0);
});

test('a successful run saves only the hashed token and sends the link', async () => {
  const { d, log } = deps();
  await runDaily({}, NOON_SEND, d);
  assert.match(log.saved[0].token_hash, /^[0-9a-f]{64}$/);
  assert.equal(log.saved[0].payload.includes('token'), false);
  assert.match(log.sent[0], /https:\/\/study\.example\/s\/[A-Za-z0-9_-]{43}/);
});

test('a generation error sends an error message and saves nothing', async () => {
  const { d, log } = deps({ generate: async () => { throw new Error('boom'); } });
  assert.equal((await runDaily({}, NOON_SEND, d)).status, 'failed');
  assert.equal(log.saved.length, 0);
  assert.match(log.sent[0], /Study set failed: boom/);
});

test('the link message stays under 4096 characters', () => {
  const msg = buildLinkMessage('x'.repeat(9000), 'https://study.example/s/abc');
  assert.ok(msg.length < 4096);
  assert.ok(msg.endsWith('https://study.example/s/abc'));
});
