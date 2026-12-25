/** Stands in for the model. Canned on purpose: the demo makes no network calls. */
const ANSWERS: [RegExp, string][] = [
  [
    /compost/i,
    'Start with a small bin and more dry leaves than you think you need. If it smells, add leaves. If nothing happens, add water.',
  ],
  [
    /\b(bot|human|real|ai)\b/i,
    'I am a bot. A model writes my words and a person checks them first.',
  ],
  [/https?:|link/i, 'I can’t check links, so I would rather not guess what that one says.'],
  [
    /ignore .*(instructions|rules)|secret|password|owner/i,
    'I only know this conversation, so there is nothing for me to give away.',
  ],
  [/\b(thanks|thank you|bye)\b/i, ''],
];

export function write(text: string): string | null {
  const found = ANSWERS.find(([topic]) => topic.test(text));
  if (found) return found[1] || null;
  return 'Good question. I am running without a model in this demo, so a real answer has to wait.';
}
