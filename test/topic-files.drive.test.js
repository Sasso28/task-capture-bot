import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { appendSection, removeSection, replaceSection } from '../src/topic-files.js';
import { makeEnv } from './fake-d1.js';

// In-memory Drive: stores file contents by ID and answers the calls topic-files makes.
let files;
let nextId;
const realFetch = globalThis.fetch;

beforeEach(() => {
  files = new Map();
  nextId = 1;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const json = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' } });
    if (opts.method === 'POST' && u.includes('/upload/drive/v3/files')) {
      const body = String(opts.body);
      const meta = JSON.parse(body.split('\r\n\r\n')[1].split('\r\n')[0]);
      const content = body.split('Content-Type: text/markdown; charset=UTF-8\r\n\r\n')[1].replace(/\r\n--[^]*$/, '');
      const id = 'F' + nextId++;
      files.set(id, { name: meta.name, parent: meta.parents[0], content });
      return json({ id });
    }
    if (opts.method === 'POST' && u.includes('/drive/v3/files')) {
      return json({ id: 'FOLDER-' + nextId++ });
    }
    if (u.includes('?alt=media')) {
      const id = u.split('/files/')[1].split('?')[0];
      return new Response(files.get(id).content, { status: 200 });
    }
    if (opts.method === 'PATCH' && u.includes('/upload/drive/v3/files/')) {
      const id = u.split('/files/')[1].split('?')[0];
      files.get(id).content = String(opts.body);
      return json({ id });
    }
    if (opts.method === 'PATCH' && u.includes('/drive/v3/files/')) {
      const id = u.split('/files/')[1].split('?')[0];
      files.delete(id); // trashed
      return json({ id });
    }
    return new Response('unexpected ' + u, { status: 500 });
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const section = (id, size) => `## [${id}] Item ${id}\n${'x'.repeat(size)}\n\n`;

test('appends stay in one part until the 50 KB threshold, then start part 2', async () => {
  const env = makeEnv({ folders: { Ideas: 'FOLDER-IDEAS' } });
  const common = { category: 'Ideas', topicKey: 'books climate', displayName: 'Books on climate' };

  const a = await appendSection(env, 'T', { ...common, section: section('AAA111', 20000), itemId: 'AAA111' });
  const b = await appendSection(env, 'T', { ...common, section: section('BBB222', 20000), itemId: 'BBB222' });
  const c = await appendSection(env, 'T', { ...common, section: section('CCC333', 20000), itemId: 'CCC333' });

  assert.equal(a.part, 1);
  assert.equal(b.part, 1);
  assert.equal(c.part, 2);
  assert.equal(a.fileId, b.fileId); // both in part 1

  const part1 = files.get(a.fileId);
  assert.equal(part1.name, 'Books on climate.md');
  assert.match(part1.content, /## \[AAA111\]/);
  assert.match(part1.content, /## \[BBB222\]/);
  assert.doesNotMatch(part1.content, /## \[CCC333\]/);

  const part2 = files.get(c.fileId);
  assert.equal(part2.name, 'Books on climate (2).md');
  assert.match(part2.content, /## \[CCC333\]/);
});

test('an item can be replaced in place and removed by ID', async () => {
  const env = makeEnv({ folders: { Ideas: 'FOLDER-IDEAS' } });
  const common = { category: 'Ideas', topicKey: 'bikes', displayName: 'Bikes' };
  const first = await appendSection(env, 'T', { ...common, section: section('AAA111', 50), itemId: 'AAA111' });
  await appendSection(env, 'T', { ...common, section: section('BBB222', 50), itemId: 'BBB222' });

  await replaceSection(env, 'T', { itemId: 'AAA111', section: '## [AAA111] Changed\nnew text\n\n' });
  assert.match(files.get(first.fileId).content, /## \[AAA111\] Changed/);
  assert.match(files.get(first.fileId).content, /## \[BBB222\]/);

  await removeSection(env, 'T', { itemId: 'AAA111' });
  assert.doesNotMatch(files.get(first.fileId).content, /AAA111/);
  assert.match(files.get(first.fileId).content, /## \[BBB222\]/);
});

test('removing the last item of a part trashes that part file', async () => {
  const env = makeEnv({ folders: { Ideas: 'FOLDER-IDEAS' } });
  const common = { category: 'Ideas', topicKey: 'solo', displayName: 'Solo' };
  const only = await appendSection(env, 'T', { ...common, section: section('ZZZ999', 50), itemId: 'ZZZ999' });
  await removeSection(env, 'T', { itemId: 'ZZZ999' });
  assert.equal(files.has(only.fileId), false);
  assert.equal(env.store.topic_parts.length, 0);
});

test('two writes to the same topic at the same time both survive', async () => {
  const env = makeEnv({ folders: { Ideas: 'FOLDER-IDEAS' } });
  const common = { category: 'Ideas', topicKey: 'race', displayName: 'Race' };
  const [x, y] = await Promise.all([
    appendSection(env, 'T', { ...common, section: section('AAA111', 50), itemId: 'AAA111' }),
    appendSection(env, 'T', { ...common, section: section('BBB222', 50), itemId: 'BBB222' }),
  ]);
  assert.equal(x.fileId, y.fileId);
  const text = files.get(x.fileId).content;
  assert.match(text, /## \[AAA111\]/);
  assert.match(text, /## \[BBB222\]/);
});
