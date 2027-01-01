import { audit } from '../audit';
import { mastodonRead, mastodonWrite, UpstreamError } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import { array, object, Refusal, visible } from '../mcp/format';
import { OWNER_ID } from '../owner/config';
import type { Draft } from './drafts';
import {
  closeSource,
  context,
  getDraft,
  getMention,
  optOut,
  fullHandle,
  stillCurrent,
} from './drafts';
import { isStop } from './consent';
import type { BotRow, CurrentPolicy, Deps } from './state';
import { openToken, politeFetch, publishBlockers } from './state';
import { stillWelcome } from './welcome';

const STUCK_SECONDS = 300;

async function finish(
  db: D1Database,
  now: number,
  id: string,
  status: 'published' | 'failed' | 'uncertain' | 'approved',
  extra: { statusId?: string; url?: string; error?: string } = {},
): Promise<void> {
  // A row put back after a 429 never went out, so it doesn't use up pacing.
  await db
    .prepare(
      `UPDATE drafts SET status=?1,updated_at=?2,status_id=?3,status_url=?4,error=?5,
         claimed_at=CASE WHEN ?1 IN ('approved','failed') THEN NULL ELSE claimed_at END
       WHERE id=?6 AND status IN ('publishing','uncertain')`,
    )
    .bind(status, now, extra.statusId ?? null, extra.url ?? null, extra.error ?? null, id)
    .run();
  await audit(db, now, {
    owner: OWNER_ID,
    actor: 'system',
    action: 'draft.publish',
    target: id,
    outcome: status,
    ...(extra.error ? { detail: extra.error } : {}),
  });
}

const baseOf = (bot: BotRow) => {
  const instance = parseInstance(bot.instance, true);
  if (instance === null) throw new Refusal('invalid_instance');
  return instance.baseUrl;
};
const linkOf = (value: unknown) =>
  typeof value === 'string' && /^https?:\/\//.test(value) ? value : undefined;

// Anything that may be public counts, including uncertain rows.
const SENT = "s.status IN ('publishing','published','uncertain','withdrawn') AND s.claimed_at";
/**
 * Whether draft `d` may go out now. Answers and timeline posts have their own
 * pace, unless the server wrote a limit for everything. Binds ?1 to ?6.
 */
const DUE = `NOT EXISTS (SELECT 1 FROM drafts s WHERE (?2 OR s.kind=d.kind)
    AND ${SENT}>?1-CASE d.kind WHEN 'reply' THEN ?3 ELSE ?4 END)
  AND (SELECT count(*) FROM drafts s WHERE (?2 OR s.kind=d.kind) AND ${SENT}>?1-86400)
    <CASE d.kind WHEN 'reply' THEN ?5 ELSE ?6 END`;
const pace = (now: number, p: CurrentPolicy) =>
  [
    now,
    Number(p.shared),
    Math.ceil(3600 / p.replies.perHour),
    Math.ceil(3600 / p.perHour),
    p.replies.perDay,
    p.perDay,
  ] as const;

/** Publishes at most one approved draft. Returns its ID when something was sent. */
export async function publishNext(env: Env, deps: Deps): Promise<string | null> {
  const db = env.DB;
  const now = deps.now();
  // A crash after sending leaves the row here. It may be public already.
  await db
    .prepare(
      `UPDATE drafts SET status='uncertain',error='interrupted',updated_at=?1
       WHERE status='publishing' AND claimed_at<?2`,
    )
    .bind(now, now - STUCK_SECONDS)
    .run();

  const { settings, bot, policy } = await context(db, now);
  if (publishBlockers(env, settings, bot, policy, now).length > 0) return null;

  // People who asked come before the timeline. Nobody is answered while
  // something newer they said is still unread: it may be "no thanks".
  const next = await db
    .prepare(
      `SELECT * FROM drafts d WHERE status='approved' AND ${DUE}
         AND NOT EXISTS (SELECT 1 FROM mentions m JOIN mentions n ON n.author_id=m.author_id
           WHERE m.id=d.mention AND n.rowid>m.rowid AND n.state IN ('open','drafting','error'))
       ORDER BY kind='post', approved_at, id LIMIT 1`,
    )
    .bind(...pace(now, policy))
    .first<Draft>();
  if (next === null || !(await stillCurrent(db, now, next, policy))) return null;
  if (next.mention !== null && !(await welcomeBack(env, deps, next, bot, policy))) return null;

  // Pacing, pause and the live switch are checked again in the statement that
  // claims the row.
  const claimed = await db
    .prepare(
      `UPDATE drafts AS d SET status='publishing',claimed_at=?1,updated_at=?1
       WHERE id=?7 AND status='approved' AND digest=?8 AND approved_digest=?8
         AND NOT EXISTS (SELECT 1 FROM drafts WHERE status='publishing')
         AND ${DUE}
         AND EXISTS (SELECT 1 FROM settings WHERE paused=0 AND live=1)
       RETURNING *`,
    )
    .bind(...pace(now, policy), next.id, next.digest)
    .first<Draft>();
  if (claimed === null) return null;

  try {
    const token = await openToken(env, bot);
    const res = object(
      await mastodonWrite(
        politeFetch(db, deps),
        baseOf(bot),
        token,
        'POST',
        '/api/v1/statuses',
        {
          status: claimed.body,
          visibility: claimed.visibility,
          ...(claimed.mention ? { in_reply_to_id: claimed.mention } : {}),
        },
        // Mastodon returns the first post again if this key is ever repeated.
        claimed.id + '-' + claimed.digest.slice(0, 32),
      ),
    );
    const id = res['id'];
    const url = linkOf(res['url']);
    if (typeof id !== 'string') await finish(db, now, claimed.id, 'uncertain', { error: 'no_id' });
    else await finish(db, now, claimed.id, 'published', { statusId: id, ...(url ? { url } : {}) });
    return claimed.id;
  } catch (err) {
    if (!(err instanceof UpstreamError)) {
      // Nothing was sent: the token would not open, or the server name is bad.
      await finish(db, now, claimed.id, 'failed', { error: 'not_sent' });
      return null;
    }
    if (err.code === 'rate_limited') {
      await db
        .prepare('UPDATE bot SET backoff_until=? WHERE id=1')
        .bind(now + (err.retryAfter ?? 300))
        .run();
      await finish(db, now, claimed.id, 'approved', { error: 'rate_limited' });
      return null;
    }
    const refused =
      err.code === 'unauthorized' ||
      err.code === 'not_found' ||
      /^http_[34]/.test(err.reason ?? '');
    await finish(db, now, claimed.id, refused ? 'failed' : 'uncertain', { error: err.code });
    return refused ? null : claimed.id;
  }
}

