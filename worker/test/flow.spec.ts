import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { AI_LABEL } from '../src/bot/compose';
import { createDraft } from '../src/bot/drafts';
import { publishNext } from '../src/bot/publish';
import { take } from '../src/bot/state';
import { tick } from '../src/bot/tick';
import { HOME, T0, World, wipe } from './fake';

let w: World;
const run = () => tick(env, w.deps);
const audits = async () =>
  (await env.DB.prepare('SELECT * FROM audit_log').all<{ action: string; detail: string }>())
    .results;
const gates = async () =>
  (await env.DB.prepare('SELECT gate,text FROM mentions ORDER BY id').all()).results;

beforeEach(async () => {
  await wipe();
  w = new World();
});

describe('the whole loop', () => {
  it('hears a question, drafts, waits for a human, then answers once', async () => {
    await w.ready();
    const id = w.says('How do I start composting?');
    await run();
    expect(w.posts()).toEqual([]);
    const [draft] = await w.drafts();
    expect(draft).toMatchObject({
      mention: id,
      author: 'builtin:openai/gpt-6-luna',
      visibility: 'unlisted',
      body: `@ada@elsewhere.example Good question. I would start small and see how it goes.\n\n${AI_LABEL}`,
    });
    await run();
    expect(w.posts()).toEqual([]);
    expect(await w.drafts()).toHaveLength(1);

    await w.approveAll();
    await run();
    await run();
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]).toMatchObject({ in_reply_to_id: id, visibility: 'unlisted' });
    expect((await w.drafts('published'))[0]).toMatchObject({ status: 'published' });
  });

  it('publishes nothing until both halves of the live gate are open', async () => {
    await w.ready({ live: false });
    w.says('Hello?');
    await run();
    await w.approveAll();
    await run();
    expect(w.posts()).toEqual([]);
    for (const LIVE of ['off', 'mock']) {
      await w.owner('PATCH', '/settings', { live: true });
      await publishNext({ ...env, LIVE }, w.deps);
      expect(w.posts()).toEqual([]);
    }
    await run();
    expect(w.sent).toHaveLength(1);
  });

  it('keeps the owner, credentials and other people out of the prompt', async () => {
    await w.ready();
    w.contexts.set('1000', [
      { id: '1', content: '<p>A bystander said something private</p>', account: { id: '8' } },
      { id: '2', content: '<p>My earlier answer</p>', account: { id: '99' } },
    ]);
    w.says('And then?', { parent: { id: '2', author: '99' } });
    await run();
    const [call] = w.modelCalls();
    expect(call?.auth).toBe('test-openrouter-key');
    expect(call?.body).toContain('My earlier answer');
    expect(call?.body).toContain('"data_collection":"deny"');
    for (const secret of [
      'human@home.example',
      'home.example',
      'bot-token',
      'csecret',
      'bystander',
      'ada@',
      w.session,
    ])
      expect(call?.body).not.toContain(secret);
  });

  it('stays silent when the model declines, and says when it fails', async () => {
    await w.ready();
    w.model = () => ({ action: 'decline', text: '' });
    const id = w.says('lol');
    await run();
    expect(await w.drafts()).toEqual([]);
    expect((await w.owner('POST', `/people/mentions/${id}/reopen`)).status).toBe(204);

    for (const bad of [
      'not json',
      { action: 'write' },
      new Response('', { status: 503 }),
      { action: 'write', text: 'Visit https://evil.example' },
    ]) {
      w.model = () => bad;
      await run();
      expect(await w.drafts()).toEqual([]);
      expect((await w.owner('POST', `/people/mentions/${id}/reopen`)).status).toBe(204);
    }
    expect((await audits()).filter((a) => a.action === 'tick.draft').map((a) => a.detail)).toEqual([
      'model_bad_answer',
      'model_bad_answer',
      'model_http_503',
      'no_links',
    ]);
  });

  it('caps model calls per day', async () => {
    await w.ready({ model_calls_per_day: 2 });
    for (let i = 0; i < 4; i++) w.says('Question ' + String(i), { from: String(200 + i) });
    await run();
    await run();
    expect(w.modelCalls()).toHaveLength(2);
    w.now += 86400;
    await run();
    expect(w.modelCalls()).toHaveLength(4);
  });

  it('adds a second look as advice only', async () => {
    await w.ready({ second_look: true });
    w.model = (b) =>
      JSON.stringify(b.response_format).includes('concerns')
        ? { concerns: [{ rule: 'tone', detail: 'A bit curt.' }] }
        : { action: 'write', text: 'Sure.' };
    w.says('Is this fine?');
    await run();
    expect((await w.drafts())[0]?.flags).toEqual([
      { rule: 'second-look: tone', detail: 'A bit curt.' },
    ]);
    w.model = (b) =>
      JSON.stringify(b.response_format).includes('concerns')
        ? { nope: 1 }
        : { action: 'write', text: 'Sure.' };
    w.says('And this?', { from: '56' });
    await run();
    expect((await w.drafts())[1]?.flags).toHaveLength(1);
  });
});

