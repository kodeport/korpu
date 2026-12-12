// Builds the single-file browser viewer: build/korpu-web-viewer.html
// All CSS/JS is inlined; inline scripts are allowed by their SHA-256 hashes (no 'unsafe-inline' for scripts).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vdir = path.join(root, 'src', 'web', 'viewer');
const read = (p) => fs.readFileSync(p, 'utf8');
const pkg = JSON.parse(read(path.join(root, 'package.json')));

let html = read(path.join(vdir, 'viewer.html'));
let styles = 0, scripts = 0;
html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (_m, href) => { styles++; return `<style>\n${read(path.resolve(vdir, href))}\n</style>`; });
const hashes = [];
html = html.replace(/<script src="([^"]+)"><\/script>/g, (_m, src) => {
  scripts++;
  const js = read(path.resolve(vdir, src)).replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
  hashes.push(crypto.createHash('sha256').update(js, 'utf8').digest('base64'));
  return `<script>${js}</script>`;
});
if (!scripts || !styles) throw new Error('nothing inlined — viewer.html changed?');

const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
if (!csp) throw new Error('CSP meta not found');
const policy = csp[1].replace("script-src 'self'", `script-src ${hashes.map((h) => `'sha256-${h}'`).join(' ')}`);
html = html.replace(csp[0], `<meta http-equiv="Content-Security-Policy" content="${policy}">`);

const iconPath = path.join(root, 'build', 'icons', 'icon-32.png');
if (fs.existsSync(iconPath)) {
  html = html.replace('</title>', `</title>\n  <link rel="icon" href="data:image/png;base64,${fs.readFileSync(iconPath).toString('base64')}">`);
}
html = html.replace('<html lang="az">', `<html lang="az">\n<!-- Körpü ${pkg.version} — brauzer görüntüləyicisi. Bu faylı Edge və ya Chrome ilə açın. -->`);

fs.mkdirSync(path.join(root, 'build'), { recursive: true });
const out = path.join(root, 'build', 'korpu-web-viewer.html');
fs.writeFileSync(out, html);
console.log(`build/korpu-web-viewer.html  ${(html.length / 1024).toFixed(0)} KB  (${styles} css, ${scripts} js)`);
