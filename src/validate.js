// Code-side checks so a "To do" can never be saved without its required fields.

import { CATEGORIES } from './prompt.js';

export function validate(p) {
  const items = (p.items || []).filter((i) => CATEGORIES.includes(i.category));
  const questions = [];
  for (const i of items) {
    // category_clear is set per item by the model (see prompt.js).
    if (i.category_clear === false) {
      questions.push(`Which category should "${i.title}" go in: Ideas, To do, Things to study, or Goals?`);
    }
    if (i.category !== 'To do') continue;
    if (!i.due_date) questions.push(`When is "${i.title}" due?`);
    if (!i.priority) questions.push(`What priority is "${i.title}" (High, Medium or Low)?`);
    if (!i.action) questions.push(`What is the action for "${i.title}"?`);
    // A time block (end_time) needs a start before its end.
    if (i.end_time && !i.due_time) questions.push(`What time does "${i.title}" start?`);
    if (i.end_time && i.due_time && i.end_time <= i.due_time) questions.push(`What time does "${i.title}" end?`);
  }
  // Older replies put the flag at the top level; keep asking in that case too.
  if (p.category_clear === false && !items.some((i) => i.category_clear === false)) {
    questions.push('Which category should this go in: Ideas, To do, Things to study, or Goals?');
  }
  // Model-written questions are a fallback only, so they never duplicate the questions above.
  if (!questions.length && p.questions?.length) questions.push(...p.questions);

  const unique = [...new Set(questions)];
  if (p.status === 'clarify' || unique.length) {
    return { status: 'clarify', questions: unique.length ? unique : ['Can you give me more detail?'] };
  }
  return { status: 'ok', items };
}
