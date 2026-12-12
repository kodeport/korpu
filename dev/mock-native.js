/* DEV ONLY — a stand-in for the Electron preload bridge (window.korpuNative) so the main window can run
 * in a normal browser at http://localhost. Screen capture is an animated canvas, input/clipboard/files
 * are logged to dev/logs/<name>.log through the dev server. Never shipped. */
(function () {
  'use strict';
  const q = new URLSearchParams(location.search);
  const LOG_NAME = q.get('log') || 'apphost';
  const LS = 'korpu.mock.' + (q.get('mockcode') || 'default');
  const log = (...a) => { const line = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '); console.log('[mock]', line); fetch(`/__log?name=${LOG_NAME}`, { method: 'POST', body: line }).catch(() => {}); };
  const rnd = (n) => { let s = String(1 + Math.floor(Math.random() * 9)); while (s.length < n) s += Math.floor(Math.random() * 10); return s; };
  const defaults = () => ({
    deviceCode: q.get('mockcode') || rnd(9), signalToken: 'mock' + Math.random().toString(16).slice(2), password: q.get('mockpw') || 'mock' + rnd(4),
    deviceName: q.get('mockname') || 'DESKTOP-OYUN', hosting: true, autostart: true, keepAwake: true, allowApproval: true, closeToTray: true,
    shareAudio: true, notifyOnConnect: true,
    viewer: { preset: 'balanced', codec: 'h264', fps: 0, res: '', kbps: 0, audio: true, clipboard: true, localCursor: 'dot' },
    network: { signal: { host: '0.peerjs.com', port: 443, secure: true, path: '/', key: 'peerjs' }, turn: { url: '', username: '', credential: '' } },
    recent: [{ code: '900000001', name: 'Test Host PC', last: Date.now() - 3600e3, hasPassword: true }],
  });
  let cfg;
  try { cfg = Object.assign(defaults(), JSON.parse(localStorage.getItem(LS) || 'null') || {}); } catch { cfg = defaults(); }
  if (q.get('mockcode')) { cfg.deviceCode = q.get('mockcode'); if (q.get('mockpw')) cfg.password = q.get('mockpw'); }
  const save = () => localStorage.setItem(LS, JSON.stringify(cfg));
  save();
  const pub = () => { const c = JSON.parse(JSON.stringify(cfg)); delete c.password; delete c.signalToken; return c; };
  const merge = (a, b) => { for (const k of Object.keys(b)) a[k] = a[k] && typeof a[k] === 'object' && !Array.isArray(a[k]) && b[k] && typeof b[k] === 'object' ? merge(Object.assign({}, a[k]), b[k]) : b[k]; return a; };
  const listeners = {};
  let clip = 'mock host clipboard';
  let fileSeq = 0;
  const files = new Map();

  // getDisplayMedia → animated canvas (no permission prompt)
  function canvasStream(fps) {
    const c = document.createElement('canvas'); c.width = 1920; c.height = 1080;
    const g = c.getContext('2d');
    let f = 0;
    const draw = () => {
      f++;
      const t = performance.now() / 1000;
      g.fillStyle = '#101826'; g.fillRect(0, 0, 1920, 1080);
      g.fillStyle = '#5b8cff'; g.beginPath(); g.arc(960 + Math.cos(t) * 600, 540 + Math.sin(t * 1.3) * 300, 70, 0, 7); g.fill();
      g.fillStyle = '#e8ecf4'; g.font = '600 64px Segoe UI'; g.fillText('Körpü app host (mock)', 80, 140);
      g.font = '40px Consolas'; g.fillText(`frame ${f}   ${new Date().toLocaleTimeString()}`, 80, 210);
    };
    setInterval(draw, 1000 / 60);
    draw();
    return c.captureStream(fps || 60);
  }
  if (navigator.mediaDevices) navigator.mediaDevices.getDisplayMedia = async (o) => { log('getDisplayMedia', o); return canvasStream(o && o.video && o.video.frameRate && o.video.frameRate.max); };

  window.korpuNative = {
    isElectron: false, mock: true,
    getConfig: async () => pub(),
    setConfig: async (p) => { merge(cfg, p || {}); save(); log('setConfig', p); return pub(); },
    hostCreds: async () => ({ code: cfg.deviceCode, token: cfg.signalToken, password: cfg.password }),
    setHostPassword: async (pw) => { pw = String(pw).trim(); if (pw.length < 4) throw new Error('Şifrə 4–64 simvol olmalıdır'); cfg.password = pw; save(); return pw; },
    newHostPassword: async () => { cfg.password = Math.random().toString(36).slice(2, 10); save(); return cfg.password; },
    hostState: (st) => log('hostState', st.status, (st.sessions || []).map((s) => `${s.name}:${s.state}`).join(',')),
    showMain: async () => log('showMain'),
    listDisplays: async () => [
      { id: '1', name: 'Monitor 1', primary: true, width: 2560, height: 1440, x: 0, y: 0, scale: 1, hz: 210, sourceId: null },
      { id: '2', name: 'Monitor 2', primary: false, width: 1920, height: 1080, x: 2560, y: 0, scale: 1, hz: 60, sourceId: null },
    ],
    prepareCapture: async (id) => { log('prepareCapture', id); return true; },
    input: (a, d) => { if (a[0] !== 'm' || Math.random() < 0.05) log('input', a, 'd=' + d); },
    inputRelease: () => log('inputRelease'),
    inputStatus: async () => ({ ready: true, info: 'mock', agent: mockAgent.connected }),
    clipboardRead: async () => clip,
    clipboardWrite: (t) => { clip = t; log('clipboardWrite', t); },
    fileBegin: async (meta) => { const id = ++fileSeq; files.set(id, { meta, got: 0 }); log('fileBegin', meta); return id; },
    fileChunk: (id, u8) => { const f = files.get(id); if (f) f.got += u8.byteLength; },
    fileEnd: async (id) => { const f = files.get(id); files.delete(id); log('fileEnd', f.meta.name, f.got); return { name: f.meta.name, size: f.got }; },
    fileAbort: (id) => { files.delete(id); log('fileAbort', id); },
    openFilesDir: async () => log('openFilesDir'),
    openSession: async (p) => {
      log('openSession', Object.assign({}, p, { password: p.password ? '***' : '' }));
      const code = String(p.code || '').replace(/\D/g, '');
      if (code.length < 6) return { error: 'bad-code' };
      if (code === cfg.deviceCode) return { error: 'self' };
      window.open(`/src/web/viewer/viewer.html?code=${code}`, '_blank');
      return { ok: true };
    },
    sessionParams: async () => null,
    recentConnected: async () => {},
    recentRename: async (code, name) => { const r = cfg.recent.find((x) => x.code === code); if (r) r.name = name; save(); return cfg.recent; },
    recentRemove: async (code) => { cfg.recent = cfg.recent.filter((x) => x.code !== code); save(); return cfg.recent; },
    recentForgetPassword: async (code) => { const r = cfg.recent.find((x) => x.code === code); if (r) r.hasPassword = false; save(); return cfg.recent; },
    appInfo: async () => ({ version: '1.0.0', packaged: q.get('packaged') === '1', installed: false, admin: false, electron: '45.7.0', chrome: '142.0.0.0', receiveDir: 'C:\\Users\\USER\\Downloads\\Körpü', profile: 'mock' }),
    install: async () => { log('install'); throw new Error('Mock rejimində quraşdırma yoxdur'); },
    uninstall: async () => log('uninstall'),
    relaunchAdmin: async () => log('relaunchAdmin'),
    openLogs: async () => log('openLogs'),
    exportViewer: async () => { log('exportViewer'); return 'C:\\Users\\USER\\Desktop\\Körpü Web Viewer.html'; },
    openExternal: async (u) => log('openExternal', u),
    on: (ch, fn) => { (listeners[ch] = listeners[ch] || []).push(fn); return () => {}; },
    // "Tam rejim" (system agent) simulation
    secureDisplay: (id) => log('secureDisplay', id),
    secureState: async () => ({ on: false, desktop: 'Default', agent: mockAgent.connected, elevated: false }),
    agentStatus: async () => Object.assign({ installed: mockAgent.installed, connected: mockAgent.connected, forThisApp: true, outdated: false }),
    agentInstall: async () => { await new Promise((r) => setTimeout(r, 600)); mockAgent.installed = mockAgent.connected = true; emit('agent:changed'); return { ok: true }; },
    agentUninstall: async () => { mockAgent.installed = mockAgent.connected = false; emit('agent:changed'); return { ok: true }; },
  };
  const mockAgent = { installed: false, connected: false, timer: 0 };
  function emit(ch, ...a) { for (const fn of listeners[ch] || []) fn(...a); }
  /** Dev hook: simulate the secure desktop. __mockSecure(true) = UAC prompt up; frames come from a fake agent. */
  window.__mockSecure = (on, agent = mockAgent.connected, elevated = false) => {
    emit('secure:state', { on: !!on, desktop: on ? 'Winlogon' : 'Default', agent: !!agent, elevated: !!elevated });
    clearInterval(mockAgent.timer);
    if (on && agent) {
      const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
      const g = c.getContext('2d');
      let n = 0;
      mockAgent.timer = setInterval(() => {
        n++;
        g.fillStyle = '#1b2a44'; g.fillRect(0, 0, 1280, 720);
        g.fillStyle = '#fff'; g.font = '600 44px Segoe UI'; g.fillText('İstifadəçi hesabları nəzarəti (mock)', 120, 300);
        g.font = '28px Segoe UI'; g.fillText(`secure frame ${n}`, 120, 360);
        c.toBlob((b) => b.arrayBuffer().then((ab) => emit('secure:frame', 1280, 720, new Uint8Array(ab))), 'image/jpeg', 0.8);
      }, 125);
    }
  };
  log('mock bridge ready', cfg.deviceCode);
})();
