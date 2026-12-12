/* Körpü — browser host page: share a screen/window/tab without installing anything (view-only).
 * Uses the same HostService as the desktop app; the platform is the browser's getDisplayMedia. */
(function (K) {
  'use strict';
  const { util, ui } = K;
  const $ = ui.$;

  $('#hLogo').innerHTML = ui.LOGO;
  ui.hydrateIcons(document);
  const show = (id) => { for (const v of ['vUnsupported', 'vIdle', 'vLive']) $('#' + v).hidden = v !== id; };

  if (!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia)) { show('vUnsupported'); return; }
  show('vIdle');

  let master = null;       // the MediaStream the user picked in the browser's own dialog
  let code = '', password = '';
  let wake = null;

  const platform = {
    viewOnly: true,   // a web page cannot inject mouse/keyboard into the OS
    deviceName: () => {
      const ua = navigator.userAgent;
      const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Brauzer';
      return `${b} (brauzerdən paylaşılır)`;
    },
    settings: () => ({ allowApproval: true, shareAudio: true }),
    password: async () => password,
    async displays() {
      const t = master && master.getVideoTracks()[0];
      const s = (t && t.getSettings()) || {};
      return [{ id: '1', name: 'Paylaşılan ekran', width: s.width || 1920, height: s.height || 1080, primary: true }];
    },
    async capture(_id, { audio }) {
      if (!master || !master.active) throw new Error('Paylaşma dayandırılıb');
      // clones: the host stops the tracks it got when it switches quality; the picked stream stays alive
      const tracks = master.getVideoTracks().concat(audio ? master.getAudioTracks() : []).map((t) => t.clone());
      return new MediaStream(tracks);
    },
    inject() {}, releaseInput() {},
    async requestApproval({ sid, name }) {
      const ok = await ui.modal({
        title: 'Qoşulma sorğusu', icon: 'shield', tone: 'warn',
        text: `“${name}” şifrəsiz ekranınızı görmək istəyir. Tanımırsınızsa, rədd edin.`,
        actions: [{ label: 'Rədd et', kind: 'ghost', value: false }, { label: 'İcazə ver', kind: 'primary', value: true }],
        timeout: 30, timeoutValue: false, cancelValue: false, dismissable: false,
        onOpen: (_m, finish) => closers.set(sid, finish),
      });
      closers.delete(sid);
      return !!ok;
    },
  };
  const closers = new Map();

  const svc = new K.HostService(platform);
  svc.on('status', (s) => {
    $('#hDot').classList.toggle('on', s === 'open');
    $('#hStatus').textContent = s === 'open' ? 'Onlayn — qoşulmağa hazırdır' : 'Serverə qoşulur…';
  });
  svc.on('sessions', () => {
    const live = new Set(svc.list().map((s) => s.sid));
    for (const [sid, close] of closers) if (!live.has(sid)) { closers.delete(sid); close(false); }
    renderViewers();
  });
  svc.on('session-start', (s) => ui.toast('Yeni qoşulma', `${s.name} ekranınıza baxır.`, { kind: 'ok', icon: 'users', timeout: 5000 }));
  svc.on('session-end', (s) => ui.toast('Qoşulma bitdi', `${s.name} ayrıldı.`, { icon: 'logout', timeout: 3500 }));
  svc.on('lockout', ({ ms }) => ui.toast('Şübhəli cəhdlər', `Ardıcıl 5 yanlış şifrə cəhdi oldu. Yeni cəhdlər ${Math.round(ms / 1000)} saniyə bloklandı.`, { kind: 'warn', icon: 'shield', timeout: 12000 }));

  function renderViewers() {
    const list = svc.list().filter((s) => s.state === 'active' || s.state === 'approval');
    const box = $('#hViewerList');
    box.innerHTML = '';
    if (!list.length) { box.innerHTML = '<div class="h-empty">Hələ heç kim qoşulmayıb.</div>'; return; }
    for (const s of list) {
      const row = ui.h('<div class="h-v"><span class="n"></span><span class="s"></span><button class="btn btn-sm btn-danger">Bağla</button></div>');
      $('.n', row).textContent = s.name;
      $('.s', row).textContent = s.state === 'active' ? (s.route === 'p2p' ? 'birbaşa' : s.route ? 'relay' : 'aktiv') : 'təsdiq gözləyir';
      $('button', row).onclick = () => svc.kick(s.sid);
      box.appendChild(row);
    }
  }

  async function start() {
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 } }, audio: true });
    } catch (e) {
      if (e && e.name !== 'NotAllowedError' && e.name !== 'AbortError') ui.toast('Ekran tutula bilmədi', String((e && e.message) || e), { kind: 'warn' });
      return;
    }
    master = stream;
    stream.getVideoTracks()[0].addEventListener('ended', () => stop('Ekran paylaşması brauzerdən dayandırıldı.'));
    code = util.randomDigits(9);
    password = util.randomPassword(10);
    $('#hCode').textContent = util.formatCode(code);
    $('#hPass').textContent = password;
    $('#hOrigin').textContent = location.protocol.startsWith('http') ? location.host : 'bu saytı';
    $('#hStatus').textContent = 'Serverə qoşulur…';
    show('vLive');
    renderViewers();
    svc.start({ code, token: 'w' + util.randomHex(10), signal: K.const.DEFAULT_SIGNAL, iceServers: K.iceServers() });
    try { if (navigator.wakeLock) wake = await navigator.wakeLock.request('screen'); } catch { /* optional */ }
    window.addEventListener('beforeunload', warn);
  }

  function warn(e) { e.preventDefault(); e.returnValue = ''; }

  function stop(msg) {
    window.removeEventListener('beforeunload', warn);
    svc.stop();
    if (master) { master.getTracks().forEach((t) => t.stop()); master = null; }
    if (wake) { try { wake.release(); } catch { /* ignore */ } wake = null; }
    code = password = '';
    $('#hCode').textContent = $('#hPass').textContent = '—';
    show('vIdle');
    if (msg) ui.toast('Paylaşma dayandı', msg, { icon: 'power', timeout: 6000 });
  }

  // a wake lock is dropped when the tab is hidden: take it back
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && master && navigator.wakeLock) { try { wake = await navigator.wakeLock.request('screen'); } catch { /* ignore */ } }
  });

  $('#bStart').onclick = start;
  $('#bStop').onclick = () => stop('');
  const copy = (txt, what) => ui.copyText(txt).then((ok) => (ok ? ui.toast(`${what} kopyalandı`, null, { kind: 'ok', timeout: 1800 }) : ui.toast('Kopyalanmadı', 'Mətni əl ilə seçib kopyalayın.', { kind: 'warn' })));
  $('#bCopyCode').onclick = () => copy(code, 'Kod');
  $('#bCopyPass').onclick = () => copy(password, 'Şifrə');
})(globalThis.Korpu);
