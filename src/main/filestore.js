'use strict';
// Writes incoming file transfers to disk (Downloads\Körpü). Data is streamed to a ".korpu-part"
// file and renamed when complete, so partial transfers never look like finished files.
const fs = require('fs');
const path = require('path');

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
function sanitize(name) {
  let n = String(name || 'fayl').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!n) n = 'fayl';
  const ext = path.extname(n);
  let base = n.slice(0, n.length - ext.length) || 'fayl';
  if (RESERVED.test(base)) base = '_' + base;
  return (base.slice(0, 160) + ext.slice(0, 20));
}
function unique(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let p = path.join(dir, name);
  for (let i = 2; fs.existsSync(p) || fs.existsSync(p + '.korpu-part'); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

class FileStore {
  constructor(getDir) {
    this.getDir = getDir;
    this.files = new Map();
    this.seq = 0;
  }

  begin(meta) {
    const dir = this.getDir();
    fs.mkdirSync(dir, { recursive: true });
    const target = unique(dir, sanitize(meta && meta.name));
    const tmp = target + '.korpu-part';
    const ws = fs.createWriteStream(tmp);
    ws.on('error', () => { /* surfaced on end() */ });
    const id = ++this.seq;
    this.files.set(id, { ws, tmp, target, got: 0, size: Number(meta && meta.size) || 0 });
    return id;
  }

  chunk(id, data) {
    const f = this.files.get(id);
    if (!f || !data) return;
    const b = Buffer.from(data);
    f.got += b.length;
    f.ws.write(b);
  }

  async end(id) {
    const f = this.files.get(id);
    if (!f) throw new Error('Naməlum fayl');
    this.files.delete(id);
    await new Promise((resolve, reject) => f.ws.end((err) => (err ? reject(err) : resolve())));
    fs.renameSync(f.tmp, f.target);
    return { path: f.target, name: path.basename(f.target), size: f.got };
  }

  abort(id) {
    const f = this.files.get(id);
    if (!f) return;
    this.files.delete(id);
    f.ws.destroy();
    setTimeout(() => fs.rm(f.tmp, { force: true }, () => {}), 200);
  }
}

module.exports = FileStore;
module.exports.sanitize = sanitize;
