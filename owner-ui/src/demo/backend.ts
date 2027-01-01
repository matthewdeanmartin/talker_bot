import type { HttpInterceptorFn } from '@angular/common/http';
import { HttpErrorResponse, HttpResponse } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { of, throwError } from 'rxjs';
import {
  clean,
  compose,
  flagsFor,
  lengthOf,
  refusal,
  replyVisibility,
  LIMIT,
} from '../../../worker/src/bot/compose';
import { gate } from '../../../worker/src/bot/consent';
import type { Policy } from '../../../worker/src/policy/rules';
import { evaluate } from '../../../worker/src/policy/rules';
import type {
  AuditEntry,
  Draft,
  People,
  Settings,
  SettingsPatch,
  Voice,
} from '../app/core/owner-api.service';
import { say } from '../app/core/words';
import { write } from './writer';

export interface Person {
  name: string;
  acct: string;
  bot: boolean;
  bio: string;
  about: string;
}
const ADA: Person = {
  name: 'Ada',
  acct: 'ada@garden.example',
  bot: false,
  bio: '',
  about: 'a person',
};
export const PEOPLE: Person[] = [
  ADA,
  {
    name: 'Sam',
    acct: 'sam@quiet.example',
    bot: false,
    bio: '#nobot',
    about: 'has #nobot in their bio',
  },
  { name: 'Feedy', acct: 'feedy@robots.example', bot: true, bio: '', about: 'another bot' },
];
export interface Line {
  who: string;
  text: string;
  kind: 'person' | 'bot' | 'note';
}
class Refused extends Error {}

const STATUSES: Record<string, string[]> = {
  waiting: ['pending'],
  approved: ['approved'],
  problems: [],
  published: ['published'],
  dropped: ['rejected', 'withdrawn'],
};

/**
 * An in-memory Worker for the public demo. It borrows the Worker's own code for
 * who may be answered, what a draft may say and how server rules apply, so the
 * demo can't promise anything the bot doesn't do.
 */
@Injectable({ providedIn: 'root' })
export class DemoBackend {
  readonly timeline = signal<Line[]>([]);
  private skipped = 0;
  private ids = 0;
  private readonly lastSent: Partial<Record<Draft['kind'], number>> = {};
  private server: string | null = 'ohai.social';
  private settings: Settings = {
    paused: 0,
    live: 1,
    replies: 1,
    private_replies: 0,
    posts: 0,
    agent: 0,
    builtin: 1,
    second_look: 0,
    unwritten_rules: 1,
    server_policy: 'best_effort',
    model: 'demo/canned-answers',
    model_calls_per_day: 50,
    persona: 'A calm, curious and neutral conversational bot. Helpful, brief and plain spoken.',
    topics: '',
  };
  private readonly answers = new Map<string, 'ok' | 'stop'>();
  private readonly people: People = { mentions: [], opt_outs: [] };
  private readonly voice: Voice = { feeds: [], opinions: [] };
  private readonly log: AuditEntry[] = [];
  private drafts: Draft[] = [];

  constructor() {
    this.hear('How do I start composting?', ADA);
  }

  // --- the pretend Mastodon side ---------------------------------------------

  hear(text: string, from: Person): void {
    this.show({ who: from.name, text, kind: 'person' });
    if (this.server === null) {
      this.note('No bot account is connected, so nobody is listening.');
      return;
    }
    const reason = gate(
      {
        authorId: from.acct,
        authorIsBot: from.bot,
        bio: from.bio,
        text,
        visibility: 'public',
        mentionsBot: true,
        at: this.now(),
      },
      {
        botId: 'talker',
        now: this.now(),
        optedOut: this.optedOut(from.acct),
        repliesOn: this.settings.replies === 1,
        privateReplies: false,
        repliesInThread: this.drafts.filter(
          (d) => d.mention_acct === from.acct && !['rejected', 'withdrawn'].includes(d.status),
        ).length,
      },
    );
    this.people.mentions.unshift({
      id: this.id('m'),
      acct: from.acct,
      text: reason === null ? text : '',
      gate: reason,
      state: reason === null ? 'open' : 'gated',
      at: this.now(),
    });
    if (reason === 'stop') this.optOut(from.acct, 'asked');
    if (reason !== null) this.note(`The bot stays silent. Reason: ${say(reason).toLowerCase()}.`);
    this.tick();
  }

  skipHour(): void {
    this.skipped += 3600;
    this.note('An hour goes by.');
    this.tick();
  }

