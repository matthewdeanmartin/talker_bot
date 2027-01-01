import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { API_BASE } from './config';
import { Problems } from './problems';
import { SessionStore } from './session.store';

export type ServerPolicy = 'ignore' | 'best_effort' | 'pedantic';
export interface Settings {
  paused: number;
  live: number;
  replies: number;
  private_replies: number;
  posts: number;
  agent: number;
  builtin: number;
  second_look: number;
  unwritten_rules: number;
  server_policy: ServerPolicy;
  model: string;
  model_calls_per_day: number;
  persona: string;
  topics: string;
}
export type SettingsPatch = Partial<{
  [K in keyof Settings]: K extends
    'server_policy' | 'model' | 'model_calls_per_day' | 'persona' | 'topics'
    ? Settings[K]
    : boolean;
}>;
export interface Question {
  id: string;
  kind: 'ban' | 'permission' | 'vague' | 'new' | 'new_ban';
  quote: string;
  answer: 'ok' | 'stop' | null;
}
export interface Policy {
  group: string;
  checked: string | null;
  visibility: string;
  perHour: number;
  replies: { perHour: number; perDay: number };
  perDay: number;
  blockers: string[];
  warnings: string[];
  questions: Question[];
}
export interface State {
  settings: Settings;
  bot: {
    handle: string;
    instance: string;
    profile: { bot: boolean; bio: string };
    rules_at: number;
  } | null;
  policy: Policy | null;
  held_by: string[];
  model_calls_today: number;
  agent_clients: string[];
}
export interface Draft {
  id: string;
  kind: 'post' | 'reply';
  status: string;
  author: string;
  text: string;
  body: string;
  visibility: string;
  digest: string;
  flags: { rule: string; detail: string }[];
  created_at: number;
  status_url: string | null;
  error: string | null;
  mention_acct: string | null;
  mention_text: string | null;
  bot_said: string | null;
  story_title: string | null;
  story_url: string | null;
  story_summary: string | null;
}
export type Show = 'waiting' | 'approved' | 'problems' | 'published' | 'dropped';
export type DraftAction =
  'approve' | 'edit' | 'reject' | 'unapprove' | 'check' | 'retry' | 'delete';
export interface People {
  mentions: {
    id: string;
    acct: string;
    text: string;
    gate: string | null;
    state: string;
    at: number;
  }[];
  opt_outs: { acct: string; source: string; at: number }[];
}
export interface Voice {
  feeds: { url: string; name: string; health: string; fetched_at: number }[];
  opinions: {
    seq: number;
    key: string;
    stance: string;
    basis: string;
    author: string;
    at: number;
  }[];
}
export interface Grant {
  id: string;
  client_id: string;
  created_at: number;
  calls: number;
}
export interface AuditEntry {
  id: number;
  at: number;
  actor: string;
  action: string;
  target: string | null;
  outcome: string;
  detail: string | null;
}

