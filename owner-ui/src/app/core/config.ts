import { InjectionToken } from '@angular/core';

// Angular substitutes this build-time value for a staging Owner UI.
declare const TALKER_BOT_API: string | undefined;

/** Where the talker_bot Worker's `/owner/*` API lives (`make dev` serves 8790). */
export const API_BASE = new InjectionToken<string>('API_BASE', {
  providedIn: 'root',
  factory: () => (typeof TALKER_BOT_API === 'string' ? TALKER_BOT_API : 'http://127.0.0.1:8790'),
});

/**
 * Allow plain-HTTP loopback instances (mastodon_mock). The Worker has its own
 * ALLOW_HTTP_LOOPBACK switch and refuses them in production regardless.
 */
export const ALLOW_HTTP_LOOPBACK = new InjectionToken<boolean>('ALLOW_HTTP_LOOPBACK', {
  providedIn: 'root',
  factory: () => true,
});

/** Name the Owner UI registers itself as on each instance. */
export const CLIENT_NAME = 'talker_bot';
