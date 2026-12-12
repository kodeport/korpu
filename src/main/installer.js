'use strict';
// Self-installer: the app ships as a folder (ZIP). "Quraşdır" copies it to
// %LOCALAPPDATA%\Programs\Korpu, creates shortcuts and an "Apps & features" entry (per-user, no admin).
const { shell } = require('electron');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const APP_ID = 'az.korpu.desktop';
const UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Korpu';
const installDir = () => path.join(process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local'), 'Programs', 'Korpu');
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function shortcutPaths(app) {
  return [
    path.join(app.getPath('desktop'), 'Körpü.lnk'),
    path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Körpü.lnk'),
  ];
}

function info(app) {
  const exe = process.execPath;
  const dir = path.dirname(exe);
  return { packaged: app.isPackaged, exe, dir, installDir: installDir(), installed: app.isPackaged && same(dir, installDir()) };
}

function dirSizeKB(dir) {
  let total = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else { try { total += fs.statSync(p).size; } catch { /* ignore */ } }
    }
  };
  try { walk(dir); } catch { /* ignore */ }
  return Math.round(total / 1024);
}

function reg(args) { execFileSync('reg.exe', args, { windowsHide: true, stdio: 'ignore' }); }

async function install(app, log) {
  if (!app.isPackaged) throw new Error('Quraşdırma yalnız hazır proqram versiyasında mümkündür.');
  const src = path.dirname(process.execPath);
  const dst = installDir();
  if (!same(src, dst)) {
    log(`installing ${src} -> ${dst}`);
    await fs.promises.mkdir(dst, { recursive: true });
    await fs.promises.cp(src, dst, { recursive: true, force: true });
  }
  const exe = path.join(dst, path.basename(process.execPath));
  const icon = fs.existsSync(path.join(dst, 'resources', 'korpu.ico')) ? path.join(dst, 'resources', 'korpu.ico') : exe;
  for (const lnk of shortcutPaths(app)) {
    try {
      fs.mkdirSync(path.dirname(lnk), { recursive: true });
      shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', {
        target: exe, cwd: dst, description: 'Körpü — uzaq masaüstü', icon, iconIndex: 0, appUserModelId: APP_ID,
      });
    } catch (e) { log('shortcut failed', lnk, e.message); }
  }
  try {
    const set = (name, type, data) => reg(['add', UNINSTALL_KEY, '/v', name, '/t', type, '/d', String(data), '/f']);
    set('DisplayName', 'REG_SZ', 'Körpü');
    set('DisplayVersion', 'REG_SZ', app.getVersion());
    set('Publisher', 'REG_SZ', 'Körpü');
    set('DisplayIcon', 'REG_SZ', icon);
    set('InstallLocation', 'REG_SZ', dst);
    set('UninstallString', 'REG_SZ', `"${exe}" --uninstall`);
    set('QuietUninstallString', 'REG_SZ', `"${exe}" --uninstall --quiet`);
    set('NoModify', 'REG_DWORD', 1);
    set('NoRepair', 'REG_DWORD', 1);
    set('EstimatedSize', 'REG_DWORD', dirSizeKB(dst));
  } catch (e) { log('uninstall registry failed', e.message); }
  return exe;
}

/** Removes shortcuts, autostart and the registry entry; deletes the program folder after exit. */
function uninstall(app, { removeData }, log) {
  try { app.setLoginItemSettings({ openAtLogin: false, path: process.execPath, args: ['--hidden'] }); } catch { /* ignore */ }
  for (const lnk of shortcutPaths(app)) { try { fs.rmSync(lnk, { force: true }); } catch { /* ignore */ } }
  try { reg(['delete', UNINSTALL_KEY, '/f']); } catch { /* not registered */ }
  const targets = [];
  const dir = path.dirname(process.execPath);
  if (app.isPackaged && same(dir, installDir())) targets.push(dir);
  if (removeData) targets.push(app.getPath('userData'));
  if (targets.length) {
    const rm = targets.map((t) => `rmdir /s /q "${t}"`).join(' & ');
    log('uninstall cleanup:', rm);
    spawn('cmd.exe', ['/d', '/c', `ping 127.0.0.1 -n 4 >nul & ${rm}`], { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
  }
}

module.exports = { info, install, uninstall, installDir, APP_ID };
