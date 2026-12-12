// Builds the public website into build/site (Netlify, or any static host that reads _headers/_redirects):
//   index.html     home page (src/site/index.html, filled with real numbers: release sizes, hashes, code size)
//   qosul.html     the browser viewer ("Qoşul"), installable as an app (manifest)
//   paylas.html    share a screen from the browser (view only)
//   telimat.html   user guide
// Usage: node scripts/build-site.mjs [--repo owner/name] [--offline]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = (...a) => path.join(root, ...a);
const pkg = JSON.parse(fs.readFileSync(P('package.json'), 'utf8'));
const argRepo = process.argv.indexOf('--repo');
const repo = (argRepo > 0 ? process.argv[argRepo + 1] : process.env.KORPU_REPO) || 'kodeport/korpu';
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`bad --repo "${repo}"`);
const offline = process.argv.includes('--offline');

// Stable asset names, so ".../releases/latest/download/<name>" always points at the newest version.
export const ASSET = 'Korpu-win-x64.zip';
export const APK = 'Korpu-android.apk';

execFileSync(process.execPath, [P('scripts', 'build-web.mjs')], { stdio: 'inherit' });

const out = P('build', 'site');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'icons'), { recursive: true });

// ---- facts ------------------------------------------------------------------------------------
const mb = (n) => `${(n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0)} MB`;
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

async function latestRelease() {
  if (offline) return null;
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'korpu-site-build' },
      signal: AbortSignal.timeout(15000),
    });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
const rel = await latestRelease();
const asset = (name) => (rel && rel.assets || []).find((a) => a.name === name) || null;
const relVersion = rel ? String(rel.tag_name || '').replace(/^v/, '') : '';

const localZip = P('release', `Korpu-${pkg.version}-win-x64.zip`);
const zipAsset = asset(ASSET);
let zipSize = '≈150 MB', zipVersion = relVersion || pkg.version, zipHash = '';
if (zipAsset) {
  zipSize = mb(zipAsset.size);
  if (zipAsset.digest && /^sha256:/.test(zipAsset.digest)) zipHash = zipAsset.digest.slice(7);
  else if (relVersion === pkg.version && fs.existsSync(localZip) && fs.statSync(localZip).size === zipAsset.size) zipHash = sha256File(localZip);
} else if (fs.existsSync(localZip)) {
  zipSize = mb(fs.statSync(localZip).size); zipVersion = pkg.version;
}

const apkAsset = asset(APK);
let apkHash = '';
if (apkAsset && apkAsset.digest && /^sha256:/.test(apkAsset.digest)) apkHash = apkAsset.digest.slice(7);

// code size: every source file we wrote (no dependencies, no generated files)
const SRC_EXT = /\.(js|mjs|css|html|cs|ps1|kt|kts|xml)$/i;
const SKIP = /[\\/](node_modules|build|release|\.tools|\.git|\.gradle|assets[\\/]web|dev[\\/]logs)([\\/]|$)/;
let loc = 0, files = 0;
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (SKIP.test(p + (e.isDirectory() ? path.sep : ''))) continue;
    if (e.isDirectory()) walk(p);
    else if (SRC_EXT.test(e.name)) { files++; loc += fs.readFileSync(p, 'utf8').split('\n').length; }
  }
})(root);
const group = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

let commit = 'main', commitDate = new Date().toISOString().slice(0, 10);
try {
  commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  commitDate = execFileSync('git', ['log', '-1', '--format=%cs'], { cwd: root, encoding: 'utf8' }).trim();
} catch { /* not a git checkout */ }
const azDate = (iso) => { const [y, m, d] = iso.split('-'); return `${d}.${m}.${y}`; };

