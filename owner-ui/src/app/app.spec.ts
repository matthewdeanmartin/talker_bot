import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { App } from './app';
import { parseInstance } from './core/instance';
import { MastodonOAuth } from './core/mastodon-oauth.service';
import { OwnerApi } from './core/owner-api.service';
import { Problems } from './core/problems';
import { SessionStore } from './core/session.store';
import { AgentPage } from './pages/agent';
import { BotPage } from './pages/bot';
import { CallbackPage } from './pages/callback';
import { LogPage } from './pages/log';
import { PeoplePage } from './pages/people';
import { QueuePage } from './pages/queue';
import { SignInPage } from './pages/sign-in';
import { VoicePage } from './pages/voice';
import { FakeServer, Screen, draft, state } from './testing/server';

let server: FakeServer;
beforeEach(() => {
  server = new FakeServer();
});
const open = <T>(type: new () => T) => new Screen(type).settle();

describe('queue', () => {
  const list = (show: string, drafts: unknown[]) =>
    server.routes.set('GET /owner/drafts?show=' + show, { drafts });

  it('shows what will be published, and approves that exact version', async () => {
    list('waiting', [draft()]);
    server.start();
    const page = await open(QueuePage);
    for (const part of [
      'How do I compost?',
      '@ada@x.example Start small.',
      'human-claim',
      'Live switch is off',
    ])
      expect(page.text()).toContain(part);
    await page.click('Approve');
    expect(server.bodies('POST /owner/drafts/d_1/approve')).toEqual([{ digest: 'a'.repeat(64) }]);
    await page.click('Reject');
    expect(server.bodies('POST /owner/drafts/d_1/reject')).toHaveLength(1);
  });
  it('edits, and keeps the editor open when saving fails', async () => {
    list('waiting', [draft()]);
    server.start();
    const page = await open(QueuePage);
    await page.click('Edit');
    await page.click('Cancel');
    await page.click('Edit');
    page.type('edit-d_1', 'See https://x.example');
    server.fail('POST /owner/drafts/d_1/edit', 409, { error: 'no_links' });
    await page.click('Save wording');
    expect(page.text()).toContain('Leave links out');
    expect(page.text()).toContain('Save wording');
    server.routes.delete('POST /owner/drafts/d_1/edit');
    page.type('edit-d_1', 'Better words');
    await page.click('Save wording');
    expect(server.bodies('POST /owner/drafts/d_1/edit').at(-1)).toEqual({ text: 'Better words' });
    expect(page.text()).not.toContain('Save wording');
  });
  it('offers what each state allows', async () => {
    list('waiting', []);
    list('approved', [draft({ status: 'approved' })]);
    list('problems', [
      draft({ id: 'f', status: 'failed', error: 'unauthorized' }),
      draft({ id: 'u', status: 'uncertain' }),
    ]);
    list('published', [
      draft({
        status: 'published',
        status_url: 'https://mas.to/@talker/1',
        mention_acct: null,
        story_url: 'https://news.example/1',
        story_title: 'Bees',
      }),
    ]);
    list('dropped', [draft({ status: 'rejected', mention_acct: null })]);
    server.start();
    const page = await open(QueuePage);
    expect(page.text()).toContain('Nothing here');
    await page.click('Approved');
    await page.click('Take back approval');
    await page.click('Problems');
    await page.click('Look for it on Mastodon');
    expect(server.bodies('POST /owner/drafts/u/check')).toHaveLength(1);
    await page.click('Review again');
    await page.click('Published');
    expect(page.text()).toContain('Bees');
    await page.click('Delete from Mastodon');
    await page.click('Dropped');
    expect(page.text()).toContain('Your own post');
  });
  it('pauses, and queues a post once even when retried', async () => {
    list('waiting', []);
    server.start();
    const page = await open(QueuePage);
    await page.click('Pause everything');
    expect(server.bodies('PATCH /owner/settings')).toEqual([{ paused: true }]);
    page.type('mine', 'Hello from me');
    server.fail('POST /owner/drafts', 0, null);
    await page.click('Add to the queue');
    expect(page.text()).toContain('Could not reach the Worker');
    server.routes.delete('POST /owner/drafts');
    await page.click('Add to the queue');
    const [a, b] = server.bodies('POST /owner/drafts') as { request: string }[];
    expect(a?.request).toBe(b?.request);
  });
});

