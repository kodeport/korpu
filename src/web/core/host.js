/* Körpü — host side (the shared computer). Registers the permanent device code on the signaling
 * server and serves any number of viewer sessions. Platform-specific work (screen capture, input
 * injection, clipboard, files, approval UI) is delegated to a `platform` object:
 *
 *   deviceName(): string                      settings(): { allowApproval, shareAudio }
 *   password(): Promise<string>               displays(): Promise<[{id,name,width,height,primary}]>
 *   capture(displayId, {fps, audio}): Promise<MediaStream>
 *   inject(array, displayId)                  releaseInput()
 *   setClipboard(text)                        requestApproval({sid,name}): Promise<boolean>
 *   fileSink(session): sink (see files.js)
 *
 *   viewOnly (optional boolean property)      true when input cannot be injected (browser host)
 *
 * HostService events: status(s), signal-error(e), sessions(list), session-start(s), session-end(s),
 *                     lockout({ms}) — 5 wrong passwords in a row, new attempts are refused for `ms`
 */
(function (K) {
  'use strict';
  const { util, sdp: S, auth: A } = K;

  function sanitizePrefs(p) {
    p = p || {};
    const num = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? util.clamp(v, lo, hi) : d; };
    return {
      fps: Math.round(num(p.fps, 5, 240, 60)),
      kbps: Math.round(num(p.kbps, 500, 250000, 30000)),
      maxW: Math.round(num(p.maxW, 0, 16384, 0)),
      maxH: Math.round(num(p.maxH, 0, 16384, 0)),
      hint: p.hint === 'detail' ? 'detail' : 'motion',
      deg: ['maintain-framerate', 'maintain-resolution', 'balanced'].includes(p.deg) ? p.deg : 'maintain-framerate',
      audio: p.audio !== false,
      clipboard: p.clipboard !== false,
    };
  }

  class HostSession extends K.Emitter {
    constructor(svc, peer, sid, offer) {
      super();
      this.svc = svc;
      this.p = svc.platform;
      this.peer = peer;
      this.sid = sid;
      this.offer = offer;
      this.state = 'negotiating';
      this.name = String((offer.metadata && offer.metadata.name) || 'Naməlum cihaz').slice(0, 60);
      this.started = Date.now();
      this.authed = false;
      this.prefs = sanitizePrefs({});
      this.pending = [];
      this.remoteSet = false;
      this._timers = new Set();
    }

    info() {
      return { sid: this.sid, name: this.name, state: this.state, started: this.started, authedAt: this.authedAt || null, route: this.route || '', display: this.displayId || null };
    }
    _after(fn, ms) { const t = setTimeout(() => { this._timers.delete(t); fn(); }, ms); this._timers.add(t); return t; }
    _every(fn, ms) { const t = setInterval(fn, ms); this._timers.add(t); return t; }
    _update() { this.emit('update'); }

    async begin() {
      const pc = this.pc = new RTCPeerConnection({ iceServers: this.svc.iceServers, bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
      pc.onicecandidate = (e) => {
        if (e.candidate && e.candidate.candidate && this.svc.signal) {
          this.svc.signal.send(this.peer, 'CANDIDATE', { candidate: e.candidate.toJSON(), type: 'media', connectionId: this.sid });
        }
      };
      pc.ondatachannel = (e) => this._onChannel(e.channel);
      pc.onconnectionstatechange = () => {
        const s = pc.connectionState;
        if (s === 'failed' || s === 'closed') this.close('ice');
        else if (s === 'disconnected') this._after(() => { if (pc.connectionState === 'disconnected') this.close('ice'); }, 10000);
      };
      await pc.setRemoteDescription({ type: 'offer', sdp: this.offer.sdp.sdp });
      this.remoteSet = true;
      for (const c of this.pending.splice(0)) pc.addIceCandidate(c).catch(() => {});
      for (const t of pc.getTransceivers()) {
        const kind = t.receiver && t.receiver.track ? t.receiver.track.kind : '';
        t.direction = 'sendonly';
        if (kind === 'video' && !this.vt) this.vt = t;
        else if (kind === 'audio' && !this.at) this.at = t;
      }
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (this.state === 'closed') return;
      if (this.svc.signal) {
        this.svc.signal.send(this.peer, 'ANSWER', { sdp: { type: 'answer', sdp: pc.localDescription.sdp }, type: 'media', connectionId: this.sid, browser: 'chrome' });
      }
      // An attempt whose channel never opens is dropped (viewers retry with a fresh connection).
      this._after(() => { if (!this.ctrl || this.ctrl.readyState !== 'open') this.close('ice-timeout'); }, 20000);
      // Unauthenticated peers are dropped (longer window when a human has to approve).
      this._after(() => { if (!this.authed) this.close('auth-timeout'); }, 90000);
    }

    addCandidate(c) {
      if (!c || this.state === 'closed') return;
      if (this.remoteSet) this.pc.addIceCandidate(c).catch(() => {});
      else this.pending.push(c);
    }

    _onChannel(dc) {
      if (dc.label === 'ctrl') {
        this.ctrl = dc;
        dc.onopen = () => this._hello();
        dc.onmessage = (e) => this._onCtrl(e.data);
        dc.onclose = () => this.close('closed');
        if (dc.readyState === 'open') this._hello();
      } else if (dc.label === 'mouse') {
        this.mouse = dc;
        dc.onmessage = (e) => { if (this.authed) this._input(e.data); };
      } else if (dc.label.startsWith('file:')) {
        if (!this.authed || !this.p.fileSink) { dc.close(); return; }
        K.files.receive(dc, this.p.fileSink(this));
      } else {
        dc.close();
      }
    }

    _send(obj) {
      if (this.ctrl && this.ctrl.readyState === 'open') { this.ctrl.send(JSON.stringify(obj)); return true; }
      return false;
    }

    _hello() {
      if (this._helloSent) return;
      this._helloSent = true;
      this.nonce = util.randomHex(16);
      this.state = 'auth';
      this._update();
      this._send({ t: 'hello', v: K.const.PROTO, nonce: this.nonce, name: this.p.deviceName(), approval: !!this.p.settings().allowApproval });
    }

    _onCtrl(raw) {
      if (typeof raw !== 'string') return;
      if (raw.charCodeAt(0) === 91 /* "[" = input array */) { if (this.authed) this._input(raw); return; }
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (!this.authed) { if (m.t === 'auth') this._auth(m); return; }
      switch (m.t) {
        case 'ping': this._send({ t: 'pong', ts: m.ts }); break;
        case 'prefs': this._applyPrefs(m.prefs).catch((e) => console.warn('[korpu] prefs', e)); break;
        case 'display': this._switchDisplay(String(m.id)).catch((e) => console.warn('[korpu] display', e)); break;
        case 'clip':
          if (typeof m.text === 'string' && this.prefs.clipboard) {
            this.lastClipIn = m.text;
            this.svc.lastClipboard = m.text;
            if (this.p.setClipboard) this.p.setClipboard(m.text);
          }
          break;
        case 'bye': this.close('bye'); break;
        default: break;
      }
    }

    async _auth(m) {
      if (this._authBusy || this.state === 'closed') return;
      this._authBusy = true;
      try {
        const fpPair = `${S.fingerprint(this.pc.localDescription.sdp)}|${S.fingerprint(this.pc.remoteDescription.sdp)}`;
        this.name = String(m.name || this.name).slice(0, 60);
        let hostProof = null;
        if (m.proof) {
          if (!this.svc.canTry()) return this._reject('locked', { retryAfter: Math.ceil((this.svc.lockUntil - Date.now()) / 1000) });
          const pw = await this.p.password();
          if (!pw) return this._reject('auth');
          const key = await A.deriveKey(pw, this.svc.code);
          const expect = await A.proof(key, 'V', this.nonce, String(m.nonce || ''), fpPair);
          if (!util.timingSafeEqual(expect, m.proof)) { this.svc.noteFail(); return this._reject('auth'); }
          this.svc.noteSuccess();
          hostProof = await A.proof(key, 'H', String(m.nonce || ''), this.nonce, fpPair);
        } else {
          if (!this.p.settings().allowApproval || !this.p.requestApproval) return this._reject('need-password');
          this.state = 'approval';
          this._update();
          const ok = await this.p.requestApproval({ sid: this.sid, name: this.name });
          if (this.state === 'closed') return;
          if (!ok) return this._reject('rejected');
        }
        this.authed = true;
        this.authedAt = Date.now();
        this.state = 'active';
        this.prefs = sanitizePrefs(m.prefs);
        this.viewerScreen = m.screen || null;
        this.displays = await this.p.displays();
        const primary = this.displays.find((d) => d.primary) || this.displays[0];
        this.displayId = primary ? String(primary.id) : null;
        this._send({ t: 'auth-ok', proof: hostProof, host: { name: this.p.deviceName(), v: K.const.VERSION, viewOnly: !!this.p.viewOnly }, displays: this.displays, display: this.displayId });
        this._update();
        this.svc.emit('session-start', this);
        await this.applySecure();
        try { await this._startStream(); } catch (e) {
          // On a locked PC the normal capture may not start at all; the agent's picture carries on.
          if (!this.secureOn) throw e;
          console.warn('[korpu] capture deferred until the secure desktop closes', e);
        }
        this._every(() => { this._stats().catch(() => {}); }, 2000);
      } catch (e) {
        console.error('[korpu] auth/stream error', e);
        if (!this.authed) this._reject('error');
        else this._send({ t: 'notice', level: 'error', text: `Ekran tutula bilmədi: ${e.message || e}` });
      } finally {
        this._authBusy = false;
      }
    }

    _reject(reason, extra) {
      this._send(Object.assign({ t: 'auth-fail', reason }, extra || {}));
      this._after(() => this.close('rejected'), 400);
    }

    _display() { return (this.displays || []).find((d) => String(d.id) === String(this.displayId)) || null; }

    async _startStream() {
      const fps = this.prefs.fps;
      const audio = this.prefs.audio && this.p.settings().shareAudio !== false;
      const stream = await this.p.capture(this.displayId, { fps, audio });
      if (this.state === 'closed') { stream.getTracks().forEach((t) => t.stop()); return; }
      const old = this.stream;
      this.stream = stream;
      this.captureFps = fps;
      this.captureAudio = audio;
      const v = stream.getVideoTracks()[0];
      const a = stream.getAudioTracks()[0];
      if (this.p.secureDisplay) this.p.secureDisplay(this.displayId);
      if (v) {
        v.contentHint = this.prefs.hint;
        v.onended = () => { if (this.state === 'active' && !this.secureOn) this._send({ t: 'notice', level: 'warn', text: 'Ekran tutma dayandı' }); };
        if (!this.secureOn) await this.vt.sender.replaceTrack(v);
      }
      if (this.at) await this.at.sender.replaceTrack(a || null);
      if (old) old.getTracks().forEach((t) => t.stop());
      await this._applyEncoding();
      const d = this._display();
      const set = v ? v.getSettings() : {};
      this._send({ t: 'stream', display: this.displayId, w: set.width || (d && d.width), h: set.height || (d && d.height), audio: !!a });
    }

    async _applyEncoding() {
      const sender = this.vt.sender;
      const params = sender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      const e = params.encodings[0];
      const pr = this.prefs;
      const d = this._display();
      let scale = 1;
      // The secure-desktop picture is already sized by the agent.
      if (d && pr.maxW && pr.maxH && !this.secureOn) scale = Math.max(1, d.width / pr.maxW, d.height / pr.maxH);
      e.maxBitrate = pr.kbps * 1000;
      e.maxFramerate = pr.fps;
      e.scaleResolutionDownBy = Math.round(scale * 1000) / 1000;
      e.priority = 'high';
      e.networkPriority = 'high';
      params.degradationPreference = pr.deg;
      try {
        await sender.setParameters(params);
      } catch (err) {
        console.warn('[korpu] setParameters', err);
        delete params.degradationPreference;
        try { await sender.setParameters(params); } catch (err2) { console.warn('[korpu] setParameters retry', err2); }
      }
      if (this.at && this.at.sender.track) {
        const ap = this.at.sender.getParameters();
        if (ap.encodings && ap.encodings.length) {
          ap.encodings[0].maxBitrate = 192000;
          ap.encodings[0].priority = 'high';
          ap.encodings[0].networkPriority = 'high';
          try { await this.at.sender.setParameters(ap); } catch { /* ignore */ }
        }
      }
    }

    async _applyPrefs(p) {
      const next = sanitizePrefs(Object.assign({}, this.prefs, p));
      const needRecapture = next.fps > (this.captureFps || 0) || (next.audio && this.p.settings().shareAudio !== false) !== this.captureAudio;
      this.prefs = next;
      const v = this.stream && this.stream.getVideoTracks()[0];
      if (v) v.contentHint = next.hint;
      if (needRecapture) await this._startStream();
      else await this._applyEncoding();
    }

    async _switchDisplay(id) {
      this.displays = await this.p.displays();
      if (!this.displays.some((d) => String(d.id) === id)) return;
      this.displayId = id;
      this._update();
      await this._startStream();
    }

    /**
     * The secure desktop (UAC prompt, lock screen) is invisible to normal screen capture. With the system
     * agent its picture replaces the video track until the normal desktop is back; the viewer is told either way.
     */
    applySecure() {
      // Serialized: quick on/off flips must not interleave their track swaps.
      this._secureChain = (this._secureChain || Promise.resolve()).then(() => this._applySecureNow(), () => this._applySecureNow());
      return this._secureChain;
    }

    async _applySecureNow() {
      if (!this.authed || this.state === 'closed' || !this.vt) return;
      const st = this.svc.secure || { on: false };
      const key = `${!!st.on}|${!!st.agent}|${!!st.elevated}`;
      if (key !== this._secureKey) {
        this._secureKey = key;
        this._send({ t: 'secure', on: !!st.on, agent: !!st.agent, elevated: !!st.elevated });
      }
      const track = st.on && st.agent && this.p.secureTrack ? this.p.secureTrack() : null;
      if (track && !this.secureOn) {
        this.secureOn = true;
        await this.vt.sender.replaceTrack(track);
        await this._applyEncoding();
      } else if (!track && this.secureOn) {
        this.secureOn = false;
        const v = this.stream && this.stream.getVideoTracks()[0];
        if (!v || v.readyState === 'ended') await this._startStream();
        else { await this.vt.sender.replaceTrack(v); await this._applyEncoding(); }
      }
    }

    _input(raw) {
      let a;
      try { a = JSON.parse(raw); } catch { return; }
      if (Array.isArray(a) && typeof a[0] === 'string') this.p.inject(a, this.displayId);
    }

    sendClipboard(text) {
      if (!this.authed || !this.prefs.clipboard || text === this.lastClipIn) return;
      this._send({ t: 'clip', text });
    }

    sendFile(file, onProgress) { return K.files.send(this.pc, file, onProgress); }

    async _stats() {
      if (!this.pc || this.state !== 'active') return;
      const rep = await this.pc.getStats();
      let out = null, pair = null;
      rep.forEach((s) => {
        if (s.type === 'outbound-rtp' && s.kind === 'video') out = s;
        else if (s.type === 'transport' && s.selectedCandidatePairId) pair = rep.get(s.selectedCandidatePairId);
      });
      if (pair) {
        const lc = rep.get(pair.localCandidateId), rc = rep.get(pair.remoteCandidateId);
        const route = (lc && lc.candidateType === 'relay') || (rc && rc.candidateType === 'relay') ? 'relay' : 'p2p';
        if (route !== this.route) { this.route = route; this._update(); }
      }
      if (!out) return;
      const prev = this._prevOut;
      this._prevOut = out;
      const kbps = prev && out.timestamp > prev.timestamp ? ((out.bytesSent - prev.bytesSent) * 8) / (out.timestamp - prev.timestamp) : 0;
      this._send({
        t: 'hs', enc: out.encoderImplementation || '', hw: out.powerEfficientEncoder, fps: out.framesPerSecond || 0,
        w: out.frameWidth || 0, h: out.frameHeight || 0, qlr: out.qualityLimitationReason || 'none', kbps: Math.round(kbps),
        target: out.targetBitrate ? Math.round(out.targetBitrate / 1000) : null,
      });
    }

    close(reason, notifyViewer) {
      if (this.state === 'closed') return;
      if (notifyViewer) this._send({ t: 'bye', reason: notifyViewer === true ? 'kicked' : notifyViewer });
      const wasAuthed = this.authed;
      this.state = 'closed';
      this.authed = false;
      for (const t of this._timers) { clearTimeout(t); clearInterval(t); }
      this._timers.clear();
      if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
      if (wasAuthed && this.p.releaseInput) this.p.releaseInput();
      const pc = this.pc;
      setTimeout(() => { try { if (pc) pc.close(); } catch { /* ignore */ } }, notifyViewer ? 300 : 0);
      if (wasAuthed) this.svc.emit('session-end', this);
      this.emit('closed', reason);
    }
  }

  class HostService extends K.Emitter {
    constructor(platform) {
      super();
      this.platform = platform;
      this.sessions = new Map();
      this.status = 'off';
      this.fails = 0;
      this.lockUntil = 0;
      this.lockMs = 30000;
      this.lastClipboard = null;
    }

    start({ code, token, signal, iceServers }) {
      this.stop(true);
      this.code = util.digitsOnly(code);
      this.iceServers = iceServers || K.iceServers();
      const sig = this.signal = K.createSignal(signal);
      sig.on('state', (s) => this._setStatus(s));
      sig.on('channels', (list) => { this.channels = list; this.emit('channels', list); });
      sig.on('error', (e) => this.emit('signal-error', e));
      sig.on('message', (m) => this._onSignal(m));
      sig.start(K.const.HOST_PREFIX + this.code, token, { key: K.sigKey(this.code) });
    }

    /** Stop accepting new connections. Active sessions are ended unless keepSessions. */
    stop(keepSessions) {
      if (this.signal) { this.signal.stop(); this.signal = null; }
      if (!keepSessions) for (const s of [...this.sessions.values()]) s.close('stopped', 'stopped');
      this._setStatus('off');
    }

    _setStatus(s) { this.status = s; this.emit('status', s); }

    _onSignal(m) {
      const p = m.payload || {};
      const sid = p.connectionId;
      if (!sid || typeof sid !== 'string') return;
      if (m.type === 'OFFER') {
        if (!p.metadata || p.metadata.app !== K.const.APP || !p.sdp || this.sessions.has(sid)) return;
        if (this.sessions.size >= 8) {
          // Make room by dropping the oldest attempt that never authenticated (e.g. abandoned retries).
          const stale = [...this.sessions.values()].find((x) => !x.authed);
          if (!stale) return;
          stale.close('evicted');
        }
        const s = new HostSession(this, m.src, sid, p);
        this.sessions.set(sid, s);
        s.on('closed', () => { this.sessions.delete(sid); this.emit('sessions', this.list()); });
        s.on('update', () => this.emit('sessions', this.list()));
        s.begin().catch((e) => { console.error('[korpu] session begin', e); s.close('error'); });
        this.emit('sessions', this.list());
      } else if (m.type === 'CANDIDATE') {
        const s = this.sessions.get(sid);
        if (!s || s.peer !== m.src) return;
        if (p.candidate && p.candidate.candidate === K.const.LEAVE_CANDIDATE) {
          // The viewer gave up on this attempt before it connected.
          if (!s.authed) s.close('left');
          return;
        }
        s.addCandidate(p.candidate);
      }
    }

    /** {on, agent, elevated} from the platform: secure desktop / elevated window state. */
    setSecure(st) {
      this.secure = st || { on: false };
      for (const s of this.active()) s.applySecure().catch((e) => console.warn('[korpu] secure switch', e));
    }

    list() { return [...this.sessions.values()].filter((s) => s.state !== 'closed').map((s) => s.info()); }
    active() { return [...this.sessions.values()].filter((s) => s.authed); }
    kick(sid) { const s = this.sessions.get(sid); if (s) s.close('kicked', true); }
    kickAll() { for (const s of [...this.sessions.values()]) s.close('kicked', true); }

    broadcastClipboard(text) {
      if (typeof text !== 'string' || text === this.lastClipboard) return;
      this.lastClipboard = text;
      for (const s of this.active()) s.sendClipboard(text);
    }

    canTry() { return Date.now() >= this.lockUntil; }
    noteFail() {
      this.fails++;
      if (this.fails >= 5) {
        const ms = this.lockMs;
        this.lockUntil = Date.now() + ms;
        this.lockMs = Math.min(this.lockMs * 2, 15 * 60000);
        this.fails = 0;
        this.emit('lockout', { ms });   // the owner is told: someone is guessing the password
      }
    }
    noteSuccess() { this.fails = 0; this.lockMs = 30000; }
  }

  K.HostService = HostService;
  K.HostSession = HostSession;
  K.sanitizePrefs = sanitizePrefs;
})(globalThis.Korpu = globalThis.Korpu || {});
