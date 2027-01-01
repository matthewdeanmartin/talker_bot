import { Hono } from 'hono';
import { audit, recentAudit } from '../audit';
import { HUMAN_LABEL } from '../bot/compose';
import {
  OWNER_AUTHOR,
  approveDraft,
  context,
  createDraft,
  moveDraft,
  optOut,
  reviseDraft,
} from '../bot/drafts';
import { publicUrl } from '../bot/feeds';
import { fetchBotRules } from '../bot/listen';
import { reconcile, unpublish } from '../bot/publish';
import type { BotRow, Deps } from '../bot/state';
import { aad, currentPolicy, publishBlockers, readBot, readSettings } from '../bot/state';
import { importMasterKey, open, seal } from '../crypto/vault';
import { UpstreamError, appScopes, revokeToken, verifyCredentials } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import { Refusal, visible } from '../mcp/format';
import { clients, consent } from '../mcp/oauth';
import { bool, parseBody, text } from '../util/validate';
import type { Field } from '../util/validate';
import { buildInfo } from '../version';
import type { OwnerConfig } from './config';
import { OWNER_ID, hostOf, readOwnerConfig } from './config';
import type { Session } from './sessions';
import { createSession, deleteSession, loadSession } from './sessions';

interface OwnerEnv {
  Bindings: Cloudflare.Env;
  Variables: { config: OwnerConfig; session: Session; token: string };
}

/**
 * Read what is said to the bot, and post. No profile, follow, boost or DM-list
 * access. `push` lets Mastodon ring when someone speaks. It gives no access.
 */
export const BOT_SCOPES = [
  'push',
  'read:accounts',
  'read:notifications',
  'read:statuses',
  'write:statuses',
] as const;

type Code = 400 | 401 | 403 | 404 | 409 | 502 | 503;
const fail = (status: Code, error: string) => Response.json({ error }, { status });

const HANDLE = /^@?[\w.-]+@[a-z0-9.-]+(?::\d{1,5})?$/i;
const count: Field<number> = (v) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1000
    ? { ok: true, value: v }
    : { ok: false };