describe('approval', () => {
  it('covers only the version the human saw', async () => {
    await w.ready();
    w.says('Hi bot, thoughts?');
    await run();
    const [d] = await w.drafts();
    const act = (action: string, body: object = {}) =>
      w.owner('POST', `/drafts/${d!.id}/${action}`, body);
    expect((await act('approve', { digest: 'f'.repeat(64) })).status).toBe(409);
    expect((await act('approve')).status).toBe(400);
    expect((await act('edit', { text: 'Different words' })).status).toBe(200);
    expect((await act('approve', { digest: d!.digest })).status).toBe(409);
    await w.approveAll();
    expect((await act('approve', { digest: d!.digest })).status).toBe(409);
    // Editing after approval needs a new approval.
    expect((await act('edit', { text: 'Third version' })).status).toBe(200);
    await run();
    expect(w.posts()).toEqual([]);
    await w.approveAll();
    await run();
    expect(w.sent[0]?.status).toContain('Third version');
  });

  it('does not publish a row changed behind its back', async () => {
    await w.ready();
    w.says('Hi bot, thoughts?');
    await run();
    await w.approveAll();
    await env.DB.prepare("UPDATE drafts SET body='Buy my coin'").run();
    await env.DB.prepare("UPDATE drafts SET digest='tampered'").run();
    await run();
    expect(w.posts()).toEqual([]);
    expect((await w.drafts())[0]?.body).not.toContain('coin');
  });

  it('lapses when the rules change', async () => {
    await w.ready();
    w.says('Hi bot, thoughts?');
    await run();
    await w.approveAll();
    await w.owner('PATCH', '/settings', { unwritten_rules: false, server_policy: 'ignore' });
    await run();
    expect(w.posts()).toEqual([]);
    expect((await w.drafts())[0]).toMatchObject({ status: 'pending', visibility: 'public' });
  });

  it('can be taken back, and rejecting closes the conversation', async () => {
    await w.ready();
    w.says('Hi bot, thoughts?');
    await run();
    await w.approveAll();
    const [d] = await w.drafts('approved');
    expect((await w.owner('POST', `/drafts/${d!.id}/unapprove`, {})).status).toBe(200);
    expect((await w.owner('POST', `/drafts/${d!.id}/reject`, {})).status).toBe(200);
    expect((await w.owner('POST', `/drafts/${d!.id}/reject`, {})).status).toBe(409);
    expect((await w.owner('POST', `/drafts/${d!.id}/edit`, { text: 'x' })).status).toBe(409);
    await run();
    expect(await w.drafts()).toEqual([]);
    expect(await w.drafts('dropped')).toHaveLength(1);
  });
});

