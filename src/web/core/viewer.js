/* Körpü — viewer side of a session (the device that connects and controls).
 * One RTCPeerConnection: recvonly video+audio, "ctrl" (reliable, ordered) and "mouse" (unreliable,
 * unordered — latest position wins) data channels.
 *
 * Events: state(s), error({code}), lost({reason, wasStreaming}), ready(info), video(track), audio(track),
 *         stats(viewerStats, hostStats), rtt(ms), displays(list, current), clipboard(text), stream(info),
 *         incoming-file(job), closed(reason)
 */
(function (K) {
  'use strict';
  const { util, sdp: S, auth: A } = K;

  class ViewerSession extends K.Emitter {
    constructor(opts) {
      super();
      this.code = util.digitsOnly(opts.code);
      this.password = opts.password || '';
      this.name = opts.name || 'Körpü';
      this.signalCfg = opts.signal;
      this.iceServers = opts.iceServers || K.iceServers();
      // A working direct path connects in well under a second; a relay needs a little longer.
      // Past this, the attempt is abandoned so the caller can retry with fresh NAT mappings.
      const hasTurn = this.iceServers.some((s) => [].concat(s.urls || []).some((x) => /^turns?:/i.test(x)));
      this.iceTimeout = opts.iceTimeout || (hasTurn ? 10000 : 6000);
      this.prefs = Object.assign({}, opts.prefs || {});
      this.codec = opts.codec || 'h264';
      this.fileSink = opts.fileSink || null;
      this.state = 'idle';
      this.sid = 's' + util.randomHex(8);
      this.hostPeer = K.const.HOST_PREFIX + this.code;
      this.pending = [];
      this.remoteSet = false;
      this.authed = false;
      this.stats = {};
      this.hostStats = {};
      this._timers = new Set();
    }

    _setState(s, info) { if (this.state === 'closed') return; this.state = s; this.emit('state', s, info); }
    _after(fn, ms) { const t = setTimeout(() => { this._timers.delete(t); fn(); }, ms); this._timers.add(t); return t; }
    _every(fn, ms) { const t = setInterval(fn, ms); this._timers.add(t); return t; }
    _fail(code, detail) {
      if (this.state === 'closed') return;
      this.emit('error', Object.assign({ code }, detail || {}));
      this.close(code);
    }

    async start() {
      if (this.code.length < 6) return this._fail('bad-code');
      this._setState('signaling');
      const sig = this.signal = K.createSignal(this.signalCfg);
      sig.on('message', (m) => { this._onSignal(m).catch((e) => console.warn('[korpu] signal msg', e)); });
      sig.start(K.const.VIEWER_PREFIX + util.randomHex(10), util.randomHex(12), { key: K.sigKey(this.code) });
      try { await sig.waitOpen(15000); } catch { return this._fail('signal'); }
      if (this.state === 'closed') return;

      this._setState('connecting');
      const pc = this.pc = new RTCPeerConnection({ iceServers: this.iceServers, bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
      this.vt = pc.addTransceiver('video', { direction: 'recvonly' });
      this.at = pc.addTransceiver('audio', { direction: 'recvonly' });
      S.applyCodecPrefs(this.vt, 'video', this.codec);
      this.ctrl = pc.createDataChannel('ctrl', { ordered: true });
      this.mouse = pc.createDataChannel('mouse', { ordered: false, maxRetransmits: 0 });
      this._wireCtrl();
      pc.onicecandidate = (e) => {
        if (e.candidate && e.candidate.candidate) {
          sig.send(this.hostPeer, 'CANDIDATE', { candidate: e.candidate.toJSON(), type: 'media', connectionId: this.sid });
        }
      };
      pc.ontrack = (e) => this._onTrack(e);
      pc.ondatachannel = (e) => this._onChannel(e.channel);
      pc.onconnectionstatechange = () => this._onPcState();

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (this.state === 'closed') return;
      const startKbps = Math.min(this.prefs.kbps || 20000, 15000);
      const sdpText = S.mungeForSender(pc.localDescription.sdp, { startKbps, stereo: true });
      const ok = sig.send(this.hostPeer, 'OFFER', {
        sdp: { type: 'offer', sdp: sdpText }, type: 'media', connectionId: this.sid, browser: 'chrome',
        metadata: { app: K.const.APP, v: K.const.PROTO, name: this.name },
      });
      if (!ok) return this._fail('signal');
      // A channel that came up late still gets the offer.
      const offerMsg = { sdp: { type: 'offer', sdp: sdpText }, type: 'media', connectionId: this.sid, browser: 'chrome', metadata: { app: K.const.APP, v: K.const.PROTO, name: this.name } };
      this._lateOffer = sig.on('channels', (list) => {
        if (this.remoteSet || this.state !== 'connecting') return;
        for (const c of sig.channels) if (c.state === 'open' && !c._offered) { c._offered = true; c.send(this.hostPeer, 'OFFER', offerMsg); }
        void list;
      });
      for (const c of sig.channels) if (c.state === 'open') c._offered = true;
      this._after(() => { if (!this.remoteSet) this._fail('offline'); }, 12000);
    }

    async _onSignal(m) {
      if (m.src !== this.hostPeer || !this.pc) return;
      const p = m.payload || {};
      // EXPIRE/LEAVE only describe one channel (the host may still be reachable on another): the
      // answer timeout decides.
      if (m.type === 'EXPIRE' || m.type === 'LEAVE') return;
      if (p.connectionId && p.connectionId !== this.sid) return;
      if (m.type === 'ANSWER') {
        if (this.remoteSet || !p.sdp) return;
        await this.pc.setRemoteDescription({ type: 'answer', sdp: p.sdp.sdp });
        this.remoteSet = true;
        for (const c of this.pending.splice(0)) this.pc.addIceCandidate(c).catch(() => {});
        this._after(() => { if (this.state === 'connecting') this._fail('ice'); }, this.iceTimeout);
      } else if (m.type === 'CANDIDATE' && p.candidate) {
        if (this.remoteSet) this.pc.addIceCandidate(p.candidate).catch(() => {});
        else this.pending.push(p.candidate);
      }
    }

    _wireCtrl() {
      const c = this.ctrl;
      c.onopen = () => { this.ctrlOpen = true; this._setState('auth'); };
      c.onclose = () => {
        if (this.state === 'closed') return;
        if (this.authed) this._lost('ctrl-closed'); else this._fail('closed');
      };
      c.onmessage = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        this._onCtrl(m).catch((err) => console.warn('[korpu] ctrl', err));
      };
    }

    async _onCtrl(m) {
      switch (m.t) {
        case 'hello': return this._onHello(m);
        case 'auth-ok': return this._onAuthOk(m);
        case 'auth-fail': return this._fail(m.reason || 'auth', { retryAfter: m.retryAfter });
        case 'pong': {
          this.lastPong = performance.now();
          this.rtt = this.lastPong - m.ts;
          this.emit('rtt', this.rtt);
          break;
        }
        case 'hs': this.hostStats = m; break;
        case 'displays': this.displays = m.list || []; this.display = m.current; this.emit('displays', this.displays, this.display); break;
        case 'stream': this.display = m.display; this.emit('stream', m); break;
        case 'clip': if (typeof m.text === 'string') this.emit('clipboard', m.text); break;
        case 'notice': this.emit('notice', m); break;
        case 'secure': this.secure = m; this.emit('secure', m); break;
        case 'bye': this._fail(m.reason === 'stopped' ? 'host-stopped' : 'kicked'); break;
        default: break;
      }
    }

    async _onHello(m) {
      if (this._helloDone) return;
      this._helloDone = true;
      this.hostName = String(m.name || '').slice(0, 80);
      this.hostNonce = String(m.nonce || '');
      this.vNonce = util.randomHex(16);
      const fpHost = S.fingerprint(this.pc.remoteDescription && this.pc.remoteDescription.sdp);
      const fpViewer = S.fingerprint(this.pc.localDescription && this.pc.localDescription.sdp);
      this.fpPair = `${fpHost}|${fpViewer}`;
      let proof = null;
      if (this.password) {
        this.authKey = await A.deriveKey(this.password, this.code);
        proof = await A.proof(this.authKey, 'V', this.hostNonce, this.vNonce, this.fpPair);
      } else {
        if (!m.approval) return this._fail('need-password');
        this._setState('approval');
      }
      this._send({ t: 'auth', proof, nonce: this.vNonce, name: this.name, prefs: this.prefs, screen: this._screenInfo() });
    }

    async _onAuthOk(m) {
      if (this.password) {
        const expect = await A.proof(this.authKey, 'H', this.vNonce, this.hostNonce, this.fpPair);
        if (!util.timingSafeEqual(expect, m.proof || '')) return this._fail('host-verify');
      }
      this.authed = true;
      this.hostInfo = m.host || {};
      this.displays = m.displays || [];
      this.display = m.display;
      this.lastPong = performance.now();
      this._setState('streaming');
      this._every(() => this._ping(), 1000);
      this._every(() => { this._collectStats().catch(() => {}); }, 1000);
      this.emit('ready', { host: this.hostInfo, hostName: this.hostName || this.hostInfo.name, displays: this.displays, display: this.display });
    }

    _screenInfo() {
      const dpr = window.devicePixelRatio || 1;
      return { w: Math.round(screen.width * dpr), h: Math.round(screen.height * dpr), dpr };
    }

    _ping() {
      if (!this.ctrl || this.ctrl.readyState !== 'open') return;
      this._send({ t: 'ping', ts: performance.now() });
      if (performance.now() - this.lastPong > 8000) this._lost('timeout');
    }

    _lost(reason) {
      if (this.state === 'closed') return;
      const wasStreaming = this.authed;
      this.emit('lost', { reason, wasStreaming });
      this.close('lost');
    }

    _onPcState() {
      const s = this.pc.connectionState;
      this.emit('pc-state', s);
      if (s === 'failed') {
        if (this.authed) this._lost('ice-failed'); else this._fail('ice');
      } else if (s === 'disconnected') {
        this._after(() => {
          if (this.pc && this.pc.connectionState === 'disconnected') { if (this.authed) this._lost('ice-disconnected'); else this._fail('ice'); }
        }, 6000);
      }
    }

    _onTrack(e) {
      const r = e.receiver;
      // Zero jitter-buffer target = lowest possible latency.
      try {
        if ('jitterBufferTarget' in r) r.jitterBufferTarget = 0;
        else if ('playoutDelayHint' in r) r.playoutDelayHint = 0;
      } catch { /* ignore */ }
      if (e.track.kind === 'video') { this.videoTrack = e.track; this.emit('video', e.track); }
      else { this.audioTrack = e.track; this.emit('audio', e.track); }
    }

    _onChannel(dc) {
      if (dc.label.startsWith('file:') && this.fileSink && this.authed) K.files.receive(dc, this.fileSink);
      else dc.close();
    }

    async _collectStats() {
      if (!this.pc || this.state === 'closed') return;
      const rep = await this.pc.getStats();
      let v = null, a = null, pair = null;
      const codecs = {};
      rep.forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') v = s;
        else if (s.type === 'inbound-rtp' && s.kind === 'audio') a = s;
        else if (s.type === 'codec') codecs[s.id] = s;
        else if (s.type === 'transport' && s.selectedCandidatePairId) pair = rep.get(s.selectedCandidatePairId);
      });
      if (!pair) rep.forEach((s) => { if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s; });
      const prev = this._prev || {};
      const st = { rtt: this.rtt };
      if (v) {
        st.fps = v.framesPerSecond || 0;
        st.w = v.frameWidth || 0;
        st.h = v.frameHeight || 0;
        const c = codecs[v.codecId];
        st.codec = c ? (c.mimeType || '').split('/')[1] : '';
        st.decoder = v.decoderImplementation || '';
        st.hwDecoder = v.powerEfficientDecoder;
        if (prev.v) {
          const dt = (v.timestamp - prev.v.timestamp) / 1000;
          st.kbps = dt > 0 ? ((v.bytesReceived - prev.v.bytesReceived) * 8) / 1000 / dt : 0;
          const lost = Math.max(0, (v.packetsLost || 0) - (prev.v.packetsLost || 0));
          const recv = Math.max(0, (v.packetsReceived || 0) - (prev.v.packetsReceived || 0));
          st.loss = lost + recv > 0 ? (lost / (lost + recv)) * 100 : 0;
          const df = (v.framesDecoded || 0) - (prev.v.framesDecoded || 0);
          st.decodeMs = df > 0 ? (((v.totalDecodeTime || 0) - (prev.v.totalDecodeTime || 0)) / df) * 1000 : null;
          const je = (v.jitterBufferEmittedCount || 0) - (prev.v.jitterBufferEmittedCount || 0);
          st.jitterMs = je > 0 ? (((v.jitterBufferDelay || 0) - (prev.v.jitterBufferDelay || 0)) / je) * 1000 : null;
          st.dropped = Math.max(0, (v.framesDropped || 0) - (prev.v.framesDropped || 0));
        }
      }
      if (a && prev.a) {
        const dt = (a.timestamp - prev.a.timestamp) / 1000;
        st.audioKbps = dt > 0 ? ((a.bytesReceived - prev.a.bytesReceived) * 8) / 1000 / dt : 0;
      }
      if (pair) {
        if (pair.currentRoundTripTime != null) st.netRtt = pair.currentRoundTripTime * 1000;
        const lc = rep.get(pair.localCandidateId);
        const rc = rep.get(pair.remoteCandidateId);
        st.route = (lc && lc.candidateType === 'relay') || (rc && rc.candidateType === 'relay') ? 'relay' : 'p2p';
        st.proto = lc ? lc.protocol : '';
        st.localType = lc ? lc.candidateType : '';
        st.remoteType = rc ? rc.candidateType : '';
      }
      this._prev = { v, a };
      this.stats = st;
      this.emit('stats', st, this.hostStats);
    }

    // ---- outgoing ---------------------------------------------------------------------------------
    _send(obj) {
      if (this.ctrl && this.ctrl.readyState === 'open') { this.ctrl.send(JSON.stringify(obj)); return true; }
      return false;
    }
    _arr(a) { if (this.authed && this.ctrl && this.ctrl.readyState === 'open') this.ctrl.send(JSON.stringify(a)); }

    /** Absolute pointer position, normalized 0..1 within the remote display. */
    move(x, y) {
      if (this.authed && this.mouse && this.mouse.readyState === 'open') this.mouse.send(`["m",${x.toFixed(5)},${y.toFixed(5)}]`);
    }
    moveRel(dx, dy) { if (dx || dy) this._arr(['r', Math.round(dx), Math.round(dy)]); }
    button(b, down, x, y) {
      if (x == null) this._arr(['b', b, down ? 1 : 0]);
      else this._arr(['b', b, down ? 1 : 0, +x.toFixed(5), +y.toFixed(5)]);
    }
    /** Wheel in Windows units (120 = one notch, positive = up/right). */
    wheel(dx, dy) { if (dx || dy) this._arr(['w', Math.round(dx), Math.round(dy)]); }
    key(code, down) { if (code) this._arr(['k', code, down ? 1 : 0]); }
    releaseAll() { this._arr(['u']); }
    setPrefs(p) { Object.assign(this.prefs, p); this._send({ t: 'prefs', prefs: this.prefs }); }
    selectDisplay(id) { this._send({ t: 'display', id }); }
    sendClipboard(text) { if (this.authed && typeof text === 'string' && text.length < 1048576) this._send({ t: 'clip', text }); }
    sendFile(file, onProgress) { return K.files.send(this.pc, file, onProgress); }

    close(reason) {
      if (this.state === 'closed') return;
      try { if (this.ctrl && this.ctrl.readyState === 'open') this.ctrl.send(JSON.stringify({ t: 'bye' })); } catch { /* ignore */ }
      // An attempt that never got a working channel: tell the host right away so it frees the slot.
      if (this.signal && this.pc && !this.ctrlOpen) {
        this.signal.send(this.hostPeer, 'CANDIDATE', { candidate: { candidate: K.const.LEAVE_CANDIDATE, sdpMid: '0', sdpMLineIndex: 0 }, type: 'media', connectionId: this.sid });
      }
      this.state = 'closed';
      for (const t of this._timers) { clearTimeout(t); clearInterval(t); }
      this._timers.clear();
      const pc = this.pc;
      setTimeout(() => { try { if (pc) pc.close(); } catch { /* ignore */ } }, 50);
      if (this.signal) this.signal.stop();
      this.emit('state', 'closed', { reason });
      this.emit('closed', reason);
    }
  }

  K.ViewerSession = ViewerSession;
})(globalThis.Korpu = globalThis.Korpu || {});
