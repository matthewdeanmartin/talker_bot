import type { Browser } from '../core/browser';
import { MemoryStorage } from '../core/memory-storage';

/**
 * A Browser that records navigation instead of leaving the page. Structural
 * (not a subclass), so it can be built outside an injection context.
 */
export class FakeBrowser implements Pick<
  Browser,
  'local' | 'session' | 'origin' | 'search' | 'navigate'
> {
  readonly local = new MemoryStorage();
  readonly session = new MemoryStorage();
  readonly navigations: string[] = [];
  query = '';

  origin(): string {
    return 'http://127.0.0.1:4281';
  }

  search(): string {
    return this.query;
  }

  navigate(url: string): void {
    this.navigations.push(url);
  }
}
