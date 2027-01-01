import { importMasterKey, open } from '../crypto/vault';
import type { Fetch } from '../mastodon/client';
import { UpstreamError } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import type { Mode, Policy } from '../policy/rules';
import { evaluate } from '../policy/rules';
import { sha256Hex } from '../util/b64';

export interface Deps {
  readonly fetch: Fetch;
  /** Unix seconds. */
  readonly now: () => number;
}

export interface Settings {
  paused: number;
  live: number;
  replies: number;
  private_replies: number;
  posts: number;
  agent: number;
  builtin: number;
  second_look: number;
  server_policy: Mode;
  unwritten_rules: number;
  model: string;
  model_calls_per_day: number;
  persona: string;
  topics: string;
}
export async function readSettings(db: D1Database): Promise<Settings> {
  const row = await db.prepare('SELECT * FROM settings WHERE id=1').first<Settings>();
  if (row === null) throw new Error('settings_missing');
  return row;
}

export interface BotRow {
  instance: string;
  account_id: string;
  username: string;
  handle: string;
  token_sealed: string;
  client_id: string;
  client_secret_sealed: string;
  profile: string;
  live_rules: string;
  rules_at: number;
  verified_at: number;
  mention_cursor: string | null;
  backoff_until: number;
  /** This Worker's own address, where Mastodon can ring. */
  origin: string;
  server_key: string | null;
  bell_at: number;
  rung_at: number;
  listened_at: number;
}
export const readBot = (db: D1Database) =>
  db.prepare('SELECT * FROM bot WHERE id=1').first<BotRow>();

export const aad = (bot: { instance: string; account_id: string }, field: string) =>
  `bot|${bot.instance}|${bot.account_id}|${field}`;

export const openToken = async (env: Env, bot: BotRow) =>
  open(await importMasterKey(env.TOKEN_MASTER_KEY), aad(bot, 'token'), bot.token_sealed);

/** Takes one unit from a counted budget. False when it is used up. */
export async function take(
  db: D1Database,
  bucket: string,
  limit: number,
  expiresAt: number,
): Promise<boolean> {
  if (limit < 1) return false;
  const n = await db
    .prepare(
      `INSERT INTO usage (bucket, n, expires_at) VALUES (?1, 1, ?3)
       ON CONFLICT (bucket) DO UPDATE SET n = n + 1 WHERE n < ?2 RETURNING n`,
    )
    .bind(bucket, limit, expiresAt)
    .first<number>('n');
  return n !== null;
}

/** Our own rule: at most 30 calls to the bot's server per 30 minutes. */
export function politeFetch(db: D1Database, deps: Deps): Fetch {
  return async (url, init) => {
    const slot = Math.floor(deps.now() / 1800);
    if (!(await take(db, `api:${slot}`, 30, (slot + 2) * 1800)))
      throw new UpstreamError('rate_limited', (slot + 1) * 1800 - deps.now());
    return deps.fetch(url, init);
  };
}

export type CurrentPolicy = Policy & { version: string };

/** The rules in force right now. `version` changes whenever they do. */
export async function currentPolicy(
  db: D1Database,
  settings: Settings,
  bot: BotRow,
  now: number,
): Promise<CurrentPolicy> {
  const { results } = await db
    .prepare('SELECT question, answer FROM policy_answers WHERE instance=?')
    .bind(bot.instance)
    .all<{ question: string; answer: 'ok' | 'stop' }>();
  const human = await db
    .prepare(
      "SELECT count(*) AS n FROM drafts WHERE author='owner' AND status='published' AND claimed_at>?",
    )
    .bind(now - 90 * 86400)
    .first<number>('n');
  const profile = JSON.parse(bot.profile) as { bot: boolean; bio: string };
  const policy = evaluate({
    instance: bot.instance,
    mode: settings.server_policy,
    unwritten: settings.unwritten_rules === 1,
    liveRules: JSON.parse(bot.live_rules) as string[],
    answers: new Map(results.map((r) => [r.question, r.answer])),
    profile,
    humanPosts: human ?? 0,
  });
  // What an approval covers. Pacing only changes when it goes out.
  const { visibility, tag, questions } = policy;
  const version = await sha256Hex(
    JSON.stringify([settings.server_policy, visibility, tag, questions]),
  );
  return { ...policy, version: version.slice(0, 16) };
}

/** Why nothing can be published at the moment. Empty means publishing is on. */
export function publishBlockers(
  env: Env,
  settings: Settings,
  bot: BotRow,
  policy: Policy,
  now: number,
): string[] {
  const loopback =
    parseInstance(bot.instance, true)?.baseUrl.startsWith('http://') === true &&
    env.ALLOW_HTTP_LOOPBACK === 'true';
  const deployed = env.LIVE === 'on' || (env.LIVE === 'mock' && loopback);
  return [
    ...(deployed ? [] : ['live_off_in_deployment']),
    ...(settings.live ? [] : ['live_off']),
    ...(settings.paused ? ['paused'] : []),
    ...(bot.backoff_until > now ? ['server_asked_us_to_wait'] : []),
    ...policy.blockers,
  ];
}
