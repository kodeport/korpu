/* Körpü — signaling client.
 * Speaks the PeerJS server WebSocket protocol directly so we keep full control over a single
 * RTCPeerConnection. Payloads mirror PeerJS shapes (the public server validates them):
 *   OFFER/ANSWER: { sdp: {type, sdp}, type: 'media', connectionId, browser, metadata? }
 *   CANDIDATE:    { candidate: RTCIceCandidateInit, type: 'media', connectionId }
 */
(function (K) {
  'use strict';

  class Signal extends K.Emitter {
    constructor(cfg) {
      super();
      this.cfg = Object.assign({}, K.const.DEFAULT_SIGNAL, cfg || {});
      this.state = 'closed';
      this.ws = null;
      this.backoff = 1000;
      this.stopped = true;
      this._onOnline = () => this.reconnectNow();
    }

    url() {
      const c = this.cfg;
      let p = c.path || '/';
      if (!p.startsWith('/')) p = '/' + p;
      if (!p.endsWith('/')) p += '/';
      const q = `key=${encodeURIComponent(c.key || 'peerjs')}&id=${encodeURIComponent(this.id)}&token=${encodeURIComponent(this.token)}&version=1.5.5`;
      return `${c.secure === false ? 'ws' : 'wss'}://${c.host}:${c.port || (c.secure === false ? 80 : 443)}${p}peerjs?${q}`;
    }

    start(id, token) {
      this.id = id;
      this.token = token;
      this.stopped = false;
      if (typeof window !== 'undefined') window.addEventListener('online', this._onOnline);
      this._connect();
    }

    stop() {
      this.stopped = true;
      clearTimeout(this._retry);
      clearInterval(this._hb);
      if (typeof window !== 'undefined') window.removeEventListener('online', this._onOnline);
      const ws = this.ws;
      this.ws = null;
      if (ws) { try { ws.close(); } catch { /* ignore */ } }
      this._setState('closed');
    }

    reconnectNow() {
      if (this.stopped || this.state === 'open' || this.state === 'connecting') return;
      clearTimeout(this._retry);
      this.backoff = 1000;
      this._connect();
    }

    _setState(s) {
      if (this.state === s) return;
      this.state = s;
      this.emit('state', s);
    }

    _connect() {
      if (this.stopped) return;
      this._setState('connecting');
      this.idTaken = false;
      let ws;
      try { ws = new WebSocket(this.url()); } catch (e) { this.emit('error', { code: 'url', message: e.message }); return this._scheduleRetry(); }
      this.ws = ws;
      const openTimer = setTimeout(() => { if (this.ws === ws && this.state !== 'open') { try { ws.close(); } catch { /* ignore */ } } }, 12000);

      ws.onmessage = (e) => {
        if (this.ws !== ws) return;
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        switch (m.type) {
          case 'OPEN':
            clearTimeout(openTimer);
            this.backoff = 1000;
            this._setState('open');
            clearInterval(this._hb);
            this._hb = setInterval(() => this._raw({ type: 'HEARTBEAT' }), 5000);
            break;
          case 'ID-TAKEN':
            this.idTaken = true;
            this.emit('error', { code: 'id-taken' });
            break;
          case 'INVALID-KEY':
            this.emit('error', { code: 'invalid-key' });
            break;
          case 'ERROR':
            this.emit('error', { code: 'server', message: m.payload && m.payload.msg });
            break;
          case 'OFFER': case 'ANSWER': case 'CANDIDATE': case 'LEAVE': case 'EXPIRE':
            this.emit('message', m);
            break;
          default: break;
        }
      };
      ws.onclose = () => {
        clearTimeout(openTimer);
        clearInterval(this._hb);
        if (this.ws !== ws) return;
        this.ws = null;
        if (this.stopped) { this._setState('closed'); return; }
        this._scheduleRetry();
      };
      ws.onerror = () => { /* onclose follows */ };
    }

    _scheduleRetry() {
      this._setState('reconnecting');
      const delay = this.idTaken ? 5000 : this.backoff;
      this.backoff = Math.min(this.backoff * 2, 30000);
      clearTimeout(this._retry);
      this._retry = setTimeout(() => this._connect(), delay + Math.random() * 400);
    }

    _raw(obj) {
      const ws = this.ws;
      if (ws && ws.readyState === 1) { ws.send(JSON.stringify(obj)); return true; }
      return false;
    }

    send(dst, type, payload) { return this._raw({ type, payload, dst }); }

    waitOpen(timeoutMs) {
      if (this.state === 'open') return Promise.resolve();
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { off(); offErr(); reject(new Error('signal-timeout')); }, timeoutMs || 12000);
        const off = this.on('state', (s) => { if (s === 'open') { clearTimeout(t); off(); offErr(); resolve(); } });
        const offErr = this.on('error', (e) => { if (e.code === 'id-taken' || e.code === 'invalid-key') { clearTimeout(t); off(); offErr(); reject(new Error(e.code)); } });
      });
    }
  }

  // ================================================================================================
  // Backup channel: MQTT 3.1.1 over WebSocket (public brokers). Each peer subscribes to a hashed inbox
  // topic; messages are AES-GCM encrypted with a key derived from the host's device code.
  const te = new TextEncoder();
  const td = new TextDecoder();
  const keyCache = new Map();
  /** AES-GCM key shared by everyone who knows the device code. */
  K.sigKey = function sigKey(code) {
    code = K.util.digitsOnly(code);
    if (!keyCache.has(code)) {
      keyCache.set(code, crypto.subtle.digest('SHA-256', te.encode('korpu/sig/v1/' + code))
        .then((raw) => crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])));
    }
    return keyCache.get(code);
  };
  async function inboxTopic(peerId) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode('korpu/inbox/v1/' + peerId)));
    return 'korpu/v1/' + Array.from(h.subarray(0, 20), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  function mStr(s) { const b = te.encode(s); const o = new Uint8Array(2 + b.length); o[0] = b.length >> 8; o[1] = b.length & 255; o.set(b, 2); return o; }
  function mPacket(first, ...parts) {
    let len = 0; for (const p of parts) len += p.length;
    const hdr = [first]; let n = len;
    do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; hdr.push(d); } while (n > 0);
    const out = new Uint8Array(hdr.length + len); out.set(hdr, 0);
    let o = hdr.length; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  class MqttSignal extends K.Emitter {
    constructor(cfg) {
      super();
      this.name = cfg.name || 'mqtt';
      this.url = cfg.url;
      this.state = 'closed';
      this.ws = null;
      this.backoff = 1000;
      this.stopped = true;
      this.buf = new Uint8Array(0);
    }

    start(id, _token, opts) {
      this.id = id;
      this.key = opts && opts.key;
      this.stopped = false;
      this.topics = new Map();
      this._connect();
    }

    stop() {
      this.stopped = true;
      clearTimeout(this._retry); clearInterval(this._ka); clearTimeout(this._pingWait);
      const ws = this.ws; this.ws = null;
      if (ws) { try { if (ws.readyState === 1) ws.send(new Uint8Array([0xE0, 0])); ws.close(); } catch { /* ignore */ } }
      this._setState('closed');
    }

    _setState(s) { if (this.state !== s) { this.state = s; this.emit('state', s); } }

    async _topic(peerId) {
      if (!this.topics.has(peerId)) this.topics.set(peerId, inboxTopic(peerId));
      return this.topics.get(peerId);
    }

    async _connect() {
      if (this.stopped || !this.key) return;
      this._setState('connecting');
      const inbox = await this._topic(this.id);
      if (this.stopped) return;
      let ws;
      try { ws = new WebSocket(this.url, ['mqtt']); } catch { return this._scheduleRetry(); }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      this.buf = new Uint8Array(0);
      const openTimer = setTimeout(() => { if (this.ws === ws && this.state !== 'open') { try { ws.close(); } catch { /* ignore */ } } }, 10000);
      ws.onopen = () => {
        const cid = 'korpu-' + K.util.randomHex(10);
        ws.send(mPacket(0x10, mStr('MQTT'), new Uint8Array([4, 0x02, 0, 30]), mStr(cid)));
      };
      ws.onmessage = (e) => {
        if (this.ws !== ws) return;
        const add = new Uint8Array(e.data);
        const b = new Uint8Array(this.buf.length + add.length); b.set(this.buf, 0); b.set(add, this.buf.length);
        this.buf = b;
        this._drain(ws, inbox, openTimer);
      };
      ws.onclose = () => {
        clearTimeout(openTimer); clearInterval(this._ka); clearTimeout(this._pingWait);
        if (this.ws !== ws) return;
        this.ws = null;
        if (this.stopped) { this._setState('closed'); return; }
        this._scheduleRetry();
      };
      ws.onerror = () => { /* onclose follows */ };
    }

    _drain(ws, inbox, openTimer) {
      for (;;) {
        const b = this.buf;
        if (b.length < 2) return;
        let len = 0, mul = 1, i = 1, byte;
        do { if (i >= b.length) return; byte = b[i++]; len += (byte & 127) * mul; mul *= 128; } while (byte & 128 && i < 5);
        if (b.length < i + len) return;
        const type = b[0] >> 4;
        const body = b.subarray(i, i + len);
        this.buf = b.slice(i + len);
        if (type === 2) { // CONNACK
          if (body[1] !== 0) { try { ws.close(); } catch { /* ignore */ } return; }
          ws.send(mPacket(0x82, new Uint8Array([0, 1]), mStr(inbox), new Uint8Array([0])));
        } else if (type === 9) { // SUBACK
          clearTimeout(openTimer);
          this.backoff = 1000;
          this._setState('open');
          clearInterval(this._ka);
          this._ka = setInterval(() => {
            if (ws.readyState !== 1) return;
            ws.send(new Uint8Array([0xC0, 0]));
            clearTimeout(this._pingWait);
            this._pingWait = setTimeout(() => { try { ws.close(); } catch { /* ignore */ } }, 10000);
          }, 20000);
        } else if (type === 13) { // PINGRESP
          clearTimeout(this._pingWait);
        } else if (type === 3) { // PUBLISH (QoS 0)
          const tl = (body[0] << 8) | body[1];
          const qos = (b[0] >> 1) & 3;
          const payload = body.subarray(2 + tl + (qos ? 2 : 0));
          this._onPayload(payload.slice()).catch(() => { /* not for us / tampered */ });
        }
      }
    }

    async _onPayload(bytes) {
      if (bytes.length < 13) return;
      const key = await this.key;
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
      const m = JSON.parse(td.decode(plain));
      if (!m || m.d !== this.id || typeof m.t !== 'string') return;
      if (Math.abs(Date.now() - (m.ts || 0)) > 10 * 60000) return; // stale replay
      this.emit('message', { type: m.t, src: m.s, dst: m.d, payload: m.p });
    }

    send(dst, type, payload) {
      const ws = this.ws;
      if (!ws || ws.readyState !== 1 || this.state !== 'open') return false;
      (async () => {
        const key = await this.key;
        const iv = K.util.randomBytes(12);
        const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify({ t: type, s: this.id, d: dst, p: payload, ts: Date.now() }))));
        const msg = new Uint8Array(12 + ct.length); msg.set(iv, 0); msg.set(ct, 12);
        const topic = await this._topic(dst);
        if (this.ws === ws && ws.readyState === 1) ws.send(mPacket(0x30, mStr(topic), msg));
      })().catch((e) => console.warn('[korpu] mqtt send', e));
      return true;
    }

    _scheduleRetry() {
      this._setState('reconnecting');
      const delay = this.backoff;
      this.backoff = Math.min(this.backoff * 2, 30000);
      clearTimeout(this._retry);
      this._retry = setTimeout(() => this._connect(), delay + Math.random() * 500);
    }
  }

  // ================================================================================================
  // SignalHub: the same interface as Signal, but speaks over every channel at once and takes the first
  // copy of each message. One channel being down (or slow) no longer breaks a connection.
  class SignalHub extends K.Emitter {
    constructor(peerCfg, opts) {
      super();
      const brokers = (opts && opts.mqtt) || K.const.MQTT_BROKERS;
      this.channels = [new Signal(peerCfg)];
      this.channels[0].name = 'peerjs';
      for (const b of brokers) this.channels.push(new MqttSignal(b));
      this.state = 'closed';
      this.seen = new Map();
      for (const c of this.channels) {
        c.on('state', () => this._aggregate());
        c.on('error', (e) => this.emit('error', Object.assign({ channel: c.name }, e)));
        c.on('message', (m) => this._onMessage(m));
      }
    }

    start(id, token, opts) {
      this.id = id;
      for (const c of this.channels) c.start(id, token, opts);
      this._sweep = setInterval(() => { const cut = Date.now() - 120000; for (const [k, t] of this.seen) if (t < cut) this.seen.delete(k); }, 30000);
    }

    stop() {
      clearInterval(this._sweep);
      for (const c of this.channels) c.stop();
      this._aggregate();
    }

    reconnectNow() { for (const c of this.channels) if (c.reconnectNow) c.reconnectNow(); }

    /** [{name, state}] for diagnostics. */
    status() { return this.channels.map((c) => ({ name: c.name, state: c.state })); }

    _aggregate() {
      const states = this.channels.map((c) => c.state);
      const s = states.includes('open') ? 'open'
        : states.includes('connecting') ? 'connecting'
          : states.includes('reconnecting') ? 'reconnecting' : 'closed';
      if (s !== this.state) { this.state = s; this.emit('state', s); }
      this.emit('channels', this.status());
    }

    _onMessage(m) {
      const p = m.payload || {};
      let key = `${m.type}|${m.src}|${p.connectionId || ''}`;
      if (m.type === 'CANDIDATE') key += '|' + ((p.candidate && p.candidate.candidate) || '');
      else if (m.type !== 'OFFER' && m.type !== 'ANSWER') key += '|' + JSON.stringify(p);
      if (this.seen.has(key)) return;
      this.seen.set(key, Date.now());
      this.emit('message', m);
    }

    send(dst, type, payload) {
      let any = false;
      for (const c of this.channels) if (c.state === 'open' && c.send(dst, type, payload)) any = true;
      return any;
    }

    waitOpen(timeoutMs) {
      if (this.state === 'open') return Promise.resolve();
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { off(); reject(new Error('signal-timeout')); }, timeoutMs || 12000);
        const off = this.on('state', (s) => { if (s === 'open') { clearTimeout(t); off(); resolve(); } });
      });
    }
  }

  K.Signal = Signal;
  K.MqttSignal = MqttSignal;
  K.SignalHub = SignalHub;
  /** The signaling client the app uses: PeerJS + backup MQTT channels. */
  K.createSignal = (peerCfg, opts) => new SignalHub(peerCfg, opts);
})(globalThis.Korpu = globalThis.Korpu || {});
