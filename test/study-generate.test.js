import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRequestBody, generateSet } from '../study/generate.js';
import { STUDY_MODEL } from '../study/prompt.js';

const card = { front: 'Q', back: 'A' };
const question = { question: 'Q?', options: ['a', 'b', 'c', 'd'], answer_index: 0, explanation: 'x' };
const good = { title: 'Doc', cards: Array(10).fill(card), questions: Array(10).fill(question) };
const reply = (text) => new Response(JSON.stringify({ content: [{ type: 'text', text }] }), { status: 200 });

test('pdf source goes as a base64 document block', () => {
  const body = buildRequestBody({ kind: 'pdf', title: 'T', base64: 'AAA' });
  assert.equal(body.model, STUDY_MODEL);
  assert.equal(body.messages[0].content[0].type, 'document');
  assert.equal(body.messages[0].content[0].source.media_type, 'application/pdf');
});

test('a valid reply is returned as the set', async () => {
  const fetchFn = async () => reply(JSON.stringify(good));
  const set = await generateSet({ ANTHROPIC_API_KEY: 'k' }, { kind: 'text', title: 'T', text: 'x' }, fetchFn);
  assert.equal(set.cards.length, 10);
});

test('one bad reply is retried, then a second bad reply throws', async () => {
  let calls = 0;
  const fetchFn = async () => { calls++; return reply('not json'); };
  await assert.rejects(generateSet({ ANTHROPIC_API_KEY: 'k' }, { kind: 'text', title: 'T', text: 'x' }, fetchFn), /study generation failed/);
  assert.equal(calls, 2);
});