// ---- shared bits --------------------------------------------------------------------------------
const uiSrc = fs.readFileSync(P('src', 'web', 'ui', 'ui.js'), 'utf8');
const LOGO = uiSrc.match(/const LOGO = `([^`]+)`/)[1];
const ICON_WIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 5.1 10.4 4v7.1H3zm8.4-1.2L21 2.5v8.6h-9.6zM3 12.9h7.4V20L3 18.9zm8.4 0H21v8.6l-9.6-1.4z"/></svg>';
const ICON_ANDROID = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M17.5 9.3 19.2 6.4a.4.4 0 0 0-.7-.4l-1.7 3A10 10 0 0 0 12 8a10 10 0 0 0-4.8 1L5.5 6a.4.4 0 0 0-.7.4l1.7 2.9A8.6 8.6 0 0 0 2 16h20a8.6 8.6 0 0 0-4.5-6.7M7 13.3a1 1 0 1 1 0-2 1 1 0 0 1 0 2m10 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2"/></svg>';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const REPO_URL = `https://github.com/${repo}`;
const APK_URL = `${REPO_URL}/releases/latest/download/${APK}`;
const vars = {
  VERSION: pkg.version,
  YEAR: String(new Date().getFullYear()),
  LOGO, ICON_WIN, ICON_ANDROID,
  REPO_URL, RELEASES_URL: `${REPO_URL}/releases`,
  ZIP_URL: `${REPO_URL}/releases/latest/download/${ASSET}`,
  ZIP_SIZE: zipSize, ZIP_VERSION: zipVersion,
  ZIP_HASH: zipHash ? `<div class="hash">SHA-256 ${zipHash}</div>` : '',
  APK_SHORT: apkAsset ? `APK · ${mb(apkAsset.size)}` : 'APK · tezliklə',
  APK_META: apkAsset ? `${mb(apkAsset.size)} · v${relVersion}` : 'yığılır',
  APK_BLOCK: apkAsset
    ? `${apkHash ? `<div class="hash">SHA-256 ${apkHash}</div>` : ''}<a class="btn primary" href="${APK_URL}">${ICON_ANDROID}<span>APK-nı yüklə<small>${mb(apkAsset.size)}</small></span></a>`
    : `<div class="soon">APK GitHub Actions-da yığılır və bu buraxılışa əlavə olunacaq. Hazır olanda düymə burada görünəcək.</div><a class="btn" href="${REPO_URL}/releases">${ICON_ANDROID}<span>Buraxılışlara bax<small>GitHub</small></span></a>`,
  LOC: group(loc), FILES: group(files),
  COMMIT: esc(commit), COMMIT_DATE: azDate(commitDate),
};
const fill = (s) => s.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));

// Inline <script> blocks are allowed by their SHA-256 (no 'unsafe-inline' for scripts).
function hashScripts(html) {
  const hashes = [];
  html.replace(/<script>([\s\S]*?)<\/script>/g, (_m, js) => { hashes.push(crypto.createHash('sha256').update(js, 'utf8').digest('base64')); return ''; });
  return html.replace("script-src 'self'", `script-src ${hashes.map((h) => `'sha256-${h}'`).join(' ') || "'none'"}`);
}

// Installable viewer: manifest + icons, linked from the pages' <head>.
const PWA = '<link rel="manifest" href="/manifest.webmanifest">\n  <meta name="theme-color" content="#0e0f11">\n  <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">';
const withPwa = (html) => html.replace('</title>', `</title>\n  ${PWA}`);

// ---- pages --------------------------------------------------------------------------------------
const home = hashScripts(fill(fs.readFileSync(P('src', 'site', 'index.html'), 'utf8')));
const left = home.match(/\{\{\w+\}\}/g);
if (left) throw new Error(`unfilled placeholders: ${left.join(', ')}`);
fs.writeFileSync(path.join(out, 'index.html'), home);
fs.writeFileSync(path.join(out, 'qosul.html'), withPwa(fs.readFileSync(P('build', 'korpu-web-viewer.html'), 'utf8')));
fs.writeFileSync(path.join(out, 'paylas.html'), withPwa(fs.readFileSync(P('build', 'korpu-web-host.html'), 'utf8')));
fs.copyFileSync(P('docs', 'Təlimat.html'), path.join(out, 'telimat.html'));

for (const f of ['icon-32.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png']) {
  fs.copyFileSync(P('build', 'icons', f), path.join(out, 'icons', f));
}
fs.writeFileSync(path.join(out, 'manifest.webmanifest'), JSON.stringify({
  name: 'Körpü', short_name: 'Körpü', lang: 'az', dir: 'ltr',
  description: 'Kompüterə qoşul və idarə et — pulsuz, açıq mənbə, qeydiyyatsız.',
  start_url: '/qosul', scope: '/', display: 'standalone', orientation: 'any',
  background_color: '#0e0f11', theme_color: '#0e0f11',
  icons: [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
}, null, 2));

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
  'Cache-Control: no-cache',
];
fs.writeFileSync(path.join(out, '_headers'), `/*\n${SEC.map((l) => `  ${l}`).join('\n')}\n`);

// The viewer used to live at "/": old links (and links carrying ?code=) keep working.
fs.writeFileSync(path.join(out, '_redirects'), [
  // "!" = apply even though index.html exists at that path (Netlify skips shadowed rules otherwise)
  '/            code=:code   /qosul?code=:code   302!',
  '/index.html  code=:code   /qosul?code=:code   302!',
  '/yukle       /#yukle      301',
  '/yukle.html  /#yukle      301',
  '',
].join('\n'));
fs.writeFileSync(path.join(out, '.nojekyll'), '');

console.log(`build/site  (repo ${repo}${offline ? ', offline' : ''}; release ${rel ? rel.tag_name : '—'}; windows ${zipSize}${zipHash ? ' sha256' : ''}; android ${apkAsset ? mb(apkAsset.size) : 'yoxdur'}; ${group(loc)} sətir / ${files} fayl; ${commit})`);
for (const f of fs.readdirSync(out)) {
  const st = fs.statSync(path.join(out, f));
  console.log(`  ${f}${st.isDirectory() ? '/' : `  ${(st.size / 1024).toFixed(0)} KB`}`);
}
