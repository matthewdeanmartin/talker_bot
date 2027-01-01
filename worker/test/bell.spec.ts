import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tick } from '../src/bot/tick';
import { toB64u } from '../src/util/b64';
import { World, wipe } from './fake';

const ORIGIN = 'https://worker.example';
let w: World;
let pair: CryptoKeyPair;
let sends: unknown[];
const listens = () => w.calls.filter((c) => c.url.includes('/api/v1/notifications')).length;
const run = () => tick(env, w.deps);
const b64 = (value: object) => toB64u(new TextEncoder().encode(JSON.stringify(value)));
async function jwt(claims: object = {}) {
  const content = b64({ alg: 'ES256' }) + '.' + b64({ aud: ORIGIN, exp: w.now + 86400, ...claims });
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    pair.privateKey,
    new TextEncoder().encode(content),
  );
  return content + '.' + toB64u(new Uint8Array(signature));
}
const ring = async (url: string, authorization?: string) =>
  (
    await w.app.request(
      url,
      {
        method: 'POST',
        headers: { Authorization: authorization ?? 'vapid t=' + (await jwt()) + ',k=x' },
        body: new Uint8Array(300),
      },
      env,
    )
  ).status;

beforeEach(async () => {
  await wipe();
  w = new World();
  pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  w.serverKey = toB64u(
    new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer),
  );
  sends = [];
  vi.spyOn(env.JOBS, 'send').mockImplementation((body) => {
    sends.push(body);
    return Promise.resolve({ metadata: { metrics: { backlogCount: 1, backlogBytes: 0 } } });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

it('waits for the bell instead of asking every five minutes', async () => {
  await w.ready();
  await run();
  const [url] = w.bells;
  expect(url).toMatch(/^https:\/\/worker\.example\/push\/[\w-]{43}$/);
  expect(JSON.stringify(await w.bot())).not.toContain(url!.split('/').at(-1));
  w.now += 300;
  await run();
  const before = listens();
  for (let i = 0; i < 6; i++) {
    w.now += 300;
    await run();
  }
  expect(listens()).toBe(before);

  w.says('Are you there?');
  expect(await ring(url!)).toBe(201);
  expect(await ring(url!)).toBe(201);
  expect(sends).toEqual(['tick']);
  w.now += 2;
  await run();
  expect(listens()).toBe(before + 1);
  expect(await w.drafts()).toHaveLength(1);
  // It always listens before it speaks.
  await w.approveAll();
  await run();
  expect(listens()).toBe(before + 2);
  expect(w.sent).toHaveLength(1);
  // And once an hour, in case a ring was lost.
  w.now += 3600;
  await run();
  expect(listens()).toBe(before + 3);
  // A new bell every day.
  w.now += 86400;
  await run();
  expect(w.bells).toHaveLength(2);
  expect(await ring(url!)).toBe(404);
});
it('opens only to the right server', async () => {
  await w.ready();
  await run();
  const url = w.bells[0]!;
  for (const bad of [
    'Bearer x',
    'vapid t=a.b.c',
    'vapid t=' + (await jwt({ aud: 'https://else.example' })),
    'vapid t=' + (await jwt({ exp: w.now })),
  ])
    expect(await ring(url, bad)).toBe(401);
  expect(sends).toEqual([]);
  expect(await ring(url, 'WebPush ' + (await jwt()))).toBe(201);
  await env.DB.prepare('UPDATE bot SET server_key=NULL').run();
  expect(await ring(url)).toBe(503);
});
it('just keeps listening when the server has no push', async () => {
  w.serverKey = '';
  await w.ready();
  for (let i = 0; i < 3; i++) {
    await run();
    w.now += 300;
  }
  expect(listens()).toBe(3);
});
