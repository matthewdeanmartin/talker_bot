import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { OwnerApi } from './core/owner-api.service';
import { Problems } from './core/problems';
import { SessionStore } from './core/session.store';
import { Footer } from './ui/footer';
import { Notice } from './ui/notice';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Notice, Footer],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <a class="usa-skipnav" href="#content">Skip to main content</a>
    <header>
      <div class="masthead wrap">
        <h1>talker_bot <span>Talks when spoken to</span></h1>
        <div class="actions">
          @if (sessions.session(); as s) {
            <span
              >Signed in as <strong>{{ s.owner }}</strong></span
            >
            <button class="usa-button usa-button--outline" type="button" (click)="signOut()">
              Sign out
            </button>
          }
        </div>
      </div>
      <nav aria-label="Console">
        <ul class="wrap">
          @for (item of nav(); track item.path) {
            <li>
              <a [routerLink]="item.path" routerLinkActive="active" ariaCurrentWhenActive="page">{{
                item.label
              }}</a>
            </li>
          }
        </ul>
      </nav>
    </header>
    <main class="wrap" id="content" tabindex="-1">
      @if (problems.message(); as message) {
        <app-notice kind="error">{{ message }}</app-notice>
      }
      @if (problems.warning(); as warning) {
        <app-notice kind="warning">{{ warning }}</app-notice>
      }
      <router-outlet />
    </main>
    <app-footer />
  `,
})
export class App {
  protected readonly sessions = inject(SessionStore);
  protected readonly problems = inject(Problems);
  private readonly api = inject(OwnerApi);
  private readonly router = inject(Router);
  protected readonly nav = computed(() =>
    this.sessions.signedIn()
      ? [
          { label: 'Queue', path: '/queue' },
          { label: 'Bot account', path: '/bot' },
          { label: 'Voice', path: '/voice' },
          { label: 'People', path: '/people' },
          { label: 'Agent', path: '/agent' },
          { label: 'Log', path: '/log' },
        ]
      : [{ label: 'Sign in', path: '/sign-in' }],
  );
  async signOut(): Promise<void> {
    try {
      await this.api.signOut();
    } catch {
      this.problems.warning.set('Signed out here, but the Worker could not confirm it.');
    }
    await this.router.navigateByUrl('/sign-in');
  }
}
