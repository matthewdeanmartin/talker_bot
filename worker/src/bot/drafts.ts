import type { Flag } from './compose';
import { LIMIT, clean, compose, flagsFor, lengthOf, refusal, replyVisibility } from './compose';
import { REPLIES_PER_THREAD } from './consent';
import type { BotRow, CurrentPolicy, Settings } from './state';
import { currentPolicy, readBot, readSettings } from './state';
import { audit } from '../audit';
import { Refusal } from '../mcp/format';
import { OWNER_ID } from '../owner/config';
import { randomToken, sha256Hex } from '../util/b64';

/**
 * The queue. Every status change is a compare-and-swap in one SQL statement, so
 * the poster, the owner and a drafting agent can't overwrite each other.
 *
 *   pending --approve--> approved --claim--> publishing --> published
 *      |  ^                 |                   |--> failed      (server said no)
 *      |  +---any change----+                   |--> uncertain   (might be out)
 *      +--> rejected | withdrawn                 +--> approved    (429, wait)
 */
export type Status =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'withdrawn'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'uncertain';

export interface Draft {
  id: string;
  kind: 'post' | 'reply';
  status: Status;
  author: string;
  request: string;
  text: string;
  body: string;
  visibility: string;
  digest: string;
  story: string | null;
  mention: string | null;
  flags: string;
  created_at: number;
  updated_at: number;
  approved_at: number | null;
  approved_digest: string | null;
  claimed_at: number | null;
  status_id: string | null;
  status_url: string | null;
  error: string | null;
}
export interface Mention {
  id: string;
  author_id: string;
  acct: string;
  text: string;
  bot_said: string;
  visibility: string;
  thread: string;
  aside: number;
  /** JSON list of the other people whose conversation it is. */
  hosts: string;
  at: number;
  said_at: number;
  gate: string | null;
  state: string;
}
export interface Story {
  id: string;
  feed: string;
  url: string;
  title: string;
  summary: string;
  seen_at: number;
  state: string;
}

export const MAX_PENDING = 20;
export const OWNER_AUTHOR = 'owner';

export const getDraft = (db: D1Database, id: string) =>
  db.prepare('SELECT * FROM drafts WHERE id=?').bind(id).first<Draft>();
export const getMention = (db: D1Database, id: string) =>
  db.prepare('SELECT * FROM mentions WHERE id=?').bind(id).first<Mention>();
export const getStory = (db: D1Database, id: string) =>
  db.prepare('SELECT * FROM stories WHERE id=?').bind(id).first<Story>();

export async function context(db: D1Database, now: number) {
  const settings = await readSettings(db);
  const bot = await readBot(db);
  if (bot === null) throw new Refusal('no_bot_account');
  return { settings, bot, policy: await currentPolicy(db, settings, bot, now) };
}
export interface Context {
  settings: Settings;
  bot: BotRow;
  policy: CurrentPolicy;
}

/** Everything an approval covers. */
const digestOf = (body: string, visibility: string, replyTo: string | null, version: string) =>
  sha256Hex(JSON.stringify([body, visibility, replyTo, version]));

/** `name@host` in full, for opt-outs. Local authors have no host in `acct`. */
export const fullHandle = (acct: string, instance: string) =>
  (acct.includes('@') ? acct : `${acct}@${instance}`).toLowerCase();

const hostsOf = (m: Mention) => {
  const hosts = JSON.parse(m.hosts) as string[];
  return hosts.length ? ` (${hosts.join(', ')})` : '';
};

