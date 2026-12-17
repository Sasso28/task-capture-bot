import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderPage, escapeHtml, SECURITY_HEADERS, handleLinkRequest } from '../study/page.js';
import { makeToken, hashToken } from '../study/token.js';

const set = {
  title: '<img src=x onerror=alert(1)>',
  cards: [{ front: 'What & why?', back: '"yes"' }],
  questions: [{ question: 'Q?', options: ['a', 'b', 'c', 'd'], answer_index: 1, explanation: 'e' }],
};

test('every user-visible string is escaped', () => {
  const html = renderPage(set);
  assert.equal(html.includes('<img src=x'), false);
  assert.match(html, /&lt;img src=x/);
  assert.match(html, /What &amp; why\?/);
});

test('escapeHtml covers the five special characters', () => {
  assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
});

test('page makes no external requests and carries no ids or tokens', () => {
  const html = renderPage(set);
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /file_id|drive\.google/);
});

test('security headers are exactly the agreed set', () => {
  assert.equal(SECURITY_HEADERS['Referrer-Policy'], 'no-referrer');
  assert.equal(SECURITY_HEADERS['X-Frame-Options'], 'DENY');
  assert.equal(SECURITY_HEADERS['Cache-Control'], 'no-store, private');
  assert.match(SECURITY_HEADERS['Content-Security-Policy'], /connect-src 'none'/);
});

// Stub for the one query the handler makes: SELECT ... FROM daily_sets WHERE token_hash = ?
function rowDb(rows) {
  return {
    prepare() {
      let hash;
      return {
        bind(h) { hash = h; return this; },
        async first() { return rows.find((r) => r.token_hash === hash) ?? null; },
      };
    },
  };
}

const NOT_FOUND_BODY = 'Not found';
const req = (path, method = 'GET') => new Request(`https://study.example${path}`, { method });

test('a valid, unexpired link returns the page with the security headers', async () => {
  const token = makeToken();
  const env = { 'study-cards-binding': rowDb([{ token_hash: await hashToken(token), expires_at: Date.now() + 60000, payload: JSON.stringify(set) }]) };
  const res = await handleLinkRequest(req(`/s/${token}`), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
  assert.match(await res.text(), /What &amp; why/);
});

test('malformed, unknown, expired and wrong-method requests all get the same 404', async () => {
  const token = makeToken();
  const env = { 'study-cards-binding': rowDb([{ token_hash: await hashToken(token), expires_at: Date.now() - 1, payload: JSON.stringify(set) }]) };
  const cases = [
    req('/s/short'),
    req(`/s/${makeToken()}`),
    req(`/s/${token}`),
    req(`/s/${token}`, 'POST'),
    req('/'),
  ];
  for (const r of cases) {
    const res = await handleLinkRequest(r, env);
    assert.equal(res.status, 404);
    assert.equal(await res.text(), NOT_FOUND_BODY);
    assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
  }
});
