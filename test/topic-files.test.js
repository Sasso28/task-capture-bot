import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSections, renderFile, sectionId, ensureBlankLine, bytes } from '../src/topic-files.js';

const A = '## [AAA111] First\n- Due: 2027-01-15\n\n';
const B = '## [BBB222] Second\nSome body\n\n';

test('parseSections splits a file into header and sections', () => {
  const text = '# Topic\n\n' + A + B;
  const { header, sections } = parseSections(text);
  assert.equal(header, '# Topic\n\n');
  assert.equal(sections.length, 2);
  assert.equal(sectionId(sections[0]), 'AAA111');
  assert.equal(sectionId(sections[1]), 'BBB222');
});

test('renderFile reproduces the original text', () => {
  const text = '# Topic\n\n' + A + B;
  const { header, sections } = parseSections(text);
  assert.equal(renderFile(header, sections), text);
});

test('removing a section keeps the others intact', () => {
  const { header, sections } = parseSections('# Topic\n\n' + A + B);
  const kept = sections.filter((s) => sectionId(s) !== 'AAA111');
  assert.equal(renderFile(header, kept), '# Topic\n\n' + B);
});

test('ensureBlankLine makes a section end with one blank line', () => {
  assert.equal(ensureBlankLine('## [X] t\nbody'), '## [X] t\nbody\n\n');
  assert.equal(ensureBlankLine('## [X] t\nbody\n\n'), '## [X] t\nbody\n\n');
});

test('bytes counts UTF-8 bytes, not characters', () => {
  assert.equal(bytes('ñ'), 2);
});
