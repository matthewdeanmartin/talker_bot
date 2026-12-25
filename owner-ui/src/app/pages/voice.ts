import type { OnInit } from '@angular/core';
import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import type { SettingsPatch, State, Voice } from '../core/owner-api.service';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Toggle } from '../ui/toggle';

@Component({
  selector: 'app-voice',
  imports: [Notice, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Voice</h2>
    @if (error(); as message) {
      <app-notice kind="error">{{ message }}</app-notice>
    }
    @if (done(); as message) {
      <app-notice kind="success">{{ message }}</app-notice>
    }
    @if (state(); as s) {
      <section class="panel">
        <h3>When it talks</h3>
        <app-toggle
          key="replies"
          label="Answer people who talk to it"
          help="Only people who reply to the bot or @mention it."
          [on]="!!s.settings.replies"
          (flip)="set({ replies: $event })"
        />
        <app-toggle
          key="private"
          label="Also answer private messages"
          help="Sends the text of private messages to the model. Off is kinder."
          [on]="!!s.settings.private_replies"
          (flip)="set({ private_replies: $event })"
        />
        <app-toggle
          key="posts"
          label="Comment on stories on its own timeline"
          help="Uses the feeds below. It never comments on other people’s posts."
          [on]="!!s.settings.posts"
          (flip)="set({ posts: $event })"
        />
      </section>
      <section class="panel">
        <h3>How it talks</h3>
        <label class="usa-label" for="persona">Persona</label>
        <textarea class="usa-input" id="persona" rows="4" [value]="s.settings.persona" #persona>
        </textarea>
        <label class="usa-label" for="topics">Story topics, separated by commas</label>
        <input class="usa-input" id="topics" [value]="s.settings.topics" #topics />
        <label class="usa-label" for="model">OpenRouter model</label>
        <input class="usa-input" id="model" [value]="s.settings.model" #model />
        <label class="usa-label" for="calls">Model calls a day, at most</label>
        <input
          class="usa-input"
          id="calls"
          type="number"
          min="0"
          max="1000"
          [value]="s.settings.model_calls_per_day"
          #calls
        />
        <p class="usa-hint">{{ s.model_calls_today }} used today.</p>
        <button
          class="usa-button"
          type="button"
          [disabled]="busy()"
          (click)="save(persona.value, topics.value, model.value, calls.value)"
        >
          Save
        </button>
        <app-toggle
          key="builtin"
          label="Use the built-in writer"
          help="Turn this off if a dedicated agent does all the drafting."
          [on]="!!s.settings.builtin"
          (flip)="set({ builtin: $event })"
        />
        <app-toggle
          key="second"
          label="Second look"
          help="A second model call adds notes for you to each draft. It never decides."
          [on]="!!s.settings.second_look"
          (flip)="set({ second_look: $event })"
        />
      </section>
    }
    @if (voice(); as v) {
      <section class="panel">
        <h3>Feeds</h3>
        <ul>
          @for (f of v.feeds; track f.url) {
            <li>
              <strong>{{ f.name }}</strong> {{ f.url }}
              <span class="usa-tag" [class.bad]="f.health !== 'ok' && f.health !== 'new'">{{
                f.health
              }}</span>
              <button
                class="usa-button usa-button--unstyled"
                type="button"
                [attr.aria-label]="'Remove ' + f.name"
                (click)="removeFeed(f.url)"
              >
                Remove
              </button>
            </li>
          }
        </ul>
        <label class="usa-label" for="feed-name">Name</label>
        <input class="usa-input" id="feed-name" #feedName />
        <label class="usa-label" for="feed-url">RSS or Atom address</label>
        <input class="usa-input" id="feed-url" #feedUrl />
        <button
          class="usa-button"
          type="button"
          [disabled]="busy()"
          (click)="addFeed(feedName.value, feedUrl.value)"
        >
          Add feed
        </button>
      </section>
      <section class="panel">
        <h3>Opinions</h3>
        @for (o of opinions(); track o.now.key) {
          <h4>{{ o.now.key }}</h4>
          <p>{{ o.now.stance || '(dropped)' }}</p>
          <p class="usa-hint">{{ o.now.basis }} · {{ o.now.author }}</p>
          @if (o.before; as b) {
            <button
              class="usa-button usa-button--unstyled"
              type="button"
              (click)="opinion(b.key, b.stance, 'Reverted by the owner')"
            >
              Go back to: {{ b.stance || '(dropped)' }}
            </button>
          }
        } @empty {
          <p>None. A neutral bot doesn’t need any.</p>
        }
        <label class="usa-label" for="o-key">Short name, like heat-pumps</label>
        <input class="usa-input" id="o-key" #key />
        <label class="usa-label" for="o-stance">What the bot thinks</label>
        <input class="usa-input" id="o-stance" #stance />
        <label class="usa-label" for="o-basis">Based on</label>
        <input class="usa-input" id="o-basis" #basis />
        <button
          class="usa-button"
          type="button"
          [disabled]="busy()"
          (click)="opinion(key.value, stance.value, basis.value)"
        >
          Save opinion
        </button>
      </section>
    }
  `,
})
export class VoicePage extends Page implements OnInit {
  protected readonly state = signal<State | null>(null);
  protected readonly voice = signal<Voice | null>(null);
  protected readonly opinions = computed(() => {
    const seen = new Map<string, Voice['opinions']>();
    for (const o of this.voice()?.opinions ?? []) seen.set(o.key, [...(seen.get(o.key) ?? []), o]);
    return [...seen.values()].flatMap(([now, before]) => (now ? [{ now, before }] : []));
  });
  ngOnInit(): void {
    void this.run();
  }
  protected async load(): Promise<void> {
    this.state.set(await this.api.state());
    this.voice.set(await this.api.voice());
  }
  set(patch: SettingsPatch) {
    return this.run(() => this.api.settings(patch), 'Saved.');
  }
  save(persona: string, topics: string, model: string, calls: string) {
    return this.set({
      persona: persona.trim(),
      topics: topics.trim(),
      model: model.trim(),
      model_calls_per_day: Number(calls),
    });
  }
  addFeed(name: string, url: string) {
    return this.run(() => this.api.addFeed(name, url), 'Feed added.');
  }
  removeFeed(url: string) {
    return this.run(() => this.api.removeFeed(url), 'Feed removed.');
  }
  opinion(key: string, stance: string, basis: string) {
    return this.run(() => this.api.saveOpinion(key, stance, basis), 'Opinion saved.');
  }
}
