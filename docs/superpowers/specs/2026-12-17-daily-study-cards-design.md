# Daily study cards: design

Status: approved (approach 1, Drive read access confirmed). Date: 2026-12-17.

## Intent

Every day at 18:00 Europe/Brussels, the owner gets a Telegram message with a link. The link opens a page with 10 freshly created flashcards and 10 multiple-choice questions, all built from one study document taken from a Google Drive folder. The questions let the owner check how much of that document they learned.

## Goals

- One study session per day, built from one document.
- A fresh set each day. Nothing carried over from earlier days.
- The page loads fast: the set is ready before the Telegram message is sent.

## Non-goals

- Remembering answers or scheduling reviews (spaced repetition). Fresh sets only, per the owner's choice.
- More than one document per day.
- Editing or writing to the study folder.
- Any user other than the owner.

## Anti-goals

- The link is readable by anyone who isn't the owner.
- A day passes with no message, or with a message whose link opens an empty page.
- The page takes many seconds to show, because the cards are generated on open.

## Constraints

- Same stack as the bot: Cloudflare Worker, plain ES modules, no build step, no runtime dependencies. Claude `claude-haiku-5-5` for generation.
- Single owner: only `TELEGRAM_USER_ID` is served. Telegram messages must stay under 4096 characters.
- Dates and times are Europe/Brussels (`src/dates.js`).
- The study folder holds a mix of Google Docs, PDF, Markdown, plain text and HTML files.
- Model limits: one document per day keeps each generation within limits (see Size limits).

## Approaches

1. **Second Worker in this repo, generate at 18:00 (chosen).** A cron fires daily at 16:00 and 17:00 UTC and does the work only when Brussels time is 18:00. The day's set is stored in D1 and the Telegram message carries the link only after the save. The page reads the stored set. One generation per day, fast page, errors appear as a Telegram message.
   - Rejected: generating on page open (Approach 2 below) gives slow pages and a new set on each reload.
2. **Second Worker, generate on link open.** No storage. Slow on each open, different sets on reload, and the link can arrive before any cards exist.
3. **Separate repo and Worker.** Independent deploys, but the Drive, Telegram and date code gets copied and drifts from the bot.

Approach 1 was chosen by default: the owner asked for a simple, one-set-a-day design and did not pick another approach.

## Design

### Worker and config

