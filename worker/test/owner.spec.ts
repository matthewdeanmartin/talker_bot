import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../src/index';
import { tick } from '../src/bot/tick';
import { HOME, ORIGIN, World, wipe } from './fake';

let w: World;
beforeEach(async () => {
  await wipe();
  w = new World();
});
interface State {
  bot: { handle: string } | null;
  held_by: string[];
  policy: { blockers: string[]; questions: { id: string; kind: string }[] };
}
const state = async () => (await w.owner('GET', '/state')).json<State>();
const code = async (res: Response) => (await res.json<{ error: string }>()).error;

describe('signing in', () => {
  it('admits only the human', async () => {
    expect((await w.signIn()).status).toBe(201);
    expect(await (await w.owner('GET', '/session')).json()).toMatchObject({
      owner: 'human@home.example',
    });
    expect((await w.owner('DELETE', '/session')).status).toBe(204);
    expect((await w.owner('GET', '/state')).status).toBe(401);
  });
  it('never admits the bot account, or a server that hosts no owner', async () => {
    const as = (instance: string, access_token: string) =>
      w.owner('POST', '/session', { instance, access_token });
    expect((await as(HOME, 'bot-token')).status).toBe(403);
    expect(w.calls).toEqual([]);
    expect((await as('home.example', 'wrong')).status).toBe(401);
    expect((await as('not a host', 'x')).status).toBe(400);
    w.people.get('owner-token')!.username = 'mallory';
    expect((await as('home.example', 'owner-token')).status).toBe(403);
    expect((await w.owner('POST', '/session', { extra: 1 })).status).toBe(400);
  });
  it('checks origin, session and configuration on every call', async () => {
    const call = (headers: Record<string, string>, e: Env = env, method = 'GET') =>
      w.app.request('https://worker.example/owner/state', { headers, method }, e);
    expect((await call({ Origin: 'https://evil.example' })).status).toBe(403);
    expect((await call({ Origin: ORIGIN })).status).toBe(401);
    expect((await call({ Origin: ORIGIN }, env, 'OPTIONS')).status).toBe(204);
    expect((await call({ Origin: ORIGIN }, { ...env, OWNER_ACTORS: '' })).status).toBe(503);
    expect((await call({ Origin: ORIGIN }, { ...env, TOKEN_MASTER_KEY: 'x' })).status).toBe(503);
    await w.signIn();
    const auth = { Origin: ORIGIN, Authorization: 'Bearer ' + w.session };
    expect((await call(auth)).status).toBe(200);
    expect((await call(auth, { ...env, OWNER_ACTORS: 'other@home.example' })).status).toBe(401);
    await w.signIn();
    w.now += 366 * 86400;
    expect((await w.owner('GET', '/state')).status).toBe(401);
  });
});

