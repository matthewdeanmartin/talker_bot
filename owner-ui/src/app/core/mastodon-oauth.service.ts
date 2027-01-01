import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Browser } from './browser';
import { ALLOW_HTTP_LOOPBACK, CLIENT_NAME } from './config';
import type { Instance } from './instance';
import { parseInstance } from './instance';
import { codeChallenge, randomString } from './pkce';
import { Problems } from './problems';

export type Purpose = 'sign-in' | 'bot';
/** Exactly what the Worker accepts for the bot (worker/src/owner/routes.ts). */
const SCOPES: Record<Purpose, string> = {
  'sign-in': 'read:accounts',
  bot: 'push read:accounts read:notifications read:statuses write:statuses',
};

export interface AppCredentials {
  client_id: string;
  client_secret: string;
}
interface Pending {
  state: string;
  verifier: string;
  host: string;
  purpose: Purpose;
}
export interface Completed {
  purpose: Purpose;
  instance: Instance;
  accessToken: string;
  client: AppCredentials;
}
export class OAuthError extends Error {}

const PENDING_KEY = 'tb.oauth.pending';

/** Mastodon OAuth (code + PKCE S256), done entirely in the owner's browser. */
@Injectable({ providedIn: 'root' })
export class MastodonOAuth {
  private readonly problems = inject(Problems);
  private readonly http = inject(HttpClient);
  private readonly browser = inject(Browser);
  private readonly allowLoopback = inject(ALLOW_HTTP_LOOPBACK);

  async begin(host: string, purpose: Purpose): Promise<void> {
    const instance = this.instance(host);
    const client = this.cachedApp(instance, purpose) ?? (await this.registerApp(instance, purpose));
    const verifier = randomString(48);
    const state = randomString(24);
    const pending: Pending = { state, verifier, host: instance.host, purpose };
    this.browser.session.setItem(PENDING_KEY, JSON.stringify(pending));
    const url = new URL(`${instance.baseUrl}/oauth/authorize`);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: this.redirectUri(),
      scope: SCOPES[purpose],
      state,
      code_challenge: await codeChallenge(verifier),
      code_challenge_method: 'S256',
      // The browser may be signed in as the other account.
      force_login: 'true',
    }).toString();
    this.browser.navigate(url.toString());
  }

  async complete(params: URLSearchParams): Promise<Completed> {
    const raw = this.browser.session.getItem(PENDING_KEY);
    this.browser.session.removeItem(PENDING_KEY);
    if (raw === null) throw new OAuthError('No sign-in is in progress. Start again.');
    const pending = JSON.parse(raw) as Pending;
    if (params.get('error') !== null)
      throw new OAuthError('Access was declined on Mastodon. Nothing changed.');
    if (params.get('state') !== pending.state)
      throw new OAuthError('This sign-in does not match the one you started. Start again.');
    const code = params.get('code');
    const instance = this.instance(pending.host);
    const client = this.cachedApp(instance, pending.purpose);
    if (!code || client === null) throw new OAuthError('The sign-in was interrupted. Start again.');
    const token = await firstValueFrom(
      this.http.post<{ access_token?: unknown }>(
        `${instance.baseUrl}/oauth/token`,
        new HttpParams({
          fromObject: {
            grant_type: 'authorization_code',
            code,
            ...client,
            redirect_uri: this.redirectUri(),
            code_verifier: pending.verifier,
            scope: SCOPES[pending.purpose],
          },
        }),
      ),
    );
    if (typeof token.access_token !== 'string')
      throw new OAuthError('Mastodon returned no access token. Start again.');
    return { purpose: pending.purpose, instance, accessToken: token.access_token, client };
  }

  /** The sign-in token only proves who you are. It is given back right away. */
  async revoke(done: Completed): Promise<void> {
    try {
      await firstValueFrom(
        this.http.post(
          `${done.instance.baseUrl}/oauth/revoke`,
          new HttpParams({ fromObject: { ...done.client, token: done.accessToken } }),
        ),
      );
    } catch {
      this.problems.warning.set(
        'Mastodon could not confirm that the sign-in token was cancelled. Review the authorized apps on that server.',
      );
    }
  }

  private redirectUri(): string {
    return `${this.browser.origin()}/callback`;
  }
  private instance(host: string): Instance {
    const instance = parseInstance(host, this.allowLoopback);
    if (instance === null)
      throw new OAuthError('That is not a server name. Use something like mas.to.');
    return instance;
  }
  private appKey(instance: Instance, purpose: Purpose): string {
    return `tb.oauth.app|${instance.host}|${SCOPES[purpose]}|${this.redirectUri()}`;
  }
  private cachedApp(instance: Instance, purpose: Purpose): AppCredentials | null {
    const raw = this.browser.local.getItem(this.appKey(instance, purpose));
    return raw === null ? null : (JSON.parse(raw) as AppCredentials);
  }
  private async registerApp(instance: Instance, purpose: Purpose): Promise<AppCredentials> {
    const app = await firstValueFrom(
      this.http.post<Partial<AppCredentials>>(
        `${instance.baseUrl}/api/v1/apps`,
        new HttpParams({
          fromObject: {
            client_name: CLIENT_NAME,
            redirect_uris: this.redirectUri(),
            scopes: SCOPES[purpose],
          },
        }),
      ),
    );
    if (typeof app.client_id !== 'string' || typeof app.client_secret !== 'string')
      throw new OAuthError('That server did not accept the app registration.');
    const creds = { client_id: app.client_id, client_secret: app.client_secret };
    this.browser.local.setItem(this.appKey(instance, purpose), JSON.stringify(creds));
    return creds;
  }
}
