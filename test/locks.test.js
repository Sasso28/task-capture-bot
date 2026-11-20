import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acquireLock, releaseLock } from '../src/db.js';
import { makeEnv } from './fake-d1.js';

test('a second writer is refused while the first holds the topic lock', async () => {
  const env = makeEnv();
  const first = await acquireLock(env, 'Ideas|x');
  assert.ok(first);
  assert.equal(await acquireLock(env, 'Ideas|x'), null);
});

test('the lock is free again after release', async () => {
  const env = makeEnv();
  const token = await acquireLock(env, 'Ideas|x');
  await releaseLock(env, 'Ideas|x', token);
  assert.ok(await acquireLock(env, 'Ideas|x'));
});

test('an expired lock is taken over', async () => {
  const env = makeEnv();
  assert.ok(await acquireLock(env, 'Ideas|x', -1000)); // already expired
  assert.ok(await acquireLock(env, 'Ideas|x'));
});

test('locks on different topics do not block each other', async () => {
  const env = makeEnv();
  assert.ok(await acquireLock(env, 'Ideas|x'));
  assert.ok(await acquireLock(env, 'Ideas|y'));
});
