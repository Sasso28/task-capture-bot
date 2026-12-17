# Daily Study Cards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A second Cloudflare Worker that every day at 18:00 Brussels builds one set of 10 flashcards and 10 multiple-choice questions from one study document in Drive, stores it, and sends the owner a safe link to a page showing it.

**Architecture:** A new entry point `study/index.js` with its own `wrangler.study.toml` and D1 database. It reuses `src/` helpers for Drive auth, Telegram sending, and Brussels dates. Pure helpers (file picking, size checks, token and hash, set validation, prompt building, page rendering) carry no I/O and are unit tested. Each daily run is a function that takes its I/O as injected dependencies so it can be tested without network.

**Tech Stack:** Cloudflare Workers (plain ES modules, no build step, no runtime dependencies), Cloudflare D1, Google Drive v3 API, Telegram Bot API, Anthropic Messages API (`claude-haiku-5-5`), `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-17-daily-study-cards-design.md`

## Global Constraints

- Model: `claude-haiku-5-5`, Messages API endpoint and headers as in `src/extract.js`.
- One study document per day; rotation by oldest `last_used`, never-used files first, ties by name. A skipped file is marked used for the day. After a full cycle the rotation restarts from the oldest.
- Text documents: skip if over 150,000 characters. PDFs: skip if over 10 MB (10 * 1024 * 1024 bytes).
- Each set: exactly 10 cards (`front`, `back`) and exactly 10 questions (`question`, exactly 4 `options`, integer `answer_index` 0-3, `explanation`).
- Link token: 32 random bytes, URL-safe base64. Only the SHA-256 hex hash is stored.
- Link expiry: 00:00 Europe/Brussels at the end of the send day (midnight).
- Daily send at 18:00 Europe/Brussels. Cron: `0 16,17 * * *`. Only the run whose Brussels hour is 18 does work.
- Sets older than 30 days are deleted at the end of each daily run.
- Telegram messages stay under 4096 characters. The link goes only to `TELEGRAM_USER_ID`.
- Page headers, exactly: `Cache-Control: no-store, private`; `Referrer-Policy: no-referrer`; `X-Robots-Tag: noindex, nofollow`; `X-Frame-Options: DENY`; `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'`.
- Unknown, expired or malformed token: the same plain 404 response, same body.
- Every `src` file and `study` file starts with a one-line comment saying what it owns (repo convention).
- Tests: `npm test` runs `test/*.test.js`. Study tests go in `test/study-*.test.js`. No network in tests.

## Review Focus

1. Folder holds no supported files (or only unsupported types): owner gets a Telegram message, no set is saved. Tested in Task 9.
2. Google Doc exports empty or whitespace-only: treated as unusable, next file is tried. Tested in Task 5.
3. Model wraps JSON in code fences or adds prose around it: stripped and parsed; a second bad response is an error, nothing saved. Tested in Task 7.
4. Cron runs twice on a day (16 and 17 UTC both reach hour 18 at different seasons, or a retry): only one set is created for the day. Tested in Task 9.
5. Malformed, expired or near-miss token in the path: same 404, no exception, no token in logs. Tested in Task 11.

---

### Task 1: Scaffolding and config

**Files:**
- Create: `wrangler.study.toml`
- Create: `study/index.js`
- Test: `test/study-config.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces: `study/index.js` default export `{ fetch, scheduled }` (stubs for now; real handlers in Task 11 and Task 9).

- [ ] **Step 1: Write the failing test**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('study config declares the D1 binding and the daily cron', () => {
  const toml = readFileSync('wrangler.study.toml', 'utf8');
  assert.match(toml, /name = "study-cards"/);
  assert.match(toml, /binding = "study-cards-binding"/);
  assert.match(toml, /crons = \["0 16,17 \* \* \*"\]/);
  assert.doesNotMatch(toml, /\[ai\]/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- test/study-config.test.js`
Expected: FAIL, file `wrangler.study.toml` not found.

- [ ] **Step 3: Create `wrangler.study.toml` and the `study/index.js` stub**

`wrangler.study.toml`: `name = "study-cards"`, `main = "study/index.js"`, `compatibility_date` copied from `wrangler.toml`, a D1 block with `binding = "study-cards-binding"` and `database_name = "study-cards-db"` (the `database_id` is filled in after `wrangler d1 create`), and `[triggers] crons = ["0 16,17 * * *"]`. Comment the secrets list from the spec above the file.

