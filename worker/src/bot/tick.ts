import { audit } from '../audit';
import { UpstreamError } from '../mastodon/client';
import { Refusal } from '../mcp/format';
import { OWNER_ID } from '../owner/config';
import type { Mention, Story } from './drafts';
import { hangBell, hasBell, LISTEN_ANYWAY } from './bell';
import { createDraft, notWelcome } from './drafts';
import { pollFeeds } from './feeds';
import { listen, recheck } from './listen';
import { publishNext } from './publish';
import type { Deps, Settings } from './state';
import { readBot, readSettings, take } from './state';
import type { Task } from './think';
import { ThinkError, UNWELCOME, secondLook, think } from './think';

const DRAFTS_PER_TICK = 3;
const LEASE_SECONDS = 600;
const KEEP_TEXT_SECONDS = 30 * 86400;
const KEEP_LOG_SECONDS = 90 * 86400;

const codeOf = (err: unknown) =>
  err instanceof UpstreamError
    ? err.code
    : err instanceof ThinkError || err instanceof Refusal
      ? err.message
      : 'internal';

/** One pass: listen, read feeds, draft, publish. The queue runs one at a time. */
export async function tick(env: Env, deps: Deps): Promise<void> {
  const db = env.DB;
  const step = async (name: string, run: () => Promise<unknown>) => {
    try {
      await run();
      return true;
    } catch (err) {
      await audit(db, deps.now(), {
        owner: OWNER_ID,
        actor: 'system',
        action: 'tick.' + name,
        outcome: 'error',
        detail: codeOf(err),
      });
      return false;
    }
  };
  await step('tidy', () => tidy(db, deps.now()));
  const bot = await readBot(db);
  if (bot === null) return;
  const settings = await readSettings(db);
  await step('recheck', () => recheck(env, deps, bot));
  await step('push', () => hangBell(env, deps, bot));
  // Listening goes on while paused: that is how the bot hears "stop".
  const heard =
    (await shouldListen(db, deps.now())) &&
    (await step('listen', () => listen(env, deps, settings, bot)));
  if (settings.paused) return;
  await step('feeds', () => pollFeeds(env, deps, settings));
  if (settings.builtin) await step('draft', () => draftSome(env, deps));
  // Never speak without having checked whether someone asked the bot to stop.
  if (heard) await step('publish', () => publishNext(env, deps));
}

/**
 * With a doorbell there is no need to keep asking. Listen when it rang, before
 * anything is said, and once an hour in case a ring was lost.
 */
async function shouldListen(db: D1Database, now: number): Promise<boolean> {
  const bot = await readBot(db);
  if (bot === null) return false;
  if (!hasBell(bot, now) || bot.rung_at > bot.listened_at) return true;
  if (bot.listened_at <= now - LISTEN_ANYWAY) return true;
  return (
    (await db.prepare("SELECT 1 FROM drafts WHERE status='approved' LIMIT 1").first()) !== null
  );
}

type Source = { kind: 'reply'; row: Mention } | { kind: 'post'; row: Story };

/** Takes the oldest open item, so two writers never work on the same one. */
async function lease(db: D1Database, now: number, settings: Settings): Promise<Source | null> {
  const claim = <T>(table: 'mentions' | 'stories', order: string) =>
    db
      .prepare(
        `UPDATE ${table} SET state='drafting',lease=?1
         WHERE id=(SELECT id FROM ${table} WHERE state='open' OR (state='drafting' AND lease<?2)
                   ORDER BY ${order} LIMIT 1) RETURNING *`,
      )
      .bind(now, now - LEASE_SECONDS)
      .first<T>();
  if (settings.replies) {
    const row = await claim<Mention>('mentions', 'at');
    if (row) return { kind: 'reply', row };
  }
  if (settings.posts) {
    const row = await claim<Story>('stories', 'seen_at DESC');
    if (row) return { kind: 'post', row };
  }
  return null;
}