/** An error from the Worker, carrying its fixed code. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
  }
}

/** Typed client for the Worker's `/owner/*` API. */
@Injectable({ providedIn: 'root' })
export class OwnerApi {
  private readonly problems = inject(Problems);
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE);
  private readonly sessions = inject(SessionStore);
  private readonly router = inject(Router);

  /** The local HTTPS site keeps the session in a cookie, so ask who we are. */
  async initialize(): Promise<void> {
    if (!this.sessions.proxied) return;
    this.sessions.watch(() => void this.resume());
    await this.resume();
  }
  async resume(): Promise<void> {
    try {
      const me = await this.send<{ owner: string; expires_at: number }>(
        'GET',
        '/session',
        undefined,
        false,
      );
      this.sessions.verified(me.owner, me.expires_at);
      this.sessions.unavailable.set(false);
    } catch (err) {
      const signedOut = err instanceof ApiError && err.code === 'no_session';
      this.sessions.unavailable.set(!signedOut);
      this.sessions.verified(null);
    }
  }
  async createSession(instance: string, accessToken: string): Promise<void> {
    const res = await this.send<{ session: string; owner: string; expires_at: number }>(
      'POST',
      '/session',
      { instance, access_token: accessToken },
      false,
    );
    this.sessions.set({ token: res.session, owner: res.owner, expiresAt: res.expires_at });
  }
  async signOut(): Promise<void> {
    try {
      await this.send('DELETE', '/session');
    } finally {
      this.sessions.clear();
    }
  }

  state() {
    return this.send<State>('GET', '/state');
  }
  settings(patch: SettingsPatch) {
    return this.send('PATCH', '/settings', patch);
  }
  connectBot(body: {
    instance: string;
    access_token: string;
    client_id: string;
    client_secret: string;
  }) {
    return this.send<{ handle: string }>('POST', '/bot', body);
  }
  checkBot() {
    return this.send('POST', '/bot/check');
  }
  disconnectBot() {
    return this.send<{ revoked: boolean }>('DELETE', '/bot');
  }
  answer(question: string, answer: 'ok' | 'stop' | 'clear', note = '') {
    return this.send('POST', '/policy/answer', { question, answer, note });
  }
  async drafts(show: Show) {
    return (await this.send<{ drafts: Draft[] }>('GET', '/drafts?show=' + show)).drafts;
  }
  write(text: string, request: string) {
    return this.send('POST', '/drafts', { text, request });
  }
  act(id: string, action: DraftAction, body: { digest?: string; text?: string } = {}) {
    return this.send('POST', `/drafts/${encodeURIComponent(id)}/${action}`, body);
  }
  people() {
    return this.send<People>('GET', '/people');
  }
  reopen(id: string) {
    return this.send('POST', `/people/mentions/${encodeURIComponent(id)}/reopen`);
  }
  dismiss(id: string) {
    return this.send('POST', `/people/mentions/${encodeURIComponent(id)}/dismiss`);
  }
  optOut(acct: string) {
    return this.send('POST', '/people/opt-outs', { acct });
  }
  removeOptOut(acct: string) {
    return this.send('DELETE', '/people/opt-outs/' + encodeURIComponent(acct));
  }
  voice() {
    return this.send<Voice>('GET', '/voice');
  }
  addFeed(name: string, url: string) {
    return this.send('POST', '/feeds', { name, url });
  }
  removeFeed(url: string) {
    return this.send('POST', '/feeds/remove', { url });
  }
  saveOpinion(key: string, stance: string, basis: string) {
    return this.send('POST', '/opinions', { key, stance, basis });
  }
  consent(query: string) {
    return this.send<{ redirect: string }>('POST', '/mcp/consent', { query });
  }
  async grants() {
    return (await this.send<{ grants: Grant[] }>('GET', '/mcp/grants')).grants;
  }
  revokeGrant(id: string) {
    return this.send('DELETE', '/mcp/grants/' + encodeURIComponent(id));
  }
  async audit(before?: number) {
    const query = before === undefined ? '' : `?before=${before.toString()}`;
    return (await this.send<{ entries: AuditEntry[] }>('GET', '/audit' + query)).entries;
  }

  private async send<T>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
    let headers = new HttpHeaders({ 'Content-Type': 'application/json' });
    const session = this.sessions.session();
    if (this.sessions.proxied) headers = headers.set('X-Talker-Bot-API', this.base);
    else if (session?.token) headers = headers.set('Authorization', `Bearer ${session.token}`);
    try {
      return await firstValueFrom(
        this.http.request<T>(method, `${this.sessions.proxied ? '' : this.base}/owner${path}`, {
          body,
          headers,
        }),
      );
    } catch (err) {
      if (!(err instanceof HttpErrorResponse)) throw err;
      const raw = (err.error as { error?: unknown } | null)?.error;
      const code = typeof raw === 'string' && /^[a-z_:]{1,64}$/.test(raw) ? raw : 'network_error';
      if (code === 'no_session' && auth) {
        this.problems.warning.set('Your session has expired. Sign in again to continue.');
        this.sessions.clear();
        await this.router.navigateByUrl('/sign-in');
      }
      throw new ApiError(code, err.status);
    }
  }
}
