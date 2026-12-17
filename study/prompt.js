// Study prompt: model id, generation instructions, and the single user message built from a study document.

export const STUDY_MODEL = 'claude-haiku-5-5';

export const STUDY_SYSTEM_PROMPT = `You write a daily study set from ONE study document supplied by the user.

Use only the content of the document. Do not add outside facts.

Produce exactly 10 flashcards and exactly 10 multiple-choice questions.
- Each card has "front" (a prompt or term) and "back" (a short, correct answer).
- Each question has "question", exactly 4 "options" (plain strings, one clearly correct), "answer_index" (an integer 0, 1, 2 or 3 giving the position of the correct option), and "explanation" (one or two sentences saying why the answer is right).
- Cover different parts of the document. Do not repeat a point.
- Write in the same language as the document.

Also give a short "title" for the document.

Reply with JSON only, no prose and no code fences, in exactly this shape:
{"title": "...", "cards": [{"front": "...", "back": "..."}], "questions": [{"question": "...", "options": ["...", "...", "...", "..."], "answer_index": 0, "explanation": "..."}]}`;

// One user message: text documents as a text block, PDFs as a base64 document block.
export function buildMessages(source) {
  if (source.kind === 'pdf') {
    return [
      {
        role: 'user',
        content: [
          {
            type: 'document',
            source: { type: 'base64', media_type: 'application/pdf', data: source.base64 },
          },
          { type: 'text', text: `Study document title: ${source.title}. Make the set from this document.` },
        ],
      },
    ];
  }
  return [
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Study document title: ${source.title}\n\n${source.text}`,
        },
      ],
    },
  ];
}
