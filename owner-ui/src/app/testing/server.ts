import type { HttpInterceptorFn } from '@angular/common/http';
import {
  HttpErrorResponse,
  HttpParams,
  HttpResponse,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import type { Type } from '@angular/core';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { routes } from '../app.routes';
import { Browser } from '../core/browser';
import type { Draft, State } from '../core/owner-api.service';
import { FakeBrowser } from './fake-browser';

export const draft = (over: Partial<Draft> = {}): Draft => ({
  id: 'd_1',
  kind: 'reply',
  status: 'pending',
  author: 'builtin:openai/gpt-6-luna',
  text: 'Start small.',
  body: '@ada@x.example Start small.',
  visibility: 'unlisted',
  digest: 'a'.repeat(64),
  flags: [{ rule: 'human-claim', detail: 'Check this.' }],
  created_at: 1,
  status_url: null,
  error: null,
  mention_acct: 'ada@x.example',
  mention_text: 'How do I compost?',
  bot_said: 'Hello',
  story_title: null,
  story_url: null,
  story_summary: null,
  ...over,
});

export const state = (over: Partial<State> = {}, settings = {}): State => ({
  settings: {
    paused: 0,
    live: 0,
    replies: 1,
    private_replies: 0,
    posts: 0,
    agent: 0,
    builtin: 1,
    second_look: 0,
    unwritten_rules: 1,
    server_policy: 'best_effort',
    model: 'openai/gpt-6-luna',
    model_calls_per_day: 50,
    persona: 'Calm',
    topics: '',
    ...settings,
  },
  bot: {
    handle: 'talker@mas.to',
    instance: 'mas.to',
    profile: { bot: true, bio: 'AI bot' },
    rules_at: 1,
  },
  policy: {
    group: 'bots',
    checked: '2026-12-25',
    visibility: 'unlisted',
    perHour: 1,
    replies: { perHour: 12, perDay: 60 },
    perDay: 24,
    blockers: [],
    warnings: [],
    questions: [],
  },
  held_by: ['live_off'],
  model_calls_today: 3,
  agent_clients: ['helper'],
  ...over,
});

/** Answers HTTP calls from a table, and records what was sent. */
export class FakeServer {
  readonly sent: { route: string; body: unknown }[] = [];
  readonly routes = new Map<string, unknown>([['GET /owner/state', state()]]);
  readonly browser = new FakeBrowser();

  fail(route: string, status: number, error: unknown): void {
    this.routes.set(route, new HttpErrorResponse({ status, error }));
  }
  bodies(route: string): unknown[] {
    return this.sent.filter((s) => s.route === route).map((s) => s.body);
  }
  private readonly intercept: HttpInterceptorFn = (req) => {
    const route = `${req.method} ${req.url.replace('http://127.0.0.1:8790', '')}`;
    const body: unknown = req.body;
    this.sent.push({
      route,
      // Form posts go to Mastodon, JSON goes to the Worker.
      body: body instanceof HttpParams ? body.toString() : body,
    });
    const found = this.routes.get(route);
    if (found instanceof HttpErrorResponse) return throwError(() => found);
    return of(new HttpResponse({ status: 200, body: found ?? null }));
  };

  start(signedIn = true): this {
    if (signedIn)
      this.browser.session.setItem(
        'tb.session.http://127.0.0.1:8790',
        JSON.stringify({ token: 't', owner: 'human@home.example', expiresAt: 4e9 }),
      );
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([this.intercept])),
        provideRouter(routes),
        { provide: Browser, useValue: this.browser },
      ],
    });
    return this;
  }
}

/** Opens a page and clicks around it the way a person would. */
export class Screen<T> {
  readonly fixture: ComponentFixture<T>;
  constructor(type: Type<T>) {
    this.fixture = TestBed.createComponent(type);
  }
  async settle(): Promise<this> {
    for (let i = 0; i < 3; i++) {
      this.fixture.detectChanges();
      await this.fixture.whenStable();
      await new Promise((r) => setTimeout(r));
    }
    this.fixture.detectChanges();
    return this;
  }
  private get el(): HTMLElement {
    return this.fixture.nativeElement as HTMLElement;
  }
  text(): string {
    return (this.el.textContent || '').replace(/\s+/g, ' ');
  }
  async click(label: string): Promise<this> {
    const button = [...this.el.querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === label,
    );
    if (!button) throw new Error(`No button "${label}" in: ${this.text()}`);
    button.click();
    return this.settle();
  }
  type(id: string, value: string): void {
    const field = this.el.querySelector<HTMLInputElement>('#' + id);
    if (!field) throw new Error('No field ' + id);
    field.value = value;
  }
  async choose(id: string, value: string | boolean): Promise<this> {
    const field = this.el.querySelector<HTMLInputElement>('#' + id);
    if (!field) throw new Error('No field ' + id);
    if (typeof value === 'boolean') field.checked = value;
    else field.value = value;
    field.dispatchEvent(new Event('change'));
    return this.settle();
  }
  checked(id: string): boolean | undefined {
    return this.el.querySelector<HTMLInputElement>('#' + id)?.checked;
  }
}