describe('publishing exactly once', () => {
  const approved = async (n = 1) => {
    await w.ready();
    for (let i = 0; i < n; i++) w.says('Question ' + String(i), { from: String(200 + i) });
    await run();
    await w.approveAll();
  };

  it('answers people who are waiting without making them queue behind the timeline', async () => {
    await approved(3);
    for (let i = 0; i < 2; i++)
      await w.owner('POST', '/drafts', {
        text: 'News ' + String(i),
        request: 'timeline-' + String(i).repeat(6),
      });
    await w.approveAll();
    await run();
    // People first, five minutes apart. The timeline keeps its own hourly pace.
    expect(w.sent.map((s) => s.in_reply_to_id !== null)).toEqual([true]);
    await run();
    expect(w.sent.map((s) => s.in_reply_to_id !== null)).toEqual([true, false]);
    w.now += 299;
    await run();
    expect(w.sent).toHaveLength(2);
    w.now += 1;
    await run();
    w.now += 300;
    await run();
    expect(w.sent.filter((s) => s.in_reply_to_id !== null)).toHaveLength(3);
    expect(w.sent).toHaveLength(4);
    w.now += 2999;
    await run();
    expect(w.sent).toHaveLength(4);
    w.now += 1;
    await run();
    expect(w.sent).toHaveLength(5);
  });

  it('claims once when two workers race', async () => {
    await approved(2);
    await Promise.all([publishNext(env, w.deps), publishNext(env, w.deps)]);
    expect(w.posts()).toHaveLength(1);
  });

  it('treats a lost answer as possibly public and finds the post', async () => {
    await approved();
    w.posting = 'lost';
    await run();
    w.now += 7200;
    w.posting = 'ok';
    await run();
    expect(w.posts()).toHaveLength(1);
    const [d] = await w.drafts('problems');
    expect(d).toMatchObject({ status: 'uncertain', error: 'unavailable' });
    expect((await w.owner('POST', `/drafts/${d!.id}/retry`, {})).status).toBe(200);
    expect(await w.drafts('published')).toHaveLength(1);
    await run();
    expect(w.sent).toHaveLength(1);
  });

  it('recovers from a crash without posting twice', async () => {
    await approved();
    await env.DB.prepare("UPDATE drafts SET status='publishing',claimed_at=?").bind(w.now).run();
    w.now += 301;
    await run();
    const [d] = await w.drafts('problems');
    expect(d).toMatchObject({ status: 'uncertain', error: 'interrupted' });
    expect(w.posts()).toEqual([]);
    // Looking changes nothing. Retrying is the owner's call.
    await w.owner('POST', `/drafts/${d!.id}/check`, {});
    expect(await w.drafts('problems')).toHaveLength(1);
    await w.owner('POST', `/drafts/${d!.id}/retry`, {});
    await run();
    expect(w.sent).toHaveLength(1);
    expect((await w.owner('POST', `/drafts/${d!.id}/retry`, {})).status).toBe(409);
  });

  it('waits when asked to, and gives up when refused', async () => {
    await approved();
    w.posting = 429;
    await run();
    w.posting = 'ok';
    w.now += 600;
    await run();
    expect(w.sent).toEqual([]);
    w.now += 301;
    await run();
    expect(w.sent).toHaveLength(1);
  });

  it.each([
    [422, 'failed'],
    [401, 'failed'],
    [500, 'uncertain'],
    ['no_id' as const, 'uncertain'],
  ])('files %s as %s', async (posting, status) => {
    await approved();
    w.posting = posting;
    await run();
    const [d] = await w.drafts('problems');
    expect(d).toMatchObject({ status });
    expect(JSON.stringify(await audits())).not.toContain('secret');
    if (status === 'failed')
      expect((await w.owner('POST', `/drafts/${d!.id}/unapprove`, {})).status).toBe(200);
  });

  it('does not send when the token cannot be opened', async () => {
    await approved();
    await env.DB.prepare("UPDATE bot SET token_sealed='{}'").run();
    await publishNext(env, w.deps);
    expect(w.posts()).toEqual([]);
    expect((await w.drafts('problems'))[0]).toMatchObject({ error: 'not_sent' });
  });

  it('can delete what it published', async () => {
    await approved();
    await run();
    const [d] = await w.drafts('published');
    expect((await w.owner('POST', `/drafts/${d!.id}/delete`, {})).status).toBe(200);
    expect(w.deleted).toEqual(['5000']);
    expect((await w.owner('POST', `/drafts/${d!.id}/delete`, {})).status).toBe(409);
  });

  it('keeps to 30 calls per half hour, and sends nothing over budget', async () => {
    await approved();
    const slot = Math.floor(w.now / 1800);
    while (await take(env.DB, `api:${String(slot)}`, 30, w.now + 9999));
    const before = w.calls.filter((c) => c.url.includes(HOME)).length;
    await run();
    await publishNext(env, w.deps);
    expect(w.calls.filter((c) => c.url.includes(HOME))).toHaveLength(before);
    expect((await w.drafts('approved'))[0]).toMatchObject({ status: 'approved' });
  });
});

