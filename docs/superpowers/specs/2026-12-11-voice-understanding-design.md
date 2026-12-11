# Better capture of voice notes from a non-native speaker

## Why
Alexandros dictates in English as a non-native speaker. Whisper mishears dense or abstract speech ("NASA's", "a serum professor"), so saved items come out garbled.

## Goals
- Fewer misheard words in voice note transcripts.
- Items built from what was meant, not from the raw transcript.
- Show what the bot understood, so mistakes are visible right away.

## Non-goals
- No second AI provider or audio-native model (option 3, kept for later if this is not enough).
- No change to typed messages.

## Approaches considered
1. Whisper context hint (`initial_prompt`). Chosen. Nearly free.
2. Claude rebuilds the meaning of the transcript in the same extraction call and returns `understood`. Chosen with 1. No extra AI call.
3. Send audio straight to a model that listens (Gemini, OpenAI audio). Not now: Claude cannot take audio, so it means a new provider, key and cost.

## Design
- Whisper `@cf/openai/whisper-large-v3-turbo` gets `initial_prompt`: "A non-native speaker dictating tasks, ideas and study notes in English. Main interests: programming, agents, data engineering." Language stays on auto-detect so Spanish notes still work (forcing English would garble them).
- Voice captures add `SOURCE: voice note transcript` to Claude's input. The prompt's VOICE NOTES section tells Claude the speaker is not native, to rebuild the likely meaning without adding facts, and to return it as `understood`. Items are built from the rebuilt text.
- The reply starts with `🎙️ Understood: "..."`, or `🎙️ Heard: "..."` with the raw transcript if Claude returned nothing.
- A pending clarification stores the rebuilt text. When a voice note answers a clarification, only that answer is rebuilt.
- The voice code was only in the deployed Worker; this change brings it into the repo (voice.js, transcribe.js, `[ai]` binding).

## Left to the builder
Wording of the prompt section and its example.