/** Drops an answer that is no longer welcome. An edited message is read afresh. */
async function welcomeBack(
  env: Env,
  deps: Deps,
  d: Draft,
  bot: BotRow,
  policy: CurrentPolicy,
): Promise<boolean> {
  const db = env.DB;
  const now = deps.now();
  const m = await getMention(db, d.mention ?? '');
  if (m === null) return false;
  let token: string;
  try {
    token = await openToken(env, bot);
  } catch {
    // Nothing can be sent either. Going on files the draft as not sent.
    return true;
  }
  let found;
  try {
    found = await stillWelcome(politeFetch(db, deps), baseOf(bot), token, now, policy, d, m);
  } catch (err) {
    // No check, no answer. The draft stays approved for a later try.
    if (err instanceof UpstreamError && err.code === 'rate_limited') return false;
    throw err;
  }
  if (found === null) return true;
  const { reason, text } = found;
  const again = reason === 'changed' && text !== '' && !isStop(text);
  await db.batch([
    db
      .prepare(
        "UPDATE drafts SET status='withdrawn',error=?,updated_at=? WHERE id=? AND status='approved'",
      )
      .bind(reason, now, d.id),
    db
      .prepare('UPDATE mentions SET state=?,gate=?,text=? WHERE id=?')
      .bind(again ? 'open' : 'gated', again ? null : reason, again ? text : '', m.id),
  ]);
  if (reason === 'changed' && isStop(text))
    await optOut(db, now, fullHandle(m.acct, bot.instance), bot.instance, 'asked');
  await audit(db, now, {
    owner: OWNER_ID,
    actor: 'system',
    action: 'draft.withdrawn',
    target: d.id,
    outcome: 'ok',
    detail: reason,
  });
  return false;
}

const squash = (s: string) => s.replace(/\s+/g, '');

/**
 * Looks for an uncertain post on the bot's own timeline. Found: it is marked
 * published. Not found: `retry` lets the owner send it back for another try.
 */
export async function reconcile(env: Env, deps: Deps, id: string, retry: boolean): Promise<Draft> {
  const db = env.DB;
  const now = deps.now();
  const d = await getDraft(db, id);
  if (d === null) throw new Refusal('not_found');
  if (d.status !== 'uncertain') throw new Refusal('not_allowed_now');
  const { bot } = await context(db, now);
  const rows = array(
    await mastodonRead(
      politeFetch(db, deps),
      baseOf(bot),
      await openToken(env, bot),
      `/api/v1/accounts/${bot.account_id}/statuses`,
      new URLSearchParams({ limit: '20', exclude_reblogs: 'true' }),
    ),
  ).map(object);
  // Compare the bot's own words. Servers shorten links and rewrite mentions.
  const words = squash(d.text);
  const found = rows.find(
    (s) =>
      typeof s['id'] === 'string' &&
      (s['in_reply_to_id'] ?? null) === d.mention &&
      Date.parse(typeof s['created_at'] === 'string' ? s['created_at'] : '') / 1000 >=
        (d.claimed_at ?? 0) - 120 &&
      squash(visible(s['content'], 8000, 32000)).includes(words),
  );
  if (found) {
    const url = linkOf(found['url']);
    await finish(db, now, id, 'published', {
      statusId: String(found['id']),
      ...(url ? { url } : {}),
    });
  } else if (retry) await finish(db, now, id, 'approved', { error: 'retry' });
  return (await getDraft(db, id)) ?? d;
}

/** The "oh no" button: removes a published post from the server. */
export async function unpublish(env: Env, deps: Deps, id: string, actor: string): Promise<Draft> {
  const db = env.DB;
  const d = await getDraft(db, id);
  if (d?.status !== 'published' || d.status_id === null) throw new Refusal('not_published');
  const { bot } = await context(db, deps.now());
  try {
    await mastodonWrite(
      deps.fetch,
      baseOf(bot),
      await openToken(env, bot),
      'DELETE',
      `/api/v1/statuses/${encodeURIComponent(d.status_id)}`,
    );
  } catch (err) {
    // Already gone is what we wanted.
    if (!(err instanceof UpstreamError && err.code === 'not_found')) throw err;
  }
  await db
    .prepare("UPDATE drafts SET status='withdrawn',error='deleted',updated_at=? WHERE id=?")
    .bind(deps.now(), id)
    .run();
  await closeSource(db, d);
  await audit(db, deps.now(), {
    owner: OWNER_ID,
    actor,
    action: 'draft.delete_published',
    target: id,
    outcome: 'ok',
  });
  return (await getDraft(db, id)) ?? d;
}
