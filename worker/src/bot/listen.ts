import { audit } from '../audit';
import type { Fetch } from '../mastodon/client';
import { call, mastodonRead, verifyCredentials } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import { array, object, visible } from '../mcp/format';
import { OWNER_ID } from '../owner/config';
import { botRules } from '../policy/rules';
import { callsOut, gate } from './consent';
import { objects, profileWords } from './profile';
import { fullHandle, optOut } from './drafts';
import type { BotRow, Deps, Settings } from './state';
import { openToken, politeFetch } from './state';
import { wordsOf } from './welcome';

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const ID = /^\d{1,40}$/;

/** Reads new mentions, applies the consent gates and stores what may be answered. */
export async function listen(env: Env, deps: Deps, settings: Settings, bot: BotRow): Promise<void> {
  const db = env.DB;
  // One second early, so a ring while listening leads to another visit.
  const started = deps.now() - 1;
  const base = parseInstance(bot.instance, true)?.baseUrl;
  if (base === undefined || bot.backoff_until > deps.now()) throw new Error('not_listening');
  const token = await openToken(env, bot);
  const fetchFn = politeFetch(db, deps);
  const read = (path: string, params: Record<string, string>) =>
    mastodonRead(fetchFn, base, token, path, new URLSearchParams(params));

  const page = array(
    await read('/api/v1/notifications', {
      'types[]': 'mention',
      limit: '30',
      // min_id pages forward, so a burst is never skipped.
      ...(bot.mention_cursor ? { min_id: bot.mention_cursor } : {}),
    }),
  )
    .map(object)
    .filter((n) => ID.test(str(n['id'])));
  page.sort((a, b) => {
    const [x, y] = [BigInt(str(a['id'])), BigInt(str(b['id']))];
    return x < y ? -1 : x > y ? 1 : 0;
  });

  for (const n of page) {
    if (n['type'] === 'mention') await hear(db, deps, settings, bot, object(n['status']), read);
    await db.prepare('UPDATE bot SET mention_cursor=? WHERE id=1').bind(str(n['id'])).run();
  }
  await db.prepare('UPDATE bot SET listened_at=? WHERE id=1').bind(started).run();
}

