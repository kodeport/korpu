/* Körpü — main window: Share (host), Connect, Settings. Talks to the main process via window.korpuNative. */
(function (K) {
  'use strict';
  const { util, ui } = K;
  const { $, $$ } = ui;

  async function boot() {
    // Dev convenience: outside Electron (http://localhost) load a mock bridge so the UI can be tested in a browser.
    if (!window.korpuNative && location.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
      await new Promise((res, rej) => { const s = document.createElement('script'); s.src = '/dev/mock-native.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
    }
    if (!window.korpuNative) { document.body.innerHTML = '<p style="padding:40px">Körpü yalnız masaüstü proqramında işləyir.</p>'; return; }
    await main(window.korpuNative);
  }

  async function main(N) {
    let cfg = await N.getConfig();
    let info = await N.appInfo().catch(() => ({}));
    let creds = null;
    let pwVisible = false;

    $('#brandLogo').innerHTML = ui.LOGO;
    ui.hydrateIcons(document);
    const setIcon = (btn, name) => { const i = $('.icon', btn); if (i) i.outerHTML = ui.icon(name); };

    // ---------------------------------------------------------------------------------------------
    // navigation
    function go(page) {
      $$('.nav-item').forEach((b) => b.classList.toggle('on', b.dataset.page === page));
      $$('.page').forEach((p) => { p.hidden = p.id !== `page-${page}`; });
      if (page === 'connect') setTimeout(() => $('#connCode').focus(), 30);
      if (page === 'settings') renderSettings();
    }
    $$('.nav-item').forEach((b) => { b.onclick = () => go(b.dataset.page); });

    // ---------------------------------------------------------------------------------------------
    // host platform
    let hostDisplays = [];
    const approvalClosers = new Map();   // sid -> close fn of an open approval dialog
    const platform = {
      deviceName: () => cfg.deviceName || 'Körpü',
      settings: () => ({ allowApproval: !!cfg.allowApproval, shareAudio: cfg.shareAudio !== false }),
      password: async () => (creds ? creds.password : ''),
      async displays() {
        hostDisplays = await N.listDisplays();
        return hostDisplays.map((d) => ({ id: d.id, name: d.name, width: d.width, height: d.height, primary: d.primary, scale: d.scale, hz: d.hz }));
      },
      async capture(displayId, { fps, audio }) {
        if (!hostDisplays.length) await platform.displays();
        const d = hostDisplays.find((x) => String(x.id) === String(displayId)) || hostDisplays.find((x) => x.primary) || hostDisplays[0];
        if (d && d.sourceId) {
          const video = { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: d.sourceId, maxWidth: d.width, maxHeight: d.height, maxFrameRate: fps } };
          try {
            if (audio) {
              try { return await navigator.mediaDevices.getUserMedia({ video, audio: { mandatory: { chromeMediaSource: 'desktop' } } }); }
              catch (e) { console.warn('[korpu] audio loopback failed, video only', e); }
            }
            return await navigator.mediaDevices.getUserMedia({ video, audio: false });
          } catch (e) { console.warn('[korpu] desktop capture failed, trying getDisplayMedia', e); }
        }
        await N.prepareCapture(d ? d.id : '');
        return navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: fps, max: fps } }, audio: !!audio });
      },
      inject: (a, displayId) => N.input(a, displayId),
      releaseInput: () => N.inputRelease(),
      secureDisplay: (displayId) => { if (N.secureDisplay) N.secureDisplay(displayId); },
      secureTrack: () => secureFeed.track(),
      setClipboard: (t) => { lastClip = t; N.clipboardWrite(t); },
      requestApproval: ({ sid, name }) => approvalPrompt(sid, name),
      fileSink: (sess) => hostFileSink(sess),
    };

    const svc = new K.HostService(platform);
    let sigError = null;
    svc.on('status', (s) => { if (s === 'open') sigError = null; renderStatus(); pushState(); });
    svc.on('signal-error', (e) => { sigError = e && e.code; renderStatus(); });
    svc.on('sessions', () => {
      // A viewer that gave up (or switched to the password) no longer needs the approval dialog.
      const live = new Set(svc.list().map((s) => s.sid));
      for (const [sid, close] of approvalClosers) if (!live.has(sid)) { approvalClosers.delete(sid); close(false); }
      renderSessions(); pushState();
    });
    svc.on('session-start', (s) => {
      ui.toast('Yeni qoşulma', `${s.name} bu kompüterə qoşuldu.`, { kind: 'ok', icon: 'users', timeout: 5000 });
    });
    svc.on('lockout', ({ ms }) => {
      ui.toast('Şübhəli cəhdlər', `Ardıcıl 5 yanlış şifrə cəhdi oldu. Yeni cəhdlər ${Math.round(ms / 1000)} saniyə bloklandı. Tanımırsınızsa, Parametrlərdən şifrəni yeniləyin.`, { kind: 'warn', icon: 'shield', timeout: 12000 });
    });
    svc.on('session-end', (s) => { ui.toast('Qoşulma bitdi', `${s.name} ayrıldı.`, { icon: 'logout', timeout: 3500 }); });
    function pushState() { N.hostState({ status: svc.status, sessions: svc.list() }); }

    async function startHosting() {
      creds = await N.hostCreds();
      renderCreds();
      const net = cfg.network || {};
      svc.start({ code: creds.code, token: creds.token, signal: (net.signal && net.signal.host) ? net.signal : K.const.DEFAULT_SIGNAL, iceServers: K.iceServers(net.turn) });
    }
    function stopHosting() { svc.stop(); }

    // approval dialog for password-less requests (auto-rejects after 30 s — nobody may be at the PC)
    async function approvalPrompt(sid, name) {
      N.showMain().catch(() => {});
      const ok = await ui.modal({
        title: 'Qoşulma sorğusu', icon: 'shield', tone: 'warn',
        text: `“${name}” bu kompüterə şifrəsiz qoşulmaq və onu idarə etmək istəyir. Tanımırsınızsa, rədd edin.`,
        actions: [{ label: 'Rədd et', kind: 'ghost', value: false }, { label: 'İcazə ver', kind: 'primary', value: true }],
        timeout: 30, timeoutValue: false, cancelValue: false, dismissable: false,
        onOpen: (_m, finish) => approvalClosers.set(sid, finish),
      });
      approvalClosers.delete(sid);
      return !!ok;
    }

    // incoming files (viewer → this PC): Downloads\Körpü
    function hostFileSink(sess) {
      const byMeta = new WeakMap();
      return {
        async begin(meta) {
          const toast = ui.toast(`${sess.name} fayl göndərir`, `${meta.name} · 0 / ${util.fmtBytes(meta.size)}`, { icon: 'download', progress: true, timeout: 0, closable: false });
          const h = { meta, toast, id: await N.fileBegin(meta), t0: performance.now(), shown: 0 };
          byMeta.set(meta, h);
          return h;
        },
        chunk(h, u8) { N.fileChunk(h.id, u8); },
        progress(meta, got) {
          const h = byMeta.get(meta); const now = performance.now();
          if (!h || now - h.shown < 200) return;
          h.shown = now;
          h.toast.set(null, `${meta.name} · ${util.fmtBytes(got)} / ${util.fmtBytes(meta.size)}`);
          h.toast.progress(meta.size ? got / meta.size : 1);
        },
        async end(h) {
          const r = await N.fileEnd(h.id);
          h.toast.set('Fayl qəbul edildi', `${r.name} · Yükləmələr\\Körpü`, 'ok');
          h.toast.progress(1); h.toast.autoclose(6000);
          return {};
        },
        abort(h) { if (!h) return; N.fileAbort(h.id); h.toast.set('Fayl qəbul edilmədi', h.meta.name, 'bad'); h.toast.autoclose(5000); },
      };
    }

    // clipboard: this PC → viewers (text), polled once per second while someone is connected
    let lastClip = null;
    setInterval(async () => {
      if (!svc.active().length) return;
      try {
        const t = await N.clipboardRead();
        if (typeof t === 'string' && t && t !== lastClip) { lastClip = t; svc.broadcastClipboard(t); }
      } catch { /* ignore */ }
    }, 1000);

    // Secure desktop (UAC prompt, lock screen): the system agent sends JPEG frames, drawn onto a canvas
    // whose stream stands in for the screen capture while it lasts.
    const secureFeed = (() => {
      let canvas = null, ctx = null, track = null, busy = false, pending = null;
      function ensure() {
        if (canvas) return;
        canvas = document.createElement('canvas');
        canvas.width = 1280; canvas.height = 720;
        ctx = canvas.getContext('2d', { alpha: false });
        ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      async function draw(w, h, bytes) {
        if (busy) { pending = [w, h, bytes]; return; }
        busy = true;
        try {
          ensure();
          const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
          if (canvas.width !== bmp.width || canvas.height !== bmp.height) { canvas.width = bmp.width; canvas.height = bmp.height; }
          ctx.drawImage(bmp, 0, 0);
          bmp.close();
        } catch (e) { console.warn('[korpu] secure frame', e); }
        busy = false;
        if (pending) { const p = pending; pending = null; draw(...p); }
      }
      return {
        draw,
        track() {
          ensure();
          if (!track || track.readyState === 'ended') { track = canvas.captureStream(15).getVideoTracks()[0]; track.contentHint = 'detail'; }
          return track;
        },
      };
    })();
    if (N.secureState) {
      N.on('secure:frame', (w, h, bytes) => secureFeed.draw(w, h, bytes));
      N.on('secure:state', (st) => svc.setSecure(st));
      N.on('agent:changed', () => { refreshInput(); if (!$('#page-settings').hidden) renderAgent(); });
      N.secureState().then((st) => svc.setSecure(st)).catch(() => {});
    }

    N.on('host:kick-all', () => svc.kickAll());
    N.on('cfg:changed', (c) => { cfg = c; renderRecent(); renderSide(); renderChecks(); });

    // ---------------------------------------------------------------------------------------------
    // share page
    function renderCreds() {
      $('#codeValue').textContent = creds ? util.formatCode(creds.code) : '— — —';
      const pv = $('#pwValue');
      pv.textContent = creds ? (pwVisible ? creds.password : '•'.repeat(Math.max(8, creds.password.length))) : '••••••••';
      pv.classList.toggle('pw-hidden', !pwVisible);
      setIcon($('#pwEye'), pwVisible ? 'eyeOff' : 'eye');
      $('#pwEye').dataset.tip = pwVisible ? 'Gizlət' : 'Göstər';
      renderSide();
    }
    function renderSide() {
      $('#sideName').textContent = cfg.deviceName || '—';
      $('#sideCode').textContent = creds ? util.formatCode(creds.code) : '— — —';
    }
    const STATUS = {
      open: ['ok', 'Hazırdır — qoşulmaları qəbul edir', 'Onlayn'],
      connecting: ['warn', 'Serverə qoşulur…', 'Qoşulur…'],
      reconnecting: ['bad', 'Serverlə əlaqə yoxdur — avtomatik yenidən cəhd edilir', 'Əlaqə yoxdur'],
      closed: ['', 'Paylaşım söndürülüb', 'Söndürülüb'],
      off: ['', 'Paylaşım söndürülüb — heç kim qoşula bilməz', 'Söndürülüb'],
    };
    function renderStatus() {
      let [tone, text, short] = STATUS[svc.status] || STATUS.connecting;
      if (sigError === 'id-taken' && svc.status !== 'open') { tone = 'warn'; text = 'Kod hələ köhnə bağlantıda qeydiyyatdadır — bir neçə saniyəyə bərpa olunacaq'; short = 'Gözlənilir…'; }
      if (!cfg.hosting) { tone = ''; text = STATUS.off[1]; short = STATUS.off[2]; }
      $('#hsDot').className = 'dot ' + tone;
      $('#hsText').textContent = text;
      $('#tbState .dot').className = 'dot ' + tone;
      $('.tb-state-text').textContent = short;
      $('#creds').classList.toggle('off', !cfg.hosting);
      $('#hostingToggle').checked = !!cfg.hosting;
      $('#hostingLabel').textContent = cfg.hosting ? 'Paylaşım aktivdir' : 'Paylaşım söndürülüb';
      $('.host-toggle').classList.toggle('off', !cfg.hosting);
      renderChecks();
    }

    const STATE_TXT = { negotiating: 'Bağlantı qurulur', auth: 'Yoxlanılır', approval: 'Təsdiq gözləyir', active: 'Aktiv' };
    function renderSessions() {
      const list = svc.list();
      const box = $('#sessList');
      $('#sessEmpty').hidden = list.length > 0;
      $('#kickAll').hidden = list.filter((s) => s.state === 'active').length < 2;
      const active = list.filter((s) => s.state === 'active').length;
      $('#navBadge').hidden = !active;
      $('#navBadge').textContent = String(active);
      box.innerHTML = '';
      for (const s of list) {
        const isActive = s.state === 'active';
        const el = ui.h(`<div class="sess${isActive ? '' : ' pending'}">
          <span class="sess-ico">${ui.icon(isActive ? 'monitor' : 'clock')}</span>
          <div class="sess-main"><div class="sess-name"></div><div class="sess-meta"><span class="pill ${isActive ? 'ok' : 'warn'}"></span><span class="sess-dur mono"></span><span class="sess-route"></span></div></div>
          <div class="sess-actions">
            ${isActive ? `<button class="icon-btn" data-act="file" data-tip="Fayl göndər">${ui.icon('upload')}</button>` : ''}
            <button class="btn btn-sm btn-danger" data-act="kick">${ui.icon('power')}<span>Ayır</span></button>
          </div></div>`);
        $('.sess-name', el).textContent = s.name;
        $('.pill', el).textContent = STATE_TXT[s.state] || s.state;
        $('.sess-route', el).textContent = s.route ? (s.route === 'p2p' ? '· birbaşa P2P' : '· TURN relay') : '';
        el.dataset.sid = s.sid;
        el.dataset.since = String(s.authedAt || s.started);
        $('[data-act="kick"]', el).onclick = async () => {
          const ok = await ui.modal({ title: 'Bağlantı kəsilsin?', text: `${s.name} bu kompüterdən ayrılacaq.`, icon: 'power', tone: 'bad', actions: [{ label: 'Ləğv et', kind: 'ghost', value: false }, { label: 'Ayır', kind: 'danger', value: true, default: true }] });
          if (ok) svc.kick(s.sid);
        };
        const fb = $('[data-act="file"]', el);
        if (fb) fb.onclick = () => pickFilesFor(s.sid);
        box.appendChild(el);
      }
      tickDurations();
    }
    function tickDurations() {
      for (const el of $$('#sessList .sess')) $('.sess-dur', el).textContent = util.fmtDuration(Date.now() - Number(el.dataset.since));
    }
    setInterval(tickDurations, 1000);

    let fileTarget = null;
    function pickFilesFor(sid) { fileTarget = sid; $('#hostFilePick').click(); }
    $('#hostFilePick').onchange = () => {
      const files = Array.from($('#hostFilePick').files || []);
      $('#hostFilePick').value = '';
      const sess = svc.sessions.get(fileTarget);
      if (!sess || !sess.authed) return;
      for (const f of files) {
        const t = ui.toast(`Göndərilir: ${f.name}`, `${sess.name} · 0 / ${util.fmtBytes(f.size)}`, { icon: 'upload', progress: true, timeout: 0 });
        let done = false;
        const job = sess.sendFile(f, (sent, total) => { t.set(null, `${sess.name} · ${util.fmtBytes(sent)} / ${util.fmtBytes(total)}`); t.progress(total ? sent / total : 1); });
        t.onclose = () => { if (!done) job.cancel(); };
        job.promise.then(() => { done = true; t.set(`Göndərildi: ${f.name}`, sess.name, 'ok'); t.autoclose(4000); }, (e) => { done = true; t.set(`Göndərilmədi: ${f.name}`, String((e && e.message) || e), 'bad'); t.autoclose(6000); });
      }
    };
    $('#kickAll').onclick = () => svc.kickAll();

    $('#copyCode').onclick = async () => { if (creds && await ui.copyText(creds.code)) ui.toast('Kod kopyalandı', util.formatCode(creds.code), { kind: 'ok', timeout: 2000 }); };
    $('#pwCopy').onclick = async () => { if (creds && await ui.copyText(creds.password)) ui.toast('Şifrə kopyalandı', null, { kind: 'ok', timeout: 2000 }); };
    $('#pwEye').onclick = () => { pwVisible = !pwVisible; renderCreds(); };
    async function newPassword() {
      const ok = await ui.modal({ title: 'Yeni şifrə yaradılsın?', text: 'Köhnə şifrə dərhal etibarsız olacaq. Aktiv qoşulmalar davam edir, yeni qoşulmalar üçün yeni şifrə lazım olacaq.', icon: 'refresh', actions: [{ label: 'Ləğv et', kind: 'ghost', value: false }, { label: 'Yeni şifrə', kind: 'primary', value: true, default: true }] });
      if (!ok) return;
      creds.password = await N.newHostPassword();
      pwVisible = true; renderCreds();
      ui.toast('Yeni şifrə yaradıldı', null, { kind: 'ok', timeout: 2500 });
    }
    async function editPassword() {
      const pw = await ui.modal({
        title: 'Öz şifrənizi təyin edin', icon: 'lock',
        html: '<div class="field"><label class="label">Yeni şifrə (4–64 simvol)</label><input class="input mono" id="newPw" maxlength="64" autocomplete="off" spellcheck="false"></div><p class="muted" style="margin:0;font-size:12.5px">Uzun və təxmin edilməsi çətin şifrə seçin — internetdən hər kəs kodu yoxlaya bilər.</p>',
        onOpen: (m) => { const i = $('#newPw', m); i.focus(); i.onkeydown = (e) => { if (e.key === 'Enter') $('.actions .btn-primary', m).click(); }; },
        actions: [{ label: 'Ləğv et', kind: 'ghost', value: null }, { label: 'Yadda saxla', kind: 'primary', validate: (m) => { const i = $('#newPw', m); const v = i.value.trim(); if (v.length < 4) { i.classList.add('invalid'); return false; } return v; } }],
      });
      if (!pw) return;
      try { creds.password = await N.setHostPassword(pw); pwVisible = true; renderCreds(); ui.toast('Şifrə dəyişdirildi', null, { kind: 'ok', timeout: 2500 }); }
      catch (e) { ui.toast('Şifrə saxlanılmadı', String(e.message || e), { kind: 'bad' }); }
    }
    $('#pwNew').onclick = newPassword;
    $('#pwEdit').onclick = editPassword;

    $('#hostingToggle').onchange = async (e) => {
      const on = e.target.checked;
      if (!on && svc.active().length) {
        const ok = await ui.modal({ title: 'Paylaşım söndürülsün?', text: 'Aktiv qoşulmalar kəsiləcək və heç kim bu kompüterə qoşula bilməyəcək.', icon: 'power', tone: 'warn', actions: [{ label: 'Ləğv et', kind: 'ghost', value: false }, { label: 'Söndür', kind: 'danger', value: true }] });
        if (!ok) { e.target.checked = true; return; }
      }
      cfg = await N.setConfig({ hosting: on });
      if (on) await startHosting(); else stopHosting();
      renderStatus();
    };

    // readiness checklist
    let inputReady = null, agentReady = false;
    async function refreshInput() { try { const s = await N.inputStatus(); inputReady = !!s.ready; agentReady = !!s.agent; } catch { inputReady = false; } renderChecks(); }
    function renderChecks() {
      const items = [];
      const st = svc.status;
      items.push(cfg.hosting
        ? (st === 'open' ? ['ok', 'Server bağlantısı', 'Kod onlayndır, istənilən yerdən qoşulmaq olar.'] : ['warn', 'Server bağlantısı', 'Qoşulur… İnternet bağlantısını yoxlayın.'])
        : ['off', 'Server bağlantısı', 'Paylaşım söndürülüb.']);
      items.push(inputReady === null ? ['warn', 'Siçan və klaviatura idarəsi', 'Hazırlanır…']
        : inputReady ? ['ok', 'Siçan və klaviatura idarəsi', 'Hazırdır.'] : ['bad', 'Siçan və klaviatura idarəsi', 'Başladıla bilmədi — Parametrlər › Jurnallar.']);
      items.push(cfg.keepAwake ? ['ok', 'Kompüter oyaq qalır', 'Paylaşım zamanı yuxu rejimi bloklanır.'] : ['warn', 'Kompüter yuxuya gedə bilər', 'Yuxu rejimində uzaqdan qoşulmaq mümkün olmur.', 'keepAwake']);
      items.push(!info.packaged ? ['off', 'Windows ilə avtomatik başlama', 'İnkişaf rejimində deaktivdir.']
        : cfg.autostart ? ['ok', 'Windows ilə avtomatik başlayır', 'Kompüter yenidən başlasa da qoşula bilərsiniz.'] : ['warn', 'Avtomatik başlama söndürülüb', 'Kompüter yenidən başlasa, Körpü işə düşməyəcək.', 'autostart']);
      if (N.agentStatus) {
        items.push(agentReady ? ['ok', 'Tam rejim', 'UAC sorğuları, kilid ekranı və administrator pəncərələri uzaqdan görünür və idarə olunur.']
          : ['off', 'Tam rejim söndürülüb', 'UAC icazə pəncərələri və kilid ekranı uzaqdan görünmür.', 'agent']);
      } else {
        items.push(info.admin ? ['ok', 'Administrator rejimi', 'Bütün pəncərələr (o cümlədən admin) idarə oluna bilər.'] : ['off', 'Standart rejim', 'Administrator pəncərələri idarə olunmur.', 'admin']);
      }
      const box = $('#checks');
      box.innerHTML = '';
      for (const [tone, title, sub, fix] of items) {
        const li = ui.h(`<li class="ck-${tone}"><span class="ck-ico">${ui.icon(tone === 'ok' ? 'check' : tone === 'off' ? 'info' : 'alert')}</span><div class="ck-main"><b></b><span></span></div></li>`);
        $('b', li).textContent = title;
        $('.ck-main span', li).textContent = sub;
        if (fix) {
          const b = ui.h('<button class="btn btn-sm btn-ghost ck-act"></button>');
          b.textContent = fix === 'admin' ? 'Admin kimi' : 'Aktivləşdir';
          b.onclick = fix === 'admin' ? relaunchAdmin : fix === 'agent' ? () => agentAction('install')
            : async () => { cfg = await N.setConfig({ [fix]: true }); renderChecks(); };
          li.appendChild(b);
        }
        box.appendChild(li);
      }
    }

    // install banner
    function renderInstall() {
      const show = !!info.packaged && !info.installed;
      $('#installBanner').hidden = !show;
      $('#sInstall').hidden = !show;
      $('#sUninstall').hidden = !info.installed;
    }
    async function install() {
      const t = ui.toast('Quraşdırılır…', 'Fayllar kopyalanır.', { icon: 'download', timeout: 0, closable: false });
      try { await N.install(); t.set('Quraşdırıldı', 'Körpü yenidən başladılır…', 'ok'); }
      catch (e) { t.set('Quraşdırma alınmadı', String(e.message || e), 'bad'); t.autoclose(7000); }
    }
    $('#installBtn').onclick = install;
    $('#sInstall').onclick = install;
    $('#sUninstall').onclick = () => N.uninstall();

    async function relaunchAdmin() {
      const ok = await ui.modal({
        title: 'Administrator kimi başladılsın?', icon: 'shield',
        text: 'Windows icazə soruşacaq. Bu rejimdə administrator hüquqlu pəncərələri (Tapşırıq meneceri, quraşdırıcılar) də uzaqdan idarə edə bilərsiniz. Aktiv qoşulmalar bir neçə saniyəlik kəsiləcək.',
        actions: [{ label: 'Ləğv et', kind: 'ghost', value: false }, { label: 'Yenidən başlat', kind: 'primary', value: true, default: true }],
      });
      if (ok) N.relaunchAdmin();
    }

    // ---------------------------------------------------------------------------------------------
    // connect page
    const codeIn = $('#connCode');
    codeIn.addEventListener('input', () => { const f = util.formatCode(util.digitsOnly(codeIn.value).slice(0, 9)); if (codeIn.value !== f) codeIn.value = f; });
    codeIn.addEventListener('paste', (e) => {
      const t = (e.clipboardData && e.clipboardData.getData('text')) || '';
      if (/\d{3}\D?\d{3}\D?\d{3}/.test(t)) { e.preventDefault(); codeIn.value = util.formatCode(util.digitsOnly(t).slice(0, 9)); $('#connPass').focus(); }
    });
    $('#connEye').onclick = () => { const p = $('#connPass'); p.type = p.type === 'password' ? 'text' : 'password'; setIcon($('#connEye'), p.type === 'password' ? 'eye' : 'eyeOff'); };
    const CONNECT_ERR = { 'bad-code': 'Cihaz kodu 9 rəqəmdən ibarətdir.', self: 'Bu, bu kompüterin öz kodudur.' };
    async function connect(p) {
      const r = await N.openSession(p);
      if (r && r.error) { ui.toast('Qoşulmaq olmadı', CONNECT_ERR[r.error] || r.error, { kind: 'warn' }); return false; }
      return true;
    }
    $('#connForm').onsubmit = async (e) => {
      e.preventDefault();
      const code = util.digitsOnly(codeIn.value);
      if (code.length < 6) { codeIn.classList.add('invalid'); codeIn.focus(); setTimeout(() => codeIn.classList.remove('invalid'), 1500); return; }
      const password = $('#connPass').value;
      const saved = (cfg.recent || []).find((r) => r.code === code);
      const ok = await connect({ code, password, remember: $('#connRemember').checked, useSaved: !password && saved && saved.hasPassword });
      if (ok) { $('#connPass').value = ''; }
    };

    function renderRecent() {
      const list = cfg.recent || [];
      const box = $('#recentList');
      $('#recentEmpty').hidden = list.length > 0;
      box.innerHTML = '';
      for (const r of list) {
        const it = ui.h(`<div class="recent-item" tabindex="0"><span class="ri-ico">${ui.icon('monitor')}</span><div class="ri-main"><div class="ri-name"></div><div class="ri-meta"><span class="mono"></span> · <span class="ri-when"></span></div></div>
          <button class="btn btn-sm btn-primary ri-go">${ui.icon('arrowRight')}<span>Qoşul</span></button>
          <button class="icon-btn ri-more" aria-label="Seçimlər">${ui.icon('more')}</button></div>`);
        $('.ri-name', it).textContent = r.name || 'Adsız kompüter';
        $('.ri-meta .mono', it).textContent = util.formatCode(r.code);
        $('.ri-when', it).textContent = (r.last ? util.timeAgo(r.last) : '') + (r.hasPassword ? ' · şifrə saxlanılıb' : '');
        const open = () => {
          if (r.hasPassword) connect({ code: r.code, useSaved: true, label: r.name });
          else { codeIn.value = util.formatCode(r.code); $('#connPass').focus(); }
        };
        it.onclick = (e) => { if (!e.target.closest('.ri-more')) open(); };
        it.onkeydown = (e) => { if (e.key === 'Enter') open(); };
        $('.ri-more', it).onclick = (e) => { e.stopPropagation(); recentMenu(r, e.currentTarget); };
        box.appendChild(it);
      }
    }
    function closeMenus() { $$('.menu').forEach((m) => m.remove()); }
    document.addEventListener('mousedown', (e) => { if (!e.target.closest('.menu')) closeMenus(); }, true);
    function recentMenu(r, anchor) {
      closeMenus();
      const m = ui.h('<div class="menu"></div>');
      const add = (icon, label, fn, danger) => { const b = ui.h(`<button class="${danger ? 'danger' : ''}">${ui.icon(icon)}<span class="bl"></span></button>`); $('.bl', b).textContent = label; b.onclick = () => { closeMenus(); fn(); }; m.appendChild(b); };
      add('edit', 'Adını dəyiş', async () => {
        const name = await ui.modal({
          title: 'Adını dəyiş', icon: 'edit',
          html: '<div class="field"><label class="label">Ad</label><input class="input" id="rnName" maxlength="60"></div>',
          onOpen: (mm) => { const i = $('#rnName', mm); i.value = r.name || ''; i.focus(); i.select(); i.onkeydown = (e) => { if (e.key === 'Enter') $('.actions .btn-primary', mm).click(); }; },
          actions: [{ label: 'Ləğv et', kind: 'ghost', value: null }, { label: 'Yadda saxla', kind: 'primary', validate: (mm) => $('#rnName', mm).value.trim() || false }],
        });
        if (name) { cfg.recent = await N.recentRename(r.code, name); renderRecent(); }
      });
      if (r.hasPassword) add('lock', 'Saxlanmış şifrəni unut', async () => { cfg.recent = await N.recentForgetPassword(r.code); renderRecent(); });
      add('copy', 'Kodu kopyala', () => ui.copyText(r.code));
      add('trash', 'Siyahıdan sil', async () => { cfg.recent = await N.recentRemove(r.code); renderRecent(); }, true);
      document.body.appendChild(m);
      const rc = anchor.getBoundingClientRect();
      m.style.left = `${Math.round(Math.min(rc.right - m.offsetWidth, window.innerWidth - m.offsetWidth - 8))}px`;
      const top = rc.bottom + 6;
      m.style.top = `${Math.round(top + m.offsetHeight > window.innerHeight - 8 ? rc.top - m.offsetHeight - 6 : top)}px`;
    }

    async function exportViewer() {
      try { const p = await N.exportViewer(); if (p) ui.toast('Fayl saxlanıldı', 'Bu faylı notbuka köçürün (USB, e-poçt, bulud) və Edge/Chrome ilə açın.', { kind: 'ok', timeout: 7000 }); }
      catch (e) { ui.toast('Saxlanılmadı', String(e.message || e), { kind: 'bad' }); }
    }
    $('#exportViewer').onclick = exportViewer;

    // ---------------------------------------------------------------------------------------------
    // settings page
    function renderSettings() {
      $('#sName').value = cfg.deviceName || '';
      $$('[data-key]').forEach((i) => { i.checked = !!cfg[i.dataset.key]; });
      const v = cfg.viewer || {};
      $$('#sPreset button').forEach((b) => b.classList.toggle('on', b.dataset.v === (v.preset || 'balanced')));
      $('#sCodec').value = v.codec || 'h264';
      const net = cfg.network || {}, turn = net.turn || {};
      $('#sTurn').value = turn.url || ''; $('#sTurnU').value = turn.username || ''; $('#sTurnP').value = turn.credential || '';
      $('#sSig').value = (net.signal && net.signal.host) || K.const.DEFAULT_SIGNAL.host;
      renderSys();
      renderAgent();
    }

    // "Tam rejim": optional SYSTEM agent for UAC prompts, the lock screen and elevated windows
    let agentBusy = false;
    async function renderAgent() {
      const card = $('#agentCard');
      if (!N.agentStatus) { card.hidden = true; return; }
      let st;
      try { st = await N.agentStatus(); } catch { card.hidden = true; return; }
      const set = (title, text, tone) => { $('#agTitle').textContent = title; $('#agText').textContent = text; $('#agTitle').className = tone || ''; };
      $('#agInstall').hidden = agentBusy || (st.installed && st.forThisApp && !st.outdated && st.connected);
      $('#agRemove').hidden = agentBusy || !st.installed;
      $('#agInstallLbl').textContent = st.installed ? 'Yenilə' : 'Aktivləşdir';
      if (agentBusy) set('Hazırlanır…', 'Windows icazə pəncərəsində “Bəli” seçin.');
      else if (!st.installed) set('Söndürülüb', 'UAC sorğuları və kilid ekranı uzaqdan görünmür.');
      else if (!st.forThisApp) set('Başqa Körpü üçün quraşdırılıb', 'Proqram başqa qovluqdan işləyir — “Yenilə” basın.', 'warn');
      else if (st.outdated) set('Yeniləmə lazımdır', 'Köhnə köməkçi versiyası — “Yenilə” basın.', 'warn');
      else if (!st.connected) set('Başladılır…', 'Köməkçi bir neçə saniyəyə qoşulur. Uzun çəkərsə, kompüteri yenidən başladın.', 'warn');
      else set('Aktivdir', 'UAC sorğuları, kilid ekranı və administrator pəncərələri uzaqdan görünür və idarə olunur.', 'ok');
    }
    async function agentAction(action) {
      if (action === 'uninstall') {
        const ok = await ui.modal({
          title: 'Tam rejim söndürülsün?', icon: 'shield',
          text: 'UAC sorğuları və kilid ekranı uzaqdan görünməyəcək. Windows icazə soruşacaq.',
          actions: [{ label: 'Ləğv et', kind: 'ghost', value: false }, { label: 'Söndür', kind: 'danger', value: true }],
        });
        if (!ok) return;
      }
      agentBusy = true; renderAgent();
      let r;
      try { r = await (action === 'install' ? N.agentInstall() : N.agentUninstall()); } catch (e) { r = { ok: false, error: e.message }; }
      agentBusy = false; renderAgent();
      if (r.ok) ui.toast(action === 'install' ? 'Tam rejim aktivdir' : 'Tam rejim söndürüldü', action === 'install' ? 'İcazə pəncərələri artıq uzaqdan görünür.' : '', { kind: 'ok', timeout: 4000 });
      else if (r.error === 'cancelled') ui.toast('Ləğv edildi', 'Administrator icazəsi verilmədi.', { kind: 'warn' });
      else ui.toast('Alınmadı', String(r.error || 'Naməlum xəta'), { kind: 'bad', timeout: 8000 });
    }
    $('#agInstall').onclick = () => agentAction('install');
    $('#agRemove').onclick = () => agentAction('uninstall');
    $$('[data-key]').forEach((i) => {
      i.onchange = async () => {
        cfg = await N.setConfig({ [i.dataset.key]: i.checked });
        renderChecks();
        if (i.dataset.key === 'autostart' && !info.packaged) ui.toast('İnkişaf rejimi', 'Avtomatik başlama yalnız quraşdırılmış proqramda işləyir.', { kind: 'warn' });
      };
    });
    let nameTimer = 0;
    $('#sName').oninput = () => {
      clearTimeout(nameTimer);
      nameTimer = setTimeout(async () => { cfg = await N.setConfig({ deviceName: $('#sName').value }); renderSide(); }, 500);
    };
    $('#sName').onblur = async () => { clearTimeout(nameTimer); cfg = await N.setConfig({ deviceName: $('#sName').value }); $('#sName').value = cfg.deviceName; renderSide(); };
    $('#sPreset').onclick = async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      cfg = await N.setConfig({ viewer: { preset: b.dataset.v, fps: 0, res: '', kbps: 0 } });
      renderSettings();
    };
    $('#sCodec').onchange = async () => { cfg = await N.setConfig({ viewer: { codec: $('#sCodec').value } }); };
    $('#sPwEdit').onclick = editPassword;
    $('#sPwNew').onclick = newPassword;
    async function saveNetwork(reset) {
      const sigHost = reset ? K.const.DEFAULT_SIGNAL.host : ($('#sSig').value.trim() || K.const.DEFAULT_SIGNAL.host);
      const network = {
        signal: sigHost === K.const.DEFAULT_SIGNAL.host ? Object.assign({}, K.const.DEFAULT_SIGNAL) : Object.assign({}, K.const.DEFAULT_SIGNAL, { host: sigHost }),
        turn: reset ? { url: '', username: '', credential: '' } : { url: $('#sTurn').value.trim(), username: $('#sTurnU').value.trim(), credential: $('#sTurnP').value },
      };
      cfg = await N.setConfig({ network });
      renderSettings();
      if (cfg.hosting) await startHosting();
      ui.toast('Şəbəkə parametrləri saxlanıldı', 'Paylaşım yeni parametrlərlə yenidən başladıldı.', { kind: 'ok', timeout: 3000 });
    }
    $('#sNetSave').onclick = () => saveNetwork(false);
    $('#sNetReset').onclick = () => saveNetwork(true);
    $('#sAdmin').onclick = relaunchAdmin;
    $('#sFiles').onclick = () => N.openFilesDir();
    $('#sExport').onclick = exportViewer;
    $('#sLogs').onclick = () => N.openLogs();

    function renderSys() {
      const rows = [
        ['Versiya', `Körpü ${info.version || K.const.VERSION}`],
        ['Mühərrik', info.chrome ? `Chromium ${String(info.chrome).split('.')[0]} · Electron ${String(info.electron).split('.')[0]}` : '—'],
        ['Hüquqlar', info.admin ? 'Administrator' : 'Standart istifadəçi', info.admin ? 'ok' : ''],
        ['Giriş idarəsi', inputReady ? 'Hazırdır' : inputReady === false ? 'Xəta' : 'Hazırlanır', inputReady ? 'ok' : 'warn'],
        ['Quraşdırma', info.installed ? 'Quraşdırılıb' : info.packaged ? 'Portativ' : 'İnkişaf rejimi'],
        ['Qəbul qovluğu', info.receiveDir || '—'],
      ];
      $('#sysInfo').innerHTML = rows.map(([k, v, c]) => `<div class="sys-item"><span class="label">${util.escapeHtml(k)}</span><div class="sv ${c || ''}" title="${util.escapeHtml(v)}">${util.escapeHtml(v)}</div></div>`).join('');
      $('#sAdmin').hidden = !!info.admin;
    }

    // ---------------------------------------------------------------------------------------------
    $('#sideVer').textContent = `Körpü ${info.version || K.const.VERSION}${info.profile ? ` · ${info.profile}` : ''}`;
    renderSide();
    renderRecent();
    renderInstall();
    renderSessions();
    renderStatus();
    if (cfg.hosting) await startHosting(); else { creds = await N.hostCreds(); renderCreds(); }
    renderStatus();
    refreshInput();
    setTimeout(refreshInput, 3000);
    setTimeout(refreshInput, 10000);
  }

  boot().catch((e) => { console.error(e); ui.toast('Başlatma xətası', String(e.message || e), { kind: 'bad', timeout: 0 }); });
})(globalThis.Korpu = globalThis.Korpu || {});
