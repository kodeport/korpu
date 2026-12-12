'use strict';
// Client for the optional system agent ("Tam rejim", see agent.cs): a SYSTEM process in this session
// that can see and control the secure desktop (UAC prompts, lock screen) and elevated windows.
// Same input interface as Injector. Pure Node (no Electron imports) so it can be tested on its own.
const net = require('net');
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const EventEmitter = require('events');

const PS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const AGENT_VERSION = '1';
const TASK_DIR = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Korpu Agent');

class AgentClient extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.log = opts.log || (() => {});
    this.sock = null;
    this.ready = false;
    this.session = null;
    this.version = null;
    this.desktop = 'Default';
    this.pings = new Map();
    this.pingSeq = 0;
    this.capture = null;
    this.refused = 0;
  }

  /** Starts (or keeps) trying to reach the agent pipe of the given session. */
  start(session) {
    if (session == null || this.session === String(session)) return;
    this.session = String(session);
    this.wanted = true;
    this._connect();
  }

  stop() {
    this.wanted = false;
    clearTimeout(this._retry);
    if (this.sock) { try { this.sock.end('U\nQ\n'); } catch { /* ignore */ } }
  }

  pipePath() { return `\\\\.\\pipe\\korpu-agent-${this.session}`; }

  _connect() {
    clearTimeout(this._retry);
    if (!this.wanted || this.sock) return;
    const sock = net.connect(this.pipePath());
    let buf = '';
    let opened = false;
    sock.setEncoding('utf8');
    sock.on('connect', () => { opened = true; this.sock = sock; });
    sock.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        this._onLine(line.trim());
      }
    });
    sock.on('error', () => { /* close follows */ });
    sock.on('close', () => {
      const was = this.ready;
      if (this.sock === sock) this.sock = null;
      this.ready = false;
      for (const [, p] of this.pings) p.reject(new Error('agent closed'));
      this.pings.clear();
      // Connected but closed before READY = the agent refused this client (e.g. other install path).
      if (opened && !was) this.refused++;
      if (was) { this.log('agent disconnected'); this.emit('state', false); }
      if (this.wanted) this._retry = setTimeout(() => this._connect(), was ? 1000 : Math.min(15000, 3000 + this.refused * 3000));
    });
  }

  _onLine(line) {
    if (!line) return;
    const sp = line.indexOf(' ');
    const cmd = sp < 0 ? line : line.slice(0, sp);
    if (cmd === 'F') {
      const p = line.split(' ', 3);
      const b64 = line.slice(p[0].length + p[1].length + p[2].length + 3);
      this.emit('frame', +p[1], +p[2], b64);
    } else if (cmd === 'D') {
      this.desktop = line.slice(2) || 'Default';
      this.emit('desktop', this.desktop);
    } else if (cmd === 'READY') {
      const p = line.split(' ');
      this.version = p[2] || '';
      this.ready = true;
      this.refused = 0;
      this.log(`agent ready: ${line}`);
      if (this.capture) this._write(`C ${this.capture.join(' ')}`);
      this.emit('state', true);
    } else if (cmd === 'P') {
      const [, id, pos] = line.split(' ');
      const p = this.pings.get(id);
      if (p) { this.pings.delete(id); p.resolve(pos); }
    } else {
      this.log('agent: ' + line.slice(0, 200));
    }
  }

  _write(line) {
    if (!this.sock || !this.ready) return false;
    try { this.sock.write(line + '\n'); return true; } catch { return false; }
  }

  /** Physical rectangle (virtual-screen pixels) shown while the secure desktop is up. */
  setCapture(r) {
    if (!r) return;
    this.capture = [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
    this._write(`C ${this.capture.join(' ')}`);
  }

  move(x, y) { return this._write(`M ${Math.round(x)} ${Math.round(y)}`); }
  rel(dx, dy) { return this._write(`R ${Math.round(dx) | 0} ${Math.round(dy) | 0}`); }
  button(b, down) { return this._write(`B ${b | 0} ${down ? 1 : 0}`); }
  wheel(d) { return this._write(`W ${Math.round(d) | 0}`); }
  hwheel(d) { return this._write(`H ${Math.round(d) | 0}`); }
  scan(scan, ext, down) { return this._write(`K ${scan | 0} ${ext ? 1 : 0} ${down ? 1 : 0}`); }
  vk(vk, down) { return this._write(`V ${vk | 0} ${down ? 1 : 0}`); }
  releaseAll() { return this._write('U'); }

  ping(timeoutMs = 3000) {
    const id = String(++this.pingSeq);
    return new Promise((resolve, reject) => {
      if (!this._write(`P ${id}`)) return reject(new Error('agent not ready'));
      const t = setTimeout(() => { this.pings.delete(id); reject(new Error('ping timeout')); }, timeoutMs);
      this.pings.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
    });
  }
}

/** What is installed: { installed, clientPath, version } (reads HKLM, no admin needed). */
function installedInfo() {
  return new Promise((resolve) => {
    execFile('reg.exe', ['query', 'HKLM\\SOFTWARE\\Korpu'], { windowsHide: true }, (err, out) => {
      if (err) return resolve({ installed: false });
      const val = (name) => { const m = new RegExp(`^\\s*${name}\\s+REG_SZ\\s+(.*)$`, 'mi').exec(out || ''); return m ? m[1].trim() : null; };
      resolve({ installed: fs.existsSync(path.join(TASK_DIR, 'korpu-agent.ps1')), clientPath: val('ClientPath'), version: val('AgentVersion') });
    });
  });
}

/**
 * Runs system-setup.ps1 elevated (Windows shows one UAC prompt). Resolves { ok } or { ok:false, error }.
 * error 'cancelled' = the user said no to the UAC prompt.
 */
function runSetup(action, { srcDir, clientPath, tmpDir, log }) {
  const q = (s) => String(s).replace(/'/g, "''");
  const result = path.join(tmpDir, `korpu-setup-${process.pid}-${Date.now()}.json`);
  const setup = path.join(srcDir, 'system-setup.ps1');
  const inner = `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${setup}" -Action ${action} -Source "${srcDir}" -ClientPath "${clientPath}" -Result "${result}"`;
  const cmd = `try { $p = Start-Process -FilePath '${q(PS)}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '${q(inner)}'; exit $p.ExitCode } catch { exit 1223 }`;
  return new Promise((resolve) => {
    const proc = spawn(PS, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { windowsHide: true, stdio: 'ignore' });
    proc.on('error', (e) => resolve({ ok: false, error: e.message }));
    proc.on('exit', (code) => {
      let r = null;
      try { r = JSON.parse(fs.readFileSync(result, 'utf8').replace(/^\uFEFF/, '')); } catch { /* no result */ }
      try { fs.rmSync(result, { force: true }); } catch { /* ignore */ }
      if (log) log(`system setup ${action}: exit ${code} ${r ? JSON.stringify(r) : ''}`);
      if (code === 1223 && !r) return resolve({ ok: false, error: 'cancelled' });
      resolve(r || { ok: code === 0, error: code === 0 ? undefined : `exit ${code}` });
    });
  });
}

module.exports = { AgentClient, installedInfo, runSetup, AGENT_VERSION, TASK_DIR };
