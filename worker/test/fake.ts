import { env } from 'cloudflare:workers';
import { createApp } from '../src/app';
import type { BotRow, Deps } from '../src/bot/state';
import { BOT_SCOPES } from '../src/owner/routes';

export const ORIGIN = 'http://127.0.0.1:4281';
export const HOME = 'mas.to';
export const T0 = 1_800_000_000;

interface Person {
  host: string;
  id: string;
  username: string;
  scopes: string[];
  bot: boolean;
  note: string;
}
export interface Sent {
  id: string;
  key: string;
  status: string;
  visibility: string;
  in_reply_to_id: string | null;
  created_at: string;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

/** Everything outside the Worker: two Mastodon servers, a feed and OpenRouter. */
export class World {
  now = T0;
  readonly calls: { method: string; url: string; body: string; auth: string }[] = [];
  readonly people = new Map<string, Person>([
    [
      'owner-token',
      {
        host: 'home.example',
        id: '7',
        username: 'human',
        scopes: ['read:accounts'],
        bot: false,
        note: '',
      },
    ],
    [
      'bot-token',
      {
        host: HOME,
        id: '99',
        username: 'talker',
        scopes: [...BOT_SCOPES],
        bot: true,
        note: '<p>An AI bot. Run by @human@home.example</p>',
      },
    ],
  ]);
  rules: unknown = [];
  notifications: Record<string, unknown>[] = [];
  contexts = new Map<string, unknown[]>();
  /** Status IDs that now answer 404: deleted, or the author blocked the bot. */
  gone = new Set<string>();
  /** When set, looking a message up answers with this status. */
  lookup = 0;
  serverKey = '';
  bells: string[] = [];
  sent: Sent[] = [];
  deleted: string[] = [];
  revoked: string[] = [];
  /** What POST /statuses does: work, answer with a status code, or drop the reply. */
  posting: 'ok' | 'lost' | 'no_id' | number = 'ok';
  /** What the model answers. A string is sent back as the raw content. */
  model: (body: { messages: { content: string }[]; response_format: unknown }) => unknown = () => ({
    action: 'write',
    text: 'Good question. I would start small and see how it goes.',
  });
  feed: string | Response = '';

  readonly deps: Deps = { now: () => this.now, fetch: (u, i) => this.answer(u, i) };
  readonly app = createApp(this.deps);

  posts() {
    return this.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/v1/statuses'));
  }
  modelCalls() {
    return this.calls.filter((c) => c.url.includes('openrouter.ai'));
  }

  private async answer(input: string, init: RequestInit = {}): Promise<Response> {
    await Promise.resolve();
    const url = new URL(input);
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? init.body : '';
    const auth = (new Headers(init.headers).get('Authorization') ?? '').replace('Bearer ', '');
    this.calls.push({ method, url: input, body, auth });
    if (url.host === 'openrouter.ai') {
      const out = this.model(
        JSON.parse(body) as { messages: { content: string }[]; response_format: unknown },
      );
      if (out instanceof Response) return out;
      const content = typeof out === 'string' ? out : JSON.stringify(out);
      return json({ choices: [{ message: { content } }] });
    }
    if (url.host === 'feed.example')
      return this.feed instanceof Response ? this.feed.clone() : new Response(this.feed);
    if (url.pathname === '/api/v1/instance/rules') return json(this.rules);
    if (url.pathname === '/oauth/revoke') {
      this.revoked.push(new URLSearchParams(body).get('token') ?? '');
      return json({});
    }
    const me = this.people.get(auth);
    if (me?.host !== url.host) return json({ error: 'secret upstream text' }, 401);
    if (url.pathname === '/api/v1/accounts/verify_credentials')
      return json({ ...me, acct: me.username, uri: `https://${me.host}/users/${me.username}` });
    if (url.pathname === '/api/v1/apps/verify_credentials') return json({ scopes: me.scopes });
    if (url.pathname === '/api/v1/notifications') {
      const min = BigInt(url.searchParams.get('min_id') ?? '0');
      return json(this.notifications.filter((n) => BigInt(n['id'] as string) > min).reverse());
    }
    if (url.pathname === '/api/v1/push/subscription') {
      if (this.serverKey === '') return json({ error: 'nope' }, 503);
      this.bells.push(
        (JSON.parse(body) as { subscription: { endpoint: string } }).subscription.endpoint,
      );
      return json({ id: '1', server_key: this.serverKey });
    }
    const one = method === 'GET' ? /^\/api\/v1\/statuses\/(\d+)$/.exec(url.pathname) : null;
    if (one) {
      if (this.lookup) return json({ error: 'secret' }, this.lookup);
      const id = one[1] ?? '';
      const said = this.notifications
        .map((n) => n['status'] as Record<string, unknown> | undefined)
        .find((s) => s?.['id'] === id);
      return said && !this.gone.has(id) ? json(said) : json({ error: 'not found' }, 404);
    }
    const context = /^\/api\/v1\/statuses\/(\d+)\/context$/.exec(url.pathname);
    if (context) return json({ ancestors: this.contexts.get(context[1] ?? '') ?? [] });
    if (url.pathname === '/api/v1/accounts/99/statuses')
      return json(
        this.sent.map((s) => ({ ...s, content: `<p>${esc(s.status)}</p>`, url: this.urlOf(s.id) })),
      );
    if (method === 'DELETE') {
      this.deleted.push(url.pathname.split('/').at(-1) ?? '');
      return json({});
    }
    if (method === 'POST' && url.pathname === '/api/v1/statuses') {
      if (typeof this.posting === 'number')
        return json({ error: 'secret' }, this.posting, { 'Retry-After': '900' });
      const p = JSON.parse(body) as Omit<Sent, 'id'>;
      const key = new Headers(init.headers).get('Idempotency-Key') ?? '';
      let s = this.sent.find((x) => x.key === key);
      if (!s) {
        s = {
          ...p,
          in_reply_to_id: p.in_reply_to_id ?? null,
          id: String(5000 + this.sent.length),
          key,
          created_at: new Date(this.now * 1000).toISOString(),
        };
        this.sent.push(s);
      }
      if (this.posting === 'lost') throw new Error('connection reset');
      return this.posting === 'no_id' ? json({}) : json({ id: s.id, url: this.urlOf(s.id) });
    }
    return json({ error: 'not found' }, 404);
  }
  private urlOf(id: string) {
    return `https://${HOME}/@talker/${id}`;
  }

