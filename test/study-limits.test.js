import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readKind, checkSize, isUsableText, TEXT_LIMIT, PDF_LIMIT } from '../study/limits.js';

test('kind follows the mime type', () => {
  assert.equal(readKind('application/vnd.google-apps.document'), 'export');
  assert.equal(readKind('application/pdf'), 'pdf');
  assert.equal(readKind('text/html'), 'text');
});

test('text over the character limit is refused, at the limit is allowed', () => {
  assert.deepEqual(checkSize('text', TEXT_LIMIT), { ok: true });
  assert.equal(checkSize('text', TEXT_LIMIT + 1).ok, false);
  assert.equal(checkSize('export', TEXT_LIMIT + 1).ok, false);
});

test('pdf over 10 MB is refused', () => {
  assert.equal(checkSize('pdf', PDF_LIMIT).ok, true);
  assert.equal(checkSize('pdf', PDF_LIMIT + 1).ok, false);
});

test('blank text is not usable', () => {
  assert.equal(isUsableText('  \n\t '), false);
  assert.equal(isUsableText('x'), true);
});
