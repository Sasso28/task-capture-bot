import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeKey, sanitizeFileName, partFileName, resolveTopic, MAX_PART_BYTES } from '../src/topics.js';
import { makeEnv } from './fake-d1.js';

test('normalizeKey ignores word order, case and accents', () => {
  assert.equal(normalizeKey('Books climate'), normalizeKey('Climate books'));
  assert.equal(normalizeKey('Mañana'), 'manana');
});

test('sanitizeFileName removes characters Drive rejects', () => {
  assert.equal(sanitizeFileName('a/b:c?*"<>|'), 'a b c');
  assert.equal(sanitizeFileName(''), 'Topic');
});

test('partFileName names part 1 plainly and later parts with a number', () => {
  assert.equal(partFileName('Books', 1), 'Books.md');
  assert.equal(partFileName('Books', 2), 'Books (2).md');
});

test('split threshold is 50 KB', () => {
  assert.equal(MAX_PART_BYTES, 51200);
});

test('resolveTopic reuses an existing topic after normalization', async () => {
  const env = makeEnv({
    topic_parts: [{ category: 'Ideas', topic_key: normalizeKey('Books climate'), part: 1, display_name: 'Books on climate' }],
  });
  const t = await resolveTopic(env, 'Ideas', 'Climate books', 'Some title');
  assert.equal(t.display_name, 'Books on climate');
  assert.equal(t.topic_key, normalizeKey('Books climate'));
});

test('resolveTopic creates a new topic for an unknown name', async () => {
  const env = makeEnv();
  const t = await resolveTopic(env, 'To do', 'Dentist/visits', 'Book dentist');
  assert.equal(t.display_name, 'Dentist visits');
  assert.equal(t.topic_key, normalizeKey('Dentist visits'));
});

test('resolveTopic falls back to the item title when no topic is given', async () => {
  const env = makeEnv();
  const t = await resolveTopic(env, 'To do', '', 'Call the dentist');
  assert.equal(t.display_name, 'Call the dentist');
});

test('a topic in one category is not reused for another', async () => {
  const env = makeEnv({
    topic_parts: [{ category: 'Ideas', topic_key: normalizeKey('Bike library'), part: 1, display_name: 'Bike library' }],
  });
  const t = await resolveTopic(env, 'To do', 'Bike library', 'x');
  assert.equal(t.display_name, 'Bike library');
  const rows = await env['task-capture-binding'].prepare('SELECT * FROM topic_parts WHERE category = ?').bind('To do').all();
  assert.equal(rows.results.length, 0); // resolveTopic only reads; it does not create rows
});
