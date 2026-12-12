// Packages Körpü for Windows x64 without electron-builder:
//   build/stage/Korpu/        Electron runtime (electron.exe → Korpu.exe) + resources/app (our code, plain folder)
//   release/Korpu-<v>-win-x64.zip
//   release/Korpu-Web-Viewer.html   single-file browser viewer
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as ResEdit from 'resedit';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = (...a) => path.join(root, ...a);
const pkg = JSON.parse(fs.readFileSync(P('package.json'), 'utf8'));
const version = pkg.version;
const step = (s) => console.log(`\n▸ ${s}`);

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, Object.assign({ stdio: 'inherit', windowsHide: true }, opts));
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} → exit ${r.status}`);
}

// 1. assets
step('İkonlar və veb görüntüləyici');
if (!fs.existsSync(P('build', 'korpu.ico'))) run(process.execPath, [P('scripts', 'make-icons.mjs')]);
run(process.execPath, [P('scripts', 'build-web.mjs')]);

// 2. stage
step('Fayllar hazırlanır');
const dist = P('node_modules', 'electron', 'dist');
if (!fs.existsSync(path.join(dist, 'electron.exe'))) throw new Error('node_modules/electron/dist/electron.exe tapılmadı');
const stageRoot = P('build', 'stage');
const stage = path.join(stageRoot, 'Korpu');
fs.rmSync(stageRoot, { recursive: true, force: true });
fs.cpSync(dist, stage, { recursive: true, filter: (src) => !/default_app\.asar$/i.test(src) });
fs.renameSync(path.join(stage, 'electron.exe'), path.join(stage, 'Korpu.exe'));

const appDir = path.join(stage, 'resources', 'app');
fs.mkdirSync(appDir, { recursive: true });
const appPkg = { name: pkg.name, productName: pkg.productName, version, description: pkg.description, main: pkg.main, author: pkg.author, private: true };
fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify(appPkg, null, 2));
fs.cpSync(P('src'), path.join(appDir, 'src'), { recursive: true });
fs.copyFileSync(P('build', 'korpu-web-viewer.html'), path.join(appDir, 'korpu-web-viewer.html'));
fs.copyFileSync(P('build', 'korpu.ico'), path.join(stage, 'resources', 'korpu.ico'));

// 3. exe icon + version info
step('Korpu.exe ikon və versiya məlumatı');
const exePath = path.join(stage, 'Korpu.exe');
const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = ResEdit.NtExecutableResource.from(exe);
const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(P('build', 'korpu.ico')));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const g = groups[0];
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, g ? g.id : 1, g ? g.lang : 1033, iconFile.icons.map((i) => i.data));
const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0] || ResEdit.Resource.VersionInfo.createEmpty();
const [a, b, c] = version.split('.').map(Number);
vi.setFileVersion(a, b, c, 0, 1033);
vi.setProductVersion(a, b, c, 0, 1033);
const langs = vi.getAllLanguagesForStringValues();
const lang = langs[0] || { lang: 1033, codepage: 1200 };
vi.setStringValues(lang, {
  ProductName: 'Körpü', FileDescription: 'Körpü — uzaq masaüstü', CompanyName: 'Körpü (açıq mənbə, MIT)', LegalCopyright: `© ${new Date().getFullYear()} kodeport və Körpü iştirakçıları · MIT`,
  OriginalFilename: 'Korpu.exe', InternalName: 'Korpu', FileVersion: version, ProductVersion: version,
});
vi.outputToResourceEntries(res.entries);
res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log(`  ikon qrupu ${g ? g.id : 1}, ${iconFile.icons.length} ölçü; versiya ${version}`);

// 4. release
step('ZIP arxivi');
const rel = P('release');
fs.mkdirSync(rel, { recursive: true });
const zip = path.join(rel, `Korpu-${version}-win-x64.zip`);
fs.rmSync(zip, { force: true });
// ASCII name inside the ZIP: some unzip tools mangle non-ASCII entry names.
if (fs.existsSync(P('docs', 'Təlimat.html'))) fs.copyFileSync(P('docs', 'Təlimat.html'), path.join(stage, 'Telimat.html'));
fs.copyFileSync(P('LICENSE'), path.join(stage, 'LICENSE.txt'));
// Spec-compliant entries ("/" separators); ZipFile.CreateFromDirectory on .NET Framework writes "\".
const q = (s) => s.replace(/'/g, "''");
const ps = [
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem',
  `$src='${q(stage)}'; $dst='${q(zip)}'; $base=Split-Path $src -Leaf`,
  "$fs=[IO.File]::Open($dst, 'CreateNew'); $za=New-Object IO.Compression.ZipArchive($fs, [IO.Compression.ZipArchiveMode]::Create)",
  "Get-ChildItem -LiteralPath $src -Recurse -File | ForEach-Object { $rel=$_.FullName.Substring($src.Length).TrimStart('\\').Replace('\\','/'); [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($za, $_.FullName, ($base + '/' + $rel), [IO.Compression.CompressionLevel]::Optimal) }",
  '$za.Dispose(); $fs.Dispose()',
].join('; ');
run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', ps]);
fs.copyFileSync(P('build', 'korpu-web-viewer.html'), path.join(rel, 'Korpu-Web-Viewer.html'));
if (fs.existsSync(P('docs', 'Təlimat.html'))) fs.copyFileSync(P('docs', 'Təlimat.html'), path.join(rel, 'Təlimat.html'));

const mb = (p) => (fs.statSync(p).size / 1048576).toFixed(1) + ' MB';
step('Hazırdır');
console.log(`  ${path.relative(root, zip)}  ${mb(zip)}`);
console.log(`  release/Korpu-Web-Viewer.html  ${(fs.statSync(path.join(rel, 'Korpu-Web-Viewer.html')).size / 1024).toFixed(0)} KB`);
