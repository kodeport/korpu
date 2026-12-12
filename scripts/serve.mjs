// Dev-only static server for testing the web viewer and the test host in a browser.
// Usage: node scripts/serve.mjs [port]
//   GET  /...                      static files from the project root
//   POST /__log?name=x             append request body to dev/logs/x.log (test telemetry)
//   POST /__save?path=build/a.png  write request body under build/ (icon rendering)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] || 5173);
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};
const logDir = path.join(root, 'dev', 'logs');
fs.mkdirSync(logDir, { recursive: true });

function body(req) {
  return new Promise((resolve) => { const parts = []; req.on('data', (c) => parts.push(c)); req.on('end', () => resolve(Buffer.concat(parts))); });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Headers', '*'); res.writeHead(204); return res.end(); }
  if (req.method === 'POST' && url.pathname === '/__log') {
    const name = (url.searchParams.get('name') || 'test').replace(/[^\w-]/g, '');
    const data = await body(req);
    fs.appendFileSync(path.join(logDir, name + '.log'), `${new Date().toISOString()} ${data.toString('utf8')}\n`);
    res.writeHead(204); return res.end();
  }
  if (req.method === 'POST' && url.pathname === '/__save') {
    const rel = path.normalize(url.searchParams.get('path') || '');
    const file = path.join(root, rel);
    if (!file.startsWith(path.join(root, 'build') + path.sep)) { res.writeHead(403); return res.end('only build/'); }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, await body(req));
    res.writeHead(204); return res.end();
  }
  let p = decodeURIComponent(url.pathname);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(root, p);
  if (!file.startsWith(root) || file.includes(`${path.sep}.tools`) || file.includes(`${path.sep}node_modules${path.sep}`)) {
    res.writeHead(403); return res.end('forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}).listen(port, '127.0.0.1', () => console.log(`serving ${root} on http://localhost:${port}`));
