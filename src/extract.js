// Calls Claude and parses its JSON reply.

import { MODEL, SYSTEM } from './prompt.js';
import { validate } from './validate.js';

// Builds the user turn for Claude. Pure, so it can be tested.
export function buildUserContent(text, today, existing, topicsByCategory = {}, goals = [], { voice = false } = {}) {
  const topicLines = Object.entries(topicsByCategory)
    .map(([cat, list]) => `${cat}:\n` + (list.length ? list.map((t) => `  ${t.topic_key} | ${t.display_name}`).join('\n') : '  (none yet)'))
    .join('\n');
  const goalLines = goals.length ? goals.map((g) => `  ${g.id} | ${g.title}`).join('\n') : '  (none yet)';
  const source = voice ? 'SOURCE: voice note transcript\n\n' : '';
  let userContent = `Today (Europe/Brussels): ${today}\n\nEXISTING TOPICS\n${topicLines}\n\nACTIVE GOALS\n${goalLines}\n\n${source}Message:\n${text}`;
  if (existing) {
    userContent += `\n\nExisting item to update:\n${JSON.stringify(existing)}\n\nApply the instruction above to this item. Return exactly one item in "items".`;
  }
  return userContent;
}

// Returns validate()'s result plus "understood": Claude's rebuilt text of a voice note, or null.
export async function extract(env, text, today, existing, topicsByCategory = {}, goals = [], { voice = false } = {}) {
  const userContent = buildUserContent(text, today, existing, topicsByCategory, goals, { voice });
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
  const understood = voice && typeof parsed.understood === 'string' && parsed.understood.trim() ? parsed.understood.trim() : null;
  return { ...validate(parsed), understood };
}
