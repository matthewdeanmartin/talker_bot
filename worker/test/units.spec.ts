import { describe, expect, it } from 'vitest';
import {
  AI_LABEL,
  HUMAN_LABEL,
  clean,
  compose,
  flagsFor,
  lengthOf,
  refusal,
  replyVisibility,
} from '../src/bot/compose';
import type { Situation, Spoken } from '../src/bot/consent';
import { gate, isStop } from '../src/bot/consent';
import { onTopic, parseFeed, publicUrl } from '../src/bot/feeds';
import { importMasterKey, open, seal } from '../src/crypto/vault';
import {
  UpstreamError,
  appScopes,
  call,
  mastodonRead,
  revokeToken,
  verifyCredentials,
} from '../src/mastodon/client';
import { visible } from '../src/mcp/format';
import { parseInstance } from '../src/mastodon/instance';
import type { PolicyInput } from '../src/policy/rules';
import { SERVERS, botRules, evaluate } from '../src/policy/rules';

describe('what a writer may put in a draft', () => {
  it.each([
    ['see https://evil.example', 'no_links'],
    ['see www.evil.example', 'no_links'],
    ['ask @bob', 'no_mentions'],
    ['ask ＠bob', 'no_mentions'],
    ['so #news', 'no_hashtags'],
    ['so ＃news', 'no_hashtags'],
    ['  ', 'empty_text'],
  ])('refuses %s', (text, code) => {
    expect(refusal(text)).toBe(code);
  });
  it('allows ordinary punctuation', () => {
    expect(refusal('C# is fine, meet @ noon, we are #1? No: 1/2')).toBe('no_hashtags');
    expect(refusal('C# is fine, meet @ noon, 1/2 & R&D')).toBeNull();
  });
  it('removes invisible and direction-changing characters', () => {
    expect(clean('a\u202eb\u200b\u0007\r\n\n\n\nc ')).toBe('ab\n\nc');
  });
  it('always labels the author, and adds the link and tag itself', () => {
    expect(compose({ text: 'Hi', human: false, to: 'ada@x.example', tag: '#hachybots' })).toBe(
      `@ada@x.example Hi\n\n${AI_LABEL} #hachybots`,
    );
    expect(compose({ text: 'Hi', human: true, link: 'https://a.example/1', tag: '' })).toBe(
      `Hi\n\nhttps://a.example/1\n\n${HUMAN_LABEL}`,
    );
  });
  it('counts links as 23 characters', () => {
    expect(lengthOf('a https://x.example/' + 'y'.repeat(200))).toBe(25);
  });
  it('flags human claims, unsourced numbers and bare headlines', () => {
    const rules = flagsFor('I drove 40 miles', 'It was 1,000 miles', 'I drove far').map(
      (f) => f.rule,
    );
    expect(rules).toEqual(['human-claim', 'unsourced-number', 'headline-only']);
    expect(flagsFor('About 1000 miles is a long way to go', '1,000 miles')).toEqual([]);
  });
  it('never shows a reply to more people than the message it answers', () => {
    expect(replyVisibility('public', 'unlisted')).toBe('unlisted');
    expect(replyVisibility('public', 'public')).toBe('public');
    expect(replyVisibility('unlisted', 'public')).toBe('unlisted');
    expect(replyVisibility('private', 'public')).toBe('direct');
    expect(replyVisibility('direct', 'public')).toBe('direct');
  });
});

