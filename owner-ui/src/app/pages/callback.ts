import type { OnInit } from '@angular/core';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Browser } from '../core/browser';
import { feedback } from '../core/feedback';
import { MastodonOAuth } from '../core/mastodon-oauth.service';
import { OwnerApi } from '../core/owner-api.service';
import { Notice } from '../ui/notice';

/** Where Mastodon sends the browser back to. */
@Component({
  selector: 'app-callback',
  imports: [RouterLink, Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error(); as message) {
      <h2>That didn’t work</h2>
      <app-notice kind="error">{{ message }}</app-notice>
      <a class="usa-link" routerLink="/bot">Back</a>
    } @else {
      <p role="status">Finishing with Mastodon…</p>
    }
  `,
})
export class CallbackPage implements OnInit {
  private readonly oauth = inject(MastodonOAuth);
  private readonly api = inject(OwnerApi);
  private readonly router = inject(Router);
  private readonly browser = inject(Browser);
  protected readonly error = signal('');

  ngOnInit(): void {
    void this.finish();
  }
  async finish(): Promise<void> {
    try {
      const done = await this.oauth.complete(new URLSearchParams(this.browser.search()));
      if (done.purpose === 'bot') {
        await this.api.connectBot({
          instance: done.instance.host,
          access_token: done.accessToken,
          ...done.client,
        });
        await this.router.navigateByUrl('/bot');
        return;
      }
      try {
        await this.api.createSession(done.instance.host, done.accessToken);
      } finally {
        await this.oauth.revoke(done);
      }
      await this.router.navigateByUrl('/queue');
    } catch (err) {
      this.error.set(feedback(err));
    }
  }
}