describe('bot account', () => {
  it('connects through Mastodon with only the access it needs', async () => {
    server.routes.set('GET /owner/state', state({ bot: null, policy: null, held_by: ['no_bot'] }));
    server.routes.set('POST https://mas.to/api/v1/apps', { client_id: 'c', client_secret: 's' });
    server.start();
    const page = await open(BotPage);
    page.type('bot-server', '!');
    await page.click('Connect');
    expect(page.text()).toContain('not a server name');
    page.type('bot-server', 'mas.to');
    await page.click('Connect');
    const url = new URL(server.browser.navigations[0] ?? '');
    expect(url.searchParams.get('scope')).toBe(
      'push read:accounts read:notifications read:statuses write:statuses',
    );
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });
  it('flips switches only once saved', async () => {
    server.start();
    const page = await open(BotPage);
    expect(page.text()).toContain('Live switch is off');
    server.fail('PATCH /owner/settings', 500, { error: 'internal' });
    await page.choose('live', true);
    expect(page.checked('live')).toBe(false);
    server.routes.delete('PATCH /owner/settings');
    server.routes.set('GET /owner/state', state({ held_by: [] }, { live: 1 }));
    await page.choose('live', true);
    expect(page.checked('live')).toBe(true);
    expect(page.text()).toContain('being published');
    await page.choose('unwritten', false);
    await page.choose('mode', 'pedantic');
    expect(server.bodies('PATCH /owner/settings').slice(-2)).toEqual([
      { unwritten_rules: false },
      { server_policy: 'pedantic' },
    ]);
    await page.click('Check profile and server rules now');
    expect(page.text()).toContain('Checking now');
  });
  it('asks about server rules', async () => {
    const q = (id: string, kind: string, answer: string | null = null) => ({
      id,
      kind,
      quote: 'AI Agents are charged €100',
      answer,
    });
    const s = state();
    server.routes.set('GET /owner/state', {
      ...s,
      policy: {
        ...s.policy,
        checked: null,
        warnings: ['needs_human_posts'],
        questions: [
          q('ban-1', 'ban'),
          q('permission-1', 'permission'),
          q('vague-1', 'vague', 'ok'),
          q('new-1', 'new', 'stop'),
        ],
      },
    });
    server.start();
    const page = await open(BotPage);
    for (const part of ['€100', 'Type mas.to to go ahead', 'Who gave permission', 'don’t post'])
      expect(page.text()).toContain(part);
    page.type('ban-1', 'mas.to');
    await page.click('Go ahead');
    await page.click('Don’t post');
    await page.click('Decide again');
    expect(server.bodies('POST /owner/policy/answer')).toEqual([
      { question: 'ban-1', answer: 'ok', note: 'mas.to' },
      { question: 'ban-1', answer: 'stop', note: 'mas.to' },
      { question: 'vague-1', answer: 'clear', note: '' },
    ]);
  });
  it('says when Mastodon still lists the app after disconnecting', async () => {
    server.routes.set('DELETE /owner/bot', { revoked: true });
    server.start();
    const page = await open(BotPage);
    await page.click('Disconnect');
    expect(page.text()).toContain('access was cancelled');
    server.routes.set('DELETE /owner/bot', { revoked: false });
    const button = page.click('Disconnect');
    server.routes.set('GET /owner/state', state({ bot: null, policy: null }));
    await button;
    expect(page.text()).toContain('Authorized apps');
  });
});

