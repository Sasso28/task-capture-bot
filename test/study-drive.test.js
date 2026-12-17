import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchSource } from '../study/drive.js';
import { PDF_LIMIT } from '../study/limits.js';

// Replaces global fetch for one test and records every URL that was requested.
async function withFetch(handler, fn) {
  const real = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (url, opts) => {
    urls.push(String(url));
    return handler(String(url), opts);
  };
  try {
    return await fn(urls);
  } finally {
    globalThis.fetch = real;
  }
}

const json = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' } });

test('an oversized PDF is refused from its metadata, before the bytes are downloaded', async () => {
  await withFetch(
    (url) => (url.includes('fields=size') ? json({ size: String(PDF_LIMIT + 1) }) : new Response('x'.repeat(10))),
    async (urls) => {
      const r = await fetchSource('tok', { id: 'p1', name: 'big.pdf', mimeType: 'application/pdf' });
      assert.deepEqual(r, { skip: 'over 10 MB' });
      assert.equal(urls.some((u) => u.includes('alt=media')), false, 'media download must not happen');
    }
  );
});

test('a PDF within the limit is downloaded and sent as base64', async () => {
  await withFetch(
    (url) => (url.includes('fields=size') ? json({ size: '3' }) : new Response(new Uint8Array([72, 105, 33]))),
    async () => {
      const r = await fetchSource('tok', { id: 'p2', name: 'small.pdf', mimeType: 'application/pdf' });
      assert.equal(r.kind, 'pdf');
      assert.equal(r.base64, 'SGkh');
    }
  );
});