`study/index.js`: first line `// study-cards: daily study set (Drive document -> cards and questions) and the safe link page.`, then a default export with `fetch` returning 404 and an empty `scheduled`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- test/study-config.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add wrangler.study.toml study/index.js test/study-config.test.js
git commit -m "scaffold study-cards worker config"
```

---

### Task 2: Link token, hash and expiry

**Files:**
- Create: `study/token.js`
- Test: `test/study-token.test.js`

**Interfaces:**
- Consumes: `localToUtc`, `brusselsDate` from `src/dates.js`.
- Produces:
  - `makeToken(): string` (32 random bytes, base64url, no padding).
  - `hashToken(token: string): Promise<string>` (SHA-256, lowercase hex).
  - `expiresAtUtc(dayStr: string): number` (UTC ms of midnight Brussels at the end of `dayStr`, i.e. 00:00 on the following day; `dayStr` is a `YYYY-MM-DD` string).
  - `isValidTokenShape(token: string): boolean` (exactly 43 chars of `[A-Za-z0-9_-]`).

- [ ] **Step 1: Write the failing tests**

```js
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/study-token.test.js`
Expected: FAIL, module `../study/token.js` not found.

- [ ] **Step 3: Implement the four exports in `study/token.js`**

Use `crypto.getRandomValues(new Uint8Array(32))` and base64url encoding (`btoa` plus `-`/`_` replacement, strip `=`). Hash with `crypto.subtle.digest('SHA-256', ...)` and hex-encode. Expiry: take the day after `dayStr` in UTC, then `localToUtc(nextDay, '00:00')`. The shape check is a regex `^[A-Za-z0-9_-]{43}$`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- test/study-token.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add study/token.js test/study-token.test.js
git commit -m "add study link token, hash and expiry"
```

---

### Task 3: Send-hour guard

**Files:**
- Create: `study/schedule.js`
- Test: `test/study-schedule.test.js`

**Interfaces:**
- Consumes: `localToUtc`, `brusselsDate` from `src/dates.js`.
- Produces:
  - `brusselsHour(utcMs: number): number` (0-23).
  - `isSendHour(utcMs: number): boolean` (true only when Brussels hour is 18).
  - `dayKey(utcMs: number): string` (Brussels `YYYY-MM-DD`, from `brusselsDate`).

- [ ] **Step 1: Write the failing tests**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSendHour, dayKey } from '../study/schedule.js';

test('16:00 UTC is 18:00 Brussels in summer, so it sends', () => {
  assert.equal(isSendHour(Date.parse('2026-07-15T16:00:00Z')), true);
});

test('17:00 UTC is 18:00 Brussels in winter, so it sends', () => {
  assert.equal(isSendHour(Date.parse('2026-01-15T17:00:00Z')), true);
});

test('the other cron run of each season does not send', () => {
  assert.equal(isSendHour(Date.parse('2026-07-15T15:00:00Z')), false);
  assert.equal(isSendHour(Date.parse('2026-01-15T16:00:00Z')), false);
});

