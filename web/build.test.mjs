import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { base, build, repo } from './build.mjs';

test('pages, links, sitemap and agent text agree', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'talker-bot-web-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const urls = build(dir);
  const text = (path) => readFileSync(join(dir, path), 'utf8');
  const demo = base.href + 'demo/';
  const seen = { titles: new Set(), descriptions: new Set() };
  for (const url of urls) {
    assert.ok(text('sitemap.xml').includes(`<loc>${url}</loc>`));
    if (url === demo) continue;
    const html = text(url.slice(base.href.length) + 'index.html');
    assert.ok(html.includes(`rel="canonical" href="${url}"`));
    assert.equal(html.match(/<h1>/g)?.length, 1, url);
    assert.doesNotMatch(html, /undefined|\[object|\.workers\.dev/);
    // Only fictional people, and no trackers or outside assets.
    assert.doesNotMatch(html, /@[\w.-]+@(?![\w.-]+\.example\b)/);
    assert.doesNotMatch(html, /<script(?! type="application\/ld\+json")/);
    assert.equal(JSON.parse(html.match(/ld\+json">(.+?)<\/script>/)[1]).url, url);
    seen.titles.add(html.match(/<title>(.+?)</)[1]);
    seen.descriptions.add(html.match(/name="description" content="(.+?)"/)[1]);
    for (const [, attr, value] of html.matchAll(/\b(src|href)="([^"]+)"/g)) {
      const link = new URL(value, url);
      if (link.origin !== base.origin) {
        assert.equal(attr, 'href');
        const file = value.split(repo + '/blob/main/')[1]?.split('#')[0];
        if (file) assert.ok(existsSync(file), file);
        continue;
      }
      if (link.href === demo) continue;
      const path = link.pathname.slice(base.pathname.length);
      const local = path.endsWith('/') || path === '' ? path + 'index.html' : path;
      assert.ok(existsSync(join(dir, local)), value);
      if (link.hash) assert.ok(text(local).includes(`id="${link.hash.slice(1)}"`), value);
    }
  }
  assert.equal(seen.titles.size, urls.length - 1);
  assert.equal(seen.descriptions.size, urls.length - 1);
  assert.doesNotMatch(text('site.css'), /url\((?!["']?data:|""\))/);
});

test('every reachable server is listed with its date', () => {
  const servers = JSON.parse(readFileSync('worker/src/policy/servers.json', 'utf8'));
  const dir = mkdtempSync(join(tmpdir(), 'talker-bot-web-'));
  build(dir);
  const html = readFileSync(join(dir, 'servers/index.html'), 'utf8');
  const agents = readFileSync(join(dir, 'llms.txt'), 'utf8');
  rmSync(dir, { recursive: true, force: true });
  for (const [name, s] of Object.entries(servers)) {
    assert.equal(html.includes(`https://${name}/about`), s.group !== 'unreachable', name);
    if (s.group !== 'unreachable') assert.ok(agents.includes(`- ${name} (`), name);
  }
});
