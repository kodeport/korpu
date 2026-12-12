'use strict';
// Minimal rotating file logger (userData/logs/main.log). Used for diagnostics on the host machine.
const fs = require('fs');
const path = require('path');

let file = null;
function init(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'main.log');
    if (fs.existsSync(file) && fs.statSync(file).size > 2 * 1024 * 1024) fs.renameSync(file, file + '.1');
  } catch { file = null; }
}
function log(...args) {
  const line = `${new Date().toISOString()} ${args.map((a) => (typeof a === 'string' ? a : (a && a.stack) || JSON.stringify(a))).join(' ')}`;
  console.log(line);
  if (file) { try { fs.appendFileSync(file, line + '\n'); } catch { /* ignore */ } }
}
log.init = init;
log.file = () => file;
module.exports = log;