  /** Someone writes to the bot. */
  says(
    text: string,
    o: {
      id?: string;
      from?: string;
      acct?: string;
      bot?: boolean;
      note?: string;
      visibility?: string;
      parent?: { id: string; author: string };
      mentions?: { id: string }[];
      at?: number;
    } = {},
  ): string {
    const id = o.id ?? String(1000 + this.notifications.length);
    this.notifications.push({
      id: String(100 + this.notifications.length),
      type: 'mention',
      status: {
        id,
        content: `<p><span>@<span>talker</span></span> ${esc(text)}</p>`,
        visibility: o.visibility ?? 'public',
        in_reply_to_id: o.parent?.id ?? null,
        in_reply_to_account_id: o.parent?.author ?? null,
        mentions: o.mentions ?? [{ id: '99' }],
        created_at: new Date((o.at ?? this.now) * 1000).toISOString(),
        account: {
          id: o.from ?? '55',
          acct: o.acct ?? 'ada@elsewhere.example',
          bot: o.bot ?? false,
          note: o.note ?? '',
        },
      },
    });
    return id;
  }

  /** They edit their message. */
  edits(id: string, change: Record<string, unknown>) {
    const n = this.notifications.find(
      (x) => (x['status'] as Record<string, unknown> | undefined)?.['id'] === id,
    );
    Object.assign(n?.['status'] as object, change);
  }

  session = '';
  async owner(method: string, path: string, body?: unknown): Promise<Response> {
    return this.app.request(
      'https://worker.example/owner' + path,
      {
        method,
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          ...(this.session ? { Authorization: 'Bearer ' + this.session } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
    );
  }
  async signIn() {
    const res = await this.owner('POST', '/session', {
      instance: 'home.example',
      access_token: 'owner-token',
    });
    this.session = (await res.json<{ session: string }>()).session;
    return res;
  }
  connect(over: Record<string, unknown> = {}) {
    return this.owner('POST', '/bot', {
      instance: HOME,
      access_token: 'bot-token',
      client_id: 'cid',
      client_secret: 'csecret',
      ...over,
    });
  }
  /** Signed in, bot connected, publishing on. */
  async ready(settings: Record<string, unknown> = {}) {
    await this.signIn();
    await this.connect();
    await this.owner('PATCH', '/settings', { live: true, ...settings });
  }
  async drafts(show = 'waiting') {
    const res = await this.owner('GET', '/drafts?show=' + show);
    return (await res.json<{ drafts: Row[] }>()).drafts;
  }
  async approveAll() {
    for (const d of await this.drafts())
      await this.owner('POST', `/drafts/${d.id}/approve`, { digest: d.digest });
  }
  bot() {
    return env.DB.prepare('SELECT * FROM bot').first<BotRow>();
  }
}
export interface Row {
  id: string;
  status: string;
  body: string;
  text: string;
  digest: string;
  visibility: string;
  error: string | null;
  mention: string | null;
  author: string;
  flags: { rule: string }[];
}

export async function wipe() {
  for (const t of [
    'drafts',
    'mentions',
    'stories',
    'feeds',
    'opinions',
    'opt_outs',
    'policy_answers',
    'usage',
    'mcp_grants',
    'owner_sessions',
    'audit_log',
    'bot',
    'settings',
  ])
    await env.DB.prepare('DELETE FROM ' + t).run();
  await env.DB.prepare('INSERT INTO settings (id) VALUES (1)').run();
}
