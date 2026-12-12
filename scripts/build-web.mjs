// Builds the single-file browser pages:
//   build/korpu-web-viewer.html   "Qoşul"  (connect to a computer)
//   build/korpu-web-host.html     "Paylaş" (share a screen from the browser, view-only)
// All CSS/JS is inlined; inline scripts are allowed by their SHA-256 hashes (no 'unsafe-inline' for scripts).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(p, 'utf8');
const pkg = JSON.parse(read(path.join(root, 'package.json')));
const iconPath = path.join(root, 'build', 'icons', 'icon-32.png');

function bundle({ dir, page, out, note }) {
  const pdir = path.join(root, 'src', 'web', dir);
  let html = read(path.join(pdir, page));
  let styles = 0, scripts = 0;
  html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (_m, href) => { styles++; return `<style>\n${read(path.resolve(pdir, href))}\n</style>`; });
  const hashes = [];
  html = html.replace(/<script src="([^"]+)"><\/script>/g, (_m, src) => {
    scripts++;
    const js = read(path.resolve(pdir, src)).replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
    hashes.push(crypto.createHash('sha256').update(js, 'utf8').digest('base64'));
    return `<script>${js}</script>`;
  });
  if (!scripts || !styles) throw new Error(`nothing inlined — ${page} changed?`);

  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  if (!csp) throw new Error(`CSP meta not found in ${page}`);
  const policy = csp[1].replace("script-src 'self'", `script-src ${hashes.map((h) => `'sha256-${h}'`).join(' ')}`);
  html = html.replace(csp[0], `<meta http-equiv="Content-Security-Policy" content="${policy}">`);

  if (fs.existsSync(iconPath)) {
    html = html.replace('</title>', `</title>\n  <link rel="icon" href="data:image/png;base64,${fs.readFileSync(iconPath).toString('base64')}">`);
  }
  html = html.replace('<html lang="az">', `<html lang="az">\n<!-- Körpü ${pkg.version} — ${note} -->`);

  fs.mkdirSync(path.join(root, 'build'), { recursive: true });
  fs.writeFileSync(path.join(root, 'build', out), html);
  console.log(`build/${out}  ${(html.length / 1024).toFixed(0)} KB  (${styles} css, ${scripts} js)`);
}

bundle({ dir: 'viewer', page: 'viewer.html', out: 'korpu-web-viewer.html', note: 'brauzer görüntüləyicisi. Bu faylı Edge və ya Chrome ilə açın.' });
bundle({ dir: 'host', page: 'host.html', out: 'korpu-web-host.html', note: 'brauzerdən ekran paylaşma (yalnız baxış).' });
