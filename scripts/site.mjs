import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { extname } from 'node:path';
import { proxyOwner } from './owner-proxy.mjs';

// Serves the built owner console on this computer only, and keeps the owner's
// session in an HttpOnly cookie. *.localhost needs no hosts entry.
const host = 'talkerbot.localhost:8844';
const folder = '.run/owner-ui/browser/';
const mime = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.ico': 'image/x-icon',
};
createServer(
  { key: readFileSync('.run/site.key'), cert: readFileSync('.run/site.pem') },
  (req, res) => {
    const file = req.url.split('?')[0].slice(1);
    if (req.headers.host !== host) return void res.writeHead(403).end();
    if (req.url.startsWith('/owner/'))
      return void proxyOwner(req, res, () => readFileSync('.run/owner-ui/api-origin', 'utf8'));
    if (req.method !== 'GET' || !/^[\w.-]*$/.test(file)) return void res.writeHead(403).end();
    const name = file.includes('.') ? file : 'index.html';
    try {
      const data = readFileSync(folder + name);
      res
        .writeHead(200, {
          'Content-Type': mime[extname(name)] ?? 'application/octet-stream',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy':
            "default-src 'self'; connect-src 'self' https: http://127.0.0.1:*; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
        })
        .end(data);
    } catch {
      res.writeHead(404).end();
    }
  },
).listen(8844, '127.0.0.1', () => console.log('https://' + host));
