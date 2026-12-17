# task-capture-bot

Personal Telegram bot that turns short messages or voice notes (English or Spanish) into saved ideas, to-dos, study items and goals. Single user: only `TELEGRAM_USER_ID` is served.

## Stack
- Cloudflare Worker (`src/index.js`), plain ES modules, no build step, no runtime dependencies.
- Claude `claude-haiku-5-5` classifies and extracts items (`src/prompt.js`, `src/extract.js`).
- Voice notes: Whisper `@cf/openai/whisper-large-v3-turbo` on Workers AI (binding `AI`), given a context hint (`WHISPER_HINT` in `src/prompt.js`), language on auto-detect. Claude then rebuilds the transcript (the speaker is not a native English speaker) and the reply starts with `🎙️ Understood: "..."` (falls back to `Heard:` with the raw text). Max 5 minutes.
- D1 (binding `task-capture-binding`) for items, topics, pending questions, locks and dedup of Telegram updates. Schema is created/migrated in `ensureSchema` (`src/db.js`).
- Google Drive: one folder per category; items are `## [ID] Title` sections in per-topic Markdown files, split into parts at 50 KB.
- Google Calendar: each To do gets a reminder event (due ≥2 days out: day before; else 1 hour before; no time means 09:00). A To do with a time range (`end_time`) is a time block: the event covers the range, with no extra alert.
- Cron (`wrangler.toml` `[triggers]`, Fridays 15:00 and 16:00 UTC): `scheduled()` in `index.js` sends the Friday summary of the week's saves; only the run at 17:00 Brussels sends.
- All dates and times are Europe/Brussels (`src/dates.js`).

## Categories
Ideas, To do, Things to study, Goals. A To do needs due date, priority and action, or the bot asks (`src/validate.js`). Unclear category also triggers a question.

## Commands
`/help` (`/start`), `/edit ID instruction`, `/delete ID`, `exit` or `/cancel`, `/list [ideas|study|done|all]`, `/search words`, `/recap`, `/overdue`, `/topic NAME`, `/week`, `/done ID`, `/undone ID`, `/doing ID` (study items), and Goals: `/goals`, `/goal ID`, `/link ITEM GOAL`, `/unlink ITEM`, `/progress GOAL N`. Any other text is a capture. Goal progress = done linked / total linked; manual % only when nothing is linked. Done to-dos keep their Calendar event with ✅ in the title. A message naming several days makes one To do per day; "every day" means Monday to Friday unless a weekend day is named.

## File map (`src/`)
- `index.js`: Worker entry; webhook secret check, update dedup, calls the router; `scheduled()` runs the Friday summary.
- `commands.js`: message router, command handlers, clarification flow.
- `prompt.js`: model, categories and system prompt (the file edited most often).
- `extract.js`: calls Claude and parses its JSON.
- `validate.js`: code-side required-field and category checks.
- `items.js`: save/edit/delete, status changes and goal links across Drive, Calendar and D1.
- `db.js`: D1 schema and every query. `migrateDoneColumn` moves the first deployed version's `items.done` flag into `status` once per row.
- `topics.js`: topic naming, key normalization, topic lookup.
- `topic-files.js`: Drive topic file sections, parts and per-topic locks.
- `format.js`: Markdown, event text and Telegram confirmation lines.
- `dates.js`: Brussels time helpers and reminder rules.
- `telegram.js`: Bot API calls and voice file download.
- `voice.js`: voice note limits and transcript for a capture.
- `transcribe.js`: Whisper call on Workers AI.
- `google/auth.js`, `google/drive.js`, `google/calendar.js`: OAuth refresh and API wrappers.
- `listing.js`: /list, /search, /recap, /overdue, /topic, /week and Friday summary text.
- `goals.js`: goal progress and display.

## File map (`study/`, separate Worker `study-cards`, config `wrangler.study.toml`)
- `index.js`: Worker entry; `scheduled()` runs the daily study run (only the 18:00 Brussels hour does work); `fetch` forwards to the link page.
- `daily.js`: the daily run (pick document, make set, save hashed token, send link); all I/O via injected deps.
- `drive.js`: study folder listing and file reading (Google Docs export, PDF bytes, text).
- `generate.js`, `prompt.js`, `validate-set.js`: Claude request, model instructions, and set parsing/validation (10 cards, 10 questions).
- `pick.js`, `limits.js`, `schedule.js`, `token.js`, `message.js`: document rotation, size caps, Brussels hour guard, link token/hash/expiry, link message.
- `db.js`: study D1 schema and every study query (`daily_sets`, `files_used`).
- `page.js`: the link page HTML, its security headers, and the `GET /s/<token>` handler.

## Tests
`npm test` (node --test, `test/*.test.js`, D1 faked by `test/fake-d1.js`). No network needed.

## Deploy
`npx wrangler deploy`. Secrets via `wrangler secret put`: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_USER_ID`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `ANTHROPIC_API_KEY`, `TELEGRAM_WEBHOOK_SECRET`.
`TELEGRAM_WEBHOOK_SECRET` must match the `secret_token` given to Telegram `setWebhook` (re-run `setWebhook` whenever the secret changes). The Worker rejects every update without it (fails closed), so set both before deploying.
Bindings live in `wrangler.toml`: D1 `task-capture-binding`, Workers AI `AI` (voice), cron `0 15,16 * * FRI`.
Study Worker (`study-cards`): `npx wrangler deploy --config wrangler.study.toml`. Secrets (same `wrangler secret put ... --config wrangler.study.toml`): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_USER_ID`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` (needs Drive read access), `ANTHROPIC_API_KEY`, `STUDY_FOLDER_ID`, `STUDY_BASE_URL`. Bindings in `wrangler.study.toml`: D1 `study-cards-binding`, cron `0 16,17 * * *`. Deploy it from `main` too.
**Always deploy from this repo (`main`), never edit code or bindings in the Cloudflare dashboard.** A dashboard edit makes the live Worker drift from GitHub and the next deploy silently overwrites it. Change it here, merge, then deploy. To check what is live: `npx wrangler deployments list`.

## Conventions
- Each `src` file starts with a one-line comment saying what it owns; keep it accurate.
- All D1 queries live in `db.js`; all model instructions live in `prompt.js`.
- Status changes go through `items.setStatus`; don't update `items.status` elsewhere.
- Pure helpers stay free of I/O so they can be unit tested; add tests with each feature.
- Bot replies are short plain text; Telegram messages must stay under 4096 characters.

## Agent skills

### Issue tracker

GitHub Issues on `Sasso28/task-capture-bot`, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