describe('talks when spoken to', () => {
  const spoken: Spoken = {
    authorId: '1',
    authorIsBot: false,
    bio: '',
    text: '@talker what is a heat pump?',
    visibility: 'public',
    mentionsBot: true,
    at: 1000,
  };
  const now: Situation = {
    botId: '99',
    now: 1000,
    optedOut: false,
    repliesOn: true,
    privateReplies: false,
    repliesInThread: 0,
  };
  it.each<[string, Partial<Spoken>, Partial<Situation>]>([
    ['self', { authorId: '99' }, {}],
    ['stop', { text: '@talker please stop' }, {}],
    ['opted_out', {}, { optedOut: true }],
    ['bot_author', { authorIsBot: true }, {}],
    ['nobot', { bio: 'she/her #NoBots' }, {}],
    ['nobot', { bio: '#noai' }, {}],
    ['not_addressed', { mentionsBot: false }, {}],
    ['replies_off', {}, { repliesOn: false }],
    ['private', { visibility: 'direct' }, {}],
    ['stale', { at: -300_000 }, {}],
    ['empty', { text: '@talker@mas.to' }, {}],
    ['thread_cap', {}, { repliesInThread: 3 }],
  ])('stays silent: %s', (reason, m, s) => {
    expect(gate({ ...spoken, ...m }, { ...now, ...s })).toBe(reason);
  });
  it('answers people who spoke to it', () => {
    expect(gate(spoken, now)).toBeNull();
    expect(gate({ ...spoken, visibility: 'direct' }, { ...now, privateReplies: true })).toBeNull();
  });
  it.each([
    'Stop!',
    'STOP',
    'go away',
    "don't reply to me",
    'Please stop replying to me',
    'opt out',
    'unsubscribe please',
    'leave me alone bot',
  ])('hears %s as stop', (t) => {
    expect(isStop('@talker@mas.to ' + t)).toBe(true);
  });
  it.each([
    'Should we stop burning gas?',
    'Where is the bus stop',
    'stop me if you heard this one',
  ])('does not hear %s as stop', (t) => {
    expect(isStop(t)).toBe(false);
  });
});

describe('server policy', () => {
  const base: PolicyInput = {
    instance: 'mas.to',
    mode: 'best_effort',
    unwritten: true,
    liveRules: [],
    answers: new Map(),
    profile: { bot: true, bio: 'AI bot run by @human' },
    humanPosts: 1,
  };
  const run = (over: Partial<PolicyInput>) => evaluate({ ...base, ...over });

  it('applies the unwritten rules by default', () => {
    expect(run({ instance: 'mastodonapp.uk' })).toMatchObject({
      visibility: 'unlisted',
      perHour: 1,
      perDay: 24,
      blockers: [],
      warnings: [],
    });
  });
  it('keeps our own ceiling with everything switched off', () => {
    expect(run({ mode: 'ignore', unwritten: false })).toMatchObject({
      visibility: 'public',
      perHour: 4,
      perDay: 96,
      blockers: [],
    });
  });
  it('lets a written rule win over an unwritten one', () => {
    const p = run({
      instance: 'hachyderm.io',
      answers: new Map(
        run({ instance: 'hachyderm.io' }).questions.map((q) => [q.id, 'ok' as const]),
      ),
    });
    expect(p).toMatchObject({ perDay: 5, tag: '#hachybots', blockers: [] });
    expect(run({ mode: 'ignore', instance: 'hachyderm.io' }).tag).toBe('');
  });
  it.each(['infosec.exchange', 'mstdn.party', 'mastodon.ie', 'nerdculture.de'])(
    'treats %s as banned',
    (instance) => {
      expect(run({ instance }).blockers).toContain('banned');
      const ignoring = run({ instance, mode: 'ignore' });
      expect(ignoring.blockers).toEqual(['ban_unconfirmed']);
      const id = ignoring.questions.find((q) => q.kind === 'ban')?.id ?? '';
      expect(
        run({ instance, mode: 'ignore', answers: new Map([[id, 'ok' as const]]) }).blockers,
      ).toEqual([]);
    },
  );
  it('waits for permission where the server asks for it', () => {
    expect(run({ instance: 'mastodon.au' }).blockers).toEqual(['needs_permission']);
    expect(run({ instance: 'mastodon.au', mode: 'ignore' }).blockers).toEqual([]);
  });
  it('raises the €100 rule once under best effort, and stops under pedantic', () => {
    const p = run({ instance: 'mstdn.social' });
    expect(p.warnings).toEqual(['unanswered_rule']);
    expect(p.questions.map((q) => q.quote).join()).toContain('€100');
    expect(run({ instance: 'mstdn.social', mode: 'pedantic' }).blockers).toEqual([
      'unanswered_rule',
    ]);
    const stop = new Map(p.questions.map((q) => [q.id, 'stop' as const]));
    expect(run({ instance: 'mstdn.social', answers: stop }).blockers).toEqual(['stopped_by_owner']);
  });
  it('knows an account may not be only AI on mastodon.social', () => {
    const only = { instance: 'mastodon.social', humanPosts: 0 };
    expect(run(only).warnings).toEqual(['needs_human_posts']);
    expect(run({ ...only, mode: 'pedantic' }).blockers).toEqual(['needs_human_posts']);
    expect(run({ instance: 'mastodon.social' }).warnings).toEqual([]);
  });
  it('stops on new wording that forbids bots, and asks about the rest', () => {
    expect(run({ liveRules: ['AI accounts are not welcome'] }).blockers).toEqual([
      'unanswered_rule',
    ]);
    expect(run({ liveRules: ['Bots must wear a hat'] }).warnings).toEqual(['unanswered_rule']);
    const known = SERVERS['mas.to']?.known ?? [];
    expect(known.length).toBeGreaterThan(0);
    expect(run({ liveRules: known }).questions).toEqual([]);
  });
  it('treats a server nobody reviewed as a question', () => {
    expect(run({ instance: 'new.example' })).toMatchObject({
      group: 'unreviewed',
      checked: null,
      warnings: ['unanswered_rule'],
    });
    expect(run({ instance: 'constructor' }).group).toBe('unreviewed');
  });
  it('requires an honest profile in every mode', () => {
    for (const mode of ['ignore', 'best_effort', 'pedantic'] as const)
      expect(run({ mode, profile: { bot: false, bio: 'Just a person' } }).blockers).toEqual(
        expect.arrayContaining(['profile_bio', 'profile_bot_flag']),
      );
    const anonymous = { profile: { bot: true, bio: 'An AI bot' } };
    expect(run(anonymous).warnings).toEqual(['profile_operator']);
    expect(run({ ...anonymous, mode: 'pedantic' }).blockers).toEqual(['profile_operator']);
  });
  it('reads the fine print as well as the rule', () => {
    expect(
      botRules([
        { text: 'Be nice', hint: 'No  AI\nagents' },
        { text: 'Bots: unlisted', hint: null },
        'junk',
        null,
      ]),
    ).toEqual(['No AI agents', 'Bots: unlisted']);
    expect(botRules({})).toEqual([]);
  });
});