async function hear(
  db: D1Database,
  deps: Deps,
  settings: Settings,
  bot: BotRow,
  status: Record<string, unknown>,
  read: (path: string, params: Record<string, string>) => Promise<unknown>,
): Promise<void> {
  const now = deps.now();
  const author = object(status['account']);
  const id = str(status['id']);
  const authorId = str(author['id']);
  const acct = str(author['acct']);
  if (!ID.test(id) || authorId === '' || !/^[\w.-]+(?:@[a-z0-9.:-]+)?$/i.test(acct)) return;
  if (await db.prepare('SELECT 1 FROM mentions WHERE id=?').bind(id).first()) return;

  const handle = fullHandle(acct, bot.instance);
  const text = wordsOf(status);
  const parent = str(status['in_reply_to_id']);
  const parentAuthor = str(status['in_reply_to_account_id']);
  const spoken = {
    authorId,
    authorIsBot: author['bot'] === true,
    bio: profileWords(author),
    text,
    visibility: str(status['visibility']) || 'direct',
    mentionsBot: array(status['mentions']).some((m) => object(m)['id'] === bot.account_id),
    at: Date.parse(str(status['created_at'])) / 1000 || 0,
  };
  const optedOut =
    (await db.prepare('SELECT 1 FROM opt_outs WHERE acct=?').bind(handle).first()) !== null;
  const situation = {
    botId: bot.account_id,
    now,
    optedOut,
    repliesOn: settings.replies === 1,
    privateReplies: settings.private_replies === 1,
    repliesInThread: 0,
  };
  let reason = gate(spoken, situation);

  let thread = id;
  let botSaid = '';
  let hosts: string[] = [];
  if (reason === null && parent !== '') {
    // Only the bot's own earlier words are kept as context. Other people in
    // the thread didn't ask to be read by a model.
    const ancestors = array(
      object(await read(`/api/v1/statuses/${id}/context`, {}))['ancestors'],
    ).map(object);
    thread = str(ancestors[0]?.['id']) || parent;
    const above = ancestors.find((s) => s['id'] === parent);
    if (parentAuthor === bot.account_id) botSaid = visible(above?.['content'], 1000, 20_000);
    // Who else's conversation is this? The person who started it, and the one above.
    const others = [ancestors[0], above]
      .map((s) => object(s?.['account']))
      .filter((a) => str(a['acct']) !== '' && a['id'] !== authorId && a['id'] !== bot.account_id);
    hosts = [...new Set(others.map((a) => fullHandle(str(a['acct']), bot.instance)))];
    const hostObjects =
      others.some(objects) ||
      (await db
        .prepare('SELECT 1 FROM opt_outs WHERE acct IN (SELECT value FROM json_each(?))')
        .bind(JSON.stringify(hosts))
        .first()) !== null;
    const taggedAlong =
      parentAuthor !== bot.account_id &&
      !callsOut(text, bot.username) &&
      !(await calledIn(db, bot, parent, parentAuthor === authorId, above));
    const used = await db
      .prepare(
        `SELECT count(*) AS n FROM drafts d JOIN mentions m ON m.id=d.mention
         WHERE m.author_id=? AND m.thread=? AND d.status NOT IN ('rejected','withdrawn','failed')`,
      )
      .bind(authorId, thread)
      .first<number>('n');
    reason = gate(
      { ...spoken, taggedAlong, hostObjects },
      { ...situation, repliesInThread: used ?? 0 },
    );
  }

  await db
    .prepare(
      `INSERT OR IGNORE INTO mentions (id,author_id,acct,text,bot_said,visibility,thread,aside,at,gate,state,hosts,said_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      id,
      authorId,
      acct,
      reason === null ? text : '',
      botSaid,
      spoken.visibility,
      thread,
      // Someone brought the bot into another person's conversation.
      Number(parentAuthor !== '' && parentAuthor !== bot.account_id && parentAuthor !== authorId),
      now,
      reason,
      reason === null ? 'open' : 'gated',
      JSON.stringify(reason === null ? hosts : []),
      Math.floor(spoken.at),
    )
    .run();
  if (reason === 'stop') await optOut(db, now, handle, bot.instance, 'asked');
}

/**
 * Did this message bring the bot in, or was it tagged already? If the post above
 * didn't tag it, the person typed the name. If they are adding to their own
 * message, it counts as much as that one did. When in doubt, no.
 */
async function calledIn(
  db: D1Database,
  bot: BotRow,
  parent: string,
  ownThread: boolean,
  above: Record<string, unknown> | undefined,
): Promise<boolean> {
  if (above === undefined) return false;
  if (!array(above['mentions']).some((m) => object(m)['id'] === bot.account_id)) return true;
  if (!ownThread) return false;
  const first = await db
    .prepare('SELECT gate FROM mentions WHERE id=?')
    .bind(parent)
    .first<{ gate: string | null }>();
  return first !== null && first.gate === null;
}

/** Bot and AI rules the server publishes right now. No token is sent. */
export async function fetchBotRules(fetchFn: Fetch, baseUrl: string): Promise<string[]> {
  return botRules(await call(fetchFn, baseUrl + '/api/v1/instance/rules'));
}

/** Weekly for the rules, daily for the bot's own profile. */
export async function recheck(env: Env, deps: Deps, bot: BotRow): Promise<void> {
  const now = deps.now();
  const base = parseInstance(bot.instance, true)?.baseUrl;
  if (base === undefined) return;
  const fetchFn = politeFetch(env.DB, deps);
  if (now - bot.verified_at >= 86400) {
    const me = await verifyCredentials(fetchFn, base, await openToken(env, bot));
    if (me.id !== bot.account_id) throw new Error('identity_changed');
    await env.DB.prepare('UPDATE bot SET profile=?,verified_at=? WHERE id=1')
      .bind(JSON.stringify({ bot: me.bot, bio: visible(me.note, 2000, 20_000) }), now)
      .run();
  }
  if (now - bot.rules_at >= 7 * 86400) {
    const rules = JSON.stringify(await fetchBotRules(fetchFn, base));
    await env.DB.prepare('UPDATE bot SET live_rules=?,rules_at=? WHERE id=1')
      .bind(rules, now)
      .run();
    if (rules !== bot.live_rules)
      await audit(env.DB, now, {
        owner: OWNER_ID,
        actor: 'system',
        action: 'policy.changed',
        target: bot.instance,
        outcome: 'review',
      });
  }
}