test('dayKey uses the Brussels date, not the UTC date', () => {
  assert.equal(dayKey(Date.parse('2026-01-15T23:30:00Z')), '2026-01-16');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/study-schedule.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement the three exports in `study/schedule.js`**

Compute the hour with `Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Brussels', hour: '2-digit', hourCycle: 'h23' })`. `dayKey` delegates to `brusselsDate`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- test/study-schedule.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add study/schedule.js test/study-schedule.test.js
git commit -m "add study send-hour guard"
```

---

### Task 4: Document picking

**Files:**
- Create: `study/pick.js`
- Test: `test/study-pick.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `SUPPORTED_TYPES: string[]` = `['application/vnd.google-apps.document', 'application/pdf', 'text/markdown', 'text/plain', 'text/html']`.
  - `supportedFiles(files: {id, name, mimeType}[]): {id, name, mimeType}[]`.
  - `pickFile(files: {id, name, mimeType}[], lastUsed: Map<string, string>, skip: Set<string>): {id, name, mimeType} | null` (`lastUsed` maps file id to a `YYYY-MM-DD`; `skip` holds ids to ignore today; `null` when nothing is left).

- [ ] **Step 1: Write the failing tests**

```js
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/study-pick.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement the three exports in `study/pick.js`**

`pickFile` filters out skipped ids, sorts by `[lastUsed ?? '', name]` ascending (a missing `lastUsed` sorts as the empty string, so it comes first), and returns the first entry or `null`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- test/study-pick.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add study/pick.js test/study-pick.test.js
git commit -m "add study document picking"
```

---

### Task 5: Reading kind and size limits

**Files:**
- Create: `study/limits.js`
- Test: `test/study-limits.test.js`

**Interfaces:**
- Consumes: `SUPPORTED_TYPES` is not needed here; kind is derived from MIME type.
- Produces:
  - `TEXT_LIMIT = 150000` (characters), `PDF_LIMIT = 10 * 1024 * 1024` (bytes).
  - `readKind(mimeType: string): 'export' | 'pdf' | 'text'` (`application/vnd.google-apps.document` gives `export`; `application/pdf` gives `pdf`; anything else gives `text`).
  - `checkSize(kind: 'export'|'pdf'|'text', size: number): {ok: true} | {ok: false, reason: string}` where `size` is characters for text kinds and bytes for `pdf`. An export is checked as text.
  - `isUsableText(text: string): boolean` (true when `text.trim()` is non-empty).

- [ ] **Step 1: Write the failing tests**

```js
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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/study-limits.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement the five exports in `study/limits.js`**

Each `checkSize` refusal carries a short human reason ("over 150,000 characters" or "over 10 MB") that Task 9 puts in the Telegram message.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- test/study-limits.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add study/limits.js test/study-limits.test.js
git commit -m "add study reading kind and size limits"
```

---

### Task 6: Set validation

**Files:**
- Create: `study/validate-set.js`
- Test: `test/study-validate-set.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `parseSetText(raw: string): object` (strips a surrounding Markdown code fence and any text before the first `{` or after the last `}`, then `JSON.parse`; throws `Error` on failure).
  - `validateSet(set: object): {ok: true} | {ok: false, errors: string[]}`. Checks: `title` non-empty string; `cards` length 10, each with non-empty `front` and `back`; `questions` length 10, each with non-empty `question`, `options` of exactly 4 non-empty strings, integer `answer_index` in 0-3, string `explanation`.

- [ ] **Step 1: Write the failing tests**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSetText, validateSet } from '../study/validate-set.js';

const card = { front: 'Q', back: 'A' };
const question = { question: 'Q?', options: ['a', 'b', 'c', 'd'], answer_index: 2, explanation: 'because' };
const good = { title: 'Doc', cards: Array(10).fill(card), questions: Array(10).fill(question) };

test('a complete set validates', () => {
  assert.deepEqual(validateSet(good), { ok: true });
});

test('wrong counts are reported', () => {
  const r = validateSet({ ...good, cards: Array(9).fill(card) });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /10 cards/);
});

test('answer index outside 0-3 or with three options is refused', () => {
  const bad = { ...good, questions: [{ ...question, answer_index: 4 }, ...Array(9).fill(question)] };
  assert.equal(validateSet(bad).ok, false);
  const three = { ...good, questions: [{ ...question, options: ['a', 'b', 'c'] }, ...Array(9).fill(question)] };
  assert.equal(validateSet(three).ok, false);
});

test('fenced JSON with prose around it is parsed', () => {
  const raw = 'Here you go:\n```json\n' + JSON.stringify(good) + '\n```\nThanks';
  assert.deepEqual(parseSetText(raw), good);
});

test('text that is not JSON throws', () => {
  assert.throws(() => parseSetText('no json here'));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/study-validate-set.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `parseSetText` and `validateSet` in `study/validate-set.js`**

`parseSetText`: take the substring from the first `{` to the last `}` (this drops fences and prose), then `JSON.parse`. `validateSet` collects error strings and returns them all at once.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- test/study-validate-set.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add study/validate-set.js test/study-validate-set.test.js
git commit -m "add study set parsing and validation"
```

---

### Task 7: Prompt and generation request

**Files:**
- Create: `study/prompt.js`
- Create: `study/generate.js`
- Test: `test/study-generate.test.js`

**Interfaces:**
- Consumes: `parseSetText`, `validateSet` from Task 6.
- Produces (`study/prompt.js`):
  - `STUDY_MODEL = 'claude-haiku-5-5'`.
  - `STUDY_SYSTEM_PROMPT: string` (instructs: exactly 10 cards and 10 questions from the document only; questions have exactly 4 options and one correct answer; reply with JSON only using the schema in Task 6; write in the document's language).
  - `buildMessages(source: {kind: 'text', title: string, text: string} | {kind: 'pdf', title: string, base64: string}): object[]` (the single user message: for `text`, a text block; for `pdf`, a `document` block with `source: {type: 'base64', media_type: 'application/pdf', data}`).
- Produces (`study/generate.js`):
  - `buildRequestBody(source): object` = `{ model: STUDY_MODEL, max_tokens: 4000, system: STUDY_SYSTEM_PROMPT, messages: buildMessages(source) }`.
  - `generateSet(env, source, fetchFn = fetch): Promise<object>` (calls the Messages API with `x-api-key: env.ANTHROPIC_API_KEY` and `anthropic-version: 2023-06-01`, parses, validates; on a bad result retries once; throws `Error('study generation failed: ...')` after the second failure).

- [ ] **Step 1: Write the failing tests**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRequestBody, generateSet } from '../study/generate.js';
import { STUDY_MODEL } from '../study/prompt.js';

const card = { front: 'Q', back: 'A' };
const question = { question: 'Q?', options: ['a', 'b', 'c', 'd'], answer_index: 0, explanation: 'x' };
const good = { title: 'Doc', cards: Array(10).fill(card), questions: Array(10).fill(question) };
const reply = (text) => new Response(JSON.stringify({ content: [{ type: 'text', text }] }), { status: 200 });

test('pdf source goes as a base64 document block', () => {
  const body = buildRequestBody({ kind: 'pdf', title: 'T', base64: 'AAA' });
  assert.equal(body.model, STUDY_MODEL);
  assert.equal(body.messages[0].content[0].type, 'document');
  assert.equal(body.messages[0].content[0].source.media_type, 'application/pdf');
});

test('a valid reply is returned as the set', async () => {
  const fetchFn = async () => reply(JSON.stringify(good));
  const set = await generateSet({ ANTHROPIC_API_KEY: 'k' }, { kind: 'text', title: 'T', text: 'x' }, fetchFn);
  assert.equal(set.cards.length, 10);
});

test('one bad reply is retried, then a second bad reply throws', async () => {
  let calls = 0;
  const fetchFn = async () => { calls++; return reply('not json'); };
  await assert.rejects(generateSet({ ANTHROPIC_API_KEY: 'k' }, { kind: 'text', title: 'T', text: 'x' }, fetchFn), /study generation failed/);
  assert.equal(calls, 2);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/study-generate.test.js`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement `study/prompt.js` and `study/generate.js`**

`STUDY_SYSTEM_PROMPT` is the only place model instructions live (repo convention). Write it in plain English, covering the rules listed in the interface. `generateSet` posts to `https://api.anthropic.com/v1/messages`, reads `content[0].text`, runs `parseSetText` then `validateSet`, and retries once. Follow the request and headers pattern in `src/extract.js`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- test/study-generate.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add study/prompt.js study/generate.js test/study-generate.test.js
git commit -m "add study prompt and generation request"
```

---

### Task 8: Study storage

**Files:**
- Create: `study/db.js`
- Test: `test/study-db.test.js`

**Interfaces:**
- Consumes: a D1-like object `db` with `prepare(sql).bind(...).first()/all()/run()`.
- Produces:
  - `ensureStudySchema(db): Promise<void>` creates `daily_sets` and `files_used` exactly as in the spec's Storage section, with `daily_sets(day TEXT PRIMARY KEY, token_hash TEXT UNIQUE, expires_at INTEGER, file_id TEXT, file_name TEXT, title TEXT, payload TEXT, created_at INTEGER)`.
  - `getSetForDay(db, day): Promise<row|null>`.
  - `getSetByHash(db, tokenHash): Promise<row|null>`.
  - `insertSet(db, row): Promise<void>` (row fields as above, `payload` is JSON text).
  - `getLastUsed(db): Promise<Map<string, string>>` (file id to `last_used`).
  - `markUsed(db, {fileId, fileName, day}): Promise<void>`.
  - `deleteSetsBefore(db, day): Promise<void>`.

- [ ] **Step 1: Write the failing tests** (uses a tiny stub that records SQL and rows; no shared bot fake changes)

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensureStudySchema, insertSet, getSetForDay, getSetByHash, markUsed, getLastUsed } from '../study/db.js';

// Minimal D1 stub: stores rows for the three statements used by study/db.js.
function stubDb() {
  const sets = [];
  const used = new Map();
  const db = {
    prepare(sql) {
      let a = [];
      return {
        bind(...x) { a = x; return this; },
        async first() {
          if (/FROM daily_sets WHERE day/.test(sql)) return sets.find((r) => r.day === a[0]) ?? null;
          if (/FROM daily_sets WHERE token_hash/.test(sql)) return sets.find((r) => r.token_hash === a[0]) ?? null;
          return null;
        },
        async all() {
          return { results: [...used].map(([file_id, last_used]) => ({ file_id, last_used })) };
        },
        async run() {
          if (/INSERT INTO daily_sets/.test(sql)) sets.push({ day: a[0], token_hash: a[1], expires_at: a[2], file_id: a[3], file_name: a[4], title: a[5], payload: a[6], created_at: a[7] });
          if (/INSERT OR REPLACE INTO files_used/.test(sql)) used.set(a[0], a[2]);
          return { meta: { changes: 1 } };
        },
      };
    },
  };
  return { db, sets, used };
}

test('a saved set is found by its day and by its token hash', async () => {
  const { db } = stubDb();
  await ensureStudySchema(db);
  await insertSet(db, { day: '2026-12-17', token_hash: 'h1', expires_at: 1, file_id: 'f', file_name: 'n', title: 'T', payload: '{}', created_at: 0 });
  assert.equal((await getSetForDay(db, '2026-12-17')).token_hash, 'h1');
  assert.equal((await getSetByHash(db, 'h1')).title, 'T');
  assert.equal(await getSetByHash(db, 'nope'), null);
});

test('marking a file used is visible to getLastUsed', async () => {
  const { db } = stubDb();
  await markUsed(db, { fileId: 'f1', fileName: 'a.md', day: '2026-12-17' });
  assert.equal((await getLastUsed(db)).get('f1'), '2026-12-17');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/study-db.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `study/db.js`**

Every study SQL statement lives in this file (repo convention). Use `CREATE TABLE IF NOT EXISTS` with the column list above. `getSetForDay` selects by `day`, `getSetByHash` by `token_hash`. `markUsed` uses `INSERT OR REPLACE INTO files_used (file_id, file_name, last_used)`. `deleteSetsBefore` runs `DELETE FROM daily_sets WHERE day < ?`. Keep the statement text matching the regexes used in the test stub.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- test/study-db.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add study/db.js test/study-db.test.js
git commit -m "add study storage"
```

---

### Task 9: Daily run

**Files:**
- Create: `study/daily.js`
- Create: `study/message.js`
- Test: `test/study-daily.test.js`

**Interfaces:**
- Consumes: Tasks 2, 3, 4, 5, 6, 7 (`generateSet`), 8 (`db.js`), and `makeToken`, `hashToken`, `expiresAtUtc` (Task 2).
- Produces:
  - `buildLinkMessage(title: string, link: string): string` (`📚 Today's study: <title>\n<link>`; truncated so the whole text is under 4096 characters). In `study/message.js`.
  - `runDaily(env, nowUtc: number, deps): Promise<{status: 'skipped'|'nosource'|'sent'|'failed'}>`, where `deps = { listFiles(): Promise<file[]>, fetchSource(file): Promise<{kind, title, text?, base64?} | {skip: reason}>, generate(source): Promise<object>, save(row): Promise<void>, lastUsed(): Promise<Map>, markUsed(...): Promise<void>, existing(day): Promise<row|null>, pruneBefore(day): Promise<void>, sendTelegram(text): Promise<void>, linkFor(token): string }`.
  - Behavior: returns `skipped` when `isSendHour(nowUtc)` is false or a set already exists for `dayKey(nowUtc)`. Lists files, keeps supported ones, picks one with `pickFile` (skipping ids already rejected in this run). `fetchSource` either returns a source or a skip reason; a skipped file is added to the skip set, marked used for today with `markUsed` (so the rotation moves past it), and the next file is tried. Each skip reason is included in the Telegram text. If no file is usable, sends `Study folder has no usable documents today.` and returns `nosource`. Otherwise generates, saves the hashed token row with `expiresAtUtc(day)`, calls `markUsed`, sends the link message, runs `pruneBefore(day minus 30 days)`, returns `sent`. Any generation error sends `⚠️ Study set failed: <message>` and returns `failed`, nothing saved. No retry later the same day: the next 18:00 run tries again.

- [ ] **Step 1: Write the failing tests** (deps are fakes; no network)

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDaily } from '../study/daily.js';
import { buildLinkMessage } from '../study/message.js';

const NOON_SEND = Date.parse('2026-07-15T16:00:00Z'); // 18:00 Brussels
const card = { front: 'Q', back: 'A' };
const q = { question: 'Q?', options: ['a', 'b', 'c', 'd'], answer_index: 0, explanation: 'x' };
const set = { title: 'Doc', cards: Array(10).fill(card), questions: Array(10).fill(q) };

function deps(over = {}) {
  const log = { sent: [], saved: [], used: [] };
  const d = {
    listFiles: async () => [{ id: '1', name: 'a.md', mimeType: 'text/markdown' }],
    fetchSource: async (f) => ({ kind: 'text', title: f.name, text: 'body' }),
    generate: async () => set,
    save: async (row) => log.saved.push(row),
    lastUsed: async () => new Map(),
    markUsed: async (x) => log.used.push(x),
    existing: async () => null,
    pruneBefore: async () => {},
    sendTelegram: async (t) => log.sent.push(t),
    linkFor: (token) => `https://study.example/s/${token}`,
    ...over,
  };
  return { d, log };
}

test('outside 18:00 Brussels nothing happens', async () => {
  const { d, log } = deps();
  assert.equal((await runDaily({}, Date.parse('2026-07-15T15:00:00Z'), d)).status, 'skipped');
  assert.equal(log.sent.length, 0);
});

test('a second run on the same day does not create a second set', async () => {
  const { d, log } = deps({ existing: async () => ({ day: '2026-07-15' }) });
  assert.equal((await runDaily({}, NOON_SEND, d)).status, 'skipped');
  assert.equal(log.saved.length, 0);
});

test('an oversized file is skipped, the next one is used, and the owner is told', async () => {
  const files = [{ id: '1', name: 'big.md' }, { id: '2', name: 'small.md' }];
  const { d, log } = deps({
    listFiles: async () => files,
    fetchSource: async (f) => (f.id === '1' ? { skip: 'over 150,000 characters' } : { kind: 'text', title: 'Small', text: 'x' }),
  });
  assert.equal((await runDaily({}, NOON_SEND, d)).status, 'sent');
  assert.deepEqual(log.used.map((u) => u.fileId), ['1', '2']);
  assert.match(log.sent[0], /big\.md/);
});

test('an empty folder sends the no-source message and saves nothing', async () => {
  const { d, log } = deps({ listFiles: async () => [] });
  assert.equal((await runDaily({}, NOON_SEND, d)).status, 'nosource');
  assert.match(log.sent[0], /no usable documents/);
  assert.equal(log.saved.length, 0);
});

test('a successful run saves only the hashed token and sends the link', async () => {
  const { d, log } = deps();
  await runDaily({}, NOON_SEND, d);
  assert.match(log.saved[0].token_hash, /^[0-9a-f]{64}$/);
  assert.equal(log.saved[0].payload.includes('token'), false);
  assert.match(log.sent[0], /https:\/\/study\.example\/s\/[A-Za-z0-9_-]{43}/);
});

test('a generation error sends an error message and saves nothing', async () => {
  const { d, log } = deps({ generate: async () => { throw new Error('boom'); } });
  assert.equal((await runDaily({}, NOON_SEND, d)).status, 'failed');
  assert.equal(log.saved.length, 0);
  assert.match(log.sent[0], /Study set failed: boom/);
});

test('the link message stays under 4096 characters', () => {
  const msg = buildLinkMessage('x'.repeat(9000), 'https://study.example/s/abc');
  assert.ok(msg.length < 4096);
  assert.ok(msg.endsWith('https://study.example/s/abc'));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/study-daily.test.js`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement `study/message.js` and `study/daily.js`**

`buildLinkMessage` truncates the title (not the link) so the total stays under 4096. `runDaily` follows the behavior in the Interfaces block. Token: `makeToken()`, then the row stores `token_hash: await hashToken(token)`, `expires_at: expiresAtUtc(day)`, `payload: JSON.stringify(set)`, `created_at: nowUtc`. The `linkFor` dep receives the token, so the raw token is passed only to `linkFor`, never to `save`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- test/study-daily.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add study/daily.js study/message.js test/study-daily.test.js
git commit -m "add study daily run"
```

---

### Task 10: Drive and Telegram wiring for the daily run

**Files:**
- Create: `study/drive.js`
- Modify: `study/index.js` (the `scheduled` handler from Task 1)

**Interfaces:**
- Consumes: `accessToken`, `gapi` from `src/google/auth.js`; `send` from `src/telegram.js`; `runDaily` (Task 9); `ensureStudySchema`, `getSetForDay`, `insertSet`, `getLastUsed`, `markUsed`, `deleteSetsBefore` (Task 8); `generateSet` (Task 7); `readKind`, `checkSize`, `isUsableText` (Task 5); `makeToken` (Task 2); `dayKey` (Task 3).
- Produces:
  - `study/drive.js`: `listStudyFiles(token, folderId): Promise<{id, name, mimeType}[]>` (Drive `files.list` with `q='<folderId>' in parents and trashed=false`, `fields=files(id,name,mimeType)`); `fetchSource(token, file): Promise<source | {skip}>` (Google Doc: `files/<id>/export?mimeType=text/plain`; PDF: `alt=media` as bytes, size check before base64; Markdown, text and HTML: `alt=media` as text; applies `checkSize` and `isUsableText`).
  - `study/index.js`: `scheduled(event, env, ctx)` calls `runDaily` with deps wired to the modules above, `env.STUDY_BASE_URL`, `env.STUDY_FOLDER_ID`, and `env.TELEGRAM_USER_ID` as the only chat. It calls `ensureStudySchema(env['study-cards-binding'])` first. The `fetch` handler is still a stub at this point.

- [ ] **Step 1: No unit test here**

This task is I/O wiring. Its logic is covered by Task 9's tests. The check is a dry type review and the deploy check in Task 12.

- [ ] **Step 2: Implement `study/drive.js`**

Use `gapi` from `src/google/auth.js` for JSON calls and plain `fetch` with `authorization: Bearer <token>` for media. Before base64-encoding a PDF, compare its byte length with `PDF_LIMIT` (use `checkSize`), so oversized files are never encoded. Base64 encoding of bytes: chunk with `btoa` on a binary string built in pieces of 8192 bytes.

- [ ] **Step 3: Wire `scheduled` in `study/index.js`**

`scheduled` runs `ctx.waitUntil(runDaily(env, Date.now(), deps))`. `deps` is built per run from the Task 9 interface. `db` is `env['study-cards-binding']`. Telegram sends go through `send(env, env.TELEGRAM_USER_ID, text)`. Errors in `scheduled` are logged with `console.error` and never include the token.

- [ ] **Step 4: Verify the whole test suite still passes**

Run: `npm test`
Expected: all tests PASS, including the bot's existing tests.

- [ ] **Step 5: Commit**

```bash
git add study/drive.js study/index.js
git commit -m "wire study daily run to drive and telegram"
```

---

### Task 11: Safe link page

**Files:**
- Create: `study/page.js`
- Modify: `study/index.js` (the `fetch` handler)
- Test: `test/study-page.test.js`

**Interfaces:**
- Consumes: `isValidTokenShape`, `hashToken` (Task 2); `getSetByHash` (Task 8).
- Produces:
  - `SECURITY_HEADERS: Record<string,string>` with exactly the headers in Global Constraints.
  - `renderPage(set: {title, cards, questions}): string` (full HTML document, inline CSS and JS; all text escaped by `escapeHtml`; no file ids, no Drive links, no token in the output).
  - `escapeHtml(s: string): string` (escapes `& < > " '`).
  - `notFound(): Response` (plain 404 with fixed body `Not found`, SECURITY_HEADERS applied).
  - `fetch` handler: for `GET /s/<token>` where the token passes `isValidTokenShape`, hash it, look up the row, and if the row exists and `Date.now() < expires_at` return `renderPage(JSON.parse(row.payload))` with SECURITY_HEADERS and `Content-Type: text/html; charset=utf-8`. Otherwise return `notFound()`. Any other path or method returns `notFound()`. Failed lookups log `study: link not found` (no token).

- [ ] **Step 1: Write the failing tests**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderPage, escapeHtml, SECURITY_HEADERS } from '../study/page.js';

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
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- test/study-page.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `study/page.js` and the `fetch` handler**

`renderPage` builds the document from the set, with cards flipped by a click and questions shown one at a time with a score at the end. Script runs in the browser only, no network calls. Escape every value that goes into HTML, and put the JSON for the script through `escapeHtml` too, or inline it only as escaped text nodes. Keep the handler exactly as described in Interfaces. A failed lookup for a valid-shape token and an expired row both return `notFound()` and do not differ in body or timing branch beyond the expiry check.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- test/study-page.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add study/page.js study/index.js test/study-page.test.js
git commit -m "add safe link page and headers"
```

---

### Task 12: Deploy and documentation

**Files:**
- Modify: `CLAUDE.md` (file map and deploy sections)
- Modify: `wrangler.study.toml` (real `database_id`)

**Interfaces:**
- Consumes: the Worker from Tasks 1 to 11.
- Produces: a deployed `study-cards` Worker and an updated CLAUDE.md.

- [ ] **Step 1: Create the D1 database**

Run: `npx wrangler d1 create study-cards-db --config wrangler.study.toml`
Expected: output contains a `database_id`. Put it into `wrangler.study.toml`, then run `npx wrangler d1 execute study-cards-db --config wrangler.study.toml --command "SELECT 1"` and expect success.

- [ ] **Step 2: Set the secrets**

Run each, entering the value when prompted:
`npx wrangler secret put TELEGRAM_BOT_TOKEN --config wrangler.study.toml`, and the same for `TELEGRAM_USER_ID`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` (reissued with Drive read access), `ANTHROPIC_API_KEY`, `STUDY_FOLDER_ID`, `STUDY_BASE_URL`.
Expected: `Success!` for each.

- [ ] **Step 3: Deploy and check the page path**

Run: `npx wrangler deploy --config wrangler.study.toml`
Then: `curl -i https://<study-cards-host>/s/not-a-real-token`
Expected: HTTP 404, body `Not found`, all SECURITY_HEADERS present.

- [ ] **Step 4: Check a real run**

Run: `npx wrangler dev --config wrangler.study.toml --test-scheduled` and call `curl "http://localhost:8787/__scheduled?cron=0+16+*+*+*"` during a 18:00 Brussels hour, or temporarily change the hour guard in a local test. Expected: one Telegram message with a link; opening the link shows the cards and questions.

- [ ] **Step 5: Update CLAUDE.md and commit**

Add `study/` files and `wrangler.study.toml` to the File map, the study secrets and cron line to Deploy, and the rule that the study Worker deploys from this repo too. Then:

```bash
git add CLAUDE.md wrangler.study.toml
git commit -m "document and configure study-cards worker"
```

---

## Self-Review Notes

- Spec coverage: Worker and config (Task 1), daily flow steps 1-9 (Tasks 3, 4, 5, 6, 7, 8, 9, 10), page and headers (Task 11), access and token rules (Tasks 2, 11), storage tables (Task 8), prompt location (Task 7), tests (every task), 30-day pruning (Task 9), Drive read scope (Task 12).
- Review Focus items each have a test in the owning task (Tasks 4 or 9, 5, 7, 9, 11).
- Names are consistent across tasks: `runDaily`, `generateSet`, `hashToken`, `expiresAtUtc`, `pickFile`, `checkSize`, `ensureStudySchema`.