describe('connecting the bot', () => {
  beforeEach(async () => {
    await w.signIn();
  });
  it('stores the token sealed and starts with everything off', async () => {
    expect((await state()).held_by).toEqual(['no_bot']);
    expect((await w.connect()).status).toBe(201);
    expect((await w.bot())?.token_sealed).not.toContain('bot-token');
    expect((await state()).held_by).toEqual(['live_off']);
    expect(JSON.stringify(await state())).not.toMatch(/bot-token|csecret|sealed/);
  });
  it.each<[string, (x: World) => void, string]>([
    [
      'too much access',
      (x) => x.people.get('bot-token')!.scopes.push('write:follows'),
      'wrong_scopes',
    ],
    ['too little access', (x) => x.people.get('bot-token')!.scopes.pop(), 'wrong_scopes'],
  ])('refuses %s and gives the token back', async (_n, change, error) => {
    change(w);
    const res = await w.connect();
    expect(await code(res)).toBe(error);
    expect(w.revoked).toEqual(['bot-token']);
    expect(await w.bot()).toBeNull();
  });
  it('refuses your own account, a second bot and bad input', async () => {
    expect(
      await code(await w.connect({ instance: 'home.example', access_token: 'owner-token' })),
    ).toBe('that_is_your_account');
    expect((await w.connect({ instance: '10.0.0.1' })).status).toBe(400);
    expect((await w.connect({ nope: 1 })).status).toBe(400);
    await w.connect();
    w.people.get('bot-token')!.id = '100';
    expect(await code(await w.connect())).toBe('disconnect_first');
  });
  it('refuses a server that bans AI bots, unless told to ignore server rules', async () => {
    const bot = w.people.get('bot-token')!;
    bot.host = 'infosec.exchange';
    const there = { instance: 'infosec.exchange' };
    expect(await code(await w.connect(there))).toBe('server_bans_ai_bots');
    await w.owner('PATCH', '/settings', { server_policy: 'ignore', live: true });
    expect((await w.connect(there)).status).toBe(201);
    const s = await state();
    expect(s.held_by).toEqual(['ban_unconfirmed']);
    const question = s.policy.questions.find((q) => q.kind === 'ban')?.id;
    const answer = (note: string, a = 'ok') =>
      w.owner('POST', '/policy/answer', { question, answer: a, note });
    expect(await code(await answer('yes'))).toBe('type_the_server_name');
    expect((await answer('infosec.exchange')).status).toBe(200);
    expect((await state()).held_by).toEqual([]);
    await answer('', 'clear');
    expect((await state()).held_by).toEqual(['ban_unconfirmed']);
  });
  it('records who gave permission', async () => {
    w.people.get('bot-token')!.host = 'mastodon.au';
    await w.connect({ instance: 'mastodon.au' });
    const s = await state();
    expect(s.policy.blockers).toEqual(['needs_permission']);
    const question = s.policy.questions[0]?.id;
    expect(await code(await w.owner('POST', '/policy/answer', { question, answer: 'ok' }))).toBe(
      'say_who_gave_permission',
    );
    await w.owner('POST', '/policy/answer', { question, answer: 'ok', note: 'Admin, by email' });
    expect((await state()).policy.blockers).toEqual([]);
    expect(
      (await w.owner('POST', '/policy/answer', { question: 'vague-0', answer: 'ok' })).status,
    ).toBe(404);
    expect((await w.owner('POST', '/policy/answer', {})).status).toBe(400);
  });
  it('notices new server rules and a changed profile', async () => {
    await w.connect();
    await w.owner('PATCH', '/settings', { live: true });
    w.rules = [{ text: 'No AI bots', hint: '' }];
    w.people.get('bot-token')!.bot = false;
    await tick(env, w.deps);
    expect((await state()).held_by).toEqual([]);
    expect((await w.owner('POST', '/bot/check')).status).toBe(202);
    await tick(env, w.deps);
    expect((await state()).held_by).toEqual(['profile_bot_flag', 'unanswered_rule']);
  });
  it('forgets everything on disconnect', async () => {
    await w.ready();
    w.says('Hi');
    await tick(env, w.deps);
    expect(await (await w.owner('DELETE', '/bot')).json()).toEqual({ revoked: true });
    expect(w.revoked).toEqual(['bot-token']);
    expect(await w.drafts()).toEqual([]);
    expect((await w.owner('DELETE', '/bot')).status).toBe(404);
    expect((await w.owner('POST', '/drafts', { text: 'x', request: 'r'.repeat(12) })).status).toBe(
      409,
    );
    await w.connect();
    await env.DB.prepare("UPDATE bot SET token_sealed='x'").run();
    expect(await (await w.owner('DELETE', '/bot')).json()).toEqual({ revoked: false });
  });
});