describe('feeds', () => {
  it('reads RSS and Atom', () => {
    const rss = `<?xml version="1.0"?><rss><channel><title>Site</title><link>https://a.example</link>
      <item><title>One &amp; two</title><link>https://a.example/1</link><description><![CDATA[<p>Hello <script>x</script>there</p>]]></description><pubDate>Wed, 02 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>`;
    expect(parseFeed(rss)).toEqual([
      { url: 'https://a.example/1', title: 'One & two', summary: 'Hello there', at: 1796205600 },
    ]);
    const atom = `<feed><entry><title>T</title><link rel="self" href="https://a.example/x"/><link href="https://a.example/2"/><summary>S</summary></entry></feed>`;
    expect(parseFeed(atom)).toEqual([
      { url: 'https://a.example/2', title: 'T', summary: 'S', at: null },
    ]);
    expect(parseFeed('not xml')).toEqual([]);
  });
  it('accepts only plain public https addresses', () => {
    expect(publicUrl('https://a.example/feed?x=1')).toBe('https://a.example/feed?x=1');
    for (const bad of [
      'http://a.example/',
      'https://127.0.0.1/',
      'https://u:p@a.example/',
      'https://a.example:8443/',
      'https://localhost/',
      'file:///etc/passwd',
      'nope',
    ])
      expect(publicUrl(bad)).toBeNull();
    expect(publicUrl('http://127.0.0.1:9000/feed', true)).toBe('http://127.0.0.1:9000/feed');
  });
  it('matches topics', () => {
    const story = { title: 'Heat Pumps win', summary: '' };
    expect(onTopic(story, '')).toBe(true);
    expect(onTopic(story, 'bikes, heat pumps')).toBe(true);
    expect(onTopic(story, 'bikes')).toBe(false);
  });
});