describe('voice, people, agent and log', () => {
  it('saves the persona, feeds and opinions', async () => {
    const o = (seq: number, stance: string) => ({
      seq,
      key: 'tea',
      stance,
      basis: 'taste',
      author: 'owner',
      at: 1,
    });
    server.routes.set('GET /owner/voice', {
      feeds: [{ url: 'https://f.example/rss', name: 'F', health: 'moved', fetched_at: 0 }],
      opinions: [o(2, 'Tea is great'), o(1, 'Tea is fine')],
    });
    server.start();
    const page = await open(VoicePage);
    page.type('persona', ' Kind ');
    page.type('calls', '10');
    await page.click('Save');
    expect(server.bodies('PATCH /owner/settings')).toEqual([
      { persona: 'Kind', topics: '', model: 'openai/gpt-6-luna', model_calls_per_day: 10 },
    ]);
    for (const id of ['replies', 'private', 'posts', 'builtin', 'second'])
      await page.choose(id, true);
    expect(server.bodies('PATCH /owner/settings')).toHaveLength(6);
    page.type('feed-name', 'N');
    page.type('feed-url', 'https://n.example/rss');
    await page.click('Add feed');
    await page.click('Remove F');
    expect(server.bodies('POST /owner/feeds/remove')).toEqual([{ url: 'https://f.example/rss' }]);
    await page.click('Go back to: Tea is fine');
    page.type('o-key', 'cats');
    await page.click('Save opinion');
    expect(server.bodies('POST /owner/opinions')).toMatchObject([
      { key: 'tea', stance: 'Tea is fine' },
      { key: 'cats' },
    ]);
  });
  it('manages who is left alone', async () => {
    const m = (id: string, gate: string | null, st: string, text: string) => ({
      id,
      acct: 'ada',
      text,
      gate,
      state: st,
      at: 1,
    });
    server.routes.set('GET /owner/people', {
      mentions: [
        m('1', 'nobot', 'gated', ''),
        m('2', null, 'declined', 'Hi'),
        m('3', null, 'open', 'Hm'),
      ],
      opt_outs: [
        { acct: 'a@b.example', source: 'asked', at: 1 },
        { acct: 'c@d.example', source: 'owner', at: 1 },
        { acct: 'e@f.example', source: 'sensed', at: 1 },
      ],
    });
    server.start();
    const page = await open(PeoplePage);
    expect(page.text()).toContain('Bio says no bots');
    expect(page.text()).toContain('as far as it could tell');
    await page.click('Draft again');
    await page.click('No answer needed');
    await page.click('Remove a@b.example');
    page.type('acct', 'x@y.example');
    await page.click('Leave them alone');
    expect(server.bodies('POST /owner/people/opt-outs')).toEqual([{ acct: 'x@y.example' }]);
    expect(server.bodies('POST /owner/people/mentions/2/reopen')).toHaveLength(1);
    expect(server.bodies('POST /owner/people/mentions/3/dismiss')).toHaveLength(1);
    expect(server.bodies('DELETE /owner/people/opt-outs/a%40b.example')).toHaveLength(1);
  });
  it('authorizes a dedicated agent only on request', async () => {
    server.browser.query = '?client_id=helper&state=1';
    server.routes.set('GET /owner/mcp/grants', {
      grants: [{ id: 'g', client_id: 'helper', created_at: 1, calls: 2 }],
    });
    server.routes.set('POST /owner/mcp/consent', { redirect: 'https://agent.example/cb?code=1' });
    server.start();
    const page = await open(AgentPage);
    expect(page.text()).toContain('Don’t connect your personal assistant');
    await page.choose('agent', true);
    await page.click('Allow');
    expect(server.browser.navigations).toEqual(['https://agent.example/cb?code=1']);
    await page.click('Disconnect');
    expect(server.bodies('DELETE /owner/mcp/grants/g')).toHaveLength(1);
  });
  it('pages through the log', async () => {
    const entries = Array.from({ length: 50 }, (_, i) => ({
      id: 100 - i,
      at: 1,
      actor: 'owner',
      action: 'x',
      target: null,
      outcome: 'ok',
      detail: null,
    }));
    server.routes.set('GET /owner/audit', { entries });
    server.routes.set('GET /owner/audit?before=51', { entries: [] });
    server.start();
    const page = await open(LogPage);
    await page.click('Older');
    expect(server.bodies('GET /owner/audit?before=51')).toHaveLength(1);
  });
});

