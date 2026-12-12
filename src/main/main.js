'use strict';
// Körpü — Electron main process: windows, tray, settings, screen sources, input injection, files.
const {
  app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, screen, desktopCapturer, session, protocol, net,
  shell, clipboard, powerSaveBlocker, Notification, dialog,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { spawn, execFile } = require('child_process');

const log = require('./log');
const Config = require('./config');
const Injector = require('./injector');
const keymap = require('./keymap');
const FileStore = require('./filestore');
const installer = require('./installer');
const agentLib = require('./agent');

const SRC = path.join(__dirname, '..');
const APP_ROOT = path.join(SRC, '..');
const PRELOAD = path.join(__dirname, 'preload.js');
const argv = process.argv.slice(1);
const hasFlag = (f) => argv.includes(f);
const argValue = (n) => { const a = argv.find((x) => x.startsWith(n + '=')); return a ? a.slice(n.length + 1) : null; };
const PROFILE = (argValue('--profile') || '').replace(/[^\w-]/g, '');
if (PROFILE) app.setPath('userData', path.join(app.getPath('appData'), `Korpu-${PROFILE}`));
log.init(path.join(app.getPath('userData'), 'logs'));

// Low-latency / background-friendly Chromium settings (host keeps streaming while minimized to tray).
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('force_high_performance_gpu');

protocol.registerSchemesAsPrivileged([{
  scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
}]);

let config;
let injector;
let fileStore;
let mainWin = null;
let tray = null;
let quitting = false;
let isAdmin = false;
let hostState = { status: 'off', sessions: [] };
const sessionParams = new Map();
const displayRects = new Map();
const blockers = { app: null, display: null };
let pendingCaptureDisplay = null;
let agent = null;                 // optional SYSTEM agent ("Tam rejim")
let secureDisplay = null;         // display shown while the secure desktop is up
let lastSecure = '';

const digits = (s) => String(s == null ? '' : s).replace(/\D+/g, '');
const fmtCode = (c) => digits(c).replace(/(\d{3})(?=\d)/g, '$1 ');
const clamp01 = (v) => (Number.isFinite(+v) ? Math.min(1, Math.max(0, +v)) : 0);
const int = (v, lim = 100000) => (Number.isFinite(+v) ? Math.max(-lim, Math.min(lim, Math.round(+v))) : 0);
const asset = (name) => path.join(SRC, 'assets', name);
const fromApp = (e) => { try { return (e.senderFrame ? e.senderFrame.url : e.sender.getURL()).startsWith('app://korpu/'); } catch { return false; } };
const fromMain = (e) => mainWin && e.sender === mainWin.webContents;

function appIcon() { const p = asset('icon-256.png'); return fs.existsSync(p) ? nativeImage.createFromPath(p) : undefined; }
function trayImage(active) {
  const p = asset(active ? 'tray-active.png' : 'tray.png');
  return fs.existsSync(p) ? nativeImage.createFromPath(p) : nativeImage.createEmpty();
}
function receiveDir() { return path.join(app.getPath('downloads'), 'Körpü'); }

// ---------------------------------------------------------------------------------------------------
if (hasFlag('--uninstall')) {
  app.whenReady().then(runUninstall);
} else if (!PROFILE && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, args) => { if (!args.includes('--hidden')) showMain(); });
  app.whenReady().then(init).catch((e) => { log('init failed', e); dialog.showErrorBox('Körpü', String(e && e.stack || e)); app.quit(); });
}

