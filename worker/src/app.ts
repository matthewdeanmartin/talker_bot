import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { bellRoutes } from './bot/bell';
import type { Deps } from './bot/state';
import { readSchemaVersion } from './health';
import { oauthRoutes } from './mcp/oauth';
import { mcpRoutes } from './mcp/routes';
import { ownerRoutes } from './owner/routes';
import { buildInfo } from './version';

export const defaultDeps: Deps = {
  fetch: (input, init) => fetch(input, init),
  now: () => Math.floor(Date.now() / 1000),
};

/** Builds the HTTP app. Tests pass a fake Mastodon and clock. */
export function createApp(overrides: Partial<Deps> = {}): Hono<{ Bindings: Env }> {
  const deps: Deps = { ...defaultDeps, ...overrides };
  const app = new Hono<{ Bindings: Env }>();
  app.use('*', secureHeaders());
  app.get('/health', async (c) => {
    const schema = await readSchemaVersion(c.env.DB);
    const body = { ...buildInfo(c.env), schema };
    return schema === null
      ? c.json({ status: 'degraded', reason: 'schema_missing', ...body }, 503)
      : c.json({ status: 'ok', ...body });
  });
  app.route('/owner', ownerRoutes(deps));
  app.route('/', bellRoutes(deps));
  app.route('/', oauthRoutes(deps));
  app.route('/', mcpRoutes(deps));
  // Fixed error shapes: never a path, a message or upstream text.
  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((_err, c) => c.json({ error: 'internal' }, 500));
  return app;
}

export const app = createApp();