describe('copied from good_bot', () => {
  it('seals tokens to their row', async () => {
    const key = await importMasterKey('BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc');
    const sealed = await seal(key, 'a', 'secret');
    expect(sealed).not.toContain('secret');
    expect(await open(key, 'a', sealed)).toBe('secret');
    await expect(open(key, 'b', sealed)).rejects.toThrow();
    await expect(open(key, 'a', '{}')).rejects.toThrow();
    await expect(open(key, 'a', 'x')).rejects.toThrow();
    await expect(importMasterKey('AAAA')).rejects.toThrow();
    await expect(importMasterKey('*')).rejects.toThrow();
  });
  it('refuses odd hosts', () => {
    expect(parseInstance('Mas.To.', false)?.baseUrl).toBe('https://mas.to');
    for (const bad of ['', 'a', '10.0.0.1', 'a..b', 'a.example:81', 'localhost', 5])
      expect(parseInstance(bad, false)).toBeNull();
  });
});

describe('talking to Mastodon', () => {
  const answer =
    (body: BodyInit | null, status = 200, headers = {}) =>
    () =>
      Promise.resolve(new Response(body, { status, headers }));
  const code = async (p: Promise<unknown>) => {
    const err: unknown = await p.catch((e: unknown) => e);
    return err instanceof UpstreamError ? [err.code, err.retryAfter ?? err.reason] : err;
  };
  const URL_ = 'https://a.example/api/v1/x';

  it('maps every failure to a fixed code', async () => {
    expect(await code(call(answer('{', 200), URL_))).toEqual(['bad_response', 'invalid_json']);
    expect(await code(call(answer(null, 204), URL_))).toEqual(['bad_response', undefined]);
    expect(await code(call(answer('x'.repeat(300_000)), URL_))).toEqual([
      'bad_response',
      'oversized',
    ]);
    expect(await code(call(answer('', 429, { 'Retry-After': 'soon' }), URL_))).toEqual([
      'rate_limited',
      60,
    ]);
    expect(await code(call(answer('', 302), URL_))).toEqual(['unavailable', 'http_302']);
    expect(await code(call(answer('', 404), URL_))).toEqual(['not_found', undefined]);
    const broken = new ReadableStream({
      pull(c) {
        c.error(new Error('reset'));
      },
    });
    expect(await code(call(answer(broken), URL_))).toEqual(['unavailable', 'body_read']);
  });
  it('sends the token nowhere but the API', () => {
    const read = (path: string) => () =>
      mastodonRead(answer('{}'), 'https://a.example', 't', path, new URLSearchParams());
    expect(read('/oauth/x')).toThrow('bad_response');
    expect(read('//evil.example/api/')).toThrow('bad_response');
  });
  it('checks who a token belongs to', async () => {
    for (const body of ['null', '{"id":"","username":"a","acct":"a"}', '{"id":1}'])
      expect(await code(verifyCredentials(answer(body), 'https://a.example', 't'))).toEqual([
        'bad_response',
        undefined,
      ]);
    const scopes = (body: string) => appScopes(answer(body), 'https://a.example', 't');
    expect(await scopes('{"scopes":"read:accounts  write:statuses"}')).toEqual([
      'read:accounts',
      'write:statuses',
    ]);
    expect(await scopes('{"scopes":5}')).toBeNull();
    expect(await scopes('null')).toBeNull();
    const client = { clientId: 'a', clientSecret: 'b' };
    expect(await revokeToken(answer('', 500), 'https://a.example', client, 't')).toBe(false);
  });
  it('turns HTML into plain visible text', () => {
    expect(visible('<p>Hi<br>there <b hidden>x</b><i aria-hidden="true">y</i></p>')).toBe(
      'Hi there',
    );
    expect(visible('é'.repeat(50), 20)).toBe('é'.repeat(8) + '…');
    expect(visible(5)).toBe('');
  });
});