async function init() {
  log(`Körpü ${app.getVersion()} starting (electron ${process.versions.electron}, chrome ${process.versions.chrome}) args=${argv.join(' ')}`);
  app.setAppUserModelId(installer.APP_ID);
  Menu.setApplicationMenu(null);
  protocol.handle('app', handleAppProtocol);
  config = new Config(app.getPath('userData'));
  fileStore = new FileStore(receiveDir);
  injector = new Injector({ csPath: path.join(__dirname, 'injector.cs'), log });
  agent = new agentLib.AgentClient({ log });
  injector.on('ready', () => agent.start(injector.session));
  injector.on('desktop', pushSecure);
  injector.on('elevated', pushSecure);
  agent.on('desktop', pushSecure);
  agent.on('state', (up) => {
    // Hand input over cleanly between the two paths.
    try { (up ? injector : agent).releaseAll(); } catch { /* ignore */ }
    if (up) { const r = secureRect(); if (r) agent.setCapture(r); }
    pushSecure();
    sendMain('agent:changed');
  });
  agent.on('frame', (w, h, b64) => {
    if (mainWin && !mainWin.isDestroyed() && secureOn()) mainWin.webContents.send('secure:frame', w, h, Buffer.from(b64, 'base64'));
  });
  injector.start();
  detectAdmin();
  setupPermissions();
  setupIpc();
  refreshDisplays();
  screen.on('display-added', refreshDisplays);
  screen.on('display-removed', refreshDisplays);
  screen.on('display-metrics-changed', refreshDisplays);
  createTray();
  createMainWindow(hasFlag('--hidden'));
  applyAutostart();
  updatePower();
}

app.on('window-all-closed', () => { /* keep running in the tray */ });
app.on('before-quit', () => { quitting = true; if (injector) injector.stop(); if (agent) agent.stop(); });

function handleAppProtocol(req) {
  const u = new URL(req.url);
  const rel = path.normalize(decodeURIComponent(u.pathname)).replace(/^[\\/]+/, '');
  const file = path.join(SRC, rel);
  if (!file.startsWith(SRC + path.sep)) return new Response('forbidden', { status: 403 });
  return net.fetch(pathToFileURL(file).toString());
}

function setupPermissions() {
  const allowed = new Set(['media', 'display-capture', 'fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-read', 'clipboard-sanitized-write', 'notifications']);
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const url = (details && details.requestingUrl) || (wc && wc.getURL()) || '';
    callback(allowed.has(permission) && url.startsWith('app://korpu/'));
  });
  ses.setPermissionCheckHandler((_wc, permission, origin) => allowed.has(permission) && String(origin || '').startsWith('app://korpu'));
  // Fallback path for getDisplayMedia(): pick the requested monitor, include system audio.
  ses.setDisplayMediaRequestHandler(async (req, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      const src = sources.find((s) => s.display_id && s.display_id === pendingCaptureDisplay) || sources[0];
      if (!src) return callback(null);
      const grant = { video: src };
      if (req.audioRequested) grant.audio = 'loopback';
      callback(grant);
    } catch (e) { log('display media handler', e); callback(null); }
  });
}

function detectAdmin() {
  execFile('net', ['session'], { windowsHide: true }, (err) => { isAdmin = !err; log(`admin=${isAdmin}`); pushSecure(); });
}

// ---- windows -----------------------------------------------------------------------------------------
function createMainWindow(hidden) {
  mainWin = new BrowserWindow({
    width: 1120, height: 740, minWidth: 940, minHeight: 640, show: false, title: 'Körpü',
    backgroundColor: '#0e0f11', icon: appIcon(),
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#0b0c0e', symbolColor: '#a8a39a', height: 40 },
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false },
  });
  guardContents(mainWin.webContents, 'main');
  mainWin.loadURL('app://korpu/app/index.html');
  mainWin.once('ready-to-show', () => { if (!hidden) mainWin.show(); });
  mainWin.on('close', (e) => {
    if (!quitting && config.data.closeToTray) {
      e.preventDefault();
      mainWin.hide();
      if (!config.data.trayHintShown) {
        config.patch({ trayHintShown: true });
        notify('Körpü arxa fonda işləyir', 'Paylaşım aktiv qalır. Bərpa etmək üçün tray ikonuna klikləyin.');
      }
    }
  });
  mainWin.on('closed', () => { mainWin = null; if (!quitting) { quitting = true; app.quit(); } });
}

function showMain() {
  if (!mainWin) return;
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
}

function guardContents(wc, tag) {
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => { if (!url.startsWith('app://korpu/')) e.preventDefault(); });
  wc.on('console-message', (e, level, message) => {
    const lvl = typeof level === 'number' ? level : (e && e.level);
    const msg = message !== undefined ? message : (e && e.message);
    if (lvl === 2 || lvl === 3 || lvl === 'warning' || lvl === 'error') log(`[${tag}] ${msg}`);
  });
  wc.on('render-process-gone', (_e, d) => log(`[${tag}] renderer gone: ${d.reason}`));
}

