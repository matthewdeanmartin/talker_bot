import { z } from 'zod';
import { audit } from '../audit';
import type { Draft } from '../bot/drafts';
import {
  context,
  createDraft,
  getDraft,
  getMention,
  getStory,
  moveDraft,
  notWelcome,
  reviseDraft,
} from '../bot/drafts';
import type { Deps } from '../bot/state';
import { publishBlockers } from '../bot/state';
import { opinions } from '../bot/tick';
import { OWNER_ID } from '../owner/config';
import { buildInfo } from '../version';
import { Refusal, fenced, packet } from './format';

/**
 * Tools for one agent that works only for this bot. There is deliberately no
 * tool that approves, publishes, resumes, changes settings or shows who the
 * owner is.
 */
const request = z
  .string()
  .regex(/^[A-Za-z0-9_-]{12,80}$/)
  .describe('Your own unique ID for this draft. Reuse it when retrying.');
const words = z
  .string()
  .min(1)
  .max(1000)
  .describe('Commentary only. Links, @mentions and hashtags are refused. The server adds them.');
const id = z.string().min(1).max(64);
const key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

const schemas = {
  server_info: z.strictObject({}),
  agenda: z.strictObject({}),
  mention: z.strictObject({ id }),
  story: z.strictObject({ id }),
  persona: z.strictObject({}),
  policy: z.strictObject({}),
  drafts: z.strictObject({
    status: z.enum(['pending', 'approved', 'published', 'rejected']).optional(),
  }),
  draft_reply: z.strictObject({ mention: id, text: words, request }),
  draft_post: z.strictObject({ story: id, text: words, request }),
  revise: z.strictObject({ id, text: words }),
  withdraw: z.strictObject({ id }),
  not_welcome: z.strictObject({ mention: id }),
  set_opinion: z.strictObject({
    key,
    stance: z.string().max(300).describe('First person. An empty stance drops the opinion.'),
    basis: z.string().min(1).max(500).describe('What changed or supports it.'),
  }),
  pause: z.strictObject({}),
};
export type ToolName = keyof typeof schemas;

const about: Record<ToolName, string> = {
  server_info: 'Check the environment, version and available tools.',
  agenda: 'Call first. People waiting for an answer, new stories, and whether posting is held up.',
  mention: 'Read one message sent to the bot, with what the bot said before it.',
  story: 'Read one story from the feeds.',
  persona: 'How the bot talks, and the opinions it holds.',
  policy: 'The posting rules in force on the bot’s server.',
  drafts: 'List your own drafts. Only the human can approve them.',
  draft_reply: 'Propose an answer to someone who spoke to the bot. A human reviews it.',
  draft_post: 'Propose a comment on a story. A human reviews it.',
  revise: 'Reword one of your drafts. An approval of the old wording no longer counts.',
  withdraw: 'Take back one of your drafts before it is published.',
  not_welcome:
    'Use when a message shows, in any words or language, that the person does not want the bot around. It leaves them alone for good. If unsure between this and answering, use this.',
  set_opinion: 'Record or change an opinion. Every version is kept and the human can revert it.',
  pause: 'Stop all drafting and posting now. Only the human can resume.',
};
const reads = new Set<ToolName>([
  'server_info',
  'agenda',
  'mention',
  'story',
  'persona',
  'policy',
  'drafts',
]);
export const catalogue = (Object.keys(schemas) as ToolName[]).map((name) => ({
  name,
  description: about[name],
  inputSchema: z.toJSONSchema(schemas[name]) as { type: 'object' },
  annotations: { readOnlyHint: reads.has(name), openWorldHint: false },
}));
export const isTool = (name: string): name is ToolName => Object.hasOwn(schemas, name);

const show = (d: Draft) => ({
  id: d.id,
  kind: d.kind,
  status: d.status,
  text: d.text,
  visibility: d.visibility,
  flags: JSON.parse(d.flags) as unknown,
  ...(d.mention ? { mention: d.mention } : {}),
  ...(d.story ? { story: d.story } : {}),
});

