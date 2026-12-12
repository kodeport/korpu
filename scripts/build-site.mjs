// Builds the public website into build/site (for GitHub Pages or any static host):
//   index.html    the browser viewer ("Qoşul")
//   yukle.html    download page (Windows app, latest GitHub release)
//   telimat.html  user guide
// Usage: node scripts/build-site.mjs [--repo owner/name]   (or env KORPU_REPO)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const argRepo = process.argv.indexOf('--repo');
const repo = (argRepo > 0 ? process.argv[argRepo + 1] : process.env.KORPU_REPO) || 'OWNER/korpu';
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`bad --repo "${repo}"`);

// Stable asset name, so ".../releases/latest/download/<name>" always points at the newest version.
export const ASSET = 'Korpu-win-x64.zip';

execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web.mjs')], { stdio: 'inherit' });

const out = path.join(root, 'build', 'site');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const dataUrl = (p) => (fs.existsSync(p) ? `data:image/png;base64,${fs.readFileSync(p).toString('base64')}` : '');
const icons = path.join(root, 'build', 'icons');
const zip = path.join(root, 'release', `Korpu-${pkg.version}-win-x64.zip`);
const size = fs.existsSync(zip) ? `${Math.round(fs.statSync(zip).size / 1048576)} MB` : '≈150 MB';

const vars = {
  VERSION: pkg.version,
  SIZE: size,
  REPO_URL: `https://github.com/${repo}`,
  RELEASES_URL: `https://github.com/${repo}/releases`,
  ZIP_URL: `https://github.com/${repo}/releases/latest/download/${ASSET}`,
  ICON32: dataUrl(path.join(icons, 'icon-32.png')),
  ICON64: dataUrl(path.join(icons, 'icon-64.png')) || dataUrl(path.join(icons, 'icon-256.png')),
};
const fill = (s) => s.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));

fs.copyFileSync(path.join(root, 'build', 'korpu-web-viewer.html'), path.join(out, 'index.html'));
fs.copyFileSync(path.join(root, 'build', 'korpu-web-host.html'), path.join(out, 'paylas.html'));

// HTTP security headers (Netlify `_headers`). The pages carry their own script-hash CSP in a <meta>;
// these add what a <meta> cannot: no framing (clickjacking), HTTPS-only, no referrer, locked-down browser features.
const SEC = [
  "Content-Security-Policy: frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
  'Strict-Transport-Security: max-age=63072000; includeSubDomains; preload',
  'X-Content-Type-Options: nosniff',
  'X-Frame-Options: DENY',
  'Referrer-Policy: no-referrer',
  'Cross-Origin-Opener-Policy: same-origin',
  'Cross-Origin-Resource-Policy: same-origin',
  'Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=(self), fullscreen=(self), screen-wake-lock=(self)',
];
const noStore = ['Cache-Control: no-cache'];
fs.writeFileSync(path.join(out, '_headers'), `/*\n${[...SEC, ...noStore].map((l) => `  ${l}`).join('\n')}\n`);
fs.writeFileSync(path.join(out, 'yukle.html'), fill(fs.readFileSync(path.join(root, 'src', 'site', 'yukle.html'), 'utf8')));
fs.copyFileSync(path.join(root, 'docs', 'Təlimat.html'), path.join(out, 'telimat.html'));
fs.writeFileSync(path.join(out, '.nojekyll'), '');

const left = fs.readFileSync(path.join(out, 'yukle.html'), 'utf8').match(/\{\{\w+\}\}/g);
if (left) throw new Error(`unfilled placeholders: ${left.join(', ')}`);
console.log(`build/site  (repo ${repo}, ${size})`);
for (const f of fs.readdirSync(out)) console.log(`  ${f}  ${(fs.statSync(path.join(out, f)).size / 1024).toFixed(0)} KB`);
