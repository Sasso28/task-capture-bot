// Calls Claude and parses its JSON reply.

import { MODEL, SYSTEM } from './prompt.js';
import { validate } from './validate.js';

export async function extract(env, text, today, existing) {
  let userContent = `Today (Europe/Brussels): ${today}\n\nMessage:\n${text}`;
  if (existing) {
    userContent += `\n\nExisting item to update:\n${JSON.stringify(existing)}\n\nApply the instruction above to this item. Return exactly one item in "items".`;
  }
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 2000,
      system: SYSTEM,
      messages: [{ role: 'user', content: userContent }],
    }),
  });
  if (!r.ok) throw new Error(`Anthropic ${r.status}: ${await r.text()}`);
  const data = await r.json();
  const raw = data.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const parsed = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
  console.log('[claude] status:', parsed.status, 'items:', (parsed.items || []).length, 'questions:', (parsed.questions || []).length);
  return validate(parsed);
}
