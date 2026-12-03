#!/usr/bin/env node
// Tiny static server for RattleChat's web/ folder (no dependencies).
//   node tools/serve.mjs [port]          → http://localhost:8801
//   node tools/serve.mjs 8811 --root _site --base /rattlechat/
//        → serves another folder under a path prefix, like GitHub Pages does (/REPO/)
// Browsers allow the microphone, the service worker and "Install app" only on HTTPS or
// localhost, so serve it like this (or from any HTTPS host); opening index.html as a
// file won't work. It listens on 127.0.0.1 only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const opt = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const ROOT = path.resolve(REPO, opt('--root') || 'web');
const BASE = ('/' + (opt('--base') || '/') + '/').replace(/\/+/g, '/'); // '/' or '/prefix/'
const PORT = Number((process.argv[2] && !process.argv[2].startsWith('--') && process.argv[2]) || process.env.PORT || 8801);
const HOST = process.env.HOST || '127.0.0.1';
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json',
};
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname + '/' === BASE) { res.writeHead(301, { location: BASE }); return res.end(); }
  if (!url.pathname.startsWith(BASE)) { res.writeHead(404); return res.end('not found'); }
  let rel = decodeURIComponent('/' + url.pathname.slice(BASE.length));
  let file = path.join(ROOT, path.normalize(rel));
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    // like GitHub Pages: /dir → /dir/, /dir/ → /dir/index.html
    if (!rel.endsWith('/')) { res.writeHead(301, { location: url.pathname + '/' }); return res.end(); }
    file = path.join(file, 'index.html');
  }
  if (!(file === ROOT || file.startsWith(ROOT + path.sep)) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, HOST, () => console.log(`RattleChat (browser): http://localhost:${PORT}${BASE === '/' ? '' : BASE}`));
