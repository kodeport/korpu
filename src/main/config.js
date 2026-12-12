'use strict';
// Persistent settings (userData/config.json). Secrets (host password, saved viewer passwords) are
// encrypted with Windows DPAPI via Electron safeStorage.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

let safeStorage = null;
try { ({ safeStorage } = require('electron')); } catch { /* unit tests */ }

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function randomPassword(n = 10) { let s = ''; for (let i = 0; i < n; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)]; return s; }
function randomCode() { let s = String(1 + crypto.randomInt(9)); while (s.length < 9) s += String(crypto.randomInt(10)); return s; }
const digits = (s) => String(s == null ? '' : s).replace(/\D+/g, '');

const defaults = () => ({
  version: 1,
  deviceCode: randomCode(),
  signalToken: crypto.randomBytes(16).toString('hex'),
  deviceName: os.hostname(),
  hosting: true,
  autostart: true,
  keepAwake: true,
  allowApproval: true,
  closeToTray: true,
  shareAudio: true,
  notifyOnConnect: true,
  viewer: { preset: 'balanced', codec: 'h264', fps: 0, res: '', kbps: 0, audio: true, clipboard: true, localCursor: 'dot' },
  network: {
    signal: { host: '0.peerjs.com', port: 443, secure: true, path: '/', key: 'peerjs' },
    turn: { url: '', username: '', credential: '' },
  },
  recent: [],
  secrets: {},
  trayHintShown: false,
});

function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }
function merge(base, over) {
  if (!isObj(over)) return base;
  const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
  for (const k of Object.keys(over)) out[k] = isObj(base[k]) && isObj(over[k]) ? merge(base[k], over[k]) : over[k];
  return out;
}

const PATCHABLE = ['deviceName', 'hosting', 'autostart', 'keepAwake', 'allowApproval', 'closeToTray', 'shareAudio', 'notifyOnConnect', 'viewer', 'network', 'trayHintShown'];

class Config {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'config.json');
    this.data = this._load();
    if (!this.getHostPassword()) this.setHostPassword(randomPassword());
    this.save();
  }

  _load() {
    try { return merge(defaults(), JSON.parse(fs.readFileSync(this.file, 'utf8'))); } catch { return defaults(); }
  }

  save() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (e) { console.error('config save failed', e); }
  }

  _enc(s) {
    if (safeStorage && safeStorage.isEncryptionAvailable()) return { enc: safeStorage.encryptString(String(s)).toString('base64') };
    return { plain: String(s) };
  }
  _dec(o) {
    if (!o) return '';
    if (o.enc) { try { return safeStorage.decryptString(Buffer.from(o.enc, 'base64')); } catch { return ''; } }
    return o.plain || '';
  }

  getHostPassword() { return this._dec(this.data.secrets.hostPassword); }
  setHostPassword(pw) {
    pw = String(pw || '').trim();
    if (pw.length < 4 || pw.length > 64) throw new Error('Şifrə 4–64 simvol olmalıdır');
    this.data.secrets.hostPassword = this._enc(pw);
    this.save();
    return pw;
  }
  regeneratePassword() { return this.setHostPassword(randomPassword()); }

  /** Settings safe to hand to renderers (no secrets). */
  public() {
    const d = JSON.parse(JSON.stringify(this.data));
    delete d.secrets;
    delete d.signalToken;
    d.recent = this.recentList();
    return d;
  }

  patch(p) {
    if (!isObj(p)) return this.public();
    for (const k of PATCHABLE) {
      if (!(k in p)) continue;
      this.data[k] = isObj(this.data[k]) && isObj(p[k]) ? merge(this.data[k], p[k]) : p[k];
    }
    if (typeof this.data.deviceName !== 'string' || !this.data.deviceName.trim()) this.data.deviceName = os.hostname();
    this.data.deviceName = this.data.deviceName.trim().slice(0, 60);
    this.save();
    return this.public();
  }

  recentList() {
    return (this.data.recent || []).map((r) => ({ code: r.code, name: r.name || '', last: r.last || 0, hasPassword: !!r.pass }));
  }
  upsertRecent({ code, name, password, savePassword }) {
    code = digits(code);
    if (!code) return;
    const list = this.data.recent || [];
    let r = list.find((x) => x.code === code);
    if (!r) { r = { code, name: '', last: 0 }; list.unshift(r); }
    if (name) r.name = String(name).slice(0, 60);
    r.last = Date.now();
    if (savePassword && password) r.pass = this._enc(password);
    else if (savePassword === false) delete r.pass;
    list.sort((a, b) => (b.last || 0) - (a.last || 0));
    this.data.recent = list.slice(0, 30);
    this.save();
  }
  recentPassword(code) { const r = (this.data.recent || []).find((x) => x.code === digits(code)); return r ? this._dec(r.pass) : ''; }
  renameRecent(code, name) { const r = (this.data.recent || []).find((x) => x.code === digits(code)); if (r) { r.name = String(name || '').slice(0, 60); this.save(); } }
  removeRecent(code) { this.data.recent = (this.data.recent || []).filter((x) => x.code !== digits(code)); this.save(); }
}

Config.randomPassword = randomPassword;
Config.digits = digits;
module.exports = Config;
