/* Körpü — shared utilities. Plain script (no modules) so it also works from file:// and in a single-file build. */
(function (K) {
  'use strict';

  class Emitter {
    constructor() { this._handlers = new Map(); }
    on(evt, fn) {
      let set = this._handlers.get(evt);
      if (!set) { set = new Set(); this._handlers.set(evt, set); }
      set.add(fn);
      return () => set.delete(fn);
    }
    once(evt, fn) { const off = this.on(evt, (...a) => { off(); fn(...a); }); return off; }
    off(evt, fn) { const set = this._handlers.get(evt); if (set) set.delete(fn); }
    emit(evt, ...args) {
      const set = this._handlers.get(evt);
      if (!set) return;
      for (const fn of [...set]) {
        try { fn(...args); } catch (e) { console.error('[korpu] handler error:', evt, e); }
      }
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function randomBytes(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return a; }
  function randomHex(n) { return Array.from(randomBytes(n), (b) => b.toString(16).padStart(2, '0')).join(''); }
  /** Uniform random integer in [0, max). */
  function randomInt(max) {
    const limit = Math.floor(0x100000000 / max) * max;
    const a = new Uint32Array(1);
    for (;;) { crypto.getRandomValues(a); if (a[0] < limit) return a[0] % max; }
  }
  function randomDigits(n) { let s = String(1 + randomInt(9)); while (s.length < n) s += String(randomInt(10)); return s; }
  const PASS_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
  function randomPassword(n = 10) { let s = ''; for (let i = 0; i < n; i++) s += PASS_ALPHABET[randomInt(PASS_ALPHABET.length)]; return s; }

  const digitsOnly = (s) => String(s == null ? '' : s).replace(/\D+/g, '');
  /** "482913557" -> "482 913 557" */
  function formatCode(code) { return digitsOnly(code).replace(/(\d{3})(?=\d)/g, '$1 '); }

  function b64(buf) {
    const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
    return btoa(s);
  }
  /** Constant-time-ish string compare (prevents early-exit timing leaks). */
  function timingSafeEqual(a, b) {
    a = String(a); b = String(b);
    let r = a.length ^ b.length;
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) r |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0);
    return r === 0;
  }

  function fmtBytes(n) {
    if (!isFinite(n)) return '—';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return `${n < 10 && i ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
  }
  function fmtDuration(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const pad = (x) => String(x).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
  }
  function timeAgo(ts) {
    if (!ts) return 'heç vaxt';
    const d = Date.now() - ts;
    const min = Math.round(d / 60000);
    if (min < 1) return 'indicə';
    if (min < 60) return `${min} dəq əvvəl`;
    const h = Math.round(min / 60);
    if (h < 24) return `${h} saat əvvəl`;
    const days = Math.round(h / 24);
    if (days === 1) return 'dünən';
    if (days < 30) return `${days} gün əvvəl`;
    return new Date(ts).toLocaleDateString('az-AZ');
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  K.Emitter = Emitter;
  K.util = {
    sleep, clamp, randomBytes, randomHex, randomInt, randomDigits, randomPassword,
    digitsOnly, formatCode, b64, timingSafeEqual, fmtBytes, fmtDuration, timeAgo, escapeHtml,
  };

  K.const = {
    APP: 'korpu',
    PROTO: 1,
    VERSION: '1.1.0',
    HOST_PREFIX: 'korpu-',
    VIEWER_PREFIX: 'korpu-v-',
    // Sent as a CANDIDATE when a viewer abandons an attempt (the public server drops LEAVE messages
    // and disconnects their sender, but forwards candidates as-is).
    LEAVE_CANDIDATE: 'korpu:leave',
    // Public PeerJS signaling server (only relays connection setup; media & input are peer-to-peer and encrypted).
    DEFAULT_SIGNAL: { host: '0.peerjs.com', port: 443, secure: true, path: '/', key: 'peerjs' },
    // Backup signaling paths (public MQTT brokers). Messages are end-to-end encrypted with a key derived
    // from the device code, so the brokers only ever see opaque bytes on a hashed topic.
    MQTT_BROKERS: [
      { name: 'emqx', url: 'wss://broker.emqx.io:8084/mqtt' },
      { name: 'hivemq', url: 'wss://broker.hivemq.com:8884/mqtt' },
    ],
    DEFAULT_STUN: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'],
    PRESETS: {
      latency: { label: 'Ən aşağı gecikmə', fps: 60, kbps: 20000, res: 'auto', hint: 'motion', deg: 'maintain-framerate' },
      balanced: { label: 'Balans', fps: 60, kbps: 35000, res: 'auto', hint: 'motion', deg: 'balanced' },
      quality: { label: 'Maksimum keyfiyyət', fps: 60, kbps: 60000, res: 'native', hint: 'detail', deg: 'maintain-resolution' },
    },
  };

  /** Build RTCPeerConnection iceServers from an optional TURN config. */
  K.iceServers = function iceServers(turn) {
    const list = [{ urls: K.const.DEFAULT_STUN }];
    if (turn && turn.url) {
      const urls = String(turn.url).split(/[\s,]+/).filter(Boolean);
      if (urls.length) list.push({ urls, username: turn.username || '', credential: turn.credential || '' });
    }
    return list;
  };
})(globalThis.Korpu = globalThis.Korpu || {});