async function render(
  policy: CurrentPolicy,
  d: { author: string; text: string },
  story: Story | null,
  mention: Mention | null,
) {
  const human = d.author === OWNER_AUTHOR;
  const body = compose({
    text: d.text,
    human,
    to: mention?.acct,
    link: story?.url,
    tag: policy.tag,
  });
  const visibility = mention
    ? replyVisibility(mention.visibility, policy.visibility)
    : policy.visibility;
  const flags: Flag[] = human
    ? []
    : story
      ? flagsFor(d.text, `${story.title}\n${story.summary}`, story.title)
      : flagsFor(d.text, `${mention?.text ?? ''}\n${mention?.bot_said ?? ''}`);
  if (mention?.aside)
    flags.push({
      rule: 'side-conversation',
      detail: `This is in someone else's conversation${hostsOf(mention)}. They didn't invite the bot. Check it would be welcome.`,
    });
  return {
    body,
    visibility,
    flags,
    digest: await digestOf(body, visibility, mention?.id ?? null, policy.version),
  };
}

function checkText(raw: string): string {
  const text = clean(raw);
  const no = refusal(text);
  if (no !== null) throw new Refusal(no);
  return text;
}

async function mayAnswer(db: D1Database, bot: BotRow, m: Mention): Promise<void> {
  const out = await db
    .prepare('SELECT 1 FROM opt_outs WHERE acct=?1 OR acct IN (SELECT value FROM json_each(?2))')
    .bind(fullHandle(m.acct, bot.instance), m.hosts)
    .first();
  if (out) throw new Refusal('opted_out');
  const used = await db
    .prepare(
      `SELECT count(*) AS n FROM drafts d JOIN mentions m ON m.id=d.mention
       WHERE m.author_id=? AND m.thread=? AND m.id<>? AND d.status NOT IN ('rejected','withdrawn','failed')`,
    )
    .bind(m.author_id, m.thread, m.id)
    .first<number>('n');
  if ((used ?? 0) >= REPLIES_PER_THREAD) throw new Refusal('thread_cap');
}

export interface NewDraft {
  kind: 'post' | 'reply';
  /** Mention ID for a reply, story ID for a post. Only the owner may omit it. */
  ref: string | null;
  text: string;
  author: string;
  request: string;
  extraFlags?: Flag[];
}

/** The one way into the queue, whoever is writing. */
export async function createDraft(db: D1Database, now: number, n: NewDraft): Promise<Draft> {
  const again = await db
    .prepare('SELECT * FROM drafts WHERE author=? AND request=?')
    .bind(n.author, n.request)
    .first<Draft>();
  if (again) return again;

  const ctx = await context(db, now);
  const text = checkText(n.text);
  let story: Story | null = null;
  let mention: Mention | null = null;
  if (n.kind === 'reply') {
    mention = n.ref === null ? null : await getMention(db, n.ref);
    if (mention === null || !['open', 'drafting', 'error'].includes(mention.state))
      throw new Refusal('not_an_open_mention');
    if (!ctx.settings.replies) throw new Refusal('replies_off');
    await mayAnswer(db, ctx.bot, mention);
  } else if (n.ref !== null) {
    if (!ctx.settings.posts) throw new Refusal('posts_off');
    story = await getStory(db, n.ref);
    if (story === null || !['open', 'drafting', 'error'].includes(story.state))
      throw new Refusal('not_an_open_story');
  } else if (n.author !== OWNER_AUTHOR) throw new Refusal('not_an_open_story');

  const waiting = await db
    .prepare("SELECT count(*) AS n FROM drafts WHERE status='pending'")
    .first<number>('n');
  if (n.author !== OWNER_AUTHOR && (waiting ?? 0) >= MAX_PENDING) throw new Refusal('queue_full');

  const r = await render(ctx.policy, { author: n.author, text }, story, mention);
  if (lengthOf(r.body) > LIMIT) throw new Refusal('too_long');
  const id = 'd_' + randomToken(9);
  const statements = [
    db
      .prepare(
        `INSERT INTO drafts (id,kind,status,author,request,text,body,visibility,digest,story,mention,flags,created_at,updated_at)
         VALUES (?1,?2,'pending',?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?12)`,
      )
      .bind(
        id,
        n.kind,
        n.author,
        n.request,
        text,
        r.body,
        r.visibility,
        r.digest,
        story?.id ?? null,
        mention?.id ?? null,
        JSON.stringify([...r.flags, ...(n.extraFlags ?? [])]),
        now,
      ),
  ];
  if (mention)
    statements.push(db.prepare("UPDATE mentions SET state='drafted' WHERE id=?").bind(mention.id));
  if (story)
    statements.push(db.prepare("UPDATE stories SET state='drafted' WHERE id=?").bind(story.id));
  try {
    await db.batch(statements);
  } catch (err) {
    // The unique indexes allow one live draft per mention or story.
    if (String(err).includes('UNIQUE')) throw new Refusal('already_drafted');
    throw err;
  }
  await audit(db, now, {
    owner: OWNER_ID,
    actor: n.author,
    action: 'draft.create',
    target: id,
    outcome: 'ok',
  });
  const made = await getDraft(db, id);
  if (made === null) throw new Error('insert did not persist');
  return made;
}