function openSession(p) {
  const code = digits(p && p.code);
  if (code.length < 6) return { error: 'bad-code' };
  if (code === config.data.deviceCode) return { error: 'self' };
  let password = String((p && p.password) || '');
  if (!password && p && p.useSaved) password = config.recentPassword(code);
  config.upsertRecent({ code, name: p && p.label, password, savePassword: p && p.remember ? true : undefined });
  const recent = config.recentList().find((r) => r.code === code);
  const wa = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: Math.min(1700, Math.round(wa.width * 0.86)), height: Math.min(1050, Math.round(wa.height * 0.86)),
    minWidth: 640, minHeight: 420, show: false, title: 'Körpü', backgroundColor: '#05070b', icon: appIcon(),
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#0b0c0e', symbolColor: '#a8a39a', height: 40 },
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false },
  });
  const id = win.webContents.id;
  sessionParams.set(id, {
    code, password, label: (recent && recent.name) || '', viewerName: config.data.deviceName,
    viewer: config.data.viewer, network: config.data.network,
  });
  guardContents(win.webContents, 'session');
  win.loadURL('app://korpu/web/viewer/viewer.html?mode=app');
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => sessionParams.delete(id));
  return { ok: true };
}

// ---- tray / power ------------------------------------------------------------------------------------
function createTray() {
  tray = new Tray(trayImage(false));
  tray.on('click', showMain);
  tray.on('double-click', showMain);
  updateTray();
}

