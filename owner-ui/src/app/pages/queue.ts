import { DatePipe } from '@angular/common';
import type { OnInit } from '@angular/core';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { Draft, DraftAction, Show, State } from '../core/owner-api.service';
import { say } from '../core/words';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';

@Component({
  selector: 'app-queue',
  imports: [DatePipe, Notice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="section-head">
      <h2>Queue</h2>
      @if (state(); as s) {
        <button
          class="usa-button"
          type="button"
          [class.usa-button--secondary]="!s.settings.paused"
          [disabled]="busy()"
          (click)="pause(!s.settings.paused)"
        >
          {{ s.settings.paused ? 'Resume' : 'Pause everything' }}
        </button>
      }
    </div>
    @if (error(); as message) {
      <app-notice kind="error">{{ message }}</app-notice>
    }
    @if (state()?.held_by?.length) {
      <app-notice kind="warning" heading="Nothing is being published">
        <ul>
          @for (code of state()?.held_by; track code) {
            <li>{{ say(code) }}</li>
          }
        </ul>
      </app-notice>
    }
    <div class="actions" role="group" aria-label="Show drafts">
      @for (t of tabs; track t.show) {
        <button
          class="usa-button"
          type="button"
          [class.usa-button--outline]="show() !== t.show"
          [attr.aria-pressed]="show() === t.show"
          (click)="open(t.show)"
        >
          {{ t.label }}
        </button>
      }
    </div>
    @for (d of drafts(); track d.id + d.digest) {
      <article class="panel" [attr.aria-label]="'Draft ' + d.id">
        @if (d.mention_acct) {
          <h3>Answer to &#64;{{ d.mention_acct }}</h3>
          @if (d.bot_said) {
            <p class="usa-hint">The bot said: {{ d.bot_said }}</p>
          }
          <div class="message">{{ d.mention_text || 'Their message is no longer kept.' }}</div>
        } @else if (d.story_url) {
          <h3>Comment on a story</h3>
          <div class="message">
            <a class="usa-link" [href]="d.story_url" rel="noreferrer noopener" target="_blank">{{
              d.story_title
            }}</a>
            <br />{{ d.story_summary }}
          </div>
        } @else {
          <h3>Your own post</h3>
        }
        <div class="message draft">{{ d.body }}</div>
        <p class="usa-hint">
          {{ d.visibility }} · {{ d.author }} · {{ d.created_at * 1000 | date: 'medium' }}
          @if (d.error) {
            · {{ say(d.error) }}
          }
          @if (d.status_url) {
            ·
            <a class="usa-link" [href]="d.status_url" rel="noreferrer noopener" target="_blank"
              >See it on Mastodon</a
            >
          }
        </p>
        @for (f of d.flags; track $index) {
          <p>
            <span class="usa-tag bad">{{ f.rule }}</span> {{ f.detail }}
          </p>
        }
        @if (editing() === d.id) {
          <label class="usa-label" [for]="'edit-' + d.id">Wording</label>
          <textarea class="usa-input" rows="5" [id]="'edit-' + d.id" [value]="d.text" #words>
          </textarea>
          <p class="usa-hint">The label, link and @name are added for you.</p>
        }
        <div class="actions">
          @if (editing() === d.id) {
            <button
              class="usa-button"
              type="button"
              [disabled]="busy()"
              (click)="save(d, field(d.id))"
            >
              Save wording
            </button>
            <button class="usa-button usa-button--outline" type="button" (click)="editing.set('')">
              Cancel
            </button>
          } @else {
            @for (a of actions(d); track a.action) {
              <button
                class="usa-button"
                type="button"
                [class.usa-button--outline]="a.action !== 'approve'"
                [disabled]="busy()"
                (click)="act(d, a.action)"
              >
                {{ a.label }}
              </button>
            }
          }
        </div>
      </article>
    } @empty {
      <p>Nothing here.</p>
    }
    @if (show() === 'waiting') {
      <section class="panel">
        <h3>Write a post yourself</h3>
        <p>
          It is labelled as written by you, and waits in the queue like any other. Some servers
          don’t allow accounts that only post AI text.
        </p>
        <label class="usa-label" for="mine">Your words</label>
        <textarea class="usa-input" id="mine" rows="4" #mine></textarea>
        <button
          class="usa-button"
          type="button"
          [disabled]="busy()"
          (click)="write(mine.value, mine)"
        >
          Add to the queue
        </button>
      </section>
    }
  `,
})
export class QueuePage extends Page implements OnInit {
  protected readonly tabs: { show: Show; label: string }[] = [
    { show: 'waiting', label: 'To review' },
    { show: 'approved', label: 'Approved' },
    { show: 'problems', label: 'Problems' },
    { show: 'published', label: 'Published' },
    { show: 'dropped', label: 'Dropped' },
  ];
  protected readonly show = signal<Show>('waiting');
  protected readonly drafts = signal<Draft[]>([]);
  protected readonly state = signal<State | null>(null);
  protected readonly editing = signal('');
  protected readonly say = say;
  /** Kept until it is saved, so a retry can't queue the same post twice. */
  private request = crypto.randomUUID();

  ngOnInit(): void {
    void this.run();
  }
  protected async load(): Promise<void> {
    this.state.set(await this.api.state());
    this.drafts.set(await this.api.drafts(this.show()));
  }
  open(show: Show) {
    this.show.set(show);
    this.editing.set('');
    return this.run();
  }
  pause(paused: boolean) {
    return this.run(() => this.api.settings({ paused }));
  }
  protected actions(d: Draft): { action: DraftAction; label: string }[] {
    switch (d.status) {
      case 'pending':
        return [
          { action: 'approve', label: 'Approve' },
          { action: 'edit', label: 'Edit' },
          { action: 'reject', label: 'Reject' },
        ];
      case 'approved':
        return [{ action: 'unapprove', label: 'Take back approval' }];
      case 'failed':
        return [
          { action: 'unapprove', label: 'Review again' },
          { action: 'reject', label: 'Drop it' },
        ];
      case 'uncertain':
        return [
          { action: 'check', label: 'Look for it on Mastodon' },
          { action: 'retry', label: 'Look, and send if missing' },
        ];
      case 'published':
        return [{ action: 'delete', label: 'Delete from Mastodon' }];
      default:
        return [];
    }
  }
  act(d: Draft, action: DraftAction) {
    if (action === 'edit') {
      this.editing.set(d.id);
      return Promise.resolve(true);
    }
    // The digest says which version was on screen.
    return this.run(() =>
      this.api.act(d.id, action, action === 'approve' ? { digest: d.digest } : {}),
    );
  }
  protected field(id: string): string {
    const el = document.getElementById('edit-' + id);
    return el instanceof HTMLTextAreaElement ? el.value : '';
  }
  async save(d: Draft, text: string) {
    if (await this.run(() => this.api.act(d.id, 'edit', { text }))) this.editing.set('');
  }
  async write(text: string, input: { value: string }) {
    if (await this.run(() => this.api.write(text, this.request))) {
      input.value = '';
      this.request = crypto.randomUUID();
    }
  }
}
