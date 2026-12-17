// Study set parsing and validation: pull JSON out of a model reply and check the card and question shapes.

const CARD_COUNT = 10;
const QUESTION_COUNT = 10;

// Takes the text from the first "{" to the last "}" (drops code fences and prose), then parses it.
export function parseSetText(raw) {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) throw new Error('no JSON object in reply');
  return JSON.parse(raw.slice(start, end + 1));
}

const isText = (v) => typeof v === 'string' && v.trim().length > 0;

// Collects every problem at once so one retry can fix them all.
export function validateSet(set) {
  const errors = [];
  if (!isText(set?.title)) errors.push('title must be a non-empty string');

  if (!Array.isArray(set?.cards) || set.cards.length !== CARD_COUNT) {
    errors.push(`must have exactly ${CARD_COUNT} cards`);
  } else {
    set.cards.forEach((c, i) => {
      if (!isText(c?.front) || !isText(c?.back)) errors.push(`card ${i + 1} needs non-empty front and back`);
    });
  }

  if (!Array.isArray(set?.questions) || set.questions.length !== QUESTION_COUNT) {
    errors.push(`must have exactly ${QUESTION_COUNT} questions`);
  } else {
    set.questions.forEach((q, i) => {
      if (!isText(q?.question)) errors.push(`question ${i + 1} needs text`);
      if (!Array.isArray(q?.options) || q.options.length !== 4 || !q.options.every(isText)) {
        errors.push(`question ${i + 1} needs exactly 4 non-empty options`);
      }
      if (!Number.isInteger(q?.answer_index) || q.answer_index < 0 || q.answer_index > 3) {
        errors.push(`question ${i + 1} answer_index must be an integer 0-3`);
      }
      if (typeof q?.explanation !== 'string') errors.push(`question ${i + 1} needs an explanation string`);
    });
  }

  return errors.length ? { ok: false, errors } : { ok: true };
}
