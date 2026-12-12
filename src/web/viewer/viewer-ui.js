/* Körpü — viewer UI. Runs in two places:
 *   • Electron session window  (viewer.html?mode=app)  — params & settings come from the main process
 *   • any Chromium browser     (viewer.html / korpu-web-viewer.html) — shows its own connect screen
 */
(function (K) {
  'use strict';
  const { util, ui } = K;
  const { $, $$ } = ui;
  const N = window.korpuNative || null;
  const APP = new URLSearchParams(location.search).get('mode') === 'app' && !!N;
  if (APP) document.body.classList.add('app');

  // ---------------------------------------------------------------------------------------------
  // settings
  const LS_KEY = 'korpu.viewer.v1';
  const DEF_VIEWER = { preset: 'balanced', codec: 'h264', fps: 0, res: '', kbps: 0, audio: true, clipboard: true, localCursor: 'dot' };
  const DEF_NETWORK = { signal: Object.assign({}, K.const.DEFAULT_SIGNAL), turn: { url: '', username: '', credential: '' } };
  const store = {
    load() { try { return JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch { return {}; } },
    save(d) { try { localStorage.setItem(LS_KEY, JSON.stringify(d)); } catch { /* private mode */ } },
  };
  let web = APP ? null : store.load();
  const cfg = { viewer: Object.assign({}, DEF_VIEWER), network: JSON.parse(JSON.stringify(DEF_NETWORK)), name: '' };
  if (web) {
    Object.assign(cfg.viewer, web.viewer || {});
    if (web.network) cfg.network = Object.assign({}, cfg.network, web.network);
    cfg.name = web.name || '';
  }
  function saveViewer() {
    if (APP) N.setConfig({ viewer: cfg.viewer }).catch(() => {});
    else { web = store.load(); web.viewer = cfg.viewer; store.save(web); }
  }
  function defaultName() {
    const plat = (navigator.userAgentData && navigator.userAgentData.platform) || (/Windows/.test(navigator.userAgent) ? 'Windows' : /Mac/.test(navigator.userAgent) ? 'macOS' : /Android/.test(navigator.userAgent) ? 'Android' : 'Brauzer');
    return `Brauzer · ${plat}`;
  }

  const RES = { 1440: [2560, 1440], 1080: [1920, 1080], 720: [1280, 720] };
  function computePrefs(v) {
    const P = K.const.PRESETS[v.preset] || K.const.PRESETS.balanced;
    const res = v.res || P.res;
    let maxW = 0, maxH = 0;
    if (res === 'auto') {
      const dpr = window.devicePixelRatio || 1;
      maxW = Math.round(screen.width * dpr); maxH = Math.round(screen.height * dpr);
    } else if (RES[res]) [maxW, maxH] = RES[res];
    return {
      fps: v.fps > 0 ? +v.fps : P.fps, kbps: v.kbps > 0 ? +v.kbps : P.kbps, maxW, maxH,
      hint: P.hint, deg: P.deg, audio: true, clipboard: v.clipboard !== false,
    };
  }

  // ---------------------------------------------------------------------------------------------
  // elements
  const el = {
    cs: $('#connectScreen'), sess: $('#session'), topbar: $('#topbar'), fsHint: $('#fsHint'),
    name: $('#tbName'), code: $('#tbCode'), dot: $('#tbDot'), ping: $('#tbPing'), fps: $('#tbFps'), metrics: $('#tbMetrics'),
    stage: $('#stage'), video: $('#video'), audio: $('#audio'), layer: $('#layer'), stats: $('#stats'),
    overlay: $('#overlay'), ovVisual: $('#ovVisual'), ovTitle: $('#ovTitle'), ovText: $('#ovText'), ovSteps: $('#ovSteps'), ovActions: $('#ovActions'),
    drop: $('#dropzone'), filePick: $('#filePick'),
    bDisplays: $('#bDisplays'), bQuality: $('#bQuality'), bGame: $('#bGame'), bKeys: $('#bKeys'), bClip: $('#bClip'),
    bAudio: $('#bAudio'), bFile: $('#bFile'), bFull: $('#bFull'), bLeave: $('#bLeave'),
    popQuality: $('#popQuality'), popKeys: $('#popKeys'), popDisplays: $('#popDisplays'),
  };
  $('#tbLogo').innerHTML = ui.LOGO;
  ui.hydrateIcons(document);
  function setIcon(btn, name) { const i = $('.icon', btn); if (i) i.outerHTML = ui.icon(name); else btn.insertAdjacentHTML('afterbegin', ui.icon(name)); }

  // ---------------------------------------------------------------------------------------------
  // session lifecycle
  const ERR = {
    'bad-code': ['Kod düzgün deyil', 'Cihaz kodu 9 rəqəmdən ibarətdir. Uzaq kompüterdəki Körpü pəncərəsinə baxın.'],
    self: ['Bu sizin öz kompüterinizdir', 'Daxil etdiyiniz kod bu kompüterin öz kodudur.'],
    signal: ['Serverə qoşulmaq olmadı', 'İnternet bağlantısını yoxlayın. Şəbəkə (firewall/proksi) WebSocket bağlantısını bloklaya bilər.'],
    offline: ['Kompüter tapılmadı', 'Bu kodla onlayn cihaz yoxdur. Uzaq kompüterin açıq olduğunu və Körpü-də paylaşımın aktiv olduğunu yoxlayın.'],
    ice: ['Birbaşa bağlantı qurulmadı', 'Şəbəkələrdən biri birbaşa (P2P) bağlantıya icazə vermir. Parametrlərdə TURN server əlavə etmək problemi həll edir.'],
    auth: ['Şifrə yanlışdır', 'Uzaq kompüterdə göstərilən şifrəni yenidən daxil edin.'],
    locked: ['Çox sayda yanlış cəhd', 'Təhlükəsizlik üçün qoşulma müvəqqəti bloklandı.'],
    rejected: ['Təsdiq alınmadı', 'Uzaq kompüterdə qoşulma təsdiqlənmədi (və ya orada heç kim yoxdur). Şifrə ilə qoşulsanız, təsdiq lazım olmur.'],
    'need-password': ['Şifrə tələb olunur', 'Bu kompüter yalnız şifrə ilə qoşulmaya icazə verir.'],
    'host-verify': ['Təhlükəsizlik xəbərdarlığı', 'Uzaq tərəf şifrəni təsdiqləyə bilmədi — bağlantı ələ keçirilmiş ola bilər. Bağlantı dayandırıldı.'],
    kicked: ['Sessiya bitirildi', 'Uzaq kompüter bu bağlantını kəsdi.'],
    'host-stopped': ['Paylaşım dayandırıldı', 'Uzaq kompüterdə paylaşım söndürüldü.'],
    closed: ['Bağlantı bağlandı', 'Uzaq tərəf bağlantını bağladı.'],
    protocol: ['Versiyalar uyğun deyil', 'Hər iki kompüterdə Körpü-nün eyni versiyasını istifadə edin.'],
    error: ['Xəta baş verdi', 'Uzaq kompüterdə gözlənilməz xəta. Yenidən cəhd edin.'],
  };
  const RETRYABLE = new Set(['signal', 'offline', 'ice', 'closed', 'error']);
  const PASSWORD_ERRORS = new Set(['auth', 'need-password', 'rejected']);
  // Quiet automatic retries on the first connect, per error kind, before anything is shown as an error.
  const QUIET_RETRIES = { ice: 6, offline: 2, signal: 2, closed: 2, error: 1 };
  const RETRY_TEXT = {
    ice: 'Ən yaxşı yol axtarılır',
    offline: 'Uzaq kompüter axtarılır',
    signal: 'Serverlərə yenidən qoşulur',
    closed: 'Bağlantı yenidən qurulur',
    error: 'Yenidən cəhd edilir',
  };

  const T = { code: '', password: '', label: '', viewerName: '' };
  let S = null;              // current ViewerSession
  let streaming = false;
  let firstFrame = false;
  let reconnect = null;      // { attempt, timer, until }
  // Some home/ISP NATs occasionally route a new flow through a different mapping, so a single
  // attempt can fail while the next one connects in under a second: retry quietly first.
  let quiet = { n: 0, code: '' };
  let hostName = '';
  let displays = [], curDisplay = null;
  let lastStats = null, lastHostStats = null;
  let sessionStart = 0;

  function startSession() {
    stopSession();
    streaming = false; firstFrame = false;
    const prefs = computePrefs(cfg.viewer);
    const s = S = new K.ViewerSession({
      code: T.code, password: T.password, name: T.viewerName || cfg.name || defaultName(),
      signal: (cfg.network && cfg.network.signal && cfg.network.signal.host) ? cfg.network.signal : K.const.DEFAULT_SIGNAL,
      iceServers: K.iceServers(cfg.network && cfg.network.turn), prefs, codec: cfg.viewer.codec, fileSink: makeFileSink(),
    });
    const mine = (fn) => (...a) => { if (S === s) fn(...a); };
    s.on('state', mine(onState));
    s.on('error', mine(onError));
    s.on('lost', mine(onLost));
    s.on('ready', mine(onReady));
    s.on('video', mine((t) => { el.video.srcObject = new MediaStream([t]); el.video.play().catch(() => {}); }));
    s.on('audio', mine((t) => { el.audio.srcObject = new MediaStream([t]); el.audio.muted = !cfg.viewer.audio; el.audio.play().catch(() => {}); }));
    s.on('stats', mine(onStats));
    s.on('rtt', mine(onRtt));
    s.on('displays', mine((list, cur) => { displays = list || []; curDisplay = cur; renderDisplays(); }));
    s.on('stream', mine((m) => { curDisplay = m.display; renderDisplays(); }));
    s.on('clipboard', mine(onRemoteClipboard));
    s.on('secure', mine(showSecure));
    s.on('notice', mine((m) => ui.toast(m.level === 'error' ? 'Uzaq kompüter' : 'Bildiriş', m.text || '', { kind: m.level === 'error' ? 'bad' : m.level === 'warn' ? 'warn' : 'info', timeout: 6000 })));
    s.start().catch((e) => { console.error(e); if (S === s) onError({ code: 'error' }); });
  }
  function stopSession() {
    $('#secBanner').hidden = true;
    if (!S) return;
    const s = S; S = null;
    try { s.close('user'); } catch { /* ignore */ }
    streaming = false;
    exitGame();
  }

  const STEP_OF = { signaling: 0, connecting: 1, auth: 2, approval: 2, streaming: 3 };
  function setSteps(n) { $$('li', el.ovSteps).forEach((li, i) => { li.className = i < n ? 'done' : i === n ? 'now' : ''; }); }
  function showOverlay(o) {
    el.overlay.hidden = false;
    el.ovVisual.innerHTML = o.icon ? `<div class="badge-ico ${o.tone || ''}">${ui.icon(o.icon)}</div>` : '<div class="spinner"></div>';
    el.ovTitle.textContent = o.title || '';
    el.ovText.textContent = o.text || '';
    el.ovSteps.hidden = o.step == null;
    if (o.step != null) setSteps(o.step);
    el.ovActions.innerHTML = '';
    for (const a of o.actions || []) el.ovActions.appendChild(a);
  }
  function btn(label, kind, onClick, icon) {
    const b = ui.h(`<button class="btn ${kind ? 'btn-' + kind : ''}">${icon ? ui.icon(icon) : ''}<span class="bl"></span></button>`);
    $('.bl', b).textContent = label;
    b.onclick = onClick;
    return b;
  }
  function leaveBtn(label) { return btn(label || (APP ? 'Pəncərəni bağla' : 'Geri qayıt'), 'ghost', leave); }
  /** Banner for the remote secure desktop (UAC prompt / lock screen) and elevated windows. */
  function showSecure(m) {
    const b = $('#secBanner');
    let title = '', text = '', warn = false;
    if (m && m.on && m.agent) {
      title = 'Təhlükəsizlik ekranı açıqdır';
      text = 'Uzaq kompüterdə icazə sorğusu (UAC) və ya kilid ekranı göstərilir. Görüntü və idarə Tam rejimdə davam edir.';
    } else if (m && m.on) {
      warn = true;
      title = 'Uzaq kompüterdə icazə pəncərəsi açıqdır';
      text = 'Windows icazə sorğusunu (UAC) və kilid ekranını adi proqramlardan gizlədir, ona görə görüntü dayanıb. Bunu buradan görmək və təsdiqləmək üçün uzaq kompüterdə Körpü → Parametrlər → “Tam rejim”i bir dəfə aktivləşdirin.';
    } else if (m && m.elevated) {
      warn = true;
      title = 'Administrator pəncərəsi';
      text = 'Aktiv pəncərə administrator hüququ ilə işləyir — Windows onu idarə etməyə icazə vermir. Uzaq kompüterdə “Tam rejim”i aktivləşdirin.';
    }
    if (!title) { b.hidden = true; return; }
    $('#secTitle').textContent = title;
    $('#secText').textContent = text;
    b.classList.toggle('warn', warn);
    b.hidden = false;
  }

  /** Inline password form (overlay): connects with the typed password and remembers it if allowed. */
  function passForm(label) {
    const form = ui.h(`<form class="ov-pass"><input class="input" type="password" placeholder="Şifrə" autocomplete="off" spellcheck="false"><button class="btn btn-primary" type="submit"></button></form>`);
    $('button', form).textContent = label;
    form.onsubmit = (e) => {
      e.preventDefault();
      const v = $('input', form).value;
      if (!v) { $('input', form).focus(); return; }
      T.password = v;
      if (!APP) $('#csPass').value = v;
      quiet = { n: 0, code: '' };
      startSession();
    };
    setTimeout(() => { const i = $('input', form); if (i && document.body.contains(i)) i.focus(); }, 60);
    return form;
  }

  function onState(st) {
    if (st === 'closed') return;
    if (reconnect && st !== 'streaming') {
      showOverlay({ title: 'Yenidən qoşulur…', text: `Bağlantı bərpa olunur (cəhd ${reconnect.attempt}).`, step: STEP_OF[st], actions: [btn('Dayandır', 'ghost', cancelReconnect)] });
      return;
    }
    if (quiet.n && (st === 'signaling' || st === 'connecting')) {
      showOverlay({ title: 'Bağlantı qurulur…', text: `${RETRY_TEXT[quiet.code] || RETRY_TEXT.error} (cəhd ${quiet.n + 1}).`, step: STEP_OF[st], actions: [btn('Ləğv et', 'ghost', leave)] });
      return;
    }
    if (st === 'approval') {
      // Nobody may be at the remote PC: let the user switch to the password right here.
      const form = passForm('Şifrə ilə qoşul');
      showOverlay({ title: 'Təsdiq gözlənilir…', text: 'Uzaq kompüterdə “İcazə ver” basılmalıdır. Orada heç kim yoxdursa, şifrəni daxil edin — təsdiq lazım olmayacaq.', step: STEP_OF[st], actions: [form, btn('Ləğv et', 'ghost', leave)] });
      return;
    }
    const map = {
      signaling: ['Serverə qoşulur…', 'Uzaq kompüter axtarılır.'],
      connecting: ['Bağlantı qurulur…', 'Birbaşa, şifrələnmiş kanal açılır.'],
      auth: ['Təhlükəsizlik yoxlanılır…', 'Şifrə hər iki tərəfdə təsdiqlənir.'],
      approval: ['Təsdiq gözlənilir…', 'Uzaq kompüterdə qoşulmanı təsdiqləyin. Şifrə daxil etsəniz, təsdiq lazım olmur.'],
      streaming: ['Görüntü gözlənilir…', 'İlk kadr hazırlanır.'],
    };
    const m = map[st];
    if (!m) return;
    if (st === 'streaming' && firstFrame) return;
    showOverlay({ title: m[0], text: m[1], step: STEP_OF[st], actions: [btn('Ləğv et', 'ghost', leave)] });
  }

  function onReady(info) {
    streaming = true;
    quiet = { n: 0, code: '' };
    sessionStart = Date.now();
    hostName = info.hostName || T.label || 'Uzaq kompüter';
    displays = info.displays || []; curDisplay = info.display;
    el.name.textContent = hostName;
    document.title = `${hostName} — Körpü`;
    renderDisplays();
    if (info.host && info.host.viewOnly) ui.toast('Yalnız baxış', 'Bu cihaz brauzerdən paylaşılıb: ekranı görə bilərsiniz, amma siçan və klaviaturanı idarə edə bilməzsiniz. Tam idarə üçün Körpü proqramından istifadə edin.', { kind: 'warn', icon: 'shield', timeout: 9000 });
    if (reconnect) { clearTimeout(reconnect.timer); reconnect = null; ui.toast('Bağlantı bərpa olundu', null, { kind: 'ok', timeout: 2500 }); }
    if (APP) N.recentConnected(T.code, hostName).catch(() => {});
    else rememberWeb(hostName);
    if (firstFrame) el.overlay.hidden = true; else onState('streaming');
    el.layer.focus({ preventScroll: true });
    syncClipboardOut(true);
  }

  function onFirstFrame() {
    if (!el.video.videoWidth) return;
    rect = null;
    if (!firstFrame) { firstFrame = true; }
    if (streaming) el.overlay.hidden = true;
  }
  el.video.addEventListener('loadeddata', onFirstFrame);
  el.video.addEventListener('resize', onFirstFrame);
  el.video.addEventListener('playing', onFirstFrame);

  function onError(err) {
    const code = err.code || 'error';
    streaming = false;
    el.ping.textContent = '— ms'; el.fps.textContent = '— fps'; el.dot.className = 'dot';
    exitGame();
    if (reconnect && RETRYABLE.has(code)) return scheduleReconnect();
    if (reconnect) { clearTimeout(reconnect.timer); reconnect = null; }
    const used = quiet.code === code ? quiet.n : 0;
    if (QUIET_RETRIES[code] && used < QUIET_RETRIES[code]) {
      quiet = { n: used + 1, code };
      onState('connecting');
      const s = S;
      setTimeout(() => { if (S === s) startSession(); }, code === 'ice' ? 250 : 1500);
      return;
    }
    quiet = { n: 0, code: '' };
    const [title, text0] = ERR[code] || ERR.error;
    let text = text0;
    if (code === 'locked' && err.retryAfter) text = `Təhlükəsizlik üçün qoşulma ${err.retryAfter} saniyəlik bloklandı. Sonra yenidən cəhd edin.`;
    const actions = [];
    if (PASSWORD_ERRORS.has(code)) {
      const form = passForm('Qoşul');
      actions.push(form, leaveBtn());
      showOverlay({ icon: 'lock', tone: 'warn', title, text, actions });
      setTimeout(() => { const i = $('input', form); if (i) i.focus(); }, 50);
      return;
    }
    if (code === 'host-verify') actions.push(leaveBtn('Bağla'));
    else actions.push(btn('Yenidən cəhd et', 'primary', () => startSession(), 'refresh'), leaveBtn());
    showOverlay({ icon: code === 'ice' || code === 'offline' || code === 'signal' ? 'wifi' : 'alert', tone: code === 'kicked' || code === 'host-stopped' ? 'warn' : '', title, text, actions });
  }

  // ---- automatic reconnect (no limits: keeps trying until the user stops it) ----
  const BACKOFF = [1000, 2000, 3000, 5000];
  function onLost() {
    releaseLocal();
    streaming = false;
    exitGame();
    el.ping.textContent = '— ms'; el.fps.textContent = '— fps'; el.dot.className = 'dot bad';
    if (!reconnect) reconnect = { attempt: 0, timer: 0 };
    scheduleReconnect();
  }
  function scheduleReconnect() {
    if (!reconnect) return;
    const delay = BACKOFF[Math.min(reconnect.attempt, BACKOFF.length - 1)];
    reconnect.attempt++;
    const until = Date.now() + delay;
    const tick = () => {
      if (!reconnect) return;
      const ms = until - Date.now();
      if (ms <= 0) { startSession(); return; }
      showOverlay({
        icon: 'wifi', tone: 'warn', title: 'Bağlantı kəsildi',
        text: `${Math.ceil(ms / 1000)} saniyəyə yenidən qoşulur… (cəhd ${reconnect.attempt}). Uzaq kompüter yenidən başladılıbsa, Körpü açılan kimi qoşulacaq.`,
        actions: [btn('İndi qoşul', 'primary', () => { if (reconnect) clearTimeout(reconnect.timer); startSession(); }, 'refresh'), btn('Dayandır', 'ghost', cancelReconnect)],
      });
      reconnect.timer = setTimeout(tick, (ms % 1000) || 1000);
    };
    clearTimeout(reconnect.timer);
    tick();
  }
  function cancelReconnect() {
    if (reconnect) clearTimeout(reconnect.timer);
    reconnect = null;
    stopSession();
    showOverlay({ icon: 'power', tone: 'warn', title: 'Bağlantı dayandırıldı', text: 'İstədiyiniz vaxt yenidən qoşula bilərsiniz.', actions: [btn('Yenidən qoşul', 'primary', () => startSession(), 'refresh'), leaveBtn()] });
  }

  function leave() {
    if (reconnect) { clearTimeout(reconnect.timer); reconnect = null; }
    quiet = { n: 0, code: '' };
    stopSession();
    closePopovers();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (APP) { window.close(); return; }
    el.sess.hidden = true;
    el.cs.hidden = false;
    el.video.srcObject = null; el.audio.srcObject = null;
    document.title = 'Körpü — Uzaq masaüstü';
    renderRecent();
    setTimeout(() => $('#csPass').focus(), 50);
  }

  // ---------------------------------------------------------------------------------------------
  // stats
  function onRtt(ms) {
    el.ping.textContent = `${Math.round(ms)} ms`;
    el.dot.className = 'dot ' + (ms < 40 ? 'ok' : ms < 100 ? 'warn' : 'bad');
  }
  function onStats(st, hs) {
    lastStats = st; lastHostStats = hs;
    el.fps.textContent = `${Math.round(st.fps || 0)} fps`;
    if (!el.stats.hidden) renderStats();
  }
  const QLR = { none: 'yoxdur', cpu: 'prosessor', bandwidth: 'şəbəkə', other: 'digər' };
  function renderStats() {
    const st = lastStats || {}, hs = lastHostStats || {};
    const cls = (v, a, b) => (v == null ? '' : v <= a ? 'ok' : v <= b ? 'warn' : 'bad');
    const row = (k, v, c) => `<div class="st-row"><span>${k}</span><b class="${c || ''}">${util.escapeHtml(v == null || v === '' ? '—' : String(v))}</b></div>`;
    const mbps = (k) => (k ? `${(k / 1000).toFixed(1)} Mbit/s` : '—');
    el.stats.innerHTML = '<div class="st-title">Bağlantı statistikası</div>'
      + row('Gecikmə (ping)', st.rtt != null ? `${Math.round(st.rtt)} ms` : null, cls(st.rtt, 40, 100))
      + row('Şəbəkə RTT', st.netRtt != null ? `${Math.round(st.netRtt)} ms` : null)
      + row('Kadr sürəti', st.fps != null ? `${Math.round(st.fps)} fps` : null)
      + row('Ölçü', st.w ? `${st.w}×${st.h}` : null)
      + row('Kodek', (st.codec || '').toUpperCase() + (st.decoder ? ` · ${st.decoder}` : ''))
      + row('Bitreyt', mbps(st.kbps))
      + row('Paket itkisi', st.loss != null ? `${st.loss.toFixed(2)} %` : null, cls(st.loss, 0.5, 2))
      + row('Dekod vaxtı', st.decodeMs != null ? `${st.decodeMs.toFixed(1)} ms` : null, cls(st.decodeMs, 8, 16))
      + row('Bufer', st.jitterMs != null ? `${Math.round(st.jitterMs)} ms` : null, cls(st.jitterMs, 20, 50))
      + row('Marşrut', st.route ? (st.route === 'p2p' ? `Birbaşa P2P · ${(st.proto || '').toUpperCase()}` : `TURN relay · ${(st.proto || '').toUpperCase()}`) : null, st.route === 'p2p' ? 'ok' : st.route ? 'warn' : '')
      + row('Uzaq enkoder', hs.enc ? `${hs.enc}${hs.hw ? ' (GPU)' : ''}` : null)
      + row('Uzaq tərəf', hs.w ? `${hs.w}×${hs.h} · ${Math.round(hs.fps || 0)} fps` : null)
      + row('Məhdudiyyət', hs.qlr ? QLR[hs.qlr] || hs.qlr : null, hs.qlr && hs.qlr !== 'none' ? 'warn' : '')
      + row('Sessiya', sessionStart && streaming ? util.fmtDuration(Date.now() - sessionStart) : null);
  }
  function toggleStats() {
    el.stats.hidden = !el.stats.hidden;
    el.metrics.classList.toggle('active', !el.stats.hidden);
    if (!el.stats.hidden) renderStats();
  }
  el.metrics.onclick = toggleStats;

  // ---------------------------------------------------------------------------------------------
  // input
  let rect = null;
  function videoRect() {
    if (rect) return rect;
    const r = el.video.getBoundingClientRect();
    const vw = el.video.videoWidth, vh = el.video.videoHeight;
    if (!vw || !vh || !r.width || !r.height) return null;
    const s = Math.min(r.width / vw, r.height / vh);
    const w = vw * s, h = vh * s;
    rect = { x: r.left + (r.width - w) / 2, y: r.top + (r.height - h) / 2, w, h };
    return rect;
  }
  window.addEventListener('resize', () => { rect = null; });
  document.addEventListener('fullscreenchange', () => { rect = null; });
  function norm(e) {
    const R = videoRect();
    if (!R) return null;
    return [util.clamp((e.clientX - R.x) / R.w, 0, 1), util.clamp((e.clientY - R.y) / R.h, 0, 1)];
  }
  const live = () => S && streaming;

  // pointer moves: at most one packet per 4 ms (250 Hz), always the latest position
  const MOVE_MS = 4;
  let pendAbs = null, relX = 0, relY = 0, lastMove = 0, moveTimer = 0;
  function flushMove() {
    moveTimer = 0;
    if (!live()) { pendAbs = null; relX = relY = 0; return; }
    lastMove = performance.now();
    if (pendAbs) { S.move(pendAbs[0], pendAbs[1]); pendAbs = null; }
    const dx = Math.trunc(relX), dy = Math.trunc(relY);
    if (dx || dy) { S.moveRel(dx, dy); relX -= dx; relY -= dy; }
  }
  function queueMove() {
    const wait = MOVE_MS - (performance.now() - lastMove);
    if (wait <= 0) flushMove();
    else if (!moveTimer) moveTimer = setTimeout(flushMove, wait);
  }
  const onPointerMove = (e) => {
    if (e.pointerType === 'touch') return;   // touches have their own gesture handler below
    if (!live()) return;
    syncMods(e);
    if (gameOn) { relX += e.movementX || 0; relY += e.movementY || 0; queueMove(); return; }
    const p = norm(e);
    if (p) { pendAbs = p; queueMove(); }
  };
  const MOVE_EVT = 'onpointerrawupdate' in el.layer ? 'pointerrawupdate' : 'pointermove';
  el.layer.addEventListener(MOVE_EVT, onPointerMove);

  const buttonsDown = new Set();
  el.layer.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') { try { el.layer.setPointerCapture(e.pointerId); } catch { /* ignore */ } } });
  let lastTouch = -1e9;   // time of the last touch event: browsers replay a tap as a mouse click, ignore that echo
  el.layer.addEventListener('mousedown', (e) => {
    e.preventDefault();
    el.layer.focus({ preventScroll: true });
    closePopovers();
    if (performance.now() - lastTouch < 1000) return;
    if (!live() || e.button > 4) return;
    flushMove();
    syncMods(e);
    buttonsDown.add(e.button);
    if (gameOn) S.button(e.button, true);
    else { const p = norm(e); if (p) S.button(e.button, true, p[0], p[1]); else S.button(e.button, true); }
  });
  window.addEventListener('mouseup', (e) => {
    if (!buttonsDown.has(e.button)) return;
    if (e.button >= 3) e.preventDefault(); // stop browser back/forward
    buttonsDown.delete(e.button);
    if (!live()) return;
    flushMove();
    if (gameOn) S.button(e.button, false);
    else { const p = norm(e); if (p) S.button(e.button, false, p[0], p[1]); else S.button(e.button, false); }
  }, true);
  el.layer.addEventListener('auxclick', (e) => e.preventDefault());
  el.layer.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---- touch (phone / tablet) -------------------------------------------------------------------
  // 1 finger: the pointer follows the finger · tap = left click · hold = press and drag
  // 2 fingers: tap = right click · drag = scroll
  const touches = new Map();             // pointerId -> { x, y }
  let tg = null;                          // current gesture
  const TAP_MS = 300, TAP_PX = 12, HOLD_MS = 420, SCROLL_K = 3;
  const touchPos = (x, y) => norm({ clientX: x, clientY: y });
  const centroid = () => {
    let x = 0, y = 0;
    for (const t of touches.values()) { x += t.x; y += t.y; }
    return { x: x / touches.size, y: y / touches.size };
  };
  function endHold() { if (tg && tg.hold) { clearTimeout(tg.hold); tg.hold = 0; } }
  function releaseTouchButton() {
    if (tg && tg.dragging && live()) { const p = tg.last && touchPos(tg.last.x, tg.last.y); flushMove(); if (p) S.button(0, false, p[0], p[1]); else S.button(0, false); }
    if (tg) tg.dragging = false;
  }
  el.layer.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    e.preventDefault();
    lastTouch = performance.now();
    closePopovers();
    try { el.layer.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 1) {
      tg = { kind: 'one', t0: performance.now(), x0: e.clientX, y0: e.clientY, last: { x: e.clientX, y: e.clientY }, moved: false, dragging: false, hold: 0 };
      tg.hold = setTimeout(() => {
        if (!tg || tg.kind !== 'one' || tg.moved || !live()) return;
        tg.hold = 0; tg.dragging = true;
        const p = touchPos(tg.last.x, tg.last.y);
        if (p) { S.move(p[0], p[1]); S.button(0, true, p[0], p[1]); }
        if (navigator.vibrate) navigator.vibrate(15);
      }, HOLD_MS);
    } else if (touches.size === 2) {
      endHold(); releaseTouchButton();
      const c = centroid();
      tg = { kind: 'two', t0: performance.now(), cx: c.x, cy: c.y, sx: c.x, sy: c.y, moved: false };
    } else if (tg) { tg.kind = 'many'; }
  });
  el.layer.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch' || !touches.has(e.pointerId) || !tg) return;
    e.preventDefault();
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!live()) return;
    if (tg.kind === 'one') {
      tg.last = { x: e.clientX, y: e.clientY };
      if (!tg.moved && Math.hypot(e.clientX - tg.x0, e.clientY - tg.y0) > TAP_PX) { tg.moved = true; endHold(); }
      if (tg.moved || tg.dragging) { const p = touchPos(e.clientX, e.clientY); if (p) { pendAbs = p; queueMove(); } }
    } else if (tg.kind === 'two') {
      const c = centroid();
      if (!tg.moved && Math.hypot(c.x - tg.sx, c.y - tg.sy) > TAP_PX) tg.moved = true;
      if (tg.moved) { S.wheel(-(c.x - tg.cx) * SCROLL_K, (c.y - tg.cy) * SCROLL_K); }   // finger up → content follows → scroll down
      tg.cx = c.x; tg.cy = c.y;
    }
  });
  function touchEnd(e) {
    if (e.pointerType !== 'touch' || !touches.has(e.pointerId)) return;
    e.preventDefault();
    lastTouch = performance.now();
    const cancelled = e.type === 'pointercancel';
    if (tg && live() && !cancelled) {
      const quick = performance.now() - tg.t0 < TAP_MS;
      if (tg.kind === 'one' && !tg.moved && !tg.dragging && quick) {
        const p = touchPos(e.clientX, e.clientY);
        if (p) { S.move(p[0], p[1]); S.button(0, true, p[0], p[1]); S.button(0, false, p[0], p[1]); }
      } else if (tg.kind === 'two' && !tg.moved && quick && !tg.done) {
        const c = centroid(); const p = touchPos(c.x, c.y);
        if (p) { S.button(2, true, p[0], p[1]); S.button(2, false, p[0], p[1]); }
        tg.done = true;
      }
    }
    if (tg && tg.kind === 'one') { endHold(); releaseTouchButton(); }
    touches.delete(e.pointerId);
    if (!touches.size) tg = null;
  }
  el.layer.addEventListener('pointerup', touchEnd);
  el.layer.addEventListener('pointercancel', touchEnd);

  // ---- on-screen keyboard (touch devices) -------------------------------------------------------
  // Letters, digits and space go as key presses; everything else (punctuation, ə ğ ı ö ü ç ş …) is
  // pasted through the clipboard, so it comes out right whatever keyboard layout the remote PC uses.
  const soft = $('#softKb');
  const COARSE = window.matchMedia && matchMedia('(pointer: coarse)').matches;
  if (COARSE && soft) $('#bKb').hidden = false;
  // Everything typed goes through one queue, so a paste (which needs the remote clipboard set first)
  // can never be overtaken by the keys typed after it.
  let typing = Promise.resolve();
  const enqueue = (fn) => { typing = typing.then(() => (live() ? fn() : null)).catch(() => {}); };
  const tap = (code, shift) => { if (shift) S.key('ShiftLeft', true); S.key(code, true); S.key(code, false); if (shift) S.key('ShiftLeft', false); };
  const KEY_OF = (ch) => (/^[a-z]$/.test(ch) ? ['Key' + ch.toUpperCase(), false] : /^[A-Z]$/.test(ch) ? ['Key' + ch, true] : /^[0-9]$/.test(ch) ? ['Digit' + ch, false] : ch === ' ' ? ['Space', false] : null);
  async function paste(text) {
    S.sendClipboard(text);
    await util.sleep(90);                     // the remote clipboard must hold the text before Ctrl+V
    if (!live()) return;
    S.key('ControlLeft', true); S.key('KeyV', true); S.key('KeyV', false); S.key('ControlLeft', false);
    await util.sleep(60);                     // …and keep it until the paste has happened
  }
  function typeText(str) {
    let run = '';
    const flush = () => { if (run) { const t = run; run = ''; enqueue(() => paste(t)); } };
    for (const ch of Array.from(str)) {
      const k = KEY_OF(ch);
      if (!k) { run += ch; continue; }
      flush();
      enqueue(() => tap(k[0], k[1]));
    }
    flush();
  }
  if (soft) {
    $('#bKb').onclick = () => { if (!live()) return; closePopovers(); if (document.activeElement === soft) soft.blur(); else soft.focus(); };
    soft.addEventListener('beforeinput', (e) => {
      if (!live()) return;
      e.preventDefault();
      const t = e.inputType;
      if (t === 'insertText' || t === 'insertCompositionText' || t === 'insertReplacementText') typeText(e.data || (e.dataTransfer && e.dataTransfer.getData('text')) || '');
      else if (t === 'insertFromPaste') { const s = e.data || (e.dataTransfer && e.dataTransfer.getData('text')) || ''; if (s) enqueue(() => paste(s)); }
      else if (t === 'deleteContentBackward') enqueue(() => tap('Backspace', false));
      else if (t === 'deleteContentForward') enqueue(() => tap('Delete', false));
      else if (t === 'insertLineBreak' || t === 'insertParagraph') enqueue(() => tap('Enter', false));
    });
    soft.addEventListener('keydown', (e) => {   // keys a soft keyboard sends as key events
      if (!live()) return;
      const map = { Enter: 'Enter', Backspace: 'Backspace', Tab: 'Tab', Escape: 'Escape', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', Delete: 'Delete' };
      if (map[e.key]) { e.preventDefault(); enqueue(() => tap(map[e.key], false)); }
    });
  }

  // wheel: Windows units (120 per notch), + = up / right
  el.layer.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!live()) return;
    let wy, wx;
    if (typeof e.wheelDeltaY === 'number' && (e.wheelDeltaY || e.wheelDeltaX)) { wy = e.wheelDeltaY; wx = -e.wheelDeltaX; }
    else {
      const f = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 360 : 1.2;
      wy = -e.deltaY * f; wx = e.deltaX * f;
    }
    // Chromium turns Shift+wheel into horizontal scrolling; the remote side should decide that itself.
    if (e.shiftKey && !wy && wx) { wy = -wx; wx = 0; }
    flushMove();
    syncMods(e);
    S.wheel(wx, wy);
  }, { passive: false });

  // keyboard: everything goes to the remote side, except our own hotkeys (Ctrl+Alt+Shift+…)
  const HOTKEYS = { KeyF: () => toggleFullscreen(), KeyG: () => toggleGame(), KeyS: () => toggleStats(), KeyM: () => toggleAudio() };
  const keysDown = new Set();
  const swallowUp = new Set();
  // Keep the remote modifier state equal to the local one (e.g. Ctrl held while the window got focus,
  // or a modifier released while another window had focus).
  const MODS = [['ctrlKey', 'ControlLeft', 'ControlRight'], ['shiftKey', 'ShiftLeft', 'ShiftRight'], ['altKey', 'AltLeft', 'AltRight'], ['metaKey', 'MetaLeft', 'MetaRight']];
  function syncMods(e, selfCode) {
    if (!live()) return;
    for (const [prop, l, r] of MODS) {
      if (selfCode === l || selfCode === r) continue;
      const has = keysDown.has(l) || keysDown.has(r);
      if (e[prop] && !has) { keysDown.add(l); S.key(l, true); }
      else if (!e[prop] && has) { for (const c of [l, r]) if (keysDown.delete(c)) S.key(c, false); }
    }
  }
  function isUiTarget(t) { return t && t !== el.layer && t.closest && t.closest('input, select, textarea, .popover, .modal-backdrop, .ov-card, #connectScreen'); }
  window.addEventListener('keydown', (e) => {
    if (el.sess.hidden) return;
    if (isUiTarget(e.target)) { if (e.key === 'Escape') closePopovers(); return; }
    if (e.ctrlKey && e.altKey && e.shiftKey && HOTKEYS[e.code]) {
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) HOTKEYS[e.code]();
      swallowUp.add(e.code);
      return;
    }
    if (!live() || !e.code || e.code === 'Unidentified') return;
    e.preventDefault(); e.stopPropagation();
    syncMods(e, e.code);
    keysDown.add(e.code);
    S.key(e.code, true);
  }, true);
  window.addEventListener('keyup', (e) => {
    if (el.sess.hidden) return;
    if (swallowUp.delete(e.code)) { e.preventDefault(); return; }
    if (!keysDown.has(e.code)) return;
    e.preventDefault(); e.stopPropagation();
    keysDown.delete(e.code);
    if (live()) S.key(e.code, false);
  }, true);

  function releaseLocal() {
    keysDown.clear(); buttonsDown.clear(); swallowUp.clear();
    if (live()) S.releaseAll();
  }
  window.addEventListener('blur', releaseLocal);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseLocal(); });

  // ---- game mode (pointer lock, relative mouse) ----
  let gameOn = false;
  async function enterGame() {
    if (!live()) return;
    try { await el.layer.requestPointerLock({ unadjustedMovement: true }); }
    catch { try { await el.layer.requestPointerLock(); } catch { ui.toast('Oyun rejimi açılmadı', 'Brauzer siçanı kilidləməyə icazə vermədi. Ekrana bir dəfə klikləyib yenidən cəhd edin.', { kind: 'warn' }); } }
  }
  function exitGame() { if (document.pointerLockElement) document.exitPointerLock(); }
  function toggleGame() { if (gameOn) exitGame(); else enterGame(); }
  document.addEventListener('pointerlockchange', () => {
    const on = document.pointerLockElement === el.layer;
    if (on === gameOn) return;
    gameOn = on;
    relX = relY = 0;
    el.bGame.classList.toggle('active', on);
    if (on) ui.toast('Oyun rejimi aktivdir', 'Siçan uzaq kompüterə kilidləndi. Çıxmaq üçün Ctrl+Alt+Shift+G basın.', { icon: 'gamepad', timeout: 3500 });
  });
  el.bGame.onclick = toggleGame;

  // ---- fullscreen + keyboard lock (Win, Alt+Tab, Esc go to the remote PC) ----
  async function toggleFullscreen() {
    if (document.fullscreenElement) { await document.exitFullscreen().catch(() => {}); return; }
    try {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      if (navigator.keyboard && navigator.keyboard.lock) await navigator.keyboard.lock().catch(() => {});
    } catch { ui.toast('Tam ekran açılmadı', null, { kind: 'warn' }); }
  }
  let hideBarTimer = 0;
  function showBar(ms) {
    el.topbar.classList.add('show');
    clearTimeout(hideBarTimer);
    if (ms) hideBarTimer = setTimeout(hideBar, ms);
  }
  function hideBar() {
    if (openPop || el.topbar.matches(':hover')) { hideBarTimer = setTimeout(hideBar, 800); return; }
    el.topbar.classList.remove('show');
  }
  document.addEventListener('fullscreenchange', () => {
    const fs = !!document.fullscreenElement;
    document.body.classList.toggle('is-fs', fs);
    setIcon(el.bFull, fs ? 'minimize' : 'maximize');
    el.bFull.dataset.tip = fs ? 'Tam ekrandan çıx · Ctrl+Alt+Shift+F' : 'Tam ekran · Ctrl+Alt+Shift+F';
    if (fs) showBar(2200);
    else { el.topbar.classList.remove('show'); if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock(); }
  });
  el.fsHint.addEventListener('mouseenter', () => { if (document.body.classList.contains('is-fs') && !gameOn) showBar(0); });
  el.topbar.addEventListener('mouseleave', () => { if (document.body.classList.contains('is-fs')) { clearTimeout(hideBarTimer); hideBarTimer = setTimeout(hideBar, 700); } });
  el.bFull.onclick = toggleFullscreen;

  // ---------------------------------------------------------------------------------------------
  // popovers
  let openPop = null, openBtn = null;
  function togglePop(pop, anchor) {
    if (openPop === pop) return closePopovers();
    closePopovers();
    openPop = pop; openBtn = anchor;
    pop.hidden = false;
    document.body.classList.add('pop-open');
    anchor.classList.add('active');
    const r = anchor.getBoundingClientRect();
    const w = pop.offsetWidth;
    pop.style.left = `${Math.round(util.clamp(r.right - w, 8, window.innerWidth - w - 8))}px`;
    pop.style.top = `${Math.round(r.bottom + 8)}px`;
  }
  function closePopovers() {
    if (!openPop) return;
    openPop.hidden = true;
    document.body.classList.remove('pop-open');
    if (openBtn && !(openBtn === el.bGame || openBtn === el.bClip || openBtn === el.bAudio)) openBtn.classList.remove('active');
    openPop = openBtn = null;
    if (el.sess && !el.sess.hidden) el.layer.focus({ preventScroll: true });
  }
  document.addEventListener('mousedown', (e) => {
    if (openPop && !openPop.contains(e.target) && !(openBtn && openBtn.contains(e.target))) closePopovers();
  }, true);

  // quality
  const segVal = (seg, v) => $$('button', seg).forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  function renderQuality() {
    const v = cfg.viewer;
    segVal($('#qPreset'), v.preset);
    segVal($('#qCursor'), v.localCursor);
    $('#qFps').value = String(v.fps || 0);
    $('#qRes').value = v.res || '';
    $('#qKbps').value = String(v.kbps || 0);
    $('#qCodec').value = v.codec || 'h264';
  }
  function applyQuality() {
    saveViewer();
    if (live()) S.setPrefs(computePrefs(cfg.viewer));
  }
  $('#qPreset').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    cfg.viewer.preset = b.dataset.v; cfg.viewer.fps = 0; cfg.viewer.res = ''; cfg.viewer.kbps = 0;
    renderQuality(); applyQuality();
  });
  $('#qCursor').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    cfg.viewer.localCursor = b.dataset.v; renderQuality(); applyCursor(); saveViewer();
  });
  $('#qFps').onchange = (e) => { cfg.viewer.fps = +e.target.value; applyQuality(); };
  $('#qRes').onchange = (e) => { cfg.viewer.res = e.target.value; applyQuality(); };
  $('#qKbps').onchange = (e) => { cfg.viewer.kbps = +e.target.value; applyQuality(); };
  $('#qCodec').onchange = (e) => {
    cfg.viewer.codec = e.target.value; saveViewer();
    if (S) { closePopovers(); ui.toast('Kodek dəyişdirilir', 'Bağlantı yenilənir…', { icon: 'refresh', timeout: 2500 }); startSession(); }
  };
  el.bQuality.onclick = () => { renderQuality(); togglePop(el.popQuality, el.bQuality); };
  function applyCursor() {
    el.layer.classList.remove('cur-dot', 'cur-arrow', 'cur-none');
    el.layer.classList.add('cur-' + (cfg.viewer.localCursor || 'dot'));
  }

  // special keys
  const COMBOS = [
    ['Tapşırıq meneceri', 'Ctrl+Shift+Esc', ['ControlLeft', 'ShiftLeft', 'Escape']],
    ['Start menyusu', 'Win', ['MetaLeft']],
    ['Masaüstünü göstər', 'Win+D', ['MetaLeft', 'KeyD']],
    ['Fayl Explorer', 'Win+E', ['MetaLeft', 'KeyE']],
    ['İcra et (Run)', 'Win+R', ['MetaLeft', 'KeyR']],
    ['Pəncərələr arası keçid', 'Alt+Tab', ['AltLeft', 'Tab']],
    ['Tapşırıq görünüşü', 'Win+Tab', ['MetaLeft', 'Tab']],
    ['Pəncərəni bağla', 'Alt+F4', ['AltLeft', 'F4']],
    ['Ekran şəkli', 'PrtSc', ['PrintScreen']],
    ['Ekran kəsimi', 'Win+Shift+S', ['MetaLeft', 'ShiftLeft', 'KeyS']],
  ];
  const keysList = $('#keysList');
  for (const [label, hint, keys] of COMBOS) {
    const b = ui.h('<button class="menu-item"><span class="mi-main"></span><span class="kbd"></span></button>');
    $('.mi-main', b).textContent = label;
    $('.kbd', b).textContent = hint;
    b.onclick = () => {
      if (!live()) return;
      for (const k of keys) S.key(k, true);
      for (const k of keys.slice().reverse()) S.key(k, false);
      closePopovers();
    };
    keysList.appendChild(b);
  }
  el.bKeys.onclick = () => togglePop(el.popKeys, el.bKeys);

  // displays
  function renderDisplays() {
    el.bDisplays.hidden = displays.length < 2;
    const list = $('#displaysList');
    list.innerHTML = '';
    displays.forEach((d) => {
      const b = ui.h(`<button class="menu-item${String(d.id) === String(curDisplay) ? ' on' : ''}">${ui.icon('monitor')}<span class="mi-main"><span class="mi-name"></span><span class="mi-sub"></span></span>${String(d.id) === String(curDisplay) ? ui.icon('check') : ''}</button>`);
      $('.mi-name', b).textContent = `${d.name || 'Monitor'}${d.primary ? ' · əsas' : ''}`;
      $('.mi-sub', b).textContent = `${d.width}×${d.height}${d.scale && d.scale !== 1 ? ` · ${Math.round(d.scale * 100)}%` : ''}`;
      b.onclick = () => { if (live()) S.selectDisplay(String(d.id)); closePopovers(); };
      list.appendChild(b);
    });
  }
  el.bDisplays.onclick = () => togglePop(el.popDisplays, el.bDisplays);

  // ---------------------------------------------------------------------------------------------
  // audio
  function renderAudio() {
    el.bAudio.classList.toggle('active', !!cfg.viewer.audio);
    setIcon(el.bAudio, cfg.viewer.audio ? 'volume' : 'volumeX');
    el.audio.muted = !cfg.viewer.audio;
  }
  function toggleAudio() {
    cfg.viewer.audio = !cfg.viewer.audio;
    renderAudio(); saveViewer();
    if (cfg.viewer.audio) el.audio.play().catch(() => {});
  }
  el.bAudio.onclick = toggleAudio;

  // ---------------------------------------------------------------------------------------------
  // clipboard sync (text)
  let lastClip = null;
  let webClipDenied = false;
  async function readLocalClipboard() {
    if (APP) return N.clipboardRead();
    if (webClipDenied || !navigator.clipboard || !navigator.clipboard.readText || !document.hasFocus()) return null;
    try { return await navigator.clipboard.readText(); }
    catch (e) {
      if (e && e.name === 'NotAllowedError' && !webClipDenied) {
        webClipDenied = true;
        ui.toast('Pano icazəsi verilmədi', 'Kopyaladığınız mətn uzaq kompüterə ötürülməyəcək. Ünvan sətrindəki kilid ikonundan icazə verə bilərsiniz.', { kind: 'warn', timeout: 7000 });
      }
      return null;
    }
  }
  let clipBusy = false;
  async function syncClipboardOut(force) {
    if (!live() || !cfg.viewer.clipboard || clipBusy) return;
    clipBusy = true;
    try {
      const t = await readLocalClipboard();
      if (typeof t === 'string' && t && (t !== lastClip || force === true && lastClip === null)) {
        lastClip = t;
        S.sendClipboard(t);
      }
    } finally { clipBusy = false; }
  }
  async function onRemoteClipboard(text) {
    if (!cfg.viewer.clipboard) return;
    lastClip = text;
    try {
      if (APP) N.clipboardWrite(text);
      else await navigator.clipboard.writeText(text);
      flash(el.bClip);
    } catch { pendingClip = text; }
  }
  let pendingClip = null;
  window.addEventListener('focus', () => {
    if (pendingClip != null && !APP && navigator.clipboard) { const t = pendingClip; pendingClip = null; navigator.clipboard.writeText(t).catch(() => {}); }
    setTimeout(() => syncClipboardOut(), 60);
  });
  setInterval(() => { if (document.hasFocus()) syncClipboardOut(); }, APP ? 1000 : 2000);
  function flash(b) { b.classList.add('flash'); setTimeout(() => b.classList.remove('flash'), 600); }
  function renderClip() { el.bClip.classList.toggle('active', !!cfg.viewer.clipboard); el.bClip.dataset.tip = cfg.viewer.clipboard ? 'Pano sinxronu: açıq' : 'Pano sinxronu: bağlı'; }
  el.bClip.onclick = () => {
    cfg.viewer.clipboard = !cfg.viewer.clipboard;
    renderClip(); saveViewer();
    if (live()) S.setPrefs({ clipboard: cfg.viewer.clipboard });
    ui.toast(cfg.viewer.clipboard ? 'Pano sinxronu açıldı' : 'Pano sinxronu bağlandı', cfg.viewer.clipboard ? 'Kopyalanan mətn hər iki tərəfdə əlçatan olacaq.' : null, { icon: 'clipboard', timeout: 2500 });
    if (cfg.viewer.clipboard) syncClipboardOut();
  };

  // ---------------------------------------------------------------------------------------------
  // files
  function sendFiles(files) {
    if (!live()) { ui.toast('Bağlantı yoxdur', 'Fayl göndərmək üçün əvvəlcə qoşulun.', { kind: 'warn' }); return; }
    for (const f of files) sendOne(f);
  }
  function sendOne(file) {
    const t = ui.toast(`Göndərilir: ${file.name}`, `0 / ${util.fmtBytes(file.size)}`, { icon: 'upload', progress: true, timeout: 0 });
    const t0 = performance.now();
    let done = false;
    let job;
    try {
      job = S.sendFile(file, (sent, total) => {
        const sec = (performance.now() - t0) / 1000;
        t.set(null, `${util.fmtBytes(sent)} / ${util.fmtBytes(total)} · ${util.fmtBytes(sec > 0 ? sent / sec : 0)}/s`);
        t.progress(total ? sent / total : 1);
      });
    } catch (e) { t.set('Fayl göndərilmədi', String(e.message || e), 'bad'); t.autoclose(5000); return; }
    t.onclose = () => { if (!done) job.cancel(); };
    job.promise.then(() => {
      done = true;
      t.progress(1);
      t.set(`Göndərildi: ${file.name}`, `${util.fmtBytes(file.size)} · uzaq kompüterdə Yükləmələr\\Körpü qovluğunda`, 'ok');
      t.autoclose(5000);
    }, (e) => {
      done = true;
      t.set(`Göndərilmədi: ${file.name}`, String((e && e.message) || e), 'bad');
      t.autoclose(6000);
    });
  }
  el.bFile.onclick = () => { if (live()) el.filePick.click(); };
  el.filePick.onchange = () => { const fl = Array.from(el.filePick.files || []); el.filePick.value = ''; if (fl.length) sendFiles(fl); };
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e) || el.sess.hidden) return; e.preventDefault(); dragDepth++; el.drop.hidden = false; });
  window.addEventListener('dragover', (e) => { if (!hasFiles(e) || el.sess.hidden) return; e.preventDefault(); e.dataTransfer.dropEffect = live() ? 'copy' : 'none'; });
  window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) el.drop.hidden = true; });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); dragDepth = 0; el.drop.hidden = true;
    if (!el.sess.hidden) sendFiles(Array.from(e.dataTransfer.files || []));
  });

  // incoming files from the remote computer
  function makeFileSink() {
    const byMeta = new WeakMap();
    return {
      async begin(meta) {
        const toast = ui.toast(`Qəbul edilir: ${meta.name}`, `0 / ${util.fmtBytes(meta.size)}`, { icon: 'download', progress: true, timeout: 0, closable: false });
        let h;
        if (APP) h = { meta, toast, id: await N.fileBegin(meta) };
        else {
          if (meta.size > 2 * 1024 * 1024 * 1024) { toast.close(); throw new Error('Brauzerdə 2 GB-dan böyük fayl qəbul edilə bilmir'); }
          h = { meta, toast, parts: [] };
        }
        h.t0 = performance.now(); h.shown = 0;
        byMeta.set(meta, h);
        return h;
      },
      chunk(h, u8) { if (APP) N.fileChunk(h.id, u8); else h.parts.push(u8); },
      progress(meta, got) {
        const h = byMeta.get(meta);
        const now = performance.now();
        if (!h || now - h.shown < 150) return;
        h.shown = now;
        const sec = (now - h.t0) / 1000;
        h.toast.set(null, `${util.fmtBytes(got)} / ${util.fmtBytes(meta.size)} · ${util.fmtBytes(sec > 0 ? got / sec : 0)}/s`);
        h.toast.progress(meta.size ? got / meta.size : 1);
      },
      async end(h) {
        if (APP) {
          const r = await N.fileEnd(h.id);
          h.toast.set(`Fayl qəbul edildi: ${r.name}`, 'Yükləmələr\\Körpü qovluğunda saxlanıldı.', 'ok');
        } else {
          const blob = new Blob(h.parts, { type: h.meta.mime || 'application/octet-stream' });
          h.parts = null;
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = h.meta.name; document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(a.href), 60000);
          h.toast.set(`Fayl qəbul edildi: ${h.meta.name}`, 'Brauzerin Yükləmələr qovluğuna saxlanıldı.', 'ok');
        }
        h.toast.progress(1); h.toast.autoclose(6000);
        return {};
      },
      abort(h) {
        if (!h) return;
        if (APP && h.id) N.fileAbort(h.id);
        h.parts = null;
        h.toast.set(`Fayl qəbul edilmədi: ${h.meta.name}`, 'Ötürmə dayandırıldı.', 'bad'); h.toast.autoclose(5000);
      },
    };
  }

  // ---------------------------------------------------------------------------------------------
  el.bLeave.onclick = leave;
  window.addEventListener('beforeunload', (e) => { if (!APP && (streaming || reconnect)) { e.preventDefault(); e.returnValue = ''; } });
  window.addEventListener('pagehide', () => { if (S) S.close('user'); });

  function enterSession() {
    el.cs.hidden = true;
    el.sess.hidden = false;
    el.name.textContent = T.label || 'Qoşulur…';
    el.code.textContent = util.formatCode(T.code);
    el.ping.textContent = '— ms'; el.fps.textContent = '— fps'; el.dot.className = 'dot';
    el.stats.hidden = true; el.metrics.classList.remove('active');
    displays = []; renderDisplays();
    applyCursor(); renderAudio(); renderClip();
    lastClip = null;
    startSession();
  }

  // ---------------------------------------------------------------------------------------------
  // browser mode: connect screen
  function recentList() { return (store.load().recent || []).slice(0, 8); }
  function rememberWeb(name) {
    const d = store.load();
    const list = (d.recent || []).filter((r) => r.code !== T.code);
    const remember = $('#csRemember').checked;
    if (remember) list.unshift({ code: T.code, name: name || '', password: T.password || '', last: Date.now() });
    d.recent = list.slice(0, 8);
    d.lastCode = T.code;
    store.save(d);
  }
  function renderRecent() {
    const list = recentList();
    $('#csRecent').hidden = !list.length;
    const box = $('#csRecentList');
    box.innerHTML = '';
    for (const r of list) {
      const it = ui.h(`<div class="recent-item" tabindex="0"><span class="ri-ico">${ui.icon('monitor')}</span><div class="ri-main"><div class="ri-name"></div><div class="ri-meta"></div></div><button class="icon-btn" aria-label="Sil" data-tip="Siyahıdan sil" data-tip-pos="left">${ui.icon('x')}</button></div>`);
      $('.ri-name', it).textContent = r.name || 'Uzaq kompüter';
      $('.ri-meta', it).textContent = `${util.formatCode(r.code)} · ${util.timeAgo(r.last)}${r.password ? ' · şifrə saxlanılıb' : ''}`;
      const go = () => {
        $('#csCode').value = util.formatCode(r.code);
        $('#csPass').value = r.password || '';
        if (r.password) connectFromForm(); else $('#csPass').focus();
      };
      it.onclick = (e) => { if (!e.target.closest('button')) go(); };
      it.onkeydown = (e) => { if (e.key === 'Enter') go(); };
      $('button', it).onclick = () => { const d = store.load(); d.recent = (d.recent || []).filter((x) => x.code !== r.code); store.save(d); renderRecent(); };
      box.appendChild(it);
    }
  }
  async function connectFromForm() {
    const code = util.digitsOnly($('#csCode').value);
    if (code.length < 6) { $('#csCode').focus(); ui.toast('Kodu daxil edin', 'Cihaz kodu uzaq kompüterdəki Körpü pəncərəsində göstərilir.', { kind: 'warn' }); return; }
    const rec = recentList().find((r) => r.code === code);
    let password = $('#csPass').value;
    // Leaving and coming back (or reopening the page) must not silently drop the saved password.
    if (!password && rec && rec.password) { password = rec.password; $('#csPass').value = password; }
    if (!password) {
      const ok = await ui.modal({
        title: 'Şifrə daxil edilməyib', icon: 'lock', tone: 'warn',
        text: 'Şifrə ilə dərhal qoşulursunuz. Şifrəsiz qoşulsanız, uzaq kompüterdə kimsə “İcazə ver” basmalıdır.',
        actions: [{ label: 'Şifrəni yazım', kind: 'primary', value: false, default: true }, { label: 'Şifrəsiz — təsdiq istə', kind: 'ghost', value: true }],
      });
      if (!ok) { $('#csPass').focus(); return; }
    }
    T.code = code;
    T.password = password;
    T.label = (rec && rec.name) || '';
    T.viewerName = cfg.name || defaultName();
    enterSession();
  }
  async function openWebSettings() {
    const n = cfg.network, t = n.turn || {};
    const esc = util.escapeHtml;
    const r = await ui.modal({
      title: 'Parametrlər', icon: 'settings', wide: true,
      html: `
        <div class="field"><label class="label">Bu cihazın adı (uzaq kompüterdə görünür)</label><input class="input" id="wsName" value="${esc(cfg.name)}" placeholder="${esc(defaultName())}" maxlength="60"></div>
        <div class="field"><label class="label">TURN server (məhdud şəbəkələr üçün, istəyə bağlı)</label><input class="input mono" id="wsTurn" value="${esc(t.url || '')}" placeholder="turn:turn.example.com:3478"></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
          <div class="field"><label class="label">TURN istifadəçi adı</label><input class="input" id="wsTurnU" value="${esc(t.username || '')}" autocomplete="off"></div>
          <div class="field"><label class="label">TURN şifrəsi</label><input class="input" id="wsTurnP" type="password" value="${esc(t.credential || '')}" autocomplete="off"></div>
        </div>
        <div class="field"><label class="label">Siqnal serveri (hər iki tərəfdə eyni olmalıdır)</label><input class="input mono" id="wsSig" value="${esc((n.signal && n.signal.host) || K.const.DEFAULT_SIGNAL.host)}"></div>`,
      actions: [{ label: 'Ləğv et', kind: 'ghost', value: null }, { label: 'Yadda saxla', kind: 'primary', default: true, validate: (m) => ({
        name: $('#wsName', m).value.trim(), turn: { url: $('#wsTurn', m).value.trim(), username: $('#wsTurnU', m).value.trim(), credential: $('#wsTurnP', m).value },
        sig: $('#wsSig', m).value.trim() || K.const.DEFAULT_SIGNAL.host,
      }) }],
    });
    if (!r) return;
    cfg.name = r.name;
    cfg.network = { signal: Object.assign({}, K.const.DEFAULT_SIGNAL, r.sig === K.const.DEFAULT_SIGNAL.host ? {} : { host: r.sig, key: 'peerjs' }), turn: r.turn };
    const d = store.load(); d.name = cfg.name; d.network = cfg.network; store.save(d);
    ui.toast('Parametrlər saxlanıldı', null, { kind: 'ok', timeout: 2000 });
  }

  function initWeb() {
    $('#csBrand').insertAdjacentHTML('afterbegin', ui.LOGO);
    // On the hosted site (https) offer the Windows app; the standalone file has no download page next to it.
    $('#csDownload').hidden = location.protocol !== 'https:';
    const code = $('#csCode');
    code.addEventListener('input', () => {
      const d = util.digitsOnly(code.value).slice(0, 9);
      const f = util.formatCode(d);
      if (code.value !== f) code.value = f;
    });
    code.addEventListener('paste', (e) => {
      const t = (e.clipboardData && e.clipboardData.getData('text')) || '';
      if (/\d{3}\D?\d{3}\D?\d{3}/.test(t)) { e.preventDefault(); code.value = util.formatCode(util.digitsOnly(t).slice(0, 9)); $('#csPass').focus(); }
    });
    const eye = $('#csEye');
    eye.onclick = () => {
      const p = $('#csPass');
      p.type = p.type === 'password' ? 'text' : 'password';
      setIcon(eye, p.type === 'password' ? 'eye' : 'eyeOff');
    };
    $('#csForm').onsubmit = (e) => { e.preventDefault(); connectFromForm(); };
    $('#csSettings').onclick = openWebSettings;
    const q = new URLSearchParams(location.search);
    const d = store.load();
    const pre = util.digitsOnly(q.get('code') || '') || d.lastCode || '';
    if (pre) {
      code.value = util.formatCode(pre);
      const rec = (d.recent || []).find((r) => r.code === pre);
      if (rec && rec.password) $('#csPass').value = rec.password;
    }
    // Typing a remembered code fills its saved password too.
    code.addEventListener('input', () => {
      const rec = recentList().find((r) => r.code === util.digitsOnly(code.value));
      if (rec && rec.password && !$('#csPass').value) $('#csPass').value = rec.password;
    });
    renderRecent();
    el.cs.hidden = false;
    setTimeout(() => (pre ? $('#csPass') : code).focus(), 50);
  }

  async function initApp() {
    const p = await N.sessionParams();
    if (!p) { el.sess.hidden = false; showOverlay({ icon: 'alert', title: 'Sessiya tapılmadı', text: 'Bu pəncərəni bağlayıb Körpü-dən yenidən qoşulun.', actions: [leaveBtn('Bağla')] }); return; }
    T.code = p.code; T.password = p.password || ''; T.label = p.label || ''; T.viewerName = p.viewerName || 'Körpü';
    Object.assign(cfg.viewer, p.viewer || {});
    if (p.network) cfg.network = p.network;
    enterSession();
  }

  if (APP) initApp().catch((e) => { console.error(e); showOverlay({ icon: 'alert', title: 'Xəta', text: String(e.message || e), actions: [leaveBtn('Bağla')] }); });
  else initWeb();
})(globalThis.Korpu = globalThis.Korpu || {});