  /** The Worker does this every five minutes. Here it runs after each action. */
  private tick(): void {
    if (this.settings.paused) return;
    for (const m of [...this.people.mentions].reverse())
      if (m.state === 'open' && this.settings.builtin && this.server !== null) {
        const text = write(m.text);
        m.state = text === null ? 'declined' : 'drafted';
        if (text === null) this.note('The writer thinks this needs no answer.');
        else {
          this.queue(text, m.acct, m.text);
          this.note('A draft is waiting for you in the console.');
        }
      }
    // People who asked come before the timeline, and have their own pace.
    const approved = this.drafts.filter((d) => d.status === 'approved');
    const next = approved.find((d) => d.kind === 'reply') ?? approved[0];
    if (!next || this.heldBy().length > 0) return;
    const policy = this.policy();
    const perHour = (next.kind === 'reply' ? policy?.replies.perHour : policy?.perHour) ?? 1;
    if (this.now() - (this.lastSent[next.kind] ?? 0) < 3600 / perHour) {
      this.note('Approved. It goes out as soon as the pace allows.');
      return;
    }
    this.lastSent[next.kind] = this.now();
    next.status = 'published';
    this.show({ who: 'talker_bot', text: next.body, kind: 'bot' });
    this.record('system', 'draft.publish', 'published', next.id);
  }

  // --- the owner API ---------------------------------------------------------

