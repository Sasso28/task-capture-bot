import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSetText, validateSet } from '../study/validate-set.js';

const card = { front: 'Q', back: 'A' };
const question = { question: 'Q?', options: ['a', 'b', 'c', 'd'], answer_index: 2, explanation: 'because' };
const good = { title: 'Doc', cards: Array(10).fill(card), questions: Array(10).fill(question) };

test('a complete set validates', () => {
  assert.deepEqual(validateSet(good), { ok: true });
});

test('wrong counts are reported', () => {
  const r = validateSet({ ...good, cards: Array(9).fill(card) });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /10 cards/);
});

test('answer index outside 0-3 or with three options is refused', () => {
  const bad = { ...good, questions: [{ ...question, answer_index: 4 }, ...Array(9).fill(question)] };
  assert.equal(validateSet(bad).ok, false);
  const three = { ...good, questions: [{ ...question, options: ['a', 'b', 'c'] }, ...Array(9).fill(question)] };
  assert.equal(validateSet(three).ok, false);
});

test('fenced JSON with prose around it is parsed', () => {
  const raw = 'Here you go:\n```json\n' + JSON.stringify(good) + '\n```\nThanks';
  assert.deepEqual(parseSetText(raw), good);
});

test('text that is not JSON throws', () => {
  assert.throws(() => parseSetText('no json here'));
});
