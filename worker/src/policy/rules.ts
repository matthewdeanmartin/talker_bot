import data from './servers.json';

/**
 * Turns a server's reviewed rules, the owner's settings and the owner's
 * recorded decisions into what the bot may do there. Pure code: no model ever
 * judges pacing, visibility or permission.
 */
export type Mode = 'ignore' | 'best_effort' | 'pedantic';
type Label = 'clear' | 'vague' | 'permission' | 'ban';

export interface ServerEntry {
  group: string;
  checked: string;
  /** Shown in the README. */
  note: string;
  rules: {
    visibility?: string;
    per_hour?: number;
    per_day?: number;
    not_solely_ai?: boolean;
    tag?: string;
  };
  clauses: { quote: string; label: Label }[];
  /** Bot and AI rule text already reviewed, so a recheck reports only new wording. */
  known: string[];
}
export const SERVERS = data as unknown as Record<string, ServerEntry>;

/** Our own ceiling for posts on the bot's timeline. No setting raises it. */
export const HOUR_CEILING = 4;
/**
 * Answers go to people who asked, so they don't wait behind the timeline. A
 * welcome goes stale. Still slow enough for one human to mean every approval.
 */
export const REPLIES = { perHour: 12, perDay: 60 } as const;
/** Middle-of-the-pack rules for servers that never wrote any about AI bots. */
export const UNWRITTEN = { visibility: 'unlisted', perHour: 1, perDay: 24 } as const;

export interface PolicyInput {
  instance: string;
  mode: Mode;
  unwritten: boolean;
  /** Bot and AI rule text on the server at the last check. */
  liveRules: readonly string[];
  answers: ReadonlyMap<string, 'ok' | 'stop'>;
  profile: { bot: boolean; bio: string };
  /** Posts the operator wrote that the bot account published lately. */
  humanPosts: number;
}
export interface Question {
  id: string;
  kind: 'ban' | 'permission' | 'vague' | 'new' | 'new_ban';
  quote: string;
  answer: 'ok' | 'stop' | null;
}
export interface Policy {
  group: string;
  checked: string | null;
  visibility: 'public' | 'unlisted';
  perHour: number;
  perDay: number;
  replies: { perHour: number; perDay: number };
  /** The server wrote a limit, which covers everything the bot sends. */
  shared: boolean;
  tag: string;
  blockers: string[];
  warnings: string[];
  questions: Question[];
}

const ABOUT_BOTS = /\b(AI|A\.I\.|LLMs?|bots?|automat\w*|generative|unlisted|KI|IA|agents?)\b/i;
const FORBIDS =
  /\b(no|not|never|ban\w*|prohibit\w*|forbid\w*|kein\w*|nicht|verboten|vietat\w*|non|prohib\w*|interdit\w*)\b/i;

/** Rule text worth a human's attention, from `/api/v1/instance/rules`. */
export function botRules(rules: unknown): string[] {
  if (!Array.isArray(rules)) return [];
  const out = new Set<string>();
  for (const rule of rules as unknown[]) {
    if (typeof rule !== 'object' || rule === null) continue;
    // `hint` holds the fine print, which is where most bot clauses live.
    for (const key of ['text', 'hint']) {
      const value = (rule as Record<string, unknown>)[key];
      const line = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
      if (ABOUT_BOTS.test(line)) out.add(line.slice(0, 2000));
    }
  }
  return [...out].slice(0, 40);
}

/** Stable short ID for a clause (FNV-1a). Not a security boundary. */
function idOf(kind: string, quote: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < quote.length; i++) h = Math.imul(h ^ quote.charCodeAt(i), 0x01000193);
  return kind + '-' + (h >>> 0).toString(16).padStart(8, '0');
}

export function evaluate(input: PolicyInput): Policy {
  const entry = Object.hasOwn(SERVERS, input.instance) ? SERVERS[input.instance] : undefined;
  const written = input.mode === 'ignore' ? undefined : entry?.rules;
  const blockers = new Set<string>();
  const warnings = new Set<string>();

  const raw: Omit<Question, 'answer'>[] = [];
  for (const c of entry?.clauses ?? [])
    if (c.label !== 'clear')
      raw.push({ id: idOf(c.label, c.quote), kind: c.label, quote: c.quote });
  const known = new Set((entry?.known ?? []).map((k) => k.slice(0, 2000)));
  for (const quote of input.liveRules)
    if (!known.has(quote)) {
      const kind = FORBIDS.test(quote) ? 'new_ban' : 'new';
      raw.push({ id: idOf(kind, quote), kind, quote });
    }
  if (!entry || entry.group === 'unreachable')
    raw.push({
      id: 'new-unreviewed',
      kind: 'new',
      quote: 'Nobody has reviewed the rules of ' + input.instance + ' yet. Read its About page.',
    });
  const questions = raw.map((q) => ({ ...q, answer: input.answers.get(q.id) ?? null }));

  for (const q of questions) {
    if (q.kind === 'ban') {
      if (input.mode !== 'ignore') blockers.add('banned');
      else if (q.answer !== 'ok') blockers.add('ban_unconfirmed');
    } else if (input.mode === 'ignore') continue;
    else if (q.answer === 'stop') blockers.add('stopped_by_owner');
    else if (q.answer === 'ok') continue;
    else if (q.kind === 'permission') blockers.add('needs_permission');
    else if (q.kind === 'new_ban' || input.mode === 'pedantic') blockers.add('unanswered_rule');
    else warnings.add('unanswered_rule');
  }

  // Our own rules, whatever the settings: a bot says it is one.
  if (!input.profile.bot) blockers.add('profile_bot_flag');
  if (
    !/\bbot\b/i.test(input.profile.bio) ||
    !/\b(AI|LLM|language model)\b/i.test(input.profile.bio)
  )
    blockers.add('profile_bio');
  if (
    (input.unwritten || written) &&
    !/@\w|\b(operator|operated by|run by|owner|contact)\b/i.test(input.profile.bio)
  )
    (input.mode === 'pedantic' ? blockers : warnings).add('profile_operator');
  if (written?.not_solely_ai && input.humanPosts === 0)
    (input.mode === 'pedantic' ? blockers : warnings).add('needs_human_posts');

  // A written rule wins where one exists. Unlisted always satisfies
  // "unlisted unless you post less than hourly".
  const unlisted = Boolean(written?.visibility) || input.unwritten;
  const shared = written?.per_hour !== undefined || written?.per_day !== undefined;
  const perHour = Math.min(
    HOUR_CEILING,
    written?.per_hour ?? (input.unwritten ? UNWRITTEN.perHour : HOUR_CEILING),
  );
  const perDay = Math.min(
    HOUR_CEILING * 24,
    written?.per_day ?? (input.unwritten ? UNWRITTEN.perDay : HOUR_CEILING * 24),
  );
  return {
    group: entry?.group ?? 'unreviewed',
    checked: entry?.checked ?? null,
    visibility: unlisted ? UNWRITTEN.visibility : 'public',
    perHour,
    perDay,
    replies: shared ? { perHour, perDay } : { ...REPLIES },
    shared,
    tag: written?.tag ?? '',
    blockers: [...blockers].sort(),
    warnings: [...warnings].sort(),
    questions,
  };
}
