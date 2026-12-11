import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sectionMarkdown } from '../src/format.js';

test('a To do section carries its ID, action, due date and priority', () => {
  const md = sectionMarkdown(
    { category: 'To do', title: 'Send invoice', action: 'Send the invoice', due_date: '2027-01-15', due_time: '10:00', priority: 'High', body: '', comments: null },
    'ABC123'
  );
  assert.match(md, /^## \[ABC123\] Send invoice\n/);
  assert.match(md, /- Action: Send the invoice/);
  assert.match(md, /- Due: 2027-01-15 10:00/);
  assert.match(md, /- Priority: High/);
  assert.ok(md.endsWith('\n\n'));
});

test('an Ideas section has its body and no To do fields', () => {
  const md = sectionMarkdown({ category: 'Ideas', title: 'Bike library', body: 'What if the office had one?', comments: null }, 'DEF456');
  assert.match(md, /^## \[DEF456\] Bike library\n/);
  assert.match(md, /What if the office had one\?/);
  assert.doesNotMatch(md, /Priority/);
});

test('a done to-do keeps its event title with a ✅ in front', async () => {
  const { eventSummary } = await import('../src/format.js');
  const item = { title: 'Send invoice', priority: 'High' };
  assert.equal(eventSummary(item), '[High] Send invoice');
  assert.equal(eventSummary(item, true), '✅ [High] Send invoice');
});
