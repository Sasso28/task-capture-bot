# task-capture-bot

Personal Telegram bot that turns short messages (English or Spanish) into saved ideas, to-dos, study items and goals. Single user: only `TELEGRAM_USER_ID` is served.

## Stack
- Cloudflare Worker (`src/index.js`), plain ES modules, no build step, no runtime dependencies.
- Claude `claude-haiku-5-5` classifies and extracts items (`src/prompt.js`, `src/extract.js`).
- D1 (binding `task-capture-binding`) for items, topics, pending questions, locks and dedup of Telegram updates. Schema is created/migrated in `ensureSchema` (`src/db.js`).
- Google Drive: one folder per category; items are `## [ID] Title` sections in per-topic Markdown files, split into parts at 50 KB.
- Google Calendar: each To do gets a reminder event (due ≥2 days out: day before; else 1 hour before; no time means 09:00).
- All dates and times are Europe/Brussels (`src/dates.js`).

## Categories
Ideas, To do, Things to study, Goals. A To do needs due date, priority and action, or the bot asks (`src/validate.js`). Unclear category also triggers a question.

## Commands
On main: `/help` (`/start`), `/edit ID instruction`, `/delete ID`, `exit` or `/cancel`. Any other text is a capture.
With PR #2 (not on main yet): `/list [ideas|study|done|all]`, `/search words`, `/done ID`, `/undone ID`, `/doing ID` (study items), and Goals: `/goals`, `/goal ID`, `/link ITEM GOAL`, `/unlink ITEM`, `/progress GOAL N`. Goal progress = done linked / total linked; manual % only when nothing is linked. Done to-dos keep their Calendar event with ✅ in the title.

## File map (`src/`)
- `index.js`: Worker entry; webhook, update dedup, calls the router.
- `commands.js`: message router, command handlers, clarification flow.
- `prompt.js`: model, categories and system prompt (the file edited most often).
- `extract.js`: calls Claude and parses its JSON.
- `validate.js`: code-side required-field and category checks.
- `items.js`: save/edit/delete (and with PR #2, status and goal links) across Drive, Calendar and D1.
- `db.js`: D1 schema and every query.
- `topics.js`: topic naming, key normalization, topic lookup.
- `topic-files.js`: Drive topic file sections, parts and per-topic locks.
- `format.js`: Markdown, event text and Telegram confirmation lines.
- `dates.js`: Brussels time helpers and reminder rules.
- `telegram.js`: Bot API calls.
- `google/auth.js`, `google/drive.js`, `google/calendar.js`: OAuth refresh and API wrappers.
- PR #2 adds `listing.js` (/list and /search text) and `goals.js` (goal progress and display).

## Tests
`npm test` (node --test, `test/*.test.js`, D1 faked by `test/fake-d1.js` in PR #2). No network needed.

## Deploy
`npx wrangler deploy`. Secrets via `wrangler secret put`: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_USER_ID`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `ANTHROPIC_API_KEY`.
With PR #1: also `TELEGRAM_WEBHOOK_SECRET`, and re-run Telegram `setWebhook` with the same value as `secret_token`. The Worker rejects every update without it (fails closed), so set both before deploying.

## Conventions
- Each `src` file starts with a one-line comment saying what it owns; keep it accurate.
- All D1 queries live in `db.js`; all model instructions live in `prompt.js`.
- Status changes go through `items.setStatus` (PR #2); don't update `items.status` elsewhere.
- Pure helpers stay free of I/O so they can be unit tested; add tests with each feature.
- Bot replies are short plain text; Telegram messages must stay under 4096 characters.
