'use strict';
// Spawns the input injector (injector.cs compiled by Windows PowerShell) and feeds it commands.
// Pure Node (no Electron imports) so it can be unit-tested outside the app.
const { spawn } = require('child_process');
const path = require('path');
const EventEmitter = require('events');

const PS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

class Injector extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.csPath = opts.csPath || path.join(__dirname, 'injector.cs');
    this.log = opts.log || (() => {});
    this.proc = null;
    this.ready = false;
    this.wanted = false;
    this.restarts = 0;
    this.pings = new Map();
    this.pingSeq = 0;
  }

  start() {
    this.wanted = true;
    if (this.proc) return;
    const cs = this.csPath.replace(/'/g, "''");
    const cmd = `$ErrorActionPreference='Stop'; Add-Type -Path '${cs}'; [KorpuInjector]::Run()`;
    const t0 = Date.now();
    const proc = spawn(PS, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = proc;
    this.ready = false;
    let buf = '';
    proc.stdout.setEncoding('ascii');
    proc.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        this._onLine(line, t0);
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d) => this.log('injector stderr: ' + String(d).trim().slice(0, 500)));
    proc.stdin.on('error', () => { /* process died; handled by exit */ });
    proc.on('exit', (code) => {
      this.log(`injector exited (${code})`);
      if (this.proc === proc) { this.proc = null; this.ready = false; }
      for (const [, p] of this.pings) p.reject(new Error('injector exited'));
      this.pings.clear();
      this.emit('exit', code);
      if (this.wanted) {
        const delay = Math.min(30000, 1000 * 2 ** Math.min(this.restarts++, 5));
        setTimeout(() => { if (this.wanted && !this.proc) this.start(); }, delay);
      }
    });
    proc.on('error', (e) => this.log('injector spawn error: ' + e.message));
  }

  _onLine(line, t0) {
    if (line.startsWith('READY')) {
      this.ready = true;
      this.restarts = 0;
      this.info = line;
      const sid = line.split(' ')[3];
      if (sid && /^\d+$/.test(sid)) this.session = sid;
      this.log(`injector ready in ${Date.now() - t0} ms: ${line}`);
      this.emit('ready', line);
    } else if (line.startsWith('D ')) {
      this.desktop = line.slice(2);
      this.emit('desktop', this.desktop);
    } else if (line.startsWith('E ')) {
      this.elevatedFg = line.slice(2) === '1';
      this.emit('elevated', this.elevatedFg);
    } else if (line.startsWith('P ')) {
      const [, id, pos] = line.split(' ');
      const p = this.pings.get(id);
      if (p) { this.pings.delete(id); p.resolve(pos); }
    } else if (line) {
      this.log('injector: ' + line);
    }
  }

  stop() {
    this.wanted = false;
    if (this.proc) { this._write('U'); this._write('Q'); const p = this.proc; setTimeout(() => { try { p.kill(); } catch { /* ignore */ } }, 1500); }
  }

  _write(line) {
    if (!this.proc || !this.ready) return false;
    try { this.proc.stdin.write(line + '\n'); return true; } catch { return false; }
  }

  move(x, y) { return this._write(`M ${Math.round(x)} ${Math.round(y)}`); }
  rel(dx, dy) { return this._write(`R ${Math.round(dx) | 0} ${Math.round(dy) | 0}`); }
  button(b, down) { return this._write(`B ${b | 0} ${down ? 1 : 0}`); }
  wheel(d) { return this._write(`W ${Math.round(d) | 0}`); }
  hwheel(d) { return this._write(`H ${Math.round(d) | 0}`); }
  scan(scan, ext, down) { return this._write(`K ${scan | 0} ${ext ? 1 : 0} ${down ? 1 : 0}`); }
  vk(vk, down) { return this._write(`V ${vk | 0} ${down ? 1 : 0}`); }
  releaseAll() { return this._write('U'); }

  /** Round-trip through the injector; resolves with the cursor position "x,y". */
  ping(timeoutMs = 3000) {
    const id = String(++this.pingSeq);
    return new Promise((resolve, reject) => {
      if (!this._write(`P ${id}`)) return reject(new Error('injector not ready'));
      const t = setTimeout(() => { this.pings.delete(id); reject(new Error('ping timeout')); }, timeoutMs);
      this.pings.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
    });
  }
}

module.exports = Injector;
