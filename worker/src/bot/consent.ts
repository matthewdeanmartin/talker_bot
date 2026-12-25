/**
 * "Talks when spoken to." These gates run in ordinary code before any model
 * sees a message. The model decides what to say, never whether it may speak.
 */
export const REPLIES_PER_THREAD = 3;
export const STALE_SECONDS = 3 * 86400;

export type Gate =
  | 'self'
  | 'stop'
  | 'opted_out'
  | 'bot_author'
  | 'nobot'
  | 'not_addressed'
  | 'private'
  | 'stale'
  | 'thread_cap'
  | 'replies_off'
  | 'empty';

export interface Spoken {
  authorId: string;
  authorIsBot: boolean;
  bio: string;
  text: string;
  visibility: string;
  mentionsBot: boolean;
  at: number;
}
export interface Situation {
  botId: string;
  now: number;
  optedOut: boolean;
  repliesOn: boolean;
  privateReplies: boolean;
  repliesInThread: number;
}

const POLITE = String.raw`(?:please\s+|pls\s+|ok(?:ay)?\s+)?`;
const STOP = new RegExp(
  `^${POLITE}(?:stop(?:\\s+(?:it|that|now|bot))?|unsubscribe|opt(?:\\s|-)?(?:me\\s+)?out|go away|shut up|leave me alone|` +
    `(?:stop|don'?t|do not|never|quit)\\s+(?:reply|replying|respond|responding|talk|talking|message|messaging|contact|contacting|mention|mentioning|tag|tagging)` +
    `(?:\\s+(?:to|with))?(?:\\s+me)?(?:\\s+(?:again|anymore|any more|ever))?)(?:\\s+(?:please|pls|thanks|thank you|bot))*$`,
);

/** True when the whole message asks the bot to go away. */
export function isStop(text: string): boolean {
  const words = text
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(/@[\w.@-]+/g, ' ')
    .replace(/[^\p{L}\p{N}'\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return STOP.test(words);
}

/** Why the bot must stay silent, or null if it was spoken to. */
export function gate(m: Spoken, s: Situation): Gate | null {
  if (m.authorId === s.botId) return 'self';
  if (isStop(m.text)) return 'stop';
  if (s.optedOut) return 'opted_out';
  if (m.authorIsBot) return 'bot_author';
  if (/#no(?:bots?|ai|llms?)\b/i.test(m.bio)) return 'nobot';
  if (!m.mentionsBot) return 'not_addressed';
  if (!s.repliesOn) return 'replies_off';
  if (!s.privateReplies && m.visibility !== 'public' && m.visibility !== 'unlisted')
    return 'private';
  if (m.at < s.now - STALE_SECONDS) return 'stale';
  if (m.text.replace(/@[\w.@-]+/g, '').trim() === '') return 'empty';
  if (s.repliesInThread >= REPLIES_PER_THREAD) return 'thread_cap';
  return null;
}
