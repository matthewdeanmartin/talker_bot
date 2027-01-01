import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { tick } from '../src/bot/tick';
import { catalogue } from '../src/mcp/tools';
import { sha256Hex, toB64u } from '../src/util/b64';
import { World, wipe } from './fake';

const BASE = 'https://worker.example';
const CALLBACK = 'https://agent.example/cb';
const VERIFIER = 'v'.repeat(43);
let w: World;
let access = '';
let refresh = '';

async function query(over: Record<string, string> = {}) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(VERIFIER));
  return new URLSearchParams({
    client_id: 'helper',
    redirect_uri: CALLBACK,
    response_type: 'code',
    code_challenge: toB64u(new Uint8Array(digest)),
    code_challenge_method: 'S256',
    resource: BASE + '/mcp/talker',
    state: 's1',
    ...over,
  }).toString();
}
const token = (form: Record<string, string>, type = 'application/x-www-form-urlencoded') =>
  w.app.request(
    BASE + '/oauth/token',
    {
      method: 'POST',
      headers: { 'Content-Type': type },
      body: new URLSearchParams({
        client_id: 'helper',
        resource: BASE + '/mcp/talker',
        ...form,
      }).toString(),
    },
    env,
  );
async function connect() {
  const res = await w.owner('POST', '/mcp/consent', { query: await query() });
  const { redirect } = await res.json<{ redirect: string }>();
  const code = new URL(redirect).searchParams.get('code') ?? '';
  const form = {
    grant_type: 'authorization_code',
    code,
    code_verifier: VERIFIER,
    redirect_uri: CALLBACK,
  };
  const granted = await token(form);
  ({ access_token: access, refresh_token: refresh } = await granted.json<{
    access_token: string;
    refresh_token: string;
  }>());
  return form;
}
const rpc = (method: string, params: unknown = {}, auth: string | null = access, over = {}) =>
  w.app.request(
    BASE + '/mcp/talker',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(auth === null ? {} : { Authorization: 'Bearer ' + auth }),
        ...over,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    },
    env,
  );
async function use(name: string, args: unknown = {}, auth: string | null = access) {
  const res = await rpc('tools/call', { name, arguments: args }, auth);
  const { result } = await res.json<{
    result: { isError?: boolean; structuredContent: Record<string, unknown> };
  }>();
  return result;
}
const error = async (name: string, args: unknown = {}) =>
  (await use(name, args)).structuredContent['error'];

beforeEach(async () => {
  await wipe();
  w = new World();
  await w.ready({ agent: true, builtin: false, posts: true });
});

describe('connecting an agent', () => {
  it('needs the owner to switch agents on first', async () => {
    await w.owner('PATCH', '/settings', { agent: false });
    expect((await w.owner('POST', '/mcp/consent', { query: await query() })).status).toBe(409);
  });
  it('publishes discovery documents and sends the browser to the owner console', async () => {
    const get = (p: string) => w.app.request(BASE + p, {}, env);
    expect(
      await (await get('/.well-known/oauth-protected-resource/mcp/talker')).json(),
    ).toMatchObject({ resource: BASE + '/mcp/talker' });
    expect(await (await get('/.well-known/oauth-authorization-server')).json()).toMatchObject({
      code_challenge_methods_supported: ['S256'],
    });
    const res = await get('/oauth/authorize?' + (await query()));
    expect(res.headers.get('Location')).toContain('http://127.0.0.1:4281/authorize?');
  });
  it.each([
    { client_id: 'stranger' },
    { redirect_uri: 'https://evil.example/cb' },
    { resource: BASE + '/mcp/other' },
    { code_challenge_method: 'plain' },
  ])('refuses %o', async (over) => {
    const q = await query(over);
    expect((await w.app.request(BASE + '/oauth/authorize?' + q, {}, env)).status).toBe(400);
    expect((await w.owner('POST', '/mcp/consent', { query: q })).status).toBe(400);
  });
  it('uses each code and refresh token once', async () => {
    const form = await connect();
    expect((await token(form)).status).toBe(400);
    expect((await token({ grant_type: 'refresh_token', refresh_token: refresh })).status).toBe(200);
    expect((await token({ grant_type: 'refresh_token', refresh_token: refresh })).status).toBe(400);
    expect((await token({ grant_type: 'password' })).status).toBe(400);
    expect((await token({ ...form, code_verifier: 'short' })).status).toBe(400);
    expect((await token({ ...form, client_id: 'stranger' })).status).toBe(400);
    expect((await token(form, 'text/plain')).status).toBe(400);
  });
  it('can be revoked, and switching agents off revokes everyone', async () => {
    await connect();
    const { grants } = await (
      await w.owner('GET', '/mcp/grants')
    ).json<{ grants: { id: string; client_id: string }[] }>();
    expect(grants).toMatchObject([{ client_id: 'helper' }]);
    await w.owner('DELETE', '/mcp/grants/' + (grants[0]?.id ?? ''));
    expect((await rpc('tools/list')).status).toBe(401);
    await connect();
    await w.owner('PATCH', '/settings', { agent: false });
    expect((await rpc('tools/list')).status).toBe(401);
  });
});

