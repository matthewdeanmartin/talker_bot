import { Directive, inject, signal } from '@angular/core';
import { feedback } from '../core/feedback';
import { OwnerApi } from '../core/owner-api.service';

/** Shared by every page: load, act, reload, and say what went wrong. */
@Directive()
export abstract class Page {
  protected readonly api = inject(OwnerApi);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly done = signal('');

  protected abstract load(): Promise<void>;

  /** Runs an action, then shows the state it left behind. */
  protected async run(action?: () => Promise<unknown>, done = ''): Promise<boolean> {
    this.busy.set(true);
    this.error.set('');
    this.done.set('');
    let ok = true;
    try {
      await action?.();
      this.done.set(done);
    } catch (err) {
      ok = false;
      this.error.set(feedback(err));
    }
    try {
      await this.load();
    } catch (err) {
      ok = false;
      this.error.update((shown) => shown || feedback(err));
    }
    this.busy.set(false);
    return ok;
  }
}
