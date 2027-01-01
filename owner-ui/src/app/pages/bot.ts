import { DatePipe } from '@angular/common';
import type { OnInit } from '@angular/core';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MastodonOAuth } from '../core/mastodon-oauth.service';
import type { ServerPolicy, SettingsPatch, State } from '../core/owner-api.service';
import { say } from '../core/words';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Toggle } from '../ui/toggle';

@Component({
  selector: 'app-bot',
  imports: [DatePipe, Notice, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Bot account</h2>
    @if (error(); as message) {
      <app-notice kind="error">{{ message }}</app-notice>
    }
    @if (done(); as message) {
      <app-notice kind="success">{{ message }}</app-notice>
    }
    @if (state(); as s) {
      <section class="panel">
        @if (s.bot; as b) {
          <h3>{{ b.handle }}</h3>
          @if (s.held_by.length) {
            <p>Not publishing, because:</p>
            <ul>
              @for (code of s.held_by; track code) {
                <li>{{ say(code) }}</li>
              }
            </ul>
          } @else {
            <p><span class="usa-tag good">Live</span> Approved drafts are being published.</p>
          }
          <app-toggle
            key="live"
            label="Live"
            help="Publish approved drafts to Mastodon."
            [on]="!!s.settings.live"
            (flip)="set({ live: $event })"
          />
          <div class="actions">
            <button
              class="usa-button usa-button--outline"
              type="button"
              [disabled]="busy()"
              (click)="check()"
            >
              Check profile and server rules now
            </button>
            <button
              class="usa-button usa-button--secondary"
              type="button"
              [disabled]="busy()"
              (click)="disconnect()"
            >
              Disconnect
            </button>
          </div>
        } @else {
          <h3>Connect the bot’s own account</h3>
          <p>
            Create a separate Mastodon account for the bot first. The README lists servers by what
            they allow. When Mastodon opens, sign in as the bot.
          </p>
          <label class="usa-label" for="bot-server">The bot’s server</label>
          <input class="usa-input" id="bot-server" placeholder="mastodon.example" #server />
          <button
            class="usa-button"
            type="button"
            [disabled]="busy()"
            (click)="connect(server.value)"
          >
            Connect
          </button>
        }
      </section>

      <section class="panel">
        <h3>Server policy</h3>
        <label class="usa-label" for="mode">How to treat the server’s written rules</label>
        <select class="usa-select" id="mode" #mode (change)="setMode(mode.value)">
          @for (m of modes; track m.value) {
            <option [value]="m.value" [selected]="m.value === s.settings.server_policy">
              {{ m.label }}
            </option>
          }
        </select>
        <app-toggle
          key="unwritten"
          label="Follow unwritten rules"
          help="Where a server’s rules are empty, stock or silent on AI bots: unlisted posts, at most 1 an hour and 24 a day on its timeline."
          [on]="!!s.settings.unwritten_rules"
          (flip)="set({ unwritten_rules: $event })"
        />
        <p class="usa-hint">
          Your approval, the bot label, replying only when spoken to, and the limit of 4 posts an
          hour always apply.
        </p>
        @if (s.policy; as p) {
          <p>
            In force on {{ s.bot?.instance }}: {{ p.visibility }} posts, up to {{ p.perHour }} an
            hour and {{ p.perDay }} a day. Answers go up to {{ p.replies.perHour }} an hour and
            {{ p.replies.perDay }} a day. Rules reviewed {{ p.checked ?? 'never' }}, last compared
            {{ (s.bot?.rules_at ?? 0) * 1000 | date: 'mediumDate' }}.
          </p>
          @for (w of p.warnings; track w) {
            <app-notice kind="warning">{{ say(w) }}</app-notice>
          }
          @for (q of p.questions; track q.id) {
            <article class="panel" [attr.aria-label]="'Rule ' + q.id">
              <div class="message">{{ q.quote }}</div>
              @if (q.answer) {
                <p>
                  You decided: <strong>{{ q.answer === 'ok' ? 'go ahead' : 'don’t post' }}</strong>
                </p>
                <button
                  class="usa-button usa-button--outline"
                  type="button"
                  (click)="answer(q.id, 'clear')"
                >
                  Decide again
                </button>
              } @else {
                <label class="usa-label" [for]="q.id">{{
                  q.kind === 'ban'
                    ? 'Type ' + s.bot?.instance + ' to go ahead anyway'
                    : q.kind === 'permission'
                      ? 'Who gave permission, and when?'
                      : 'Note (optional)'
                }}</label>
                <input class="usa-input" [id]="q.id" #note />
                <div class="actions">
                  <button
                    class="usa-button"
                    type="button"
                    [disabled]="busy()"
                    (click)="answer(q.id, 'ok', note.value)"
                  >
                    Go ahead
                  </button>
                  <button
                    class="usa-button usa-button--outline"
                    type="button"
                    [disabled]="busy()"
                    (click)="answer(q.id, 'stop', note.value)"
                  >
                    Don’t post
                  </button>
                </div>
              }
            </article>
          }
        }
      </section>
    }
  `,
})
export class BotPage extends Page implements OnInit {
  private readonly oauth = inject(MastodonOAuth);
  protected readonly state = signal<State | null>(null);
  protected readonly say = say;
  protected readonly modes: { value: ServerPolicy; label: string }[] = [
    { value: 'best_effort', label: 'Best efforts to comply' },
    { value: 'pedantic', label: 'Pedantic compliance' },
    { value: 'ignore', label: 'Ignore server policy' },
  ];
  ngOnInit(): void {
    void this.run();
  }
  protected async load(): Promise<void> {
    this.state.set(await this.api.state());
  }
  set(patch: SettingsPatch) {
    return this.run(() => this.api.settings(patch));
  }
  setMode(value: string) {
    const mode = this.modes.find((m) => m.value === value);
    return mode ? this.set({ server_policy: mode.value }) : Promise.resolve(false);
  }
  connect(server: string) {
    return this.run(() => this.oauth.begin(server, 'bot'));
  }
  check() {
    return this.run(() => this.api.checkBot(), 'Checking now. Reload in a minute.');
  }
  disconnect() {
    return this.run(async () => {
      const { revoked } = await this.api.disconnectBot();
      if (!revoked) throw new Error('not revoked');
    }, 'Disconnected, and access was cancelled on Mastodon.').then((ok) => {
      if (!ok && this.state()?.bot === null)
        this.error.set(
          'Disconnected here. Also remove the app under Authorized apps on the bot’s Mastodon account.',
        );
      return ok;
    });
  }
  answer(id: string, answer: 'ok' | 'stop' | 'clear', note = '') {
    return this.run(() => this.api.answer(id, answer, note));
  }
}