  handle(method: string, path: string, body: Record<string, unknown> | null): unknown {
    const [route = '', query = ''] = path.replace(/^.*\/owner\//, '').split('?');
    const [area, id = '', action = '', verb = ''] = route.split('/').map(decodeURIComponent);
    const text = (key: string) => {
      const value = body?.[key];
      return typeof value === 'string' ? value : '';
    };
    switch (`${method} ${area ?? ''}`) {
      case 'DELETE session':
        return null;
      case 'GET state':
        return this.state();
      case 'PATCH settings':
        this.change(body ?? {});
        break;
      case 'POST bot':
        // "bot/check": the demo has no server to ask.
        break;
      case 'DELETE bot':
        this.server = null;
        this.settings.live = 0;
        this.drafts = this.drafts.map((d) =>
          ['pending', 'approved'].includes(d.status) ? { ...d, status: 'withdrawn' } : d,
        );
        return { revoked: true };
      case 'POST policy':
        this.answer(text('question'), text('answer'), text('note').trim());
        break;
      case 'GET drafts': {
        const show = STATUSES[new URLSearchParams(query).get('show') ?? ''] ?? [];
        return { drafts: this.drafts.filter((d) => show.includes(d.status)) };
      }
      case 'POST drafts':
        if (id === '') this.queue(text('text'), null, null);
        else this.act(id, action, text('digest'), text('text'));
        break;
      case 'GET people':
        return structuredClone(this.people);
      case 'POST people':
        if (id === 'opt-outs') this.optOut(text('acct').replace(/^@/, '').toLowerCase(), 'owner');
        else
          for (const m of this.people.mentions)
            if (m.id === action) m.state = verb === 'dismiss' ? 'declined' : 'open';
        break;
      case 'DELETE people':
        this.people.opt_outs = this.people.opt_outs.filter((o) => o.acct !== action);
        break;
      case 'GET voice':
        return structuredClone(this.voice);
      case 'POST feeds':
        this.voice.feeds = this.voice.feeds.filter((f) => f.url !== text('url'));
        if (id !== 'remove')
          this.voice.feeds.push({
            url: text('url'),
            name: text('name'),
            health: 'new',
            fetched_at: 0,
          });
        break;
      case 'POST opinions':
        this.voice.opinions.unshift({
          seq: ++this.ids,
          key: text('key'),
          stance: text('stance'),
          basis: text('basis'),
          author: 'owner',
          at: this.now(),
        });
        break;
      case 'GET mcp':
        return { grants: [] };
      case 'GET audit':
        return { entries: this.log.slice(0, 49) };
      default:
        throw new Refused('not_in_the_demo');
    }
    this.tick();
    return null;
  }

  /** Replaces the trip to Mastodon: any server name can be tried here. */
  connect(host: string): void {
    const previous = this.server;
    this.server = host;
    if (this.policy()?.blockers.includes('banned')) {
      this.server = previous;
      throw new Refused('server_bans_ai_bots');
    }
    this.record('owner', 'bot.connect', 'ok', 'talker@' + host);
  }

  private act(id: string, action: string, digest: string, text: string): void {
    const d = this.drafts.find((x) => x.id === id);
    if (!d) throw new Refused('not_found');
    if (action === 'approve') {
      if (d.digest !== digest) throw new Refused('changed_meanwhile');
      d.status = 'approved';
    } else if (action === 'edit')
      Object.assign(d, this.render(text, d.mention_acct, d.mention_text));
    else if (action === 'reject') d.status = 'rejected';
    else if (action === 'unapprove') d.status = 'pending';
    else if (action === 'delete') {
      d.status = 'withdrawn';
      this.timeline.update((all) => all.filter((l) => l.text !== d.body));
      this.note('You deleted the bot’s post.');
    }
    this.record('owner', 'draft.' + action, 'ok', id);
  }

  private queue(text: string, acct: string | null, said: string | null): void {
    this.drafts.push({
      id: this.id('d'),
      kind: acct ? 'reply' : 'post',
      status: 'pending',
      author: acct ? 'builtin:demo' : 'owner',
      created_at: this.now(),
      status_url: null,
      error: null,
      mention_acct: acct,
      mention_text: said,
      bot_said: null,
      story_title: null,
      story_url: null,
      story_summary: null,
      ...this.render(text, acct, said),
    });
  }

  private render(raw: string, acct: string | null, said: string | null) {
    const text = clean(raw);
    const no = refusal(text);
    if (no !== null) throw new Refused(no);
    const policy = this.policy();
    if (policy === null) throw new Refused('no_bot_account');
    const body = compose({ text, human: acct === null, to: acct ?? undefined, tag: policy.tag });
    if (lengthOf(body) > LIMIT) throw new Refused('too_long');
    return {
      text,
      body,
      visibility: acct ? replyVisibility('public', policy.visibility) : policy.visibility,
      flags: acct ? flagsFor(text, said ?? '') : [],
      digest: this.id('v'),
    };
  }

  private change(patch: SettingsPatch): void {
    const before = this.policy()?.visibility;
    for (const [key, value] of Object.entries(patch))
      Object.assign(this.settings, { [key]: typeof value === 'boolean' ? Number(value) : value });
    this.record('owner', 'settings.update', 'ok', Object.keys(patch).join(', '));
    if (this.policy()?.visibility !== before)
      // An approval covers who can see the post, so it lapses here too.
      for (const d of this.drafts)
        if (d.status === 'pending' || d.status === 'approved')
          Object.assign(
            d,
            { status: 'pending' },
            this.render(d.text, d.mention_acct, d.mention_text),
          );
  }

  private answer(question: string, answer: string, note: string): void {
    const q = this.policy()?.questions.find((x) => x.id === question);
    if (q?.kind === 'ban' && answer === 'ok' && note !== this.server)
      throw new Refused('type_the_server_name');
    if (q?.kind === 'permission' && answer === 'ok' && note === '')
      throw new Refused('say_who_gave_permission');
    if (answer === 'ok' || answer === 'stop') this.answers.set(question, answer);
    else this.answers.delete(question);
  }

  private optOut(acct: string, source: 'asked' | 'owner'): void {
    if (!this.optedOut(acct)) this.people.opt_outs.push({ acct, source, at: this.now() });
    for (const d of this.drafts)
      if (d.mention_acct === acct && ['pending', 'approved'].includes(d.status))
        Object.assign(d, { status: 'withdrawn', error: 'opted_out' });
  }
  private optedOut(acct: string): boolean {
    return this.people.opt_outs.some((o) => o.acct === acct);
  }

  private policy(): Policy | null {
    return this.server === null
      ? null
      : evaluate({
          instance: this.server,
          mode: this.settings.server_policy,
          unwritten: this.settings.unwritten_rules === 1,
          liveRules: [],
          answers: this.answers,
          profile: { bot: true, bio: 'An AI bot. Run by @you@home.example' },
          humanPosts: this.drafts.filter((d) => d.author === 'owner' && d.status === 'published')
            .length,
        });
  }
  private heldBy(): string[] {
    const policy = this.policy();
    if (policy === null) return ['no_bot'];
    return [
      ...(this.settings.live ? [] : ['live_off']),
      ...(this.settings.paused ? ['paused'] : []),
      ...policy.blockers,
    ];
  }
  private state() {
    return {
      settings: { ...this.settings },
      bot:
        this.server === null
          ? null
          : {
              handle: 'talker@' + this.server,
              instance: this.server,
              profile: { bot: true, bio: '' },
              rules_at: this.now(),
            },
      policy: this.policy(),
      held_by: this.heldBy(),
      model_calls_today: this.drafts.filter((d) => d.author !== 'owner').length,
      agent_clients: [],
    };
  }

  private now(): number {
    return Math.floor(Date.now() / 1000) + this.skipped;
  }
  private id(kind: string): string {
    return `${kind}${(++this.ids).toString()}`;
  }
  private show(line: Line): void {
    this.timeline.update((all) => [...all, line]);
  }
  private note(text: string): void {
    this.show({ who: '', text, kind: 'note' });
  }
  private record(actor: string, action: string, outcome: string, target: string): void {
    this.log.unshift({
      id: ++this.ids,
      at: this.now(),
      actor,
      action,
      target,
      outcome,
      detail: null,
    });
  }
}

export const refusedCode = (err: unknown) => (err instanceof Refused ? err.message : 'internal');

/** Answers every request in the page. Nothing passes through to the network. */
export const demoInterceptor: HttpInterceptorFn = (req) => {
  const backend = inject(DemoBackend);
  try {
    const body = backend.handle(req.method, req.url, req.body as Record<string, unknown> | null);
    // A copy, as a real network response would be.
    return of(new HttpResponse({ status: 200, body: structuredClone(body) }));
  } catch (err) {
    return throwError(
      () => new HttpErrorResponse({ status: 409, error: { error: refusedCode(err) } }),
    );
  }
};
