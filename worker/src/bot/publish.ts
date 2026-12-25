import { audit } from '../audit';
import { mastodonRead, mastodonWrite, UpstreamError } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import { array, object, Refusal, visible } from '../mcp/format';
import { OWNER_ID } from '../owner/config';
import type { Draft } from './drafts';
import { closeSource, context, getDraft, stillCurrent } from './drafts';
import type { BotRow, Deps } from './state';
import { openToken, politeFetch, publishBlockers } from './state';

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

  const next = await db
    .prepare("SELECT * FROM drafts WHERE status='approved' ORDER BY approved_at, id LIMIT 1")
    .first<Draft>();
  if (next === null || !(await stillCurrent(db, now, next, policy))) return null;

  // Pacing, pause and opt-outs are all checked in the statement that claims the
  // row. Anything that may be public counts, including uncertain rows.
  const sent = "status IN ('publishing','published','uncertain','withdrawn') AND claimed_at";
  const claimed = await db
    .prepare(
      `UPDATE drafts SET status='publishing',claimed_at=?1,updated_at=?1
       WHERE id=?2 AND status='approved' AND digest=?3 AND approved_digest=?3
         AND NOT EXISTS (SELECT 1 FROM drafts WHERE status='publishing')
         AND NOT EXISTS (SELECT 1 FROM drafts WHERE ${sent}>?4)
         AND (SELECT count(*) FROM drafts WHERE ${sent}>?5)<?6
         AND EXISTS (SELECT 1 FROM settings WHERE paused=0 AND live=1)
       RETURNING *`,
    )
    .bind(
      now,
      next.id,
      next.digest,
      now - Math.ceil(3600 / policy.perHour),
      now - 86400,
      policy.perDay,
    )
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