export async function opinions(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT key, stance, basis FROM opinions
       WHERE seq IN (SELECT max(seq) FROM opinions GROUP BY key) AND stance<>'' ORDER BY key LIMIT 30`,
    )
    .all<{ key: string; stance: string; basis: string }>();
  return results;
}

async function recentWords(db: D1Database): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT text FROM drafts WHERE status='published' ORDER BY claimed_at DESC LIMIT 5")
    .all<{ text: string }>();
  return results.map((r) => r.text);
}

export async function draftSome(env: Env, deps: Deps): Promise<number> {
  const db = env.DB;
  let made = 0;
  for (let i = 0; i < DRAFTS_PER_TICK; i++) {
    const settings = await readSettings(db);
    const waiting = await db
      .prepare("SELECT count(*) AS n FROM drafts WHERE status='pending'")
      .first<number>('n');
    if ((waiting ?? 0) >= 20) return made;
    const now = deps.now();
    const day = Math.floor(now / 86400);
    const spend = () => take(db, `model:${day}`, settings.model_calls_per_day, (day + 2) * 86400);
    const item = await lease(db, now, settings);
    if (item === null) return made;
    const table = item.kind === 'reply' ? 'mentions' : 'stories';
    const settle = (state: string) =>
      db
        .prepare(`UPDATE ${table} SET state=? WHERE id=? AND state='drafting'`)
        .bind(state, item.row.id)
        .run();
    if (!(await spend())) {
      await settle('open');
      return made;
    }
    const task: Task = {
      kind: item.kind,
      persona: settings.persona,
      opinions: await opinions(db),
      recent: await recentWords(db),
      source:
        item.kind === 'reply'
          ? { text: item.row.text, botSaid: item.row.bot_said }
          : { text: item.row.summary, title: item.row.title },
    };
    try {
      const text = await think(deps.fetch, env.OPENROUTER_API_KEY, settings.model, task);
      if (text === UNWELCOME && item.kind === 'reply') {
        const bot = await readBot(db);
        if (bot) await notWelcome(db, deps.now(), item.row, bot.instance);
        continue;
      }
      if (text === null || text === UNWELCOME) {
        await settle('declined');
        continue;
      }
      const extraFlags =
        settings.second_look && (await spend())
          ? await secondLook(
              deps.fetch,
              env.OPENROUTER_API_KEY,
              settings.model,
              text,
              JSON.stringify(task.source),
            ).catch(() => [{ rule: 'second-look', detail: 'The second look failed.' }])
          : [];
      await createDraft(db, deps.now(), {
        kind: item.kind,
        ref: item.row.id,
        text,
        author: 'builtin:' + settings.model,
        request: crypto.randomUUID(),
        extraFlags,
      });
      made++;
    } catch (err) {
      // Shown in the owner UI with a button to try again. No automatic retry.
      await settle('error');
      throw err;
    }
  }
  return made;
}

/** Other people's words are kept for 30 days, and who they were for 90. */
async function tidy(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM usage WHERE expires_at<?').bind(now),
    db.prepare('DELETE FROM mcp_grants WHERE expires_at<?').bind(now),
    db.prepare('DELETE FROM owner_sessions WHERE expires_at<?').bind(now),
    db.prepare('DELETE FROM audit_log WHERE at<?').bind(now - KEEP_LOG_SECONDS),
    db
      .prepare(
        'DELETE FROM mentions WHERE at<? AND id NOT IN (SELECT mention FROM drafts WHERE mention IS NOT NULL)',
      )
      .bind(now - KEEP_LOG_SECONDS),
    db
      .prepare(
        "UPDATE mentions SET text='',bot_said='',state=CASE WHEN state='drafted' THEN state ELSE 'gated' END WHERE at<? AND text<>''",
      )
      .bind(now - KEEP_TEXT_SECONDS),
    db
      .prepare(
        'DELETE FROM stories WHERE seen_at<? AND id NOT IN (SELECT story FROM drafts WHERE story IS NOT NULL)',
      )
      .bind(now - KEEP_TEXT_SECONDS),
  ]);
}
