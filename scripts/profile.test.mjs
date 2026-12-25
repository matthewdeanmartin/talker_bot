import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { render } from './profile.mjs';

const toml = readFileSync('worker/wrangler.toml', 'utf8');
const database_id = '11111111-2222-3333-4444-555555555555';

test('fills in one environment and leaves the other alone', () => {
  const out = render(toml, 'staging', { database_id, live: 'on', mcp_clients: [{ id: 'a' }] });
  const [production, staging] = [
    out.split('\n[env.staging]\n')[0],
    out.split('\n[env.staging]\n')[1],
  ];
  assert.ok(production.includes('LIVE = "off"') && !production.includes(database_id));
  assert.ok(staging.includes('LIVE = "on"') && out.includes(database_id));
  assert.ok(out.includes('MCP_CLIENTS = "[{\\"id\\":\\"a\\"}]"'));
});
test('stays off unless told otherwise, and refuses a missing database', () => {
  assert.ok(!render(toml, 'production', { database_id }).includes('LIVE = "on"'));
  assert.throws(() => render(toml, 'production', undefined), /database_id/);
  assert.throws(() => render(toml, 'production', { database_id, live: 'mock' }), /live/);
});
