import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate } from '../src/validate.js';

const idea = (extra = {}) => ({
  category: 'Ideas', category_clear: true, title: 'Office bike library', body: '', priority: null,
  action: null, due_date: null, due_time: null, comments: null, topic: 'bikes', ...extra,
});

test('asks which category when an item has category_clear false', () => {
  const result = validate({ status: 'clarify', items: [idea({ category_clear: false })] });
  assert.equal(result.status, 'clarify');
  assert.deepEqual(result.questions, [
    'Which category should "Office bike library" go in: Ideas, To do, Things to study, or Goals?',
  ]);
});

test('asks once per unclear item when several items are unclear', () => {
  const result = validate({
    status: 'clarify',
    items: [idea({ category_clear: false }), idea({ title: 'Learn Rust', category_clear: false })],
  });
  assert.equal(result.questions.length, 2);
  assert.match(result.questions[1], /"Learn Rust"/);
});

test('still honours a top-level category_clear false', () => {
  const result = validate({ status: 'clarify', category_clear: false, items: [idea()] });
  assert.deepEqual(result.questions, ['Which category should this go in: Ideas, To do, Things to study, or Goals?']);
});

test('a clear idea is saved without questions', () => {
  const result = validate({ status: 'ok', items: [idea()] });
  assert.equal(result.status, 'ok');
  assert.equal(result.items.length, 1);
});