/** Replaces the words. Whatever was approved no longer is. */
export async function reviseDraft(
  db: D1Database,
  now: number,
  id: string,
  rawText: string,
  actor: string,
): Promise<Draft> {
  const d = await getDraft(db, id);
  if (d === null || (actor !== OWNER_AUTHOR && d.author !== actor)) throw new Refusal('not_found');
  if (d.status !== 'pending' && d.status !== 'approved') throw new Refusal('not_editable');
  const { policy } = await context(db, now);
  const text = checkText(rawText);
  return save(db, now, d, text, policy, actor, 'draft.revise');
}

async function save(
  db: D1Database,
  now: number,
  d: Draft,
  text: string,
  policy: CurrentPolicy,
  actor: string,
  action: string,
): Promise<Draft> {
  const r = await render(
    policy,
    { author: d.author, text },
    d.story ? await getStory(db, d.story) : null,
    d.mention ? await getMention(db, d.mention) : null,
  );
  if (lengthOf(r.body) > LIMIT) throw new Refusal('too_long');
  const saved = await db
    .prepare(
      `UPDATE drafts SET status='pending',text=?1,body=?2,visibility=?3,digest=?4,flags=?5,updated_at=?6,
         approved_at=NULL,approved_digest=NULL,error=NULL
       WHERE id=?7 AND status=?8 AND digest=?9 RETURNING *`,
    )
    .bind(
      text,
      r.body,
      r.visibility,
      r.digest,
      JSON.stringify(r.flags),
      now,
      d.id,
      d.status,
      d.digest,
    )
    .first<Draft>();
  if (saved === null) throw new Refusal('changed_meanwhile');
  await audit(db, now, { owner: OWNER_ID, actor, action, target: d.id, outcome: 'ok' });
  return saved;
}

/**
 * Rebuilds a draft under today's rules. If the result differs from what is
 * stored, the draft goes back to pending with the new version. True when it was
 * still current.
 */
export async function stillCurrent(
  db: D1Database,
  now: number,
  d: Draft,
  policy: CurrentPolicy,
): Promise<boolean> {
  const r = await render(
    policy,
    d,
    d.story ? await getStory(db, d.story) : null,
    d.mention ? await getMention(db, d.mention) : null,
  );
  if (r.digest === d.digest && (d.status !== 'approved' || d.approved_digest === d.digest))
    return true;
  await save(db, now, d, d.text, policy, 'system', 'draft.policy_changed');
  return false;
}

/** Approves exactly the version the owner was looking at. */
export async function approveDraft(
  db: D1Database,
  now: number,
  id: string,
  digest: string,
  actor: string,
): Promise<Draft> {
  const d = await getDraft(db, id);
  if (d === null) throw new Refusal('not_found');
  if (d.status !== 'pending') throw new Refusal('not_pending');
  const { bot, policy } = await context(db, now);
  if (d.mention) {
    const m = await getMention(db, d.mention);
    if (m) await mayAnswer(db, bot, m);
  }
  if (d.digest !== digest || !(await stillCurrent(db, now, d, policy)))
    throw new Refusal('changed_meanwhile');
  const row = await db
    .prepare(
      `UPDATE drafts SET status='approved',approved_at=?1,approved_digest=digest,updated_at=?1,error=NULL
       WHERE id=?2 AND status='pending' AND digest=?3 RETURNING *`,
    )
    .bind(now, id, digest)
    .first<Draft>();
  if (row === null) throw new Refusal('changed_meanwhile');
  await audit(db, now, {
    owner: OWNER_ID,
    actor,
    action: 'draft.approve',
    target: id,
    outcome: 'ok',
    detail: digest.slice(0, 16),
  });
  return row;
}

