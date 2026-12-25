import { DatePipe } from '@angular/common';
import type { OnInit } from '@angular/core';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { AuditEntry } from '../core/owner-api.service';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';

@Component({
  selector: 'app-log',
  imports: [DatePipe, Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Log</h2>
    @if (error(); as message) {
      <app-notice kind="error">{{ message }}</app-notice>
    }
    <table class="usa-table">
      <thead>
        <tr>
          <th scope="col">When</th>
          <th scope="col">Who</th>
          <th scope="col">What</th>
          <th scope="col">Result</th>
        </tr>
      </thead>
      <tbody>
        @for (e of entries(); track e.id) {
          <tr>
            <th scope="row">{{ e.at * 1000 | date: 'medium' }}</th>
            <td>{{ e.actor }}</td>
            <td>{{ e.action }} {{ e.target }}</td>
            <td>{{ e.outcome }} {{ e.detail }}</td>
          </tr>
        }
      </tbody>
    </table>
    @if (entries().length === 50) {
      <button class="usa-button usa-button--outline" type="button" (click)="older()">Older</button>
    }
  `,
})
export class LogPage extends Page implements OnInit {
  protected readonly entries = signal<AuditEntry[]>([]);
  private before: number | undefined;
  ngOnInit(): void {
    void this.run();
  }
  protected async load(): Promise<void> {
    this.entries.set(await this.api.audit(this.before));
  }
  older() {
    this.before = this.entries().at(-1)?.id;
    return this.run();
  }
}