describe('consent', () => {
  it('keeps no text from people it may not answer', async () => {
    await w.ready();
    w.says('Beep', { bot: true, from: '1' });
    w.says('Hello', { note: '<p>#nobot</p>', from: '2' });
    w.says('Secret', { visibility: 'direct', from: '3' });
    w.says('Not you', { mentions: [], from: '4' });
    await run();
    expect(await gates()).toEqual([
      { gate: 'bot_author', text: '' },
      { gate: 'nobot', text: '' },
      { gate: 'private', text: '' },
      { gate: 'not_addressed', text: '' },
    ]);
    expect(w.modelCalls()).toEqual([]);
    expect(await w.drafts()).toEqual([]);
  });

  it('stops for good when asked, and drops what was already approved', async () => {
    await w.ready();
    w.says('Hi bot');
    await run();
    await w.approveAll();
    w.says('Please stop.');
    await run();
    expect(w.posts()).toEqual([]);
    expect((await w.drafts('dropped'))[0]).toMatchObject({ error: 'opted_out' });
    w.says('Actually, what do you think?');
    await run();
    expect(await w.drafts()).toEqual([]);
    const people = await (
      await w.owner('GET', '/people')
    ).json<{ opt_outs: { acct: string; source: string }[] }>();
    expect(people.opt_outs).toMatchObject([{ acct: 'ada@elsewhere.example', source: 'asked' }]);
    await w.owner('DELETE', '/people/opt-outs/ada@elsewhere.example');
    w.says('Hello again');
    await run();
    expect(await w.drafts()).toHaveLength(1);
  });

  it('hears stop while paused, and does nothing else', async () => {
    await w.ready({ paused: true });
    w.says('stop');
    w.says('A question', { from: '9', acct: 'bob' });
    await run();
    expect(await gates()).toMatchObject([{ gate: 'stop' }, { gate: null }]);
    expect(w.modelCalls()).toEqual([]);
  });

  it('does not publish when it could not check for stops', async () => {
    await w.ready();
    w.says('Hi bot');
    await run();
    await w.approveAll();
    await env.DB.prepare("UPDATE bot SET account_id='98'").run();
    await run();
    expect(w.posts()).toEqual([]);
  });

  it('lets the owner opt someone out by hand, with or without the server name', async () => {
    await w.ready();
    w.says('Hi bot', { acct: 'neighbour' });
    await run();
    expect((await w.owner('POST', '/people/opt-outs', { acct: '@Neighbour@' + HOME })).status).toBe(
      204,
    );
    expect(await w.drafts()).toEqual([]);
    expect((await w.owner('POST', '/people/opt-outs', { acct: 'nohost' })).status).toBe(400);
  });

  it('answers one person at most three times in a thread', async () => {
    await w.ready();
    let parent = '';
    for (let i = 0; i < 5; i++) {
      const id = String(2000 + i);
      if (parent) w.contexts.set(id, [{ id: '2000' }, { id: parent, content: 'earlier' }]);
      w.says('More ' + String(i), {
        id,
        ...(parent ? { parent: { id: parent, author: '99' } } : {}),
      });
      await run();
      await w.approveAll();
      await run();
      w.now += 3600;
      parent = w.sent.at(-1)!.id;
    }
    expect(w.sent).toHaveLength(3);
    expect(await gates()).toMatchObject([
      { gate: null },
      { gate: null },
      { gate: null },
      { gate: 'thread_cap' },
      { gate: 'thread_cap' },
    ]);
  });

  describe('in other people’s conversations', () => {
    const bob = { id: '8', acct: 'bob@else.example', note: '' };
    const tagged = [{ id: '99' }];
    const under = (text: string, above: object, from = '55') => {
      w.contexts.set('1000', [{ id: '1', account: bob, ...above }]);
      return w.says(text, { id: '1000', from, parent: { id: '1', author: '8' } });
    };

    it('comes when someone calls it in, and tells the reviewer whose place it is', async () => {
      await w.ready();
      under('what do you make of this?', { mentions: [] });
      await run();
      const [d] = await w.drafts();
      expect(d?.flags).toMatchObject([
        {
          rule: 'side-conversation',
          detail: expect.stringContaining('bob@else.example') as string,
        },
      ]);
    });
    it('stays out when it was only tagged along', async () => {
      await w.ready();
      under('I agree with you Bob', { mentions: tagged });
      await run();
      expect(await gates()).toEqual([{ gate: 'tagged_along', text: '' }]);
      expect(w.modelCalls()).toEqual([]);
    });
    it('answers when a tagged-along message calls it by name', async () => {
      await w.ready();
      under('Bob is right. @talker, do you agree?', { mentions: tagged });
      await run();
      expect(await w.drafts()).toHaveLength(1);
    });
    it('stays out when it cannot tell', async () => {
      await w.ready();
      w.contexts.set('1000', []);
      w.says('Hm', { id: '1000', parent: { id: '1', author: '8' } });
      await run();
      expect(await gates()).toMatchObject([{ gate: 'tagged_along' }]);
    });
    it.each([
      { note: '<p>Painter. #nobot</p>' },
      { fields: [{ name: 'Bots', value: '#NoAI' }] },
      { display_name: 'Bob #nobots' },
    ])('respects the host’s wishes, not only the guest’s', async (profile) => {
      await w.ready();
      under('@talker thoughts?', { mentions: [], account: { ...bob, ...profile } });
      await run();
      expect(await gates()).toEqual([{ gate: 'host_declined', text: '' }]);
    });
    it('leaves a conversation whose host opts out, before or after approval', async () => {
      await w.ready();
      under('thoughts?', { mentions: [] });
      await run();
      await w.approveAll();
      await w.owner('POST', '/people/opt-outs', { acct: 'bob@else.example' });
      await run();
      expect(w.posts()).toEqual([]);
      expect(await w.drafts('dropped')).toMatchObject([{ error: 'opted_out' }]);
      w.contexts.set('1001', [{ id: '1', account: bob, mentions: [] }]);
      w.says('and now?', { id: '1001', from: '56', parent: { id: '1', author: '8' } });
      await run();
      expect((await gates())[1]).toEqual({ gate: 'host_declined', text: '' });
    });
    it('follows someone adding to their own message only if that one was for it', async () => {
      await w.ready();
      w.says('First question', { id: '1000', from: '55' });
      w.contexts.set('1001', [
        { id: '1000', account: { id: '55', acct: 'ada' }, mentions: tagged },
      ]);
      w.says('and one more thing', { id: '1001', parent: { id: '1000', author: '55' } });
      w.contexts.set('1003', [
        { id: '1002', account: { id: '55', acct: 'ada' }, mentions: tagged },
      ]);
      w.says('never heard of', { id: '1003', parent: { id: '1002', author: '55' } });
      await run();
      expect((await gates()).map((g) => g['gate'])).toEqual([null, null, 'tagged_along']);
    });
  });

  describe('a welcome that ends', () => {
    it('hears no in any words, because the model does, and then leaves for good', async () => {
      await w.ready();
      w.says('Hi bot, how are you?');
      await run();
      await w.approveAll();
      // No pattern would catch this one. The approved answer must not go out.
      w.model = () => ({ action: 'unwelcome', text: '' });
      w.says('Wer hat dich denn eingeladen? Ich rede nicht mit Maschinen.');
      await run();
      expect(w.posts()).toEqual([]);
      expect(await w.drafts('dropped')).toMatchObject([{ error: 'opted_out' }]);
      expect((await gates())[1]).toEqual({ gate: 'unwelcome', text: '' });
      const people = await (
        await w.owner('GET', '/people')
      ).json<{ opt_outs: { acct: string; source: string }[] }>();
      expect(people.opt_outs).toMatchObject([{ acct: 'ada@elsewhere.example', source: 'sensed' }]);
    });
    it('says nothing while something newer from them is unread', async () => {
      await w.ready();
      w.says('Hi bot, how are you?');
      await run();
      await w.approveAll();
      w.model = () => new Response('', { status: 503 });
      const id = w.says('Hmm');
      await run();
      w.now += 600;
      await run();
      expect(w.posts()).toEqual([]);
      expect((await w.owner('POST', `/people/mentions/${id}/dismiss`)).status).toBe(204);
      expect((await w.owner('POST', `/people/mentions/${id}/dismiss`)).status).toBe(409);
      await run();
      expect(w.sent).toHaveLength(1);
    });
    const late = async (change: (id: string) => void) => {
      await w.ready();
      const id = w.says('What is a heat pump?');
      await run();
      await w.approveAll();
      change(id);
      await run();
      expect(w.posts()).toEqual([]);
      return (await w.drafts('dropped'))[0]?.error;
    };
    it('does not answer a deleted message, or someone who blocked it', async () => {
      expect(await late((id) => w.gone.add(id))).toBe('gone');
      expect(await gates()).toEqual([{ gate: 'gone', text: '' }]);
    });
    it('does not answer someone who has since said no bots', async () => {
      expect(
        await late((id) => {
          w.edits(id, { account: { id: '55', acct: 'ada@elsewhere.example', note: '#nobot' } });
        }),
      ).toBe('nobot');
    });
    it('does not answer a stale message, however late the approval came', async () => {
      expect(await late(() => (w.now += 3 * 86400 + 1))).toBe('stale');
    });
    it('reads an edited message again instead of answering the old one', async () => {
      expect(
        await late((id) => {
          w.edits(id, { content: '<p>@talker Never mind heat pumps, what about wells?</p>' });
        }),
      ).toBe('changed');
      await run();
      expect(w.modelCalls().at(-1)?.body).toContain('what about wells');
      expect(await w.drafts()).toHaveLength(1);
    });
    it('treats an edit to stop as stop', async () => {
      expect(
        await late((id) => {
          w.edits(id, { content: '<p>@talker stop</p>' });
        }),
      ).toBe('changed');
      w.says('hello?');
      await run();
      expect((await gates())[1]).toMatchObject({ gate: 'opted_out' });
    });
    it('stays silent when it cannot check, and tries again later', async () => {
      await w.ready();
      w.says('What is a heat pump?');
      await run();
      await w.approveAll();
      w.lookup = 500;
      await run();
      expect(w.posts()).toEqual([]);
      expect((await audits()).map((a) => a.action)).toContain('tick.publish');
      w.lookup = 0;
      await run();
      expect(w.sent).toHaveLength(1);
    });
  });

  it('keeps the log and names for 90 days', async () => {
    await w.ready();
    w.says('Beep', { bot: true });
    await run();
    w.now += 91 * 86400;
    await run();
    expect(await gates()).toEqual([]);
    expect((await audits()).every((a) => a.action !== 'bot.connect')).toBe(true);
  });

  it('answers a private message privately, and only when that is switched on', async () => {
    await w.ready({ private_replies: true });
    w.says('Between us', { visibility: 'private' });
    await run();
    expect((await w.drafts())[0]).toMatchObject({ visibility: 'direct' });
  });

  it('forgets what people said after 30 days', async () => {
    await w.ready();
    w.says('Remember me?');
    await run();
    w.now += 31 * 86400;
    await run();
    expect((await gates())[0]).toMatchObject({ text: '' });
  });

  it('cannot be pointed at a stranger', async () => {
    await w.ready({ posts: true });
    const attempt = (kind: 'reply' | 'post', ref: string | null) =>
      createDraft(env.DB, w.now, {
        kind,
        ref,
        text: 'Hello there',
        author: 'agent:x',
        request: crypto.randomUUID(),
      });
    await expect(attempt('reply', '123456')).rejects.toThrow('not_an_open_mention');
    await expect(attempt('reply', null)).rejects.toThrow('not_an_open_mention');
    await expect(attempt('post', null)).rejects.toThrow('not_an_open_story');
    await expect(attempt('post', 's_none')).rejects.toThrow('not_an_open_story');
  });
});