/** Moves a draft out of the queue, or back to pending. */
export async function moveDraft(
  db: D1Database,
  now: number,
  id: string,
  to: 'pending' | 'rejected' | 'withdrawn',
  actor: string,
): Promise<Draft> {
  const from = to === 'pending' ? ['approved', 'failed'] : ['pending', 'approved', 'failed'];
  const d = await getDraft(db, id);
  if (d === null || (actor.startsWith('agent:') && d.author !== actor))
    throw new Refusal('not_found');
  if (!from.includes(d.status)) throw new Refusal('not_allowed_now');
  const row = await db
    .prepare(
      `UPDATE drafts SET status=?1,updated_at=?2,approved_at=NULL,approved_digest=NULL,
         claimed_at=NULL WHERE id=?3 AND status=?4 RETURNING *`,
    )
    .bind(to, now, id, d.status)
    .first<Draft>();
  if (row === null) throw new Refusal('changed_meanwhile');
  if (to !== 'pending') await closeSource(db, row);
  await audit(db, now, {
    owner: OWNER_ID,
    actor,
    action: 'draft.' + to,
    target: id,
    outcome: 'ok',
  });
  return row;
}

/** A dropped draft isn't written again unless the owner reopens its source. */
export async function closeSource(db: D1Database, d: Draft): Promise<void> {
  if (d.mention)
    await db.prepare("UPDATE mentions SET state='declined' WHERE id=?").bind(d.mention).run();
  if (d.story)
    await db.prepare("UPDATE stories SET state='declined' WHERE id=?").bind(d.story).run();
}

/** The writer understood that the bot isn't wanted. It may only ever silence it. */
export async function notWelcome(db: D1Database, now: number, m: Mention, instance: string) {
  await optOut(db, now, fullHandle(m.acct, instance), instance, 'sensed');
  await db
    .prepare("UPDATE mentions SET state='gated',gate='unwelcome',text='' WHERE id=?")
    .bind(m.id)
    .run();
}

/** Permanent until the owner removes it. Unsent answers to them are withdrawn. */
export async function optOut(
  db: D1Database,
  now: number,
  handle: string,
  instance: string,
  source: 'asked' | 'sensed' | 'owner',
): Promise<void> {
  const acct = handle.toLowerCase();
  const local = acct.endsWith('@' + instance) ? acct.slice(0, -instance.length - 1) : acct;
  // Also answers to others that would land in this person's conversation.
  const theirs =
    'mention IN (SELECT id FROM mentions WHERE lower(acct) IN (?2,?3) OR EXISTS (SELECT 1 FROM json_each(hosts) WHERE value=?2))';
  await db.batch([
    db
      .prepare('INSERT OR IGNORE INTO opt_outs (acct,source,at) VALUES (?,?,?)')
      .bind(acct, source, now),
    db
      .prepare(
        `UPDATE drafts SET status='withdrawn',error='opted_out',updated_at=?1
         WHERE status IN ('pending','approved') AND ${theirs}`,
      )
      .bind(now, acct, local),
    db
      .prepare(
        `UPDATE mentions SET state='gated',gate='opted_out',text=''
         WHERE state IN ('open','drafting','error') AND lower(acct) IN (?1,?2)`,
      )
      .bind(acct, local),
  ]);
  await audit(db, now, {
    owner: OWNER_ID,
    actor: source === 'owner' ? 'owner' : 'system',
    action: 'optout.add',
    outcome: 'ok',
    detail: source,
  });
}