describe('signing in', () => {
  const apps = () =>
    server.routes.set('POST https://home.example/api/v1/apps', {
      client_id: 'c',
      client_secret: 's',
    });
  async function begin(purpose: 'sign-in' | 'bot' = 'sign-in') {
    apps();
    server.start(false);
    await TestBed.inject(MastodonOAuth).begin('home.example', purpose);
    const url = new URL(server.browser.navigations[0] ?? '');
    server.browser.query = `?code=k&state=${url.searchParams.get('state') ?? ''}`;
    server.routes.set('POST https://home.example/oauth/token', { access_token: 'tok' });
  }

  it('starts at your server', async () => {
    apps();
    server.start(false);
    const page = await open(SignInPage);
    page.type('server', 'nope');
    await page.click('Sign in with Mastodon');
    expect(page.text()).toContain('not a server name');
    page.type('server', 'https://home.example/');
    await page.click('Sign in with Mastodon');
    expect(server.browser.navigations[0]).toContain('scope=read%3Aaccounts&');
  });
  it('proves who you are, then gives the token back', async () => {
    await begin();
    server.routes.set('POST /owner/session', {
      session: 'x',
      owner: 'human@home.example',
      expires_at: 4e9,
    });
    await open(CallbackPage);
    expect(TestBed.inject(SessionStore).signedIn()).toBe(true);
    expect(server.bodies('POST https://home.example/oauth/revoke')).toHaveLength(1);
    expect(TestBed.inject(Router).url).toBe('/queue');
  });
  it('gives the token back when you are not the owner, and says if it could not', async () => {
    await begin();
    server.fail('POST /owner/session', 403, { error: 'not_owner' });
    server.fail('POST https://home.example/oauth/revoke', 500, null);
    const page = await open(CallbackPage);
    expect(page.text()).toContain('not set up as the owner');
    expect(TestBed.inject(Problems).warning()).toContain('could not confirm');
  });
  it('hands the bot’s access to the Worker', async () => {
    await begin('bot');
    await open(CallbackPage);
    expect(server.bodies('POST /owner/bot')).toEqual([
      { instance: 'home.example', access_token: 'tok', client_id: 'c', client_secret: 's' },
    ]);
  });
  it.each([
    ['?error=access_denied', 'declined'],
    ['?code=k&state=other', 'does not match'],
  ])('refuses %s', async (query, message) => {
    await begin();
    server.browser.query = query;
    expect((await open(CallbackPage)).text()).toContain(message);
  });
  it('refuses incomplete answers', async () => {
    await begin();
    server.browser.query = server.browser.query.replace('code=k', 'code=');
    expect((await open(CallbackPage)).text()).toContain('interrupted');
    expect((await open(CallbackPage)).text()).toContain('No sign-in is in progress');
  });
  it('refuses a server that sends no token or app', async () => {
    await begin();
    server.routes.set('POST https://home.example/oauth/token', {});
    expect((await open(CallbackPage)).text()).toContain('no access token');
    server.routes.set('POST https://other.example/api/v1/apps', {});
    await expect(TestBed.inject(MastodonOAuth).begin('other.example', 'bot')).rejects.toThrow(
      'did not accept',
    );
  });
  it('accepts only server names', () => {
    expect(parseInstance('127.0.0.1:3101', true)?.baseUrl).toBe('http://127.0.0.1:3101');
    for (const bad of ['', '127.0.0.1', '10.0.0.1', 'a.example:99', 'x..y'])
      expect(parseInstance(bad, false)).toBeNull();
  });
});

describe('the shell', () => {
  it('shows the menu when signed in, and signs out', async () => {
    server.start();
    const app = await open(App);
    expect(app.text()).toContain('Signed in as human@home.example');
    server.fail('DELETE /owner/session', 500, null);
    await app.click('Sign out');
    expect(app.text()).toContain('could not confirm');
    expect(TestBed.inject(Router).url).toBe('/sign-in');
    TestBed.inject(Problems).handleError();
    await app.settle();
    expect(app.text()).toContain('Something went wrong');
  });
  it('sends an expired session back to sign-in', async () => {
    server.fail('GET /owner/state', 401, { error: 'no_session' });
    server.start();
    await open(BotPage);
    expect(TestBed.inject(SessionStore).signedIn()).toBe(false);
    expect(TestBed.inject(Problems).warning()).toContain('expired');
  });
  it('keeps pages behind sign-in', async () => {
    server.start(false);
    await TestBed.inject(Router).navigateByUrl('/bot');
    expect(TestBed.inject(Router).url).toBe('/sign-in');
  });
  it('ignores a broken or expired saved session', () => {
    const key = 'tb.session.http://127.0.0.1:8790';
    server.browser.session.setItem(key, JSON.stringify({ owner: 'x', token: 't', expiresAt: 1 }));
    server.start(false);
    expect(TestBed.inject(SessionStore).signedIn()).toBe(false);
  });
  describe('on the local HTTPS site', () => {
    beforeEach(() => {
      server.browser.origin = () => 'https://talkerbot.localhost:8844';
      server.start(false);
    });
    it('asks the Worker who is signed in', async () => {
      server.routes.set('GET /owner/session', { owner: 'human@home.example', expires_at: 4e9 });
      const api = TestBed.inject(OwnerApi);
      await api.initialize();
      const sessions = TestBed.inject(SessionStore);
      expect(sessions.session()?.token).toBeUndefined();
      expect(sessions.signedIn()).toBe(true);
      server.fail('GET /owner/session', 502, { error: 'worker_unavailable' });
      window.dispatchEvent(new StorageEvent('storage', { key: null }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      await new Promise((r) => setTimeout(r));
      expect(sessions.unavailable()).toBe(true);
      expect((await open(SignInPage)).text()).toContain('did not answer');
      server.fail('GET /owner/session', 401, { error: 'no_session' });
      await api.resume();
      expect(sessions.unavailable()).toBe(false);
      sessions.set({ owner: 'human@home.example', expiresAt: 4e9 });
      sessions.clear();
      expect(sessions.signedIn()).toBe(false);
    });
  });
});
