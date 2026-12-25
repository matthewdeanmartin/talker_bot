import { DatePipe } from '@angular/common';
import type { OnInit } from '@angular/core';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Browser } from '../core/browser';
import { API_BASE } from '../core/config';
import type { Grant, State } from '../core/owner-api.service';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Toggle } from '../ui/toggle';

@Component({
  selector: 'app-agent',
  imports: [DatePipe, Notice, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Agent</h2>
    @if (error(); as message) {
      <app-notice kind="error">{{ message }}</app-notice>
    }
    <app-notice kind="warning" heading="Don’t connect your personal assistant">
      An agent here reads messages from strangers. Use one that works only for this bot and knows
      nothing about you.
    </app-notice>
    @if (asking()) {
      <section class="panel">
        <h3>Let {{ client }} draft for the bot?</h3>
        <p>
          It can read what people say to the bot, draft, and pause. You still approve everything.
        </p>
        <button class="usa-button" type="button" [disabled]="busy()" (click)="allow()">
          Allow
        </button>
      </section>
    }
    @if (state(); as s) {
      <section class="panel">
        <app-toggle
          key="agent"
          label="Allow an agent to connect"
          help="Optional. The built-in writer works without one. Turning this off disconnects every agent."
          [on]="!!s.settings.agent"
          (flip)="allowAgents($event)"
        />
        <p>
          MCP address: <strong>{{ base }}/mcp/talker</strong>
        </p>
        <p>
          Registered clients: {{ s.agent_clients.join(', ') || 'none' }}. Add them to MCP_CLIENTS in
          the Worker settings.
        </p>
        <ul>
          @for (g of grants(); track g.id) {
            <li>
              {{ g.client_id }} · {{ g.calls }} calls since
              {{ g.created_at * 1000 | date: 'mediumDate' }}
              <button class="usa-button usa-button--unstyled" type="button" (click)="revoke(g.id)">
                Disconnect
              </button>
            </li>
          }
        </ul>
      </section>
    }
  `,
})
export class AgentPage extends Page implements OnInit {
  private readonly browser = inject(Browser);
  protected readonly base = inject(API_BASE);
  protected readonly state = signal<State | null>(null);
  protected readonly grants = signal<Grant[]>([]);
  protected readonly client = new URLSearchParams(this.browser.search()).get('client_id') ?? '';
  protected readonly asking = signal(this.client !== '');
  ngOnInit(): void {
    void this.run();
  }
  protected async load(): Promise<void> {
    this.state.set(await this.api.state());
    this.grants.set(await this.api.grants());
  }
  allowAgents(agent: boolean) {
    return this.run(() => this.api.settings({ agent }));
  }
  revoke(id: string) {
    return this.run(() => this.api.revokeGrant(id));
  }
  allow() {
    return this.run(async () => {
      const { redirect } = await this.api.consent(this.browser.search().replace(/^\?/, ''));
      this.browser.navigate(redirect);
    });
  }
}