describe('what an agent can do', () => {
  beforeEach(connect);

  it('has no tool that approves, publishes, resumes or changes the rules', () => {
    expect(catalogue.map((t) => t.name).sort()).toEqual([
      'agenda',
      'draft_post',
      'draft_reply',
      'drafts',
      'mention',
      'not_welcome',
      'pause',
      'persona',
      'policy',
      'revise',
      'server_info',
      'set_opinion',
      'story',
      'withdraw',
    ]);
  });
  it('shows tools to anyone and runs them for nobody without a grant', async () => {
    expect((await rpc('tools/list', {}, null)).status).toBe(200);
    expect((await use('agenda', {}, null)).isError).toBe(true);
    expect((await rpc('tools/list', {}, 'x'.repeat(43))).status).toBe(401);
    expect((await rpc('tools/list', {}, access, { Origin: 'https://evil.example' })).status).toBe(
      403,
    );
    const get = (h: Record<string, string>) =>
      w.app.request(BASE + '/mcp/talker', { headers: h }, env);
    expect((await get({})).status).toBe(401);
    expect((await get({ Authorization: 'Bearer ' + access })).status).toBe(405);
  });
  it('drafts an answer that still needs a human', async () => {
    const mention = w.says('What do you think?');
    await tick(env, w.deps);
    const agenda = (await use('agenda')).structuredContent;
    expect(agenda).toMatchObject({
      mentions: [{ id: mention, text: { untrusted: '@talker What do you think?' } }],
      posting_held_by: [],
    });
    expect((await use('mention', { id: mention })).structuredContent).toMatchObject({
      in_someone_elses_conversation: false,
    });
    const args = { mention, text: 'It depends on the soil.', request: 'request-0001' };
    const made = (await use('draft_reply', args)).structuredContent;
    expect(made).toMatchObject({ status: 'pending' });
    expect((await use('draft_reply', args)).structuredContent['id']).toBe(made['id']);
    expect(await error('draft_reply', { ...args, request: 'request-0002' })).toBe(
      'not_an_open_mention',
    );
    await tick(env, w.deps);
    expect(w.posts()).toEqual([]);

    await w.approveAll();
    await use('revise', { id: made['id'], text: 'Changed after approval.' });
    await tick(env, w.deps);
    expect(w.posts()).toEqual([]);
    expect(
      ((await use('drafts', { status: 'pending' })).structuredContent['drafts'] as unknown[])
        .length,
    ).toBe(1);
    expect((await use('withdraw', { id: made['id'] })).structuredContent).toMatchObject({
      status: 'withdrawn',
    });
  });
  it('comments on stories', async () => {
    await w.owner('POST', '/feeds', { name: 'News', url: 'https://feed.example/rss' });
    w.feed = '<rss><item><title>Bees</title><link>https://news.example/b</link></item></rss>';
    await tick(env, w.deps);
    const { stories } = (await use('agenda')).structuredContent as { stories: { id: string }[] };
    const story = stories[0]?.id ?? '';
    expect((await use('story', { id: story })).structuredContent).toMatchObject({
      title: { untrusted: 'Bees' },
    });
    expect(
      (await use('draft_post', { story, text: 'Bees matter to me.', request: 'request-0003' }))
        .structuredContent,
    ).toMatchObject({ status: 'pending', story });
  });
  it('cannot touch drafts it did not write', async () => {
    await w.owner('POST', '/drafts', { text: 'Mine', request: 'mine-00000001' });
    const [mine] = await w.drafts();
    expect(await error('revise', { id: mine?.id, text: 'Hijacked' })).toBe('not_found');
    expect(await error('withdraw', { id: mine?.id })).toBe('not_found');
    expect((await use('drafts')).structuredContent['drafts']).toEqual([]);
  });
  it('learns the persona and rules, but not who runs the bot', async () => {
    await use('set_opinion', { key: 'tea', stance: 'I like tea', basis: 'Asked about it' });
    const seen = [
      await use('server_info'),
      await use('persona'),
      await use('policy'),
      await use('agenda'),
    ];
    const text = JSON.stringify(seen);
    expect(text).toContain('I like tea');
    expect(text).toContain('"posts_per_hour":1');
    expect(text).not.toMatch(/human@|home\.example|sealed|bot-token/);
  });
  it('can pause but not resume', async () => {
    expect((await use('pause')).structuredContent).toMatchObject({ paused: true });
    expect(await error('agenda')).toBe('paused');
    expect((await use('pause')).isError).toBeUndefined();
  });
  it('gets fixed refusals', async () => {
    expect(await error('approve', { id: 'x' })).toBe('forbidden_by_policy');
    expect(await error('constructor')).toBe('forbidden_by_policy');
    expect(await error('agenda', { extra: 1 })).toBe('invalid_arguments');
    expect(await error('mention', { id: '404' })).toBe('not_found');
    expect(await error('story', { id: '404' })).toBe('not_found');
    await env.DB.prepare('UPDATE settings SET agent=0').run();
    expect(await error('agenda')).toBe('agent_access_off');
  });
  it('is told nothing about internal failures', async () => {
    await env.DB.prepare("UPDATE bot SET profile='{'").run();
    expect(await error('agenda')).toBe('internal');
    await env.DB.prepare('DELETE FROM bot').run();
    expect(await error('agenda')).toBe('no_bot_account');
  });
  it('stores only hashes', async () => {
    const row = await env.DB.prepare('SELECT * FROM mcp_grants').first();
    expect(JSON.stringify(row)).not.toContain(access);
    expect(row?.['access_hash']).toBe(await sha256Hex(access));
  });
});
