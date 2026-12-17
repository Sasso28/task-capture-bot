// Study generation: builds the Messages API request, calls Claude, and returns one validated set (one retry).

import { STUDY_MODEL, STUDY_SYSTEM_PROMPT, buildMessages } from './prompt.js';
import { parseSetText, validateSet } from './validate-set.js';

export function buildRequestBody(source) {
  return {
    model: STUDY_MODEL,
    max_tokens: 4000,
    system: STUDY_SYSTEM_PROMPT,
    messages: buildMessages(source),
  };
}

async function callOnce(env, source, fetchFn) {
  const r = await fetchFn('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(buildRequestBody(source)),
  });
  if (!r.ok) throw new Error(`Anthropic ${r.status}`);
  const data = await r.json();
  const raw = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  const set = parseSetText(raw);
  const check = validateSet(set);
  if (!check.ok) throw new Error(check.errors.join('; '));
  return set;
}

// Makes one set. A bad reply gets one retry; a second failure throws without saving anything.
export async function generateSet(env, source, fetchFn = fetch) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await callOnce(env, source, fetchFn);
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`study generation failed: ${lastError.message}`);
}
