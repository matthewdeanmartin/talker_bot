/**
 * The whole loop on this computer: the real Worker under `wrangler dev`, a real
 * mastodon_mock server, and an MCP agent as the writer. Nothing leaves loopback.
 * Run with `make integration` (needs uv).
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';

const HOST = '127.0.0.1:3201';
const MOCK = 'http://' + HOST;
const WORKER = 'http://127.0.0.1:8798';
const UI = 'http://127.0.0.1:4281';
const CALLBACK = 'http://127.0.0.1:9/callback';
const run = path.resolve('.run/integration');
const win = process.platform === 'win32';
const children = [];

const start = (cmd, args, cwd) =>
  children.push(
    spawn(cmd, args, { cwd, stdio: 'ignore', shell: win, detached: !win, windowsHide: true }),
  );
async function until(what, check) {
  const deadline = Date.now() + 120_000;
  for (;;) {
    const value = await Promise.resolve()
      .then(check)
      .catch(() => null);
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Timed out waiting for ' + what);
    await new Promise((r) => setTimeout(r, 300));
  }
}
const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
const sha = (s) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));

before(async () => {
  rmSync(run, { recursive: true, force: true });
  mkdirSync(run, { recursive: true });
  writeFileSync(
    path.join(run, 'mock.toml'),
    `[[seed.accounts]]\nusername = "talker"\nbot = true\naccess_token = "seed_bot"\n
[[seed.accounts]]\nusername = "human"\naccess_token = "seed_human"\n
[[seed.accounts]]\nusername = "ada"\naccess_token = "seed_ada"\n`,
  );
  writeFileSync(
    path.join(run, 'vars.env'),
    [
      `OWNER_ACTORS=human@${HOST}`,
      `TOKEN_MASTER_KEY=${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64')}`,
      'OPENROUTER_API_KEY=unused',
      'ALLOW_HTTP_LOOPBACK=true',
      'LIVE=mock',
      `OWNER_UI_ORIGIN=${UI}`,
      `MCP_CLIENTS='${JSON.stringify([{ id: 'helper', callback: CALLBACK }])}'`,
    ].join('\n'),
  );
  start('uvx', [
    'mastodon_mock@0.8.0',
    'serve',
    ...['--config', path.join(run, 'mock.toml'), '--host', '127.0.0.1', '--port', '3201'],
    ...['--domain', HOST, '--in-memory', '--log-level', 'warning'],
  ]);
  const local = ['--persist-to', path.join(run, 'd1')];
  const migrated = spawnSync(
    'npx',
    ['wrangler', 'd1', 'migrations', 'apply', 'talker_bot', '--local', ...local],
    { cwd: 'worker', shell: win, encoding: 'utf8' },
  );
  assert.equal(migrated.status, 0, migrated.stderr);
  start(
    'npx',
    [
      ...['wrangler', 'dev', '--ip', '127.0.0.1', '--port', '8798'],
      ...['--env-file', path.join(run, 'vars.env'), ...local],
    ],
    'worker',
  );
  await until('the mock', async () => (await fetch(MOCK + '/api/v1/instance')).ok);
  await until('the Worker', async () => (await fetch(WORKER + '/health')).ok);
});
after(() => {
  for (const c of children)
    if (win) spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-c.pid, 'SIGTERM');
});

async function mastodon(token, method, route, body) {
  const res = await fetch(MOCK + route, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.ok(res.ok, `${method} ${route}: ${String(res.status)}`);
  return res.json();
}
/** Mastodon's real sign-in, as the console does it. */
async function authorize(username, scope) {
  const form = (route, fields) =>
    fetch(MOCK + route, {
      method: 'POST',
      redirect: 'manual',
      body: new URLSearchParams(fields),
    });
  const redirect = UI + '/callback';
  const app = await (
    await form('/api/v1/apps', {
      client_name: 'talker_bot',
      redirect_uris: redirect,
      scopes: scope,
    })
  ).json();
  const verifier = b64u(crypto.getRandomValues(new Uint8Array(48)));
  const granted = await form('/oauth/authorize', {
    username,
    client_id: app.client_id,
    redirect_uri: redirect,
    scope,
    state: 's',
    code_challenge: b64u(await sha(verifier)),
    code_challenge_method: 'S256',
  });
  const token = await (
    await form('/oauth/token', {
      grant_type: 'authorization_code',
      code: new URL(granted.headers.get('location')).searchParams.get('code'),
      client_id: app.client_id,
      client_secret: app.client_secret,
      redirect_uri: redirect,
      code_verifier: verifier,
      scope,
    })
  ).json();
  return {
    instance: HOST,
    access_token: token.access_token,
    client_id: app.client_id,
    client_secret: app.client_secret,
  };
}
let session = '';
async function owner(method, route, body) {
  const res = await fetch(WORKER + '/owner' + route, {
    method,
    headers: { Origin: UI, 'Content-Type': 'application/json', Authorization: 'Bearer ' + session },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  assert.ok(res.ok, `${method} ${route}: ${String(res.status)} ${text}`);
  return text ? JSON.parse(text) : null;
}
const tick = async () =>
  assert.ok((await fetch(WORKER + '/cdn-cgi/handler/scheduled')).ok, 'cron trigger');
const drafts = async (show) => (await owner('GET', '/drafts?show=' + show)).drafts;

let access = '';
async function tool(name, args = {}) {
  const res = await fetch(WORKER + '/mcp/talker', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: 'Bearer ' + access,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  return (await res.json()).result.structuredContent;
}

test('someone asks, an agent drafts, the human approves, the bot answers once', async () => {
  await mastodon('seed_bot', 'PATCH', '/api/v1/accounts/update_credentials', {
    note: 'An AI bot, run by @human',
    bot: true,
  });
  const me = await authorize('human', 'read:accounts');
  ({ session } = await owner('POST', '/session', {
    instance: HOST,
    access_token: me.access_token,
  }));
  await owner(
    'POST',
    '/bot',
    await authorize('talker', 'push read:accounts read:notifications read:statuses write:statuses'),
  );
  await owner('PATCH', '/settings', { live: true, agent: true, builtin: false });
  assert.deepEqual((await owner('GET', '/state')).held_by, []);

  const verifier = 'v'.repeat(43);
  const { redirect } = await owner('POST', '/mcp/consent', {
    query: new URLSearchParams({
      client_id: 'helper',
      redirect_uri: CALLBACK,
      response_type: 'code',
      code_challenge: b64u(await sha(verifier)),
      code_challenge_method: 'S256',
      resource: WORKER + '/mcp/talker',
    }).toString(),
  });
  const granted = await fetch(WORKER + '/oauth/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: 'helper',
      code: new URL(redirect).searchParams.get('code'),
      code_verifier: verifier,
      redirect_uri: CALLBACK,
      resource: WORKER + '/mcp/talker',
    }),
  });
  access = (await granted.json()).access_token;

  const asked = await mastodon('seed_ada', 'POST', '/api/v1/statuses', {
    status: '@talker how do I start composting?',
    visibility: 'public',
  });
  await tick();
  const [mention] = await until('the question', async () => {
    const { mentions } = await tool('agenda');
    return mentions.length > 0 && mentions;
  });
  assert.equal(mention.id, asked.id);
  await tool('draft_reply', {
    mention: mention.id,
    text: 'Start with a small bin, and add more dry leaves than you think.',
    request: 'integration-0001',
  });
  await tick();
  await new Promise((r) => setTimeout(r, 3000));
  const replies = async () =>
    (await mastodon('seed_ada', 'GET', `/api/v1/statuses/${asked.id}/context`)).descendants;
  assert.deepEqual(await replies(), [], 'nothing is published without approval');

  const [draft] = await drafts('waiting');
  await owner('POST', `/drafts/${draft.id}/approve`, { digest: draft.digest });
  await tick();
  await until('the answer', async () => (await drafts('published')).length === 1);
  await tick();
  await new Promise((r) => setTimeout(r, 3000));
  const answers = await replies();
  assert.equal(answers.length, 1);
  assert.equal(answers[0].visibility, 'unlisted');
  assert.match(answers[0].content, /dry leaves/);
  assert.match(answers[0].content, /AI-written, human-approved/);
});

test('"stop" ends it', async () => {
  const [before] = (await drafts('published')).map((d) => d.status_url);
  await mastodon('seed_ada', 'POST', '/api/v1/statuses', {
    status: '@talker please stop',
    visibility: 'public',
  });
  await tick();
  const { opt_outs } = await until('the opt-out', async () => {
    const people = await owner('GET', '/people');
    return people.opt_outs.length > 0 && people;
  });
  assert.equal(opt_outs[0].acct, 'ada@' + HOST);
  await mastodon('seed_ada', 'POST', '/api/v1/statuses', { status: '@talker or maybe not?' });
  await tick();
  await until(
    'the last message',
    async () => (await owner('GET', '/people')).mentions.length === 3,
  );
  assert.deepEqual((await tool('agenda')).mentions, []);
  assert.ok(before);
});

test('the console can take a post back', async () => {
  const [draft] = await drafts('published');
  await owner('POST', `/drafts/${draft.id}/delete`, {});
  const res = await fetch(`${MOCK}/api/v1/statuses/${draft.status_id}`, {
    headers: { Authorization: 'Bearer seed_ada' },
  });
  assert.equal(res.status, 404);
});
