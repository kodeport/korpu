// Builds build/korpu.ico from the PNGs rendered by dev/icons.html and copies the runtime
// images (window icon, tray icons) into src/assets/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'build', 'icons');
const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];

const pngs = sizes.map((s) => {
  const p = path.join(dir, `icon-${s}.png`);
  if (!fs.existsSync(p)) throw new Error(`missing ${p} — open dev/icons.html first`);
  const buf = fs.readFileSync(p);
  if (buf.readUInt32BE(16) !== s || buf.readUInt32BE(20) !== s) throw new Error(`${p} is not ${s}x${s}`);
  return { s, buf };
});

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(pngs.length, 4);
const entries = [];
let offset = 6 + 16 * pngs.length;
for (const { s, buf } of pngs) {
  const e = Buffer.alloc(16);
  e.writeUInt8(s >= 256 ? 0 : s, 0);
  e.writeUInt8(s >= 256 ? 0 : s, 1);
  e.writeUInt8(0, 2);
  e.writeUInt8(0, 3);
  e.writeUInt16LE(1, 4);
  e.writeUInt16LE(32, 6);
  e.writeUInt32LE(buf.length, 8);
  e.writeUInt32LE(offset, 12);
  offset += buf.length;
  entries.push(e);
}
const ico = Buffer.concat([header, ...entries, ...pngs.map((p) => p.buf)]);
fs.writeFileSync(path.join(root, 'build', 'korpu.ico'), ico);
console.log(`build/korpu.ico  ${ico.length} bytes, ${pngs.length} sizes`);

const assets = path.join(root, 'src', 'assets');
fs.mkdirSync(assets, { recursive: true });
const copies = { 'icon-256.png': 'icon-256.png', 'icon-512.png': 'icon-512.png' };
for (const suf of ['', '@1.25x', '@1.5x', '@2x']) {
  copies[`tray${suf}.png`] = `tray${suf}.png`;
  copies[`tray-active${suf}.png`] = `tray-active${suf}.png`;
}
for (const [from, to] of Object.entries(copies)) {
  fs.copyFileSync(path.join(dir, from), path.join(assets, to));
}
fs.copyFileSync(path.join(root, 'build', 'korpu.ico'), path.join(assets, 'korpu.ico'));
console.log(`src/assets: ${Object.keys(copies).length + 1} files`);
