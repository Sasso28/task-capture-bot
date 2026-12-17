import { test } from 'node:test';
import assert from 'node:assert/strict';
import { supportedFiles, pickFile } from '../study/pick.js';

const f = (id, name, mimeType = 'text/plain') => ({ id, name, mimeType });

test('keeps only the five supported types', () => {
  const out = supportedFiles([f('1', 'a.png', 'image/png'), f('2', 'b.pdf', 'application/pdf'), f('3', 'c.md', 'text/markdown')]);
  assert.deepEqual(out.map((x) => x.id), ['2', '3']);
});

test('never-used files come first, ordered by name', () => {
  const picked = pickFile([f('2', 'b.md'), f('1', 'a.md')], new Map(), new Set());
  assert.equal(picked.id, '1');
});

test('then the file used longest ago', () => {
  const used = new Map([['1', '2026-03-02'], ['2', '2026-03-01']]);
  assert.equal(pickFile([f('1', 'a.md'), f('2', 'b.md')], used, new Set()).id, '2');
});

test('skipped ids are ignored, and null when nothing is left', () => {
  assert.equal(pickFile([f('1', 'a.md')], new Map(), new Set(['1'])), null);
  assert.equal(pickFile([], new Map(), new Set()), null);
});
