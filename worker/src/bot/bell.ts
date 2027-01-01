import { Hono } from 'hono';
import { z } from 'zod';
import { audit } from '../audit';
import { call, UpstreamError } from '../mastodon/client';
import { parseInstance } from '../mastodon/instance';
import { OWNER_ID } from '../owner/config';
import { fromB64, randomToken, sha256Hex, toB64u } from '../util/b64';
import type { BotRow, Deps } from './state';
import { openToken, politeFetch } from './state';

/**
 * Mastodon Web Push, used only as a doorbell, so "stop" is heard at once and the
 * server isn't asked for news every five minutes. Mastodon's payload contains the
 * bot's access token. Nobody can read it: the key it is encrypted for is thrown
 * away. A ring that proves which server it came from makes the bot listen.
 */
const DAY = 86400;
export const LISTEN_ANYWAY = 3600;

async function blindKey() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  return toB64u(
    new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer),
  );
}

/** True when a ring can be relied on, so listening can wait for one. */
export const hasBell = (bot: BotRow, now: number) =>
  bot.server_key !== null && bot.bell_at > now - 2 * DAY;

/** Registers once a day. Without push the bot simply listens on every pass. */
export async function hangBell(env: Env, deps: Deps, bot: BotRow): Promise<void> {
  const now = deps.now();
  const base = parseInstance(bot.instance, true)?.baseUrl;
  // Mastodon can't reach a Worker that runs on this computer.
  if (base === undefined || !bot.origin.startsWith('https://') || bot.bell_at > now - DAY) return;
  const token = randomToken();
  // Saved first, so a ring during registration is not refused as unknown.
  await env.DB.prepare('UPDATE bot SET bell=? WHERE id=1')
    .bind(await sha256Hex(token))
    .run();
  const answer = z.object({ server_key: z.string().min(80).max(100) }).safeParse(
    await call(politeFetch(env.DB, deps), base + '/api/v1/push/subscription', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + (await openToken(env, bot)),
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        subscription: {
          endpoint: bot.origin + '/push/' + token,
          standard: true,
          keys: { p256dh: await blindKey(), auth: randomToken(16) },
        },
        data: { policy: 'all', alerts: { mention: true } },
      }),
    }),
  );
  if (!answer.success) throw new UpstreamError('bad_response');
  // Listen once more, for anything said while no bell was working.
  await env.DB.prepare('UPDATE bot SET server_key=?,bell_at=?,rung_at=? WHERE id=1')
    .bind(answer.data.server_key, now, now)
    .run();
  await audit(env.DB, now, {
    owner: OWNER_ID,
    actor: 'system',
    action: 'push.register',
    outcome: 'ok',
  });
}

const json = (part: string): unknown => JSON.parse(new TextDecoder().decode(fromB64(part)));

/** VAPID (RFC 8292): the server signs a short-lived token for this origin. */
async function signedByServer(header: string, key: string, origin: string, now: number) {
  // Mastodon 4.3 sends `WebPush <jwt>`. Later versions send `vapid t=<jwt>,k=<key>`.
  const jwt = /^(?:WebPush |vapid (?:[^,]*, ?)?t=)([\w-]+\.[\w-]+\.[\w-]+)(?:,|$)/i.exec(
    header,
  )?.[1];
  const [head, body, signature] = jwt?.split('.') ?? [];
  if (!head || !body || !signature) return false;
  try {
    if (!z.object({ alg: z.literal('ES256') }).safeParse(json(head)).success) return false;
    const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
    const verified = await crypto.subtle.verify(
      algorithm,
      await crypto.subtle.importKey('raw', fromB64(key), algorithm, false, ['verify']),
      fromB64(signature),
      new TextEncoder().encode(head + '.' + body),
    );
    const claim = z.object({ aud: z.string(), exp: z.number() }).safeParse(json(body));
    return (
      verified &&
      claim.success &&
      claim.data.aud === origin &&
      claim.data.exp > now &&
      claim.data.exp <= now + DAY + 3600
    );
  } catch {
    return false;
  }
}

export function bellRoutes(deps: Deps) {
  const r = new Hono<{ Bindings: Env }>();
  r.post('/push/:token', async (c) => {
    // Unreadable by design, so never read.
    await c.req.raw.body?.cancel();
    const now = deps.now();
    const bell = await sha256Hex(c.req.param('token'));
    const bot = await c.env.DB.prepare('SELECT server_key FROM bot WHERE bell=?')
      .bind(bell)
      .first<{ server_key: string | null }>();
    // A 404 tells Mastodon to forget this registration.
    if (bot === null) return c.json({ error: 'not_found' }, 404);
    // Still registering. Mastodon tries again after a 5xx.
    if (bot.server_key === null) return c.json({ error: 'not_ready' }, 503);
    const origin = new URL(c.req.url).origin;
    if (!(await signedByServer(c.req.header('Authorization') ?? '', bot.server_key, origin, now)))
      return c.json({ error: 'invalid_signature' }, 401);
    // Several rings in a row need one visit to the door.
    const { meta } = await c.env.DB.prepare(
      'UPDATE bot SET rung_at=?1 WHERE bell=?2 AND rung_at<=listened_at',
    )
      .bind(now, bell)
      .run();
    if (meta.changes) await c.env.JOBS.send('tick', { delaySeconds: 2 });
    return c.body(null, 201);
  });
  return r;
}
