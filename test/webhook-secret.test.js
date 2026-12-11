import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

const SECRET = 'correct-horse-battery-staple';
const env = { TELEGRAM_WEBHOOK_SECRET: SECRET, TELEGRAM_USER_ID: '42' };

function post(headers = {}) {
  return new Request('https://bot.example/', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ update_id: 1, message: { from: { id: 42 }, chat: { id: 42 }, text: 'hi' } }),
  });
}

function fakeCtx() {
  const ctx = { scheduled: 0, waitUntil(p) { ctx.scheduled++; p.catch(() => {}); } };
  return ctx;
}

test('a POST without the secret token header is rejected and not processed', async () => {
  const ctx = fakeCtx();
  const res = await worker.fetch(post(), env, ctx);
  assert.equal(res.status, 401);
  assert.equal(ctx.scheduled, 0);
});

test('a POST with a wrong secret token is rejected and not processed', async () => {
  const ctx = fakeCtx();
  const res = await worker.fetch(post({ 'X-Telegram-Bot-Api-Secret-Token': 'wrong' }), env, ctx);
  assert.equal(res.status, 401);
  assert.equal(ctx.scheduled, 0);
});

test('every POST is rejected when no webhook secret is configured', async () => {
  const ctx = fakeCtx();
  const res = await worker.fetch(post({ 'X-Telegram-Bot-Api-Secret-Token': '' }), { TELEGRAM_USER_ID: '42' }, ctx);
  assert.equal(res.status, 401);
  assert.equal(ctx.scheduled, 0);
});

test('a POST with the right secret token is accepted and processed', async () => {
  const ctx = fakeCtx();
  const res = await worker.fetch(post({ 'X-Telegram-Bot-Api-Secret-Token': SECRET }), env, ctx);
  assert.equal(res.status, 200);
  assert.equal(ctx.scheduled, 1);
});