async function body(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

/**
 * The owner API, mounted at `/owner`. Only the localhost console may call it:
 * one exact Origin, and an owner session on everything but sign-in.
 */
export function ownerRoutes(deps: Deps): Hono<OwnerEnv> {
  const r = new Hono<OwnerEnv>();

  r.onError((err) => {
    if (err instanceof Refusal) return fail(err.message === 'not_found' ? 404 : 409, err.message);
    if (err instanceof UpstreamError)
      return err.code === 'unauthorized'
        ? fail(401, 'upstream_unauthorized')
        : fail(502, 'instance_' + err.code);
    return Response.json({ error: 'internal' }, { status: 500 });
  });

  r.use('*', async (c, next) => {
    const config = await readOwnerConfig(c.env);
    if (config === null) return fail(503, 'owner_unconfigured');
    c.set('config', config);
    if (c.req.header('Origin') !== config.uiOrigin) return fail(403, 'bad_origin');
    if (c.req.method === 'OPTIONS')
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': config.uiOrigin,
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Max-Age': '600',
          Vary: 'Origin',
        },
      });
    await next();
    c.res.headers.set('Access-Control-Allow-Origin', config.uiOrigin);
    c.res.headers.append('Vary', 'Origin');
    c.res.headers.set('Cache-Control', 'no-store');
    return undefined;
  });

  r.use('*', async (c, next) => {
    if (c.req.method === 'POST' && c.req.path === '/owner/session') {
      await next();
      return undefined;
    }
    const auth = c.req.header('Authorization') ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const session = token === '' ? null : await loadSession(c.env.DB, token, deps.now());
    if (session === null) return fail(401, 'no_session');
    if (!c.var.config.ownerHandles.has(session.handle)) {
      await deleteSession(c.env.DB, token);
      return fail(401, 'no_session');
    }
    c.set('session', session);
    c.set('token', token);
    await next();
    return undefined;
  });

  const note = (
    c: { env: Env; var: { session: Session } },
    action: string,
    target?: string,
    detail?: string,
  ) =>
    audit(c.env.DB, deps.now(), {
      owner: OWNER_ID,
      actor: OWNER_AUTHOR,
      action,
      outcome: 'ok',
      ...(target ? { target } : {}),
      ...(detail ? { detail } : {}),
    });

  // --- sign-in: "I'm me, because Mastodon says so" ---------------------------

  r.post('/session', async (c) => {
    const b = parseBody(
      {
        instance: { field: text(1, 260), required: true },
        access_token: { field: text(1, 2048), required: true },
      },
      await body(c.req.raw),
    );
    if (!b.ok) return fail(400, b.error);
    const cfg = c.var.config;
    const instance = parseInstance(b.value.instance, cfg.allowHttpLoopback);
    if (instance === null) return fail(400, 'invalid_instance');
    const denied = async (target: string) => {
      await audit(c.env.DB, deps.now(), {
        owner: OWNER_ID,
        actor: 'anonymous',
        action: 'session.create',
        target,
        outcome: 'denied',
      });
      return fail(403, 'not_owner');
    };
    // Only servers that host an owner are contacted, so a fake server can't
    // vouch for a fake owner.
    if (![...cfg.ownerHandles].some((h) => hostOf(h) === instance.host))
      return denied(instance.host);
    const me = await verifyCredentials(deps.fetch, instance.baseUrl, b.value.access_token ?? '');
    const handle = `${me.username}@${instance.host}`.toLowerCase();
    const bot = await readBot(c.env.DB);
    if (
      me.acct.toLowerCase() !== me.username.toLowerCase() ||
      !cfg.ownerHandles.has(handle) ||
      bot?.handle === handle
    )
      return denied(handle);
    const session = await createSession(c.env.DB, OWNER_ID, handle, deps.now());
    await audit(c.env.DB, deps.now(), {
      owner: OWNER_ID,
      actor: OWNER_AUTHOR,
      action: 'session.create',
      outcome: 'ok',
    });
    return c.json({ session: session.token, expires_at: session.expiresAt, owner: handle }, 201);
  });
  r.get('/session', (c) =>
    c.json({ owner: c.var.session.handle, expires_at: c.var.session.expiresAt }),
  );
  r.delete('/session', async (c) => {
    await deleteSession(c.env.DB, c.var.token);
    return c.body(null, 204);
  });

  // --- overview and settings -------------------------------------------------

  r.get('/state', async (c) => {
    const now = deps.now();
    const settings = await readSettings(c.env.DB);
    const bot = await readBot(c.env.DB);
    const policy = bot ? await currentPolicy(c.env.DB, settings, bot, now) : null;
    const used = await c.env.DB.prepare('SELECT n FROM usage WHERE bucket=?')
      .bind(`model:${Math.floor(now / 86400)}`)
      .first<number>('n');
    return c.json({
      build: buildInfo(c.env),
      settings,
      bot: bot
        ? {
            handle: bot.handle,
            instance: bot.instance,
            profile: JSON.parse(bot.profile) as unknown,
            verified_at: bot.verified_at,
            rules_at: bot.rules_at,
          }
        : null,
      policy,
      held_by: bot && policy ? publishBlockers(c.env, settings, bot, policy, now) : ['no_bot'],
      model_calls_today: used ?? 0,
      agent_clients: clients(c.env).map((x) => x.id),
      human_label: HUMAN_LABEL,
    });
  });

  r.patch('/settings', async (c) => {
    const b = parseBody(
      {
        paused: { field: bool, required: false },
        live: { field: bool, required: false },
        replies: { field: bool, required: false },
        private_replies: { field: bool, required: false },
        posts: { field: bool, required: false },
        agent: { field: bool, required: false },
        builtin: { field: bool, required: false },
        second_look: { field: bool, required: false },
        unwritten_rules: { field: bool, required: false },
        server_policy: {
          field: text(1, 20, /^(ignore|best_effort|pedantic)$/),
          required: false,
        },
        model: { field: text(3, 100, /^[\w.~-]+\/[\w.:~-]+$/), required: false },
        model_calls_per_day: { field: count, required: false },
        persona: { field: text(1, 2000), required: false },
        topics: { field: text(0, 1000), required: false },
      },
      await body(c.req.raw),
    );
    if (!b.ok) return fail(400, b.error);
    const entries = Object.entries(b.value);
    if (entries.length === 0) return fail(400, 'nothing_to_change');
    // Column names come from the fixed list above, never from the request.
    await c.env.DB.prepare(
      `UPDATE settings SET ${entries.map(([k]) => k + '=?').join(',')} WHERE id=1`,
    )
      .bind(...entries.map(([, v]) => (typeof v === 'boolean' ? Number(v) : v)))
      .run();
    if (b.value.agent === false) await c.env.DB.prepare('DELETE FROM mcp_grants').run();
    await note(
      c,
      'settings.update',
      undefined,
      entries
        .map(([k, v]) =>
          typeof v === 'boolean' || k === 'server_policy' ? `${k}=${String(v)}` : k,
        )
        .join(','),
    );
    return c.json({ settings: await readSettings(c.env.DB) });
  });

  // --- the bot's account -----------------------------------------------------

  r.post('/bot', async (c) => {
    const b = parseBody(
      {
        instance: { field: text(1, 260), required: true },
        access_token: { field: text(1, 2048), required: true },
        client_id: { field: text(1, 256), required: true },
        client_secret: { field: text(1, 256), required: true },
      },
      await body(c.req.raw),
    );
    if (!b.ok) return fail(400, b.error);
    const cfg = c.var.config;
    const instance = parseInstance(b.value.instance, cfg.allowHttpLoopback);
    if (instance === null) return fail(400, 'invalid_instance');
    const token = b.value.access_token ?? '';
    const client = {
      clientId: b.value.client_id ?? '',
      clientSecret: b.value.client_secret ?? '',
    };
    // Anything refused below also gives the token back.
    const refuse = async (status: Code, error: string) => {
      await revokeToken(deps.fetch, instance.baseUrl, client, token);
      return fail(status, error);
    };
    const me = await verifyCredentials(deps.fetch, instance.baseUrl, token);
    const handle = `${me.username}@${instance.host}`.toLowerCase();
    if (me.acct.toLowerCase() !== me.username.toLowerCase())
      return refuse(400, 'not_a_local_account');
    if (cfg.ownerHandles.has(handle)) return refuse(409, 'that_is_your_account');
    const scopes = await appScopes(deps.fetch, instance.baseUrl, token);
    if (scopes === null) return refuse(400, 'scopes_unverifiable');
    if ([...scopes].sort().join(' ') !== BOT_SCOPES.join(' ')) return refuse(400, 'wrong_scopes');

    const old = await readBot(c.env.DB);
    if (old !== null && (old.instance !== instance.host || old.account_id !== me.id))
      return refuse(409, 'disconnect_first');
    const now = deps.now();
    const where = { instance: instance.host, account_id: me.id };
    const row: BotRow = {
      ...where,
      username: me.username,
      handle,
      token_sealed: await seal(cfg.masterKey, aad(where, 'token'), token),
      client_id: client.clientId,
      client_secret_sealed: await seal(
        cfg.masterKey,
        aad(where, 'client_secret'),
        client.clientSecret,
      ),
      profile: JSON.stringify({ bot: me.bot, bio: visible(me.note, 2000, 20_000) }),
      live_rules: JSON.stringify(await fetchBotRules(deps.fetch, instance.baseUrl)),
      rules_at: now,
      verified_at: now,
      mention_cursor: old?.mention_cursor ?? null,
      backoff_until: 0,
      origin: new URL(c.req.url).origin,
      server_key: null,
      bell_at: 0,
      rung_at: 0,
      listened_at: 0,
    };
    const policy = await currentPolicy(c.env.DB, await readSettings(c.env.DB), row, now);
    if (policy.blockers.includes('banned')) return refuse(409, 'server_bans_ai_bots');
    await c.env.DB.prepare(
      `INSERT OR REPLACE INTO bot (id,instance,account_id,username,handle,token_sealed,client_id,client_secret_sealed,
         profile,live_rules,rules_at,verified_at,mention_cursor,backoff_until,origin)
       VALUES (1,?,?,?,?,?,?,?,?,?,?,?,?,0,?)`,
    )
      .bind(
        row.instance,
        row.account_id,
        row.username,
        row.handle,
        row.token_sealed,
        row.client_id,
        row.client_secret_sealed,
        row.profile,
        row.live_rules,
        now,
        now,
        row.mention_cursor,
        row.origin,
      )
      .run();
    // A bot signed in with this handle earlier must not stay an administrator.
    await c.env.DB.prepare('DELETE FROM owner_sessions WHERE handle=?').bind(handle).run();
    await note(c, 'bot.connect', handle);
    return c.json({ handle }, 201);
  });

  r.post('/bot/check', async (c) => {
    // The next tick refreshes the profile and the server's rules.
    await c.env.DB.prepare('UPDATE bot SET verified_at=0,rules_at=0 WHERE id=1').run();
    await c.env.JOBS.send('tick');
    return c.body(null, 202);
  });

  r.delete('/bot', async (c) => {
    const bot = await readBot(c.env.DB);
    if (bot === null) return fail(404, 'not_found');
    const key = await importMasterKey(c.env.TOKEN_MASTER_KEY);
    const instance = parseInstance(bot.instance, c.var.config.allowHttpLoopback);
    let revoked = false;
    try {
      if (instance)
        revoked = await revokeToken(
          deps.fetch,
          instance.baseUrl,
          {
            clientId: bot.client_id,
            clientSecret: await open(key, aad(bot, 'client_secret'), bot.client_secret_sealed),
          },
          await open(key, aad(bot, 'token'), bot.token_sealed),
        );
    } catch {
      // A changed master key can't open the token. Forget it all the same.
    }
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM bot'),
      c.env.DB.prepare('UPDATE settings SET live=0 WHERE id=1'),
      // Mention IDs belong to that server. Nothing may be sent elsewhere.
      c.env.DB.prepare(
        "UPDATE drafts SET status='withdrawn',error='bot_disconnected' WHERE status IN ('pending','approved','failed','publishing','uncertain')",
      ),
      c.env.DB.prepare(
        "UPDATE mentions SET state='gated',gate='bot_disconnected',text='',bot_said='' WHERE state<>'drafted'",
      ),
    ]);
    await note(c, 'bot.disconnect', bot.handle, revoked ? 'revoked' : 'revoke_it_on_mastodon');
    return c.json({ revoked });
  });

  r.post('/policy/answer', async (c) => {
    const b = parseBody(
      {
        question: { field: text(1, 64, /^[a-z_]+-[a-z0-9]+$/), required: true },
        answer: { field: text(2, 5, /^(ok|stop|clear)$/), required: true },
        note: { field: text(0, 300), required: false },
      },
      await body(c.req.raw),
    );
    if (!b.ok) return fail(400, b.error);
    const { policy, bot } = await context(c.env.DB, deps.now());
    const q = policy.questions.find((x) => x.id === b.value.question);
    if (!q) return fail(404, 'not_found');
    const words = (b.value.note ?? '').trim();
    if (b.value.answer === 'ok') {
      // Going against a ban takes typing the server's name.
      if (q.kind === 'ban' && words !== bot.instance) return fail(400, 'type_the_server_name');
      if (q.kind === 'permission' && words === '') return fail(400, 'say_who_gave_permission');
    }
    await c.env.DB.prepare(
      b.value.answer === 'clear'
        ? 'DELETE FROM policy_answers WHERE instance=?1 AND question=?2'
        : `INSERT OR REPLACE INTO policy_answers (instance,question,answer,note,at) VALUES (?1,?2,?3,?4,?5)`,
    )
      .bind(
        ...(b.value.answer === 'clear'
          ? [bot.instance, q.id]
          : [bot.instance, q.id, b.value.answer, words, deps.now()]),
      )
      .run();
    await note(c, 'policy.answer', q.id, b.value.answer);
    return c.json((await context(c.env.DB, deps.now())).policy);
  });

  // --- the queue -------------------------------------------------------------

  r.get('/drafts', async (c) => {
    const group = c.req.query('show') ?? 'waiting';
    const statuses: Record<string, string> = {
      waiting: "'pending'",
      approved: "'approved','publishing'",
      problems: "'failed','uncertain'",
      published: "'published'",
      dropped: "'rejected','withdrawn'",
    };
    if (!Object.hasOwn(statuses, group)) return fail(400, 'invalid_request');
    const { results } = await c.env.DB.prepare(
      `SELECT d.*, m.acct AS mention_acct, m.text AS mention_text, m.bot_said, m.visibility AS mention_visibility,
         s.title AS story_title, s.url AS story_url, s.summary AS story_summary
       FROM drafts d LEFT JOIN mentions m ON m.id=d.mention LEFT JOIN stories s ON s.id=d.story
       WHERE d.status IN (${statuses[group] ?? "''"})
       ORDER BY ${group === 'waiting' || group === 'approved' ? 'd.created_at' : 'd.updated_at DESC'} LIMIT 50`,
    ).all<{ flags: string }>();
    return c.json({
      drafts: results.map((d) => ({ ...d, flags: JSON.parse(d.flags) as unknown })),
    });
  });

  r.post('/drafts', async (c) => {
    const b = parseBody(
      {
        text: { field: text(1, 1000), required: true },
        request: { field: text(12, 80, /^[\w-]+$/), required: true },
      },
      await body(c.req.raw),
    );
    if (!b.ok) return fail(400, b.error);
    return c.json(
      await createDraft(c.env.DB, deps.now(), {
        kind: 'post',
        ref: null,
        text: b.value.text ?? '',
        author: OWNER_AUTHOR,
        request: b.value.request ?? '',
      }),
      201,
    );
  });

  r.post('/drafts/:id/:action', async (c) => {
    const b = parseBody(
      {
        digest: { field: text(64, 64, /^[0-9a-f]+$/), required: false },
        text: { field: text(1, 1000), required: false },
      },
      await body(c.req.raw),
    );
    if (!b.ok) return fail(400, b.error);
    const { id, action } = c.req.param();
    const now = deps.now();
    switch (action) {
      case 'approve':
        if (!b.value.digest) return fail(400, 'missing_field:digest');
        return c.json(await approveDraft(c.env.DB, now, id, b.value.digest, OWNER_AUTHOR));
      case 'edit':
        if (!b.value.text) return fail(400, 'missing_field:text');
        return c.json(await reviseDraft(c.env.DB, now, id, b.value.text, OWNER_AUTHOR));
      case 'reject':
        return c.json(await moveDraft(c.env.DB, now, id, 'rejected', OWNER_AUTHOR));
      case 'unapprove':
        return c.json(await moveDraft(c.env.DB, now, id, 'pending', OWNER_AUTHOR));
      case 'check':
      case 'retry':
        return c.json(await reconcile(c.env, deps, id, action === 'retry'));
      case 'delete':
        return c.json(await unpublish(c.env, deps, id, OWNER_AUTHOR));
      default:
        return fail(404, 'not_found');
    }
  });

  // --- people ----------------------------------------------------------------

  r.get('/people', async (c) => {
    const mentions = await c.env.DB.prepare(
      `SELECT id,acct,text,gate,state,at FROM mentions ORDER BY at DESC LIMIT 50`,
    ).all();
    const optOuts = await c.env.DB.prepare(
      'SELECT acct,source,at FROM opt_outs ORDER BY at DESC LIMIT 500',
    ).all();
    return c.json({ mentions: mentions.results, opt_outs: optOuts.results });
  });
  r.post('/people/mentions/:id/reopen', async (c) => {
    const row = await c.env.DB.prepare(
      "UPDATE mentions SET state='open' WHERE id=? AND state IN ('declined','error') AND gate IS NULL AND text<>'' RETURNING id",
    )
      .bind(c.req.param('id'))
      .first();
    return row ? c.body(null, 204) : fail(409, 'not_allowed_now');
  });
  r.post('/people/mentions/:id/dismiss', async (c) => {
    const row = await c.env.DB.prepare(
      "UPDATE mentions SET state='declined' WHERE id=? AND state IN ('open','error') RETURNING id",
    )
      .bind(c.req.param('id'))
      .first();
    return row ? c.body(null, 204) : fail(409, 'not_allowed_now');
  });
  r.post('/people/opt-outs', async (c) => {
    const b = parseBody(
      { acct: { field: text(3, 320, HANDLE), required: true } },
      await body(c.req.raw),
    );
    if (!b.ok) return fail(400, b.error);
    const bot = await readBot(c.env.DB);
    await optOut(
      c.env.DB,
      deps.now(),
      (b.value.acct ?? '').replace(/^@/, ''),
      bot?.instance ?? '',
      'owner',
    );
    return c.body(null, 204);
  });
  r.delete('/people/opt-outs/:acct', async (c) => {
    await c.env.DB.prepare('DELETE FROM opt_outs WHERE acct=?')
      .bind(c.req.param('acct').toLowerCase())
      .run();
    await note(c, 'optout.remove');
    return c.body(null, 204);
  });

  // --- what the bot reads and thinks -----------------------------------------

  r.get('/voice', async (c) => {
    const feeds = await c.env.DB.prepare('SELECT * FROM feeds ORDER BY name').all();
    const opinions = await c.env.DB.prepare(
      'SELECT * FROM opinions ORDER BY key, seq DESC LIMIT 500',
    ).all();
    return c.json({ feeds: feeds.results, opinions: opinions.results });
  });
  r.post('/feeds', async (c) => {
    const b = parseBody(
      {
        name: { field: text(1, 80), required: true },
        url: { field: text(8, 2000), required: true },
      },
      await body(c.req.raw),
    );
    if (!b.ok) return fail(400, b.error);
    const url = publicUrl(b.value.url ?? '', c.var.config.allowHttpLoopback);
    if (url === null) return fail(400, 'invalid_field:url');
    await c.env.DB.prepare('INSERT OR REPLACE INTO feeds (url,name) VALUES (?,?)')
      .bind(url, b.value.name ?? '')
      .run();
    await note(c, 'feed.add', new URL(url).host);
    return c.body(null, 204);
  });
  r.post('/feeds/remove', async (c) => {
    const b = parseBody({ url: { field: text(8, 2000), required: true } }, await body(c.req.raw));
    if (!b.ok) return fail(400, b.error);
    await c.env.DB.prepare('DELETE FROM feeds WHERE url=?')
      .bind(b.value.url ?? '')
      .run();
    await note(c, 'feed.remove');
    return c.body(null, 204);
  });
  r.post('/opinions', async (c) => {
    const b = parseBody(
      {
        key: { field: text(1, 64, /^[a-z0-9][a-z0-9-]*$/), required: true },
        stance: { field: text(0, 300), required: true },
        basis: { field: text(1, 500), required: true },
      },
      await body(c.req.raw),
    );
    if (!b.ok) return fail(400, b.error);
    // Going back to an old version is just another version.
    await c.env.DB.prepare('INSERT INTO opinions (key,stance,basis,author,at) VALUES (?,?,?,?,?)')
      .bind(b.value.key, b.value.stance, b.value.basis, OWNER_AUTHOR, deps.now())
      .run();
    return c.body(null, 204);
  });

  // --- the optional agent ----------------------------------------------------

  r.post('/mcp/consent', async (c) => {
    const b = parseBody({ query: { field: text(1, 4096), required: true } }, await body(c.req.raw));
    if (!b.ok) return fail(400, 'invalid_request');
    if (!(await readSettings(c.env.DB)).agent) return fail(409, 'agent_access_off');
    return consent(c.env, c.req.url, b.value.query ?? '', OWNER_ID, deps.now());
  });
  r.get('/mcp/grants', async (c) => {
    const { results } = await c.env.DB.prepare(
      'SELECT id,client_id,created_at,calls FROM mcp_grants WHERE access_hash IS NOT NULL AND expires_at>? ORDER BY created_at DESC',
    )
      .bind(deps.now())
      .all();
    return c.json({ grants: results });
  });
  r.delete('/mcp/grants/:id', async (c) => {
    await c.env.DB.prepare('DELETE FROM mcp_grants WHERE id=?').bind(c.req.param('id')).run();
    await note(c, 'agent.revoke');
    return c.body(null, 204);
  });

  r.get('/audit', async (c) => {
    const before = Number(c.req.query('before') ?? Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(before) || before < 1) return fail(400, 'invalid_request');
    return c.json({ entries: await recentAudit(c.env.DB, before) });
  });
  return r;
}
