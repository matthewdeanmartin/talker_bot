/**
 * Builds the exact text that gets published, and checks what the model wrote.
 * The model supplies commentary only. Links, mentions, tags and the disclosure
 * are added here, so a model can't invent or forget one.
 */
export const LIMIT = 500;
export const AI_LABEL = '🤖 AI-written, human-approved';
export const HUMAN_LABEL = '✍️ Written by the human who runs this bot';

export interface Flag {
  rule: string;
  detail: string;
}
export type Visibility = 'public' | 'unlisted' | 'private' | 'direct';

export function clean(text: string): string {
  return text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n]|[\u200b\u2060\ufeff\u202a-\u202e\u2066-\u2069]/gu, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Hard refusals for commentary. Null means the text is allowed. */
export function refusal(text: string): string | null {
  const t = text.normalize('NFKC');
  if (t.trim() === '') return 'empty_text';
  if (/[a-z][a-z0-9+.-]*:\/\/|\bwww\./i.test(t)) return 'no_links';
  if (/@[\p{L}\p{N}_]/u.test(t)) return 'no_mentions';
  if (/(^|[^\p{L}\p{N}_&/])#[\p{L}\p{N}_]/u.test(t)) return 'no_hashtags';
  return null;
}

export function compose(p: {
  text: string;
  human: boolean;
  to?: string | undefined;
  link?: string | undefined;
  tag: string;
}): string {
  return [
    (p.to ? `@${p.to} ` : '') + p.text,
    p.link ?? '',
    (p.human ? HUMAN_LABEL : AI_LABEL) + (p.tag ? ' ' + p.tag : ''),
  ]
    .filter((part) => part !== '')
    .join('\n\n');
}

/** Mastodon counts every link as 23 characters. */
export function lengthOf(body: string): number {
  return Array.from(body.replace(/https?:\/\/\S+/g, 'x'.repeat(23))).length;
}

/**
 * Who sees a reply: never more people than the message it answers. A
 * followers-only reply would reach the *bot's* followers, so it goes direct.
 */
export function replyVisibility(theirs: string, policy: 'public' | 'unlisted'): Visibility {
  if (theirs === 'public') return policy;
  return theirs === 'unlisted' ? 'unlisted' : 'direct';
}

const HUMAN_CLAIMS = [
  /\bI\s+(attended|visited|drove|rode|met|grew\s+up|bought|installed|cooked|ate|own)\b/i,
  /\bmy\s+(house|home|apartment|family|kids?|wife|husband|partner|car|garage|kitchen|neighbou?rhood)\b/i,
];
const numbers = (s: string) =>
  new Set((s.match(/\d[\d.,]*/g) ?? []).map((n) => n.replace(/[.,]+$/, '').replaceAll(',', '')));

/** Advice for the human reviewer. A flag never drops a draft. */
export function flagsFor(text: string, source: string, title?: string): Flag[] {
  const flags: Flag[] = [];
  for (const re of HUMAN_CLAIMS) {
    const m = re.exec(text);
    if (m) flags.push({ rule: 'human-claim', detail: `"${m[0]}" reads as a human experience.` });
  }
  const have = numbers(source);
  const invented = [...numbers(text)].filter((n) => !have.has(n));
  if (invented.length > 0)
    flags.push({
      rule: 'unsourced-number',
      detail: `Not in the source: ${invented.slice(0, 5).join(', ')}.`,
    });
  if (title !== undefined) {
    const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const seen = new Set(words(title));
    if (words(text).filter((w) => !seen.has(w)).length < 6)
      flags.push({ rule: 'headline-only', detail: 'Adds little beyond the headline.' });
  }
  return flags;
}
