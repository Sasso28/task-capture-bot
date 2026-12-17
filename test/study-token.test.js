import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeToken, hashToken, expiresAtUtc, isValidTokenShape } from '../study/token.js';
import { brusselsDate } from '../src/dates.js';

test('token is 43 url-safe characters and differs each call', () => {
  const a = makeToken();
  assert.equal(a.length, 43);
  assert.ok(isValidTokenShape(a));
  assert.notEqual(a, makeToken());
});

test('hash is 64 lowercase hex and does not equal the token', async () => {
  const t = makeToken();
  const h = await hashToken(t);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.notEqual(h, t);
  assert.equal(h, await hashToken(t));
});

test('expiry is midnight Brussels at the end of the day, winter and summer', () => {
  assert.equal(brusselsDate(expiresAtUtc('2026-01-15')), '2026-01-16');
  assert.equal(new Date(expiresAtUtc('2026-01-15')).toISOString(), '2026-01-15T23:00:00.000Z');
  assert.equal(new Date(expiresAtUtc('2026-07-15')).toISOString(), '2026-07-15T22:00:00.000Z');
});

test('shape check rejects short, long and foreign characters', () => {
  assert.equal(isValidTokenShape('abc'), false);
  assert.equal(isValidTokenShape('a'.repeat(43) + '='), false);
  assert.equal(isValidTokenShape('a/'.repeat(21) + 'a'), false);
});