describe('the rest of the console', () => {
  beforeEach(async () => {
    await w.ready();
  });
  it('accepts known settings only', async () => {
    const set = async (b: unknown) => (await w.owner('PATCH', '/settings', b)).status;
    expect(await set({ model: 'openai/gpt-6-luna', persona: 'Kind', replies: false })).toBe(200);
    for (const bad of [
      {},
      { id: 2 },
      { server_policy: 'yolo' },
      { model: 'x' },
      { paused: 1 },
      { model_calls_per_day: 5000 },
      null,
    ])
      expect(await set(bad)).toBe(400);
  });
  it('publishes posts the human wrote, labelled as such', async () => {
    const request = 'mine-00000001';
    const write = () => w.owner('POST', '/drafts', { text: 'Hello from me.', request });
    expect((await write()).status).toBe(201);
    expect((await write()).status).toBe(201);
    expect(await w.drafts()).toHaveLength(1);
    await w.approveAll();
    await tick(env, w.deps);
    expect(w.sent[0]?.status).toContain('Written by the human');
    expect((await w.owner('POST', '/drafts', { text: 'x' })).status).toBe(400);
    expect(
      (await w.owner('POST', '/drafts', { text: 'y'.repeat(600), request: 'mine-00000002' }))
        .status,
    ).toBe(409);
  });
  it('keeps every version of an opinion', async () => {
    const save = (stance: string) =>
      w.owner('POST', '/opinions', { key: 'tea', stance, basis: 'taste' });
    await save('Tea is fine');
    await save('Tea is great');
    const voice = await (await w.owner('GET', '/voice')).json<{ opinions: { stance: string }[] }>();
    expect(voice.opinions.map((o) => o.stance)).toEqual(['Tea is great', 'Tea is fine']);
    expect((await w.owner('POST', '/opinions', { key: 'Bad Key' })).status).toBe(400);
  });
  it('rejects malformed requests', async () => {
    for (const [m, p, b, s] of [
      ['GET', '/drafts?show=__proto__', undefined, 400],
      ['POST', '/drafts/none/approve', { digest: 'a'.repeat(64) }, 404],
      ['POST', '/drafts/none/edit', {}, 400],
      ['POST', '/drafts/none/edit', { text: 'x' }, 404],
      ['POST', '/drafts/none/reject', {}, 404],
      ['POST', '/drafts/none/check', {}, 404],
      ['POST', '/drafts/none/explode', {}, 404],
      ['POST', '/drafts/none/approve', { bad: 1 }, 400],
      ['POST', '/feeds', { name: 'x', url: 'http://feed.example/' }, 400],
      ['POST', '/feeds', {}, 400],
      ['POST', '/feeds/remove', {}, 400],
      ['POST', '/people/mentions/1/reopen', undefined, 409],
      ['GET', '/audit?before=0', undefined, 400],
      ['GET', '/nothing', undefined, 404],
    ] as const)
      expect((await w.owner(m, p, b)).status, m + ' ' + p).toBe(s);
  });
  it('shows what happened', async () => {
    const { entries } = await (
      await w.owner('GET', '/audit')
    ).json<{ entries: { action: string }[] }>();
    expect(entries.map((e) => e.action)).toEqual(
      expect.arrayContaining(['session.create', 'bot.connect', 'settings.update']),
    );
  });
});

describe('the Worker itself', () => {
  it('reports health and hides errors', async () => {
    const get = (path: string, e: Env = env) =>
      w.app.request('https://worker.example' + path, {}, e);
    expect(await (await get('/health')).json()).toMatchObject({ status: 'ok', schema: 1 });
    expect((await get('/nope')).status).toBe(404);
    const broken = (message: string) =>
      ({
        ...env,
        DB: {
          prepare: () => {
            throw new Error(message);
          },
        },
      }) as unknown as Env;
    expect((await get('/health', broken('no such table: x'))).status).toBe(503);
    const down = await get('/health', broken('secret detail'));
    expect(down.status).toBe(500);
    expect(await down.text()).not.toContain('secret');
  });
  it('exports only handlers, and runs one tick per message', async () => {
    expect(Object.keys(await import('../src/index'))).toEqual(['default']);
    const jobs: unknown[] = [];
    const fake = { ...env, JOBS: { send: (j: unknown) => Promise.resolve(jobs.push(j)) } };
    await worker.scheduled({} as ScheduledController, fake as unknown as Env);
    expect(jobs).toEqual(['tick']);
    let acked = 0;
    await worker.queue({ messages: [{ ack: () => acked++ }] } as unknown as MessageBatch, env);
    expect(acked).toBe(1);
  });
});