function updateTray() {
  if (!tray) return;
  const active = (hostState.sessions || []).filter((s) => s.state === 'active');
  const hosting = !!config.data.hosting;
  const statusText = !hosting ? 'Paylaşım deaktivdir' : hostState.status === 'open' ? 'Hazırdır' : 'Serverə qoşulur…';
  tray.setImage(trayImage(active.length > 0));
  tray.setToolTip(`Körpü — ${fmtCode(config.data.deviceCode)}\n${active.length ? `${active.length} aktiv qoşulma` : statusText}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Körpü-nü aç', click: showMain },
    { label: `Kod: ${fmtCode(config.data.deviceCode)}`, enabled: false },
    { label: 'Kodu kopyala', click: () => clipboard.writeText(config.data.deviceCode) },
    { type: 'separator' },
    { label: 'Paylaşım aktivdir', type: 'checkbox', checked: hosting, click: (mi) => setHosting(mi.checked) },
    { label: active.length ? `Aktiv qoşulmalar: ${active.map((s) => s.name).join(', ')}` : statusText, enabled: false },
    { label: 'Bütün qoşulmaları kəs', enabled: active.length > 0, click: () => sendMain('host:kick-all') },
    { type: 'separator' },
    { label: 'Çıxış', click: () => { quitting = true; app.quit(); } },
  ]));
}

function setHosting(on) {
  config.patch({ hosting: !!on });
  sendMain('cfg:changed', config.public());
  updateTray();
  updatePower();
}

function updatePower() {
  const toggle = (key, type, want) => {
    if (want && blockers[key] == null) blockers[key] = powerSaveBlocker.start(type);
    else if (!want && blockers[key] != null) { powerSaveBlocker.stop(blockers[key]); blockers[key] = null; }
  };
  toggle('app', 'prevent-app-suspension', !!(config.data.hosting && config.data.keepAwake));
  toggle('display', 'prevent-display-sleep', (hostState.sessions || []).some((s) => s.state === 'active'));
}

function applyAutostart() {
  if (!app.isPackaged) return;
  try { app.setLoginItemSettings({ openAtLogin: !!config.data.autostart, path: process.execPath, args: ['--hidden'] }); } catch (e) { log('autostart', e); }
}

function notify(title, body, onClick) {
  try {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, icon: appIcon(), silent: false });
    if (onClick) n.on('click', onClick);
    n.show();
  } catch (e) { log('notify', e.message); }
}

function sendMain(channel, ...args) { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(channel, ...args); }

// ---- displays & input ----------------------------------------------------------------------------------
async function listDisplays() {
  const ds = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  let sources = [];
  try { sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }); } catch (e) { log('getSources', e.message); }
  displayRects.clear();
  return ds.map((d, i) => {
    const r = screen.dipToScreenRect(null, d.bounds);
    displayRects.set(String(d.id), r);
    const src = sources.find((s) => s.display_id && s.display_id === String(d.id)) || sources[i] || null;
    return {
      id: String(d.id), name: `Monitor ${i + 1}`, primary: d.id === primary.id, width: r.width, height: r.height, x: r.x, y: r.y,
      scale: d.scaleFactor, hz: Math.round(d.displayFrequency || 0), sourceId: src ? src.id : null,
    };
  });
}
function refreshDisplays() { listDisplays().catch((e) => log('displays', e)); }

// ---- secure desktop (UAC prompt, lock screen) -------------------------------------------------------
const agentUp = () => !!(agent && agent.ready);
function currentDesktop() { return agentUp() ? agent.desktop : ((injector && injector.desktop) || 'Default'); }
function secureOn() { return currentDesktop() !== 'Default'; }
function secureRect() { return displayRects.get(String(secureDisplay)) || displayRects.values().next().value || null; }
function secureState() {
  return {
    on: secureOn(), desktop: currentDesktop(), agent: agentUp(),
    // Without the agent (or admin rights) input cannot reach an elevated foreground window.
    elevated: !agentUp() && !isAdmin && !!(injector && injector.elevatedFg) && !secureOn(),
  };
}
function pushSecure() {
  const st = secureState();
  const key = JSON.stringify(st);
  if (key === lastSecure) return;
  lastSecure = key;
  log(`secure state: ${key}`);
  sendMain('secure:state', st);
}

function handleInput(a, displayId) {
  if (!Array.isArray(a) || !injector) return;
  // The SYSTEM agent also reaches elevated windows and the secure desktop; otherwise the user-level injector.
  const inj = agentUp() ? agent : injector;
  let r = displayRects.get(String(displayId));
  if (!r) r = displayRects.values().next().value;
  const px = (v) => r.x + clamp01(v) * (r.width - 1);
  const py = (v) => r.y + clamp01(v) * (r.height - 1);
  switch (a[0]) {
    case 'm': if (r) inj.move(px(a[1]), py(a[2])); break;
    case 'r': inj.rel(int(a[1], 5000), int(a[2], 5000)); break;
    case 'b':
      if (r && a.length >= 5) inj.move(px(a[3]), py(a[4]));
      inj.button(int(a[1], 4), !!a[2]);
      break;
    case 'w': if (a[2]) inj.wheel(int(a[2], 12000)); if (a[1]) inj.hwheel(int(a[1], 12000)); break;
    case 'k': {
      const k = keymap.lookup(a[1]);
      if (!k) break;
      if (Array.isArray(k)) inj.scan(k[0], k[1], !!a[2]); else inj.vk(k.vk, !!a[2]);
      break;
    }
    case 'u': inj.releaseAll(); break;
    default: break;
  }
}

async function agentStatus() {
  const inst = await agentLib.installedInfo();
  const same = !!(inst.clientPath && path.resolve(inst.clientPath).toLowerCase() === path.resolve(process.execPath).toLowerCase());
  return {
    installed: !!inst.installed, connected: agentUp(), forThisApp: same, outdated: !!(inst.installed && inst.version !== agentLib.AGENT_VERSION),
    session: injector && injector.session, desktop: currentDesktop(), log: path.join(agentLib.TASK_DIR, 'agent.log'),
  };
}

async function agentSetup(action) {
  const r = await agentLib.runSetup(action, { srcDir: __dirname, clientPath: process.execPath, tmpDir: app.getPath('temp'), log });
  if (r.ok && action === 'install') {
    // The supervisor starts the agent within a few seconds; give the pipe a moment to appear.
    for (let i = 0; i < 40 && !agentUp(); i++) await new Promise((res) => setTimeout(res, 250));
  }
  sendMain('agent:changed');
  return Object.assign(r, { status: await agentStatus() });
}

// ---- IPC -------------------------------------------------------------------------------------------------
function setupIpc() {
  const handle = (ch, fn) => ipcMain.handle(ch, (e, ...a) => { if (!fromApp(e)) throw new Error('forbidden'); return fn(e, ...a); });

  handle('cfg:get', () => Object.assign(config.public(), { secretsReady: true }));
  handle('cfg:set', (_e, patch) => {
    const before = { autostart: config.data.autostart, hosting: config.data.hosting, keepAwake: config.data.keepAwake };
    const pub = config.patch(patch);
    if (before.autostart !== config.data.autostart) applyAutostart();
    if (before.hosting !== config.data.hosting || before.keepAwake !== config.data.keepAwake) { updatePower(); updateTray(); }
    return pub;
  });
  handle('host:creds', (e) => {
    if (!fromMain(e)) throw new Error('forbidden');
    return { code: config.data.deviceCode, token: config.data.signalToken, password: config.getHostPassword() };
  });
  handle('host:password:set', (e, pw) => { if (!fromMain(e)) throw new Error('forbidden'); return config.setHostPassword(pw); });
  handle('host:password:new', (e) => { if (!fromMain(e)) throw new Error('forbidden'); return config.regeneratePassword(); });
  ipcMain.on('host:state', (e, st) => {
    if (!fromMain(e) || !st) return;
    const prevActive = new Set((hostState.sessions || []).filter((s) => s.state === 'active').map((s) => s.sid));
    hostState = { status: String(st.status || 'off'), sessions: Array.isArray(st.sessions) ? st.sessions : [] };
    for (const s of hostState.sessions) {
      if (s.state === 'active' && !prevActive.has(s.sid) && config.data.notifyOnConnect) notify('Uzaq qoşulma', `${s.name} bu kompüterə qoşuldu`, showMain);
    }
    updateTray();
    updatePower();
  });
  handle('host:show', () => showMain());

  handle('displays:list', () => listDisplays());
  handle('capture:prepare', (_e, id) => { pendingCaptureDisplay = String(id); return true; });
  ipcMain.on('input', (e, a, displayId) => { if (fromMain(e)) handleInput(a, displayId); });
  ipcMain.on('input:release', (e) => { if (fromMain(e) && injector) { injector.releaseAll(); if (agentUp()) agent.releaseAll(); } });
  handle('input:status', () => ({ ready: !!(injector && injector.ready), info: injector && injector.info, agent: agentUp() }));
  ipcMain.on('secure:display', (e, id) => {
    if (!fromMain(e)) return;
    secureDisplay = String(id);
    const r = secureRect();
    if (r && agentUp()) agent.setCapture(r);
  });
  handle('secure:state', () => secureState());
  handle('agent:status', () => agentStatus());
  handle('agent:install', (e) => { if (!fromMain(e)) throw new Error('forbidden'); return agentSetup('install'); });
  handle('agent:uninstall', (e) => { if (!fromMain(e)) throw new Error('forbidden'); return agentSetup('uninstall'); });

  handle('clip:read', () => clipboard.readText());
  ipcMain.on('clip:write', (e, t) => { if (fromApp(e) && typeof t === 'string') clipboard.writeText(t); });

  handle('file:begin', (_e, meta) => fileStore.begin(meta));
  ipcMain.on('file:chunk', (e, id, data) => { if (fromApp(e)) fileStore.chunk(id, data); });
  handle('file:end', async (_e, id) => {
    const r = await fileStore.end(id);
    notify('Fayl qəbul edildi', `${r.name} — Yükləmələr\\Körpü qovluğunda`, () => shell.showItemInFolder(r.path));
    return { name: r.name, size: r.size };
  });
  ipcMain.on('file:abort', (e, id) => { if (fromApp(e)) fileStore.abort(id); });
  handle('files:open-dir', () => { fs.mkdirSync(receiveDir(), { recursive: true }); return shell.openPath(receiveDir()); });

  handle('session:open', (_e, p) => openSession(p));
  handle('session:params', (e) => sessionParams.get(e.sender.id) || null);
  handle('recent:connected', (_e, code, hostName) => { config.upsertRecent({ code, name: hostName && !config.recentList().find((r) => r.code === digits(code) && r.name) ? hostName : undefined }); sendMain('cfg:changed', config.public()); });
  handle('recent:rename', (_e, code, name) => { config.renameRecent(code, name); return config.recentList(); });
  handle('recent:remove', (_e, code) => { config.removeRecent(code); return config.recentList(); });
  handle('recent:forget-password', (_e, code) => { config.upsertRecent({ code, savePassword: false }); return config.recentList(); });

  handle('app:info', () => Object.assign(installer.info(app), {
    version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, admin: isAdmin,
    receiveDir: receiveDir(), logFile: log.file(), injector: !!(injector && injector.ready), profile: PROFILE || null,
  }));
  handle('app:install', async () => {
    const exe = await installer.install(app, log);
    if (path.resolve(exe).toLowerCase() !== path.resolve(process.execPath).toLowerCase()) {
      app.relaunch({ execPath: exe, args: [] });
      quitting = true;
      setTimeout(() => app.quit(), 200);
    } else {
      applyAutostart();
    }
    return { exe };
  });
  handle('app:uninstall', async () => {
    const r = await dialog.showMessageBox(mainWin, {
      type: 'question', buttons: ['Sil', 'Ləğv et'], defaultId: 1, cancelId: 1, title: 'Körpü-nü sil',
      message: 'Körpü bu kompüterdən silinsin?', detail: 'Qısayollar, avtomatik başlatma və proqram qovluğu silinəcək.',
      checkboxLabel: 'Parametrləri və saxlanmış qoşulmaları da sil', checkboxChecked: false,
    });
    if (r.response !== 0) return false;
    if ((await agentLib.installedInfo()).installed) await agentSetup('uninstall');
    installer.uninstall(app, { removeData: r.checkboxChecked }, log);
    quitting = true;
    setTimeout(() => app.quit(), 200);
    return true;
  });
  handle('app:relaunch-admin', () => {
    const exe = process.execPath.replace(/'/g, "''");
    const args = app.isPackaged ? '' : ` -ArgumentList '"${APP_ROOT.replace(/'/g, "''")}"'`;
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', `Start-Sleep -Milliseconds 1200; Start-Process -FilePath '${exe}'${args} -Verb RunAs`], { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
    quitting = true;
    setTimeout(() => app.quit(), 150);
    return true;
  });
  handle('app:open-logs', () => shell.openPath(path.dirname(log.file() || app.getPath('userData'))));
  handle('app:export-viewer', async () => {
    const src = path.join(APP_ROOT, 'korpu-web-viewer.html');
    if (!fs.existsSync(src)) throw new Error('Veb-görüntüləyici faylı tapılmadı');
    const r = await dialog.showSaveDialog(mainWin, { title: 'Brauzer görüntüləyicisini saxla', defaultPath: path.join(app.getPath('desktop'), 'Körpü Web Viewer.html'), filters: [{ name: 'HTML', extensions: ['html'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.copyFileSync(src, r.filePath);
    shell.showItemInFolder(r.filePath);
    return r.filePath;
  });
  handle('app:open-external', (_e, url) => { if (/^https:\/\//.test(String(url))) shell.openExternal(String(url)); });
}

// ---- uninstall entry point ---------------------------------------------------------------------------
async function runUninstall() {
  const quiet = hasFlag('--quiet');
  let removeData = false;
  if (!quiet) {
    const r = await dialog.showMessageBox({
      type: 'question', buttons: ['Sil', 'Ləğv et'], defaultId: 1, cancelId: 1, title: 'Körpü-nü sil',
      message: 'Körpü bu kompüterdən silinsin?', detail: 'İşləyən Körpü pəncərəsi varsa, əvvəlcə tray menyusundan "Çıxış" edin.',
      checkboxLabel: 'Parametrləri və saxlanmış qoşulmaları da sil', checkboxChecked: false,
    });
    if (r.response !== 0) { app.quit(); return; }
    removeData = r.checkboxChecked;
  }
  installer.uninstall(app, { removeData }, log);
  app.quit();
}