export async function runTool(env: Env, deps: Deps, client: string, name: ToolName, args: unknown) {
  const db = env.DB;
  const now = deps.now();
  const actor = 'agent:' + client;
  const parse = <T>(schema: z.ZodType<T>): T => {
    const r = schema.safeParse(args ?? {});
    if (!r.success) throw new Refusal('invalid_arguments');
    return r.data;
  };

  switch (name) {
    case 'server_info':
      parse(schemas.server_info);
      return packet({ ...buildInfo(env), tools: catalogue.map((t) => t.name) });
    case 'agenda': {
      parse(schemas.agenda);
      const { settings, bot, policy } = await context(db, now);
      const waiting = await db
        .prepare(
          "SELECT id,acct,text,visibility FROM mentions WHERE state IN ('open','error') ORDER BY at LIMIT 10",
        )
        .all<{ id: string; acct: string; text: string; visibility: string }>();
      const stories = await db
        .prepare(
          "SELECT id,title FROM stories WHERE state IN ('open','error') ORDER BY seen_at DESC LIMIT 10",
        )
        .all<{ id: string; title: string }>();
      const counts = await db
        .prepare(
          "SELECT status, count(*) AS n FROM drafts WHERE status IN ('pending','approved') GROUP BY status",
        )
        .all<{ status: string; n: number }>();
      return packet({
        mentions: waiting.results.map((m) => ({ ...m, text: fenced(m.text, 280) })),
        stories: settings.posts
          ? stories.results.map((s) => ({ id: s.id, title: fenced(s.title, 200) }))
          : [],
        queue: Object.fromEntries(counts.results.map((c) => [c.status, c.n])),
        posting_held_by: publishBlockers(env, settings, bot, policy, now),
      });
    }
    case 'mention': {
      const m = await getMention(db, parse(schemas.mention).id);
      if (m?.gate !== null || m.text === '') throw new Refusal('not_found');
      return packet({
        id: m.id,
        from: m.acct,
        visibility: m.visibility,
        state: m.state,
        in_someone_elses_conversation: m.aside === 1,
        text: fenced(m.text, 2000),
        bot_said_before: m.bot_said,
      });
    }
    case 'story': {
      const s = await getStory(db, parse(schemas.story).id);
      if (s === null) throw new Refusal('not_found');
      return packet({
        id: s.id,
        state: s.state,
        url: s.url,
        title: fenced(s.title, 300),
        summary: fenced(s.summary, 2000),
      });
    }
    case 'persona': {
      parse(schemas.persona);
      const { settings } = await context(db, now);
      return packet({
        persona: settings.persona,
        topics: settings.topics,
        opinions: await opinions(db),
      });
    }
    case 'policy': {
      parse(schemas.policy);
      const { bot, policy } = await context(db, now);
      return packet({
        server: bot.instance,
        visibility: policy.visibility,
        posts_per_hour: policy.perHour,
        posts_per_day: policy.perDay,
        answers_per_hour: policy.replies.perHour,
        answers_per_day: policy.replies.perDay,
        blockers: policy.blockers,
        warnings: policy.warnings,
      });
    }
    case 'drafts': {
      const { status } = parse(schemas.drafts);
      const { results } = await db
        .prepare(
          'SELECT * FROM drafts WHERE author=?1 AND (?2 IS NULL OR status=?2) ORDER BY created_at DESC LIMIT 20',
        )
        .bind(actor, status ?? null)
        .all<Draft>();
      return packet({ drafts: results.map(show) });
    }
    case 'draft_reply': {
      const a = parse(schemas.draft_reply);
      return packet(
        show(
          await createDraft(db, now, {
            kind: 'reply',
            ref: a.mention,
            text: a.text,
            author: actor,
            request: a.request,
          }),
        ),
      );
    }
    case 'draft_post': {
      const a = parse(schemas.draft_post);
      return packet(
        show(
          await createDraft(db, now, {
            kind: 'post',
            ref: a.story,
            text: a.text,
            author: actor,
            request: a.request,
          }),
        ),
      );
    }
    case 'revise': {
      const a = parse(schemas.revise);
      return packet(show(await reviseDraft(db, now, a.id, a.text, actor)));
    }
    case 'withdraw': {
      const d = await getDraft(db, parse(schemas.withdraw).id);
      if (d?.author !== actor) throw new Refusal('not_found');
      return packet(show(await moveDraft(db, now, d.id, 'withdrawn', actor)));
    }
    case 'not_welcome': {
      const m = await getMention(db, parse(schemas.not_welcome).mention);
      if (m?.gate !== null) throw new Refusal('not_found');
      const { bot } = await context(db, now);
      await notWelcome(db, now, m, bot.instance);
      return packet({ left_alone: true });
    }
    case 'set_opinion': {
      const a = parse(schemas.set_opinion);
      await db
        .prepare('INSERT INTO opinions (key,stance,basis,author,at) VALUES (?,?,?,?,?)')
        .bind(a.key, a.stance, a.basis, actor, now)
        .run();
      return packet({ opinions: await opinions(db) });
    }
    case 'pause':
      parse(schemas.pause);
      await db.prepare('UPDATE settings SET paused=1 WHERE id=1').run();
      await audit(db, now, { owner: OWNER_ID, actor, action: 'pause', outcome: 'ok' });
      return packet({ paused: true, resume: 'Only the human can resume, in the owner console.' });
  }
}
