import { Parser } from 'htmlparser2';
import { parseInstance } from '../mastodon/instance';
import { visible } from '../mcp/format';
import { sha256Hex } from '../util/b64';
import type { Deps, Settings } from './state';

const HOUR = 3600;
const MAX_FEED_BYTES = 2 * 1024 * 1024;
const FRESH_SECONDS = 2 * 86400;

/** An https URL on a public DNS name, or null. No ports, IPs or credentials. */
export function publicUrl(raw: string, allowHttpLoopback = false): string | null {
  if (raw.length > 2000 || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.username !== '' || url.password !== '') return null;
  const host = parseInstance(url.host, allowHttpLoopback);
  return host !== null && host.baseUrl === url.origin ? url.href : null;
}

export interface FeedItem {
  url: string;
  title: string;
  summary: string;
  at: number | null;
}

/** Reads RSS 2.0 and Atom. Unknown elements are ignored. */
export function parseFeed(xml: string): FeedItem[] {
  const items: FeedItem[] = [];
  let item: { url: string; title: string; summary: string; date: string } | null = null;
  let field = '';
  let text = '';
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (name === 'item' || name === 'entry') {
          item = { url: '', title: '', summary: '', date: '' };
          return;
        }
        if (
          item &&
          name === 'link' &&
          attrs['href'] &&
          (attrs['rel'] ?? 'alternate') === 'alternate'
        )
          item.url = attrs['href'];
        if (item && field === '') {
          field = name;
          text = '';
        }
      },
      ontext(s) {
        if (field !== '' && text.length < 20_000) text += s;
      },
      onclosetag(name) {
        if (!item) return;
        if (name === 'item' || name === 'entry') {
          const at = Date.parse(item.date) / 1000;
          items.push({
            url: item.url.trim(),
            title: visible(item.title, 300, 2000),
            summary: visible(item.summary, 2000, 20_000),
            at: Number.isFinite(at) ? at : null,
          });
          item = null;
          field = '';
          return;
        }
        if (name !== field) return;
        if (name === 'title') item.title = text;
        else if (name === 'link' && text.trim() !== '') item.url = text;
        else if (['description', 'summary', 'content', 'content:encoded'].includes(name)) {
          if (text.length > item.summary.length) item.summary = text;
        } else if (['pubdate', 'published', 'updated', 'dc:date'].includes(name))
          item.date ||= text;
        field = '';
      },
    },
    { xmlMode: true, lowerCaseTags: true, decodeEntities: true },
  );
  parser.end(xml);
  return items;
}

/** Empty topics mean everything in the owner's feeds is on topic. */
export function onTopic(item: { title: string; summary: string }, topics: string): boolean {
  const wanted = topics
    .toLowerCase()
    .split(/[,\n]/)
    .map((t) => t.trim())
    .filter((t) => t !== '');
  const text = `${item.title} ${item.summary}`.toLowerCase();
  return wanted.length === 0 || wanted.some((t) => text.includes(t));
}

async function read(deps: Deps, url: string): Promise<string> {
  const res = await deps.fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
    headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' },
  });
  if (res.status >= 300 && res.status < 400) throw new Error('moved');
  if (!res.ok || !res.body) throw new Error('http_' + String(res.status));
  const decoder = new TextDecoder();
  let xml = '';
  let bytes = 0;
  for await (const chunk of res.body as ReadableStream<Uint8Array>) {
    bytes += chunk.byteLength;
    if (bytes > MAX_FEED_BYTES) throw new Error('too_large');
    xml += decoder.decode(chunk, { stream: true });
  }
  return xml + decoder.decode();
}

/** Polls the feeds the owner listed, each at most hourly. */
export async function pollFeeds(env: Env, deps: Deps, settings: Settings): Promise<void> {
  if (!settings.posts) return;
  const now = deps.now();
  const { results } = await env.DB.prepare(
    'SELECT url FROM feeds WHERE fetched_at<=? ORDER BY fetched_at LIMIT 5',
  )
    .bind(now - HOUR)
    .all<{ url: string }>();
  for (const feed of results) {
    let health = 'ok';
    try {
      const fresh = parseFeed(await read(deps, feed.url)).filter(
        (i) => i.title !== '' && (i.at === null || i.at > now - FRESH_SECONDS),
      );
      for (const item of fresh.slice(0, 10)) {
        const url = publicUrl(item.url, env.ALLOW_HTTP_LOOPBACK === 'true');
        if (url === null) continue;
        await env.DB.prepare(
          'INSERT OR IGNORE INTO stories (id,feed,url,title,summary,seen_at,state) VALUES (?,?,?,?,?,?,?)',
        )
          .bind(
            's_' + (await sha256Hex(url)).slice(0, 16),
            feed.url,
            url,
            item.title,
            item.summary,
            now,
            onTopic(item, settings.topics) ? 'open' : 'off_topic',
          )
          .run();
      }
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      health = /^(moved|too_large|http_\d+)$/.test(code) ? code : 'unreachable';
    }
    await env.DB.prepare('UPDATE feeds SET health=?,fetched_at=? WHERE url=?')
      .bind(health, now, feed.url)
      .run();
  }
}
