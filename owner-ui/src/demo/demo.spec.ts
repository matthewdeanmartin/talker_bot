import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Screen } from '../app/testing/server';
import { Demo, demoConfig } from './demo';

let page: Screen<Demo>;
beforeEach(async () => {
  TestBed.configureTestingModule({ providers: demoConfig.providers });
  page = await new Screen(Demo).settle();
  await go('/queue');
});
const go = async (url: string) => {
  await TestBed.inject(Router).navigateByUrl(url);
  await page.settle();
};
const send = async (text: string) => {
  page.type('say', text);
  await page.click('Send');
};
const bubbles = () =>
  [...(page.fixture.nativeElement as HTMLElement).querySelectorAll('li.bot')].length;

describe('the public demo', () => {
  it('never uses the network', async () => {
    const real = vi.spyOn(globalThis, 'fetch');
    const xhr = vi.spyOn(XMLHttpRequest.prototype, 'open');
    await page.click('Approve');
    await send('Are you a bot?');
    expect(real).not.toHaveBeenCalled();
    expect(xhr).not.toHaveBeenCalled();
  });
  it('publishes only after approval, and at most once an hour', async () => {
    expect(page.text()).toContain('How do I start composting?');
    expect(bubbles()).toBe(0);
    await page.click('Approve');
    expect(bubbles()).toBe(1);
    await send('Are you a bot?');
    await page.click('Approve');
    expect(bubbles()).toBe(1);
    expect(page.text()).toContain('when the hourly limit allows');
    await page.click('Skip an hour');
    expect(bubbles()).toBe(2);
    expect(page.text()).toContain('AI-written, human-approved');
    await page.click('Published');
    await page.click('Delete from Mastodon');
    expect(bubbles()).toBeLessThan(2);
  });
  it('uses the real consent rules', async () => {
    await page.click('Please stop');
    expect(page.text()).toContain('asked the bot to stop');
    expect(page.text()).toContain('Nothing here');
    await send('Hello again');
    expect(page.text()).toContain('opted out');
    await page.choose('speaker', '1');
    await send('Hi');
    expect(page.text()).toContain('bio says no bots');
    await page.choose('speaker', '2');
    await send('Beep');
    expect(page.text()).toContain('another bot');
    await go('/people');
    await page.click('Remove ada@garden.example');
    page.type('acct', '@x@y.example');
    await page.click('Leave them alone');
    expect(page.text()).toContain('x@y.example');
  });
  it('stops at three answers, and says when no answer is needed', async () => {
    await send('Thanks!');
    expect(page.text()).toContain('needs no answer');
    await go('/people');
    await page.click('Draft again');
    await send('One');
    await send('Two');
    await send('Three');
    expect(page.text()).toContain('three answers already');
    await send('');
  });
  it('checks wording with the real rules', async () => {
    await page.click('Edit');
    const field = (page.fixture.nativeElement as HTMLElement).querySelector('textarea');
    if (field) field.value = 'See https://x.example';
    await page.click('Save wording');
    expect(page.text()).toContain('Leave links out');
    if (field) field.value = 'Better words';
    await page.click('Save wording');
    expect(page.text()).toContain('Better words');
    page.type('mine', 'x'.repeat(500));
    await page.click('Add to the queue');
    expect(page.text()).toContain('Too long');
    page.type('mine', 'Hello from me');
    await page.click('Add to the queue');
    expect(page.text()).toContain('Written by the human');
    await page.click('Reject');
  });
  it('lets you try any server', async () => {
    await go('/bot');
    await page.click('Check profile and server rules now');
    await page.click('Disconnect');
    const connect = async (host: string) => {
      page.type('bot-server', host);
      await page.click('Connect');
    };
    await connect('nope');
    expect(page.text()).toContain('not a server name');
    await connect('infosec.exchange');
    expect(page.text()).toContain('bans AI bots');
    await page.choose('mode', 'ignore');
    await connect('infosec.exchange');
    await page.click('Go ahead');
    expect(page.text()).toContain('Type the server name exactly');
    const id = (page.fixture.nativeElement as HTMLElement).querySelector('[id^="ban-"]')?.id ?? '';
    page.type(id, 'infosec.exchange');
    await page.click('Go ahead');
    expect(page.text()).toContain('go ahead');
    await page.click('Decide again');
    await page.click('Disconnect');
    await page.choose('mode', 'best_effort');
    await connect('mastodon.au');
    await page.click('Go ahead');
    expect(page.text()).toContain('who gave permission');
    await page.choose('unwritten', false);
    expect(page.text()).toContain('public posts');
  });
  it('listens to nobody without a bot account', async () => {
    await go('/bot');
    await page.click('Disconnect');
    await send('Anyone there?');
    expect(page.text()).toContain('nobody is listening');
    page.type('mine', 'Hello');
    await page.click('Add to the queue');
    expect(page.text()).toContain('Connect the bot account first');
  });
  it('holds everything while paused', async () => {
    await page.click('Pause everything');
    await page.click('Approve');
    expect(bubbles()).toBe(0);
    await page.click('Resume');
    expect(bubbles()).toBe(1);
  });
  it('covers the other pages, and signing out and in again', async () => {
    await go('/voice');
    await page.choose('posts', true);
    page.type('feed-name', 'N');
    page.type('feed-url', 'https://n.example/rss');
    await page.click('Add feed');
    await page.click('Remove N');
    page.type('o-key', 'tea');
    page.type('o-stance', 'Tea is fine');
    await page.click('Save opinion');
    expect(page.text()).toContain('Tea is fine');
    await go('/agent');
    expect(page.text()).toContain('personal assistant');
    await go('/log');
    expect(page.text()).toContain('settings');
    await page.click('Sign out');
    page.type('server', 'home.example');
    await page.click('Sign in with Mastodon');
    expect(page.text()).toContain('you@home.example');
  });
});
