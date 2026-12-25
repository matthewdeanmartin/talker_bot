import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { base } from './build.mjs';

const port = 4174;
const mime = {
  svg: 'image/svg+xml',
  css: 'text/css',
  html: 'text/html',
  xml: 'application/xml',
  txt: 'text/plain',
  js: 'text/javascript',
};
createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/' && base.pathname !== '/')
    return res.writeHead(302, { Location: base.pathname }).end();
  const file = path.slice(base.pathname.length) + (path.endsWith('/') ? 'index.html' : '');
  if (!path.startsWith(base.pathname) || !/^([\w-]+\/)*[\w.-]+\.\w+$/.test(file))
    return res.writeHead(404).end();
  try {
    const data = await readFile('web/dist/' + file);
    const type = mime[file.split('.').at(-1)] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}${base.pathname}`));
