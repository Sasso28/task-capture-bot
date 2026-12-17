import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('study config declares the D1 binding and the daily cron', () => {
  const toml = readFileSync('wrangler.study.toml', 'utf8');
  assert.match(toml, /name = "study-cards"/);
  assert.match(toml, /binding = "study-cards-binding"/);
  assert.match(toml, /crons = \["0 16,17 \* \* \*"\]/);
  assert.doesNotMatch(toml, /\[ai\]/);
});
