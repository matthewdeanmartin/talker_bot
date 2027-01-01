import { DatePipe } from '@angular/common';
import type { OnInit } from '@angular/core';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { People } from '../core/owner-api.service';
import { say } from '../core/words';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';

@Component({
  selector: 'app-people',
  imports: [DatePipe, Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>People</h2>
    @if (error(); as message) {
      <app-notice kind="error">{{ message }}</app-notice>
    }
    @if (people(); as p) {
      <section class="panel">
        <h3>Who the bot must leave alone</h3>
        <ul>
          @for (o of p.opt_outs; track o.acct) {
            <li>
              {{ o.acct }} · {{ sources[o.source] ?? o.source }}
              <button
                class="usa-button usa-button--unstyled"
                type="button"
                [attr.aria-label]="'Remove ' + o.acct"
                (click)="remove(o.acct)"
              >
                Remove
              </button>
            </li>
          } @empty {
            <li>Nobody yet.</li>
          }
        </ul>
        <label class="usa-label" for="acct">Add someone, like name&#64;server.example</label>
        <input class="usa-input" id="acct" #acct />
        <button class="usa-button" type="button" [disabled]="busy()" (click)="add(acct.value)">
          Leave them alone
        </button>
      </section>
      <section class="panel">
        <h3>Who talked to the bot</h3>
        <p class="usa-hint">
          The bot keeps no text from people it won’t answer, and drops the rest after 30 days.
        </p>
        <table class="usa-table">
          <thead>
            <tr>
              <th scope="col">Who</th>
              <th scope="col">What they said</th>
              <th scope="col">What happened</th>
            </tr>
          </thead>
          <tbody>
            @for (m of p.mentions; track m.id) {
              <tr>
                <th scope="row">{{ m.acct }}<br />{{ m.at * 1000 | date: 'short' }}</th>
                <td>{{ m.text }}</td>
                <td>
                  {{ say(m.gate ?? m.state) }}
                  @if (!m.gate && m.text && (m.state === 'declined' || m.state === 'error')) {
                    <button
                      class="usa-button usa-button--unstyled"
                      type="button"
                      (click)="reopen(m.id)"
                    >
                      Draft again
                    </button>
                  }
                  @if (!m.gate && (m.state === 'open' || m.state === 'error')) {
                    <button
                      class="usa-button usa-button--unstyled"
                      type="button"
                      (click)="dismiss(m.id)"
                    >
                      No answer needed
                    </button>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      </section>
    }
  `,
})
export class PeoplePage extends Page implements OnInit {
  protected readonly people = signal<People | null>(null);
  protected readonly say = say;
  protected readonly sources: Record<string, string> = {
    asked: 'asked the bot to stop',
    sensed: 'didn’t want the bot there, as far as it could tell',
    owner: 'added by you',
  };
  ngOnInit(): void {
    void this.run();
  }
  protected async load(): Promise<void> {
    this.people.set(await this.api.people());
  }
  add(acct: string) {
    return this.run(() => this.api.optOut(acct));
  }
  remove(acct: string) {
    return this.run(() => this.api.removeOptOut(acct));
  }
  dismiss(id: string) {
    return this.run(() => this.api.dismiss(id));
  }
  reopen(id: string) {
    return this.run(() => this.api.reopen(id));
  }
}
