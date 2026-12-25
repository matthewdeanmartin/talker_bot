import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { feedback } from '../core/feedback';
import { MastodonOAuth } from '../core/mastodon-oauth.service';
import { SessionStore } from '../core/session.store';
import { Notice } from '../ui/notice';

@Component({
  selector: 'app-sign-in',
  imports: [Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="narrow panel">
      <h2>Sign in</h2>
      @if (sessions.unavailable()) {
        <app-notice kind="warning"
          >The Worker did not answer, so your saved sign-in could not be checked.</app-notice
        >
      }
      <p>Use your own Mastodon account, not the bot’s.</p>
      <label class="usa-label" for="server">Your server</label>
      <input
        class="usa-input"
        id="server"
        placeholder="mastodon.social"
        autocomplete="url"
        #server
        (keyup.enter)="submit(server.value)"
      />
      <button class="usa-button" type="button" [disabled]="busy()" (click)="submit(server.value)">
        Sign in with Mastodon
      </button>
      @if (error(); as message) {
        <app-notice kind="error">{{ message }}</app-notice>
      }
    </section>
  `,
})
export class SignInPage {
  protected readonly sessions = inject(SessionStore);
  private readonly oauth = inject(MastodonOAuth);
  protected readonly busy = signal(false);
  protected readonly error = signal('');

  async submit(server: string): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    try {
      await this.oauth.begin(server, 'sign-in');
    } catch (err) {
      this.error.set(feedback(err));
    }
    this.busy.set(false);
  }
}