- New entry point `study/index.js` with its own config `wrangler.study.toml` (name `study-cards`). It imports shared helpers from `src/` (Drive auth, Telegram send, Brussels dates, D1 helper for its own tables).
- Bindings: a new D1 database `study-cards-db`. No Workers AI binding.
- Secrets: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_USER_ID`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` (must include Drive read access), `ANTHROPIC_API_KEY`, `STUDY_FOLDER_ID`, `STUDY_BASE_URL` (this Worker's public URL, used to build the link).
- Cron: `0 16,17 * * *`. The run sends only when Brussels hour is 18. The 16:00 UTC run covers summer time and the 17:00 UTC run covers winter time.
- Deploy from `main` only, as with the bot.

### Daily flow (cron, at 18:00 Brussels)

1. If a set already exists for today's date, stop. The run is idempotent.
2. List files in `STUDY_FOLDER_ID`. Keep Google Docs, PDF, Markdown, plain text and HTML. If none, send the owner a Telegram message saying so and stop.
3. Pick one document: the file with the oldest `last_used` date in `files_used`. Files never used come first, ties broken by name. Record today as its `last_used`. Once every study document has been used once, the cycle starts again from the oldest.
4. Read it:
   - Google Doc: export as plain text.
   - PDF: download the bytes and send to Claude as a document block.
   - Markdown and plain text: send as text.
   - HTML: send the raw HTML as text. Claude reads the markup, so no tag stripping is needed.
5. Size limits: text over 150,000 characters, or a PDF over 10 MB, is skipped. A skipped file is marked as used for today, so the rotation moves past it, and the next file in the rotation is tried. The Telegram message names each skipped file once.
6. One Claude request returns JSON: a document title, 10 cards (`front`, `back`) and 10 questions (`question`, 4 `options`, `answer_index`, `explanation`). The code checks counts and shapes. On a bad response, one retry. If that also fails, send the owner an error message and do not save. A failed run is not retried later that day; the next 18:00 run tries again.
7. Create the link token (see Access) and save the set in D1: the token's hash, the expiry, the file id and file name.
8. Send the Telegram message to `TELEGRAM_USER_ID` only: "📚 Today's study: <title>" and the link `STUDY_BASE_URL/s/<token>`.
9. Delete sets older than 30 days.

### The page

- `GET /s/<token>` returns one HTML page with inline CSS and JS. Unknown, expired or malformed tokens get the same plain 404 page.
- Headers on every page response:
  - `Cache-Control: no-store, private`
  - `Referrer-Policy: no-referrer`
  - `X-Robots-Tag: noindex, nofollow`
  - `X-Frame-Options: DENY`
  - `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'`
- The page makes no requests after load and loads nothing from other hosts. Scoring happens in the browser.
- The page shows the document title and card and question text only. No file ids, Drive links or owner data.
- Part 1: the 10 cards, flipped by tap.
- Part 2: the 10 questions, one at a time, with the chosen answer's explanation shown. A score is shown at the end.
- No answers are stored. The score exists only on the page.

### Access

The link is the only key, and it is built to be hard to guess, hard to leak and short-lived. No Google login on the page (my call; the owner chose a link over a login, and Google sign-in can be added later).

- **Token:** 32 random bytes (`crypto.getRandomValues`), URL-safe base64, so 256 bits. Never derived from the day, the file or the user id.
- **Storage:** only the SHA-256 hash of the token is stored. A leak of the D1 database does not reveal working links.
- **Expiry:** each link expires at midnight Brussels (00:00) at the end of the day it was sent. Expired links get the same 404 as unknown ones.
- **Lookup:** the Worker hashes the token from the path and matches the hash. Comparison goes through the database lookup, so no secret needs to be compared in code.
- **Failed lookups:** logged without the token. The response body and timing do not depend on whether the token almost matched.
- **Delivery:** the link goes only to the chat of `TELEGRAM_USER_ID`. The bot never echoes the link in any other message, and no log line contains the full link.
- **Headers:** the page responses listed under The page keep the link out of caches, search results, referrers and third-party requests.
- **Rotation:** a new token is made every day. Old links stop working at expiry, and the sets are deleted after 30 days.

### Storage

- `daily_sets(day TEXT PRIMARY KEY, token_hash TEXT UNIQUE, expires_at TEXT, file_id TEXT, file_name TEXT, title TEXT, payload TEXT, created_at TEXT)`
- `files_used(file_id TEXT PRIMARY KEY, file_name TEXT, last_used TEXT)`

### Prompt

The generation instructions go in `study/prompt.js`, following the bot's convention that model instructions live in `prompt.js`.

### Tests

Pure helpers get `node --test` tests with the existing fake D1: file picking, size checks, response validation, token and page rendering. `npm test` must still pass.

## Left to the builder

- Exact prompt wording and how cards are phrased.
- Page styling, within the bot's plain style.
- How the fake D1 is extended for the new tables.

## My calls (to check while reading)

- Rotation through documents, oldest `last_used` first.
- Generation at 18:00 with a daily cron and an hour guard.
- Size caps: 150,000 characters of text, 10 MB per PDF.
- 10 cards and 10 questions with 4 options each.
- Sets kept for 30 days.
- Token link with no login, hashed storage, midnight expiry, and the headers above.
- Score shown on the page, never stored.

## Approved by the owner

1. Approach 1.
2. Safe-link rules as in Access (the owner chose a safe link over Google sign-in; sign-in is an option later).
3. The Google refresh token is reissued with Drive read access.
