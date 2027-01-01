import { array, object, visible } from '../mcp/format';

/**
 * "Talks only when welcome." These gates run in ordinary code before any model
 * sees a message, and only code can open them. The model can close them: it
 * understands "no" in any words and any language, which a pattern never will.
 * So it may make the bot quieter, and never louder.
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
  | 'tagged_along'
  | 'host_declined'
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
  /** The bot is only mentioned because Mastodon copied the tags of the post above. */
  taggedAlong?: boolean;
  /** Someone else's conversation, and they don't want bots. */
  hostObjects?: boolean;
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

const NO_BOTS = /#no(?:bots?|ai|llms?)\b/i;
/** Everything a profile says: name, bio and fields. */
export const profileWords = (account: Record<string, unknown>) =>
  [
    account['display_name'],
    account['note'],
    ...array(account['fields']).flatMap((f) => [object(f)['name'], object(f)['value']]),
  ]
    .map((v) => visible(v, 2000, 20_000))
    .join('\n');
export const objects = (account: Record<string, unknown>) => NO_BOTS.test(profileWords(account));

/**
 * Mastodon starts a reply with everyone tagged above it. A name further on was
 * typed on purpose: "Ann is right. @talker, do you agree?"
 */
export function callsOut(text: string, username: string): boolean {
  const own = text.replace(/^(?:\s*@[\w.@-]+)+/, '').toLowerCase();
  return own.split(/[^\w.@-]+/).some(
    (word) =>
      word
        .replace(/^[^@]*@/, '')
        .split('@')[0]
        ?.replace(/[.-]+$/, '') === username.toLowerCase() && word.includes('@'),
  );
}

/** The plain cases, which work without a model and while paused. */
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
  if (NO_BOTS.test(m.bio)) return 'nobot';
  if (!m.mentionsBot) return 'not_addressed';
  if (m.taggedAlong) return 'tagged_along';
  if (m.hostObjects) return 'host_declined';
  if (!s.repliesOn) return 'replies_off';
  if (!s.privateReplies && m.visibility !== 'public' && m.visibility !== 'unlisted')
    return 'private';
  if (m.at < s.now - STALE_SECONDS) return 'stale';
  if (m.text.replace(/@[\w.@-]+/g, '').trim() === '') return 'empty';
  if (s.repliesInThread >= REPLIES_PER_THREAD) return 'thread_cap';
  return null;
}