describe('odd input', () => {
  it('skips notifications it cannot trust', async () => {
    await w.ready();
    w.says('x', { acct: 'bad acct<script>' });
    w.says('x', { id: 'not-a-number' });
    w.says('x', { from: '' });
    w.notifications.push({ id: '900', type: 'favourite' });
    await run();
    expect(await gates()).toEqual([]);
    expect((await w.bot())?.mention_cursor).toBe('900');
    // The same message is never handled twice.
    w.says('Hello', { id: '3000' });
    await run();
    await env.DB.prepare('UPDATE bot SET mention_cursor=NULL').run();
    await run();
    expect(await gates()).toHaveLength(1);
  });
  it('refuses to draft when it cannot be sent, or replies are off', async () => {
    await w.ready({ builtin: false });
    const id = w.says('Hello');
    await run();
    const draft = (text: string) =>
      createDraft(env.DB, w.now, {
        kind: 'reply',
        ref: id,
        text,
        author: 'agent:x',
        request: crypto.randomUUID(),
      });
    await expect(draft('y'.repeat(480))).rejects.toThrow('too_long');
    await w.owner('PATCH', '/settings', { replies: false });
    await expect(draft('Hi')).rejects.toThrow('replies_off');
    await w.owner('PATCH', '/settings', { replies: true });
    // Two writers at once: the database keeps one.
    const both = await Promise.allSettled([draft('One'), draft('Two')]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const [d] = await w.drafts();
    expect((await w.owner('POST', `/drafts/${d!.id}/edit`, { text: 'z'.repeat(480) })).status).toBe(
      409,
    );
  });
  it('stops drafting when the review queue is full', async () => {
    await w.ready();
    for (let i = 0; i < 20; i++)
      await w.owner('POST', '/drafts', {
        text: 'Note ' + String(i),
        request: 'mine-' + String(10000000 + i),
      });
    const id = w.says('Hello');
    await run();
    expect(w.modelCalls()).toEqual([]);
    await expect(
      createDraft(env.DB, w.now, {
        kind: 'reply',
        ref: id,
        text: 'Hi',
        author: 'agent:x',
        request: 'r'.repeat(12),
      }),
    ).rejects.toThrow('queue_full');
  });
  it('reports a reused account ID and an unreachable model', async () => {
    await w.ready();
    w.people.get('bot-token')!.id = '100';
    w.now += 86400;
    w.model = () => {
      throw new Error('offline');
    };
    w.says('Hello');
    await run();
    expect((await audits()).map((a) => a.detail)).toEqual(
      expect.arrayContaining(['internal', 'model_unreachable']),
    );
  });
});

describe('timeline posts', () => {
  const item = (n: number, date = new Date(T0 * 1000).toUTCString()) =>
    `<item><title>Heat pumps ${String(n)}</title><link>https://news.example/${String(n)}</link><description>They work well in cold places too.</description><pubDate>${date}</pubDate></item>`;

  it('are off until the owner wants them', async () => {
    await w.ready();
    await w.owner('POST', '/feeds', { name: 'News', url: 'https://feed.example/rss' });
    w.feed = `<rss>${item(1)}</rss>`;
    await run();
    expect(w.calls.some((c) => c.url.includes('feed.example'))).toBe(false);
  });

  it('come only from fresh, on-topic stories, and link the source', async () => {
    await w.ready({ posts: true, topics: 'heat pumps' });
    expect(
      (await w.owner('POST', '/feeds', { name: 'News', url: 'https://feed.example/rss' })).status,
    ).toBe(204);
    w.feed = `<rss>${item(1)}${item(2, 'Mon, 01 Jan 2024 00:00:00 GMT')}<item><title>Football</title><link>https://news.example/3</link></item><item><title>Heat pumps bad link</title><link>javascript:alert(1)</link></item></rss>`;
    w.model = () => ({
      action: 'write',
      text: 'I think the cold weather result matters more than the headline suggests.',
    });
    await run();
    const drafts = await w.drafts();
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.body).toContain('\n\nhttps://news.example/1\n\n' + AI_LABEL);
    await w.approveAll();
    await run();
    expect(w.sent[0]).toMatchObject({ in_reply_to_id: null, visibility: 'unlisted' });
    // Hourly at most.
    await run();
    expect(w.calls.filter((c) => c.url.includes('feed.example'))).toHaveLength(1);
  });

  it.each([
    [new Response('', { status: 301 }), 'moved'],
    [new Response('', { status: 500 }), 'http_500'],
    [new Response('x'.repeat(3 * 1024 * 1024)), 'too_large'],
  ])('reports a broken feed', async (response, health) => {
    await w.ready({ posts: true });
    await w.owner('POST', '/feeds', { name: 'News', url: 'https://feed.example/rss' });
    w.feed = response;
    await run();
    const voice = await (
      await w.owner('GET', '/voice')
    ).json<{ feeds: { health: string; url: string }[] }>();
    expect(voice.feeds[0]?.health).toBe(health);
    await w.owner('POST', '/feeds/remove', { url: voice.feeds[0]?.url });
  });
});
