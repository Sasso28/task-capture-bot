import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSendHour, dayKey } from '../study/schedule.js';

test('16:00 UTC is 18:00 Brussels in summer, so it sends', () => {
  assert.equal(isSendHour(Date.parse('2026-07-15T16:00:00Z')), true);
});

test('17:00 UTC is 18:00 Brussels in winter, so it sends', () => {
  assert.equal(isSendHour(Date.parse('2026-01-15T17:00:00Z')), true);
});

test('the other cron run of each season does not send', () => {
  assert.equal(isSendHour(Date.parse('2026-07-15T15:00:00Z')), false);
  assert.equal(isSendHour(Date.parse('2026-01-15T16:00:00Z')), false);
});

test('dayKey uses the Brussels date, not the UTC date', () => {
  assert.equal(dayKey(Date.parse('2026-01-15T23:30:00Z')), '2026-01-16');
});
