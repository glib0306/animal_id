'use strict';
// Builds dist/ABIS-win32-x64/ABIS.exe from the installed Electron runtime (no network needed).
// Run:  npm run dist   (Node 12 works; electron-packager needs Node 14+, so this is done by hand.)
//
// The folder dist/ABIS-win32-x64 is self-contained for the window itself. ABIS.exe starts the
// server and AI engine from the ABIS folder (two levels up from the exe, or abis-root.txt / ABIS_ROOT),
// so Node.js 12 and Python 3.7 with the AI packages must be installed on the computer.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const here = __dirname;
const pkg = require('./package.json');
const electronDist = path.join(here, '..', 'node_modules', 'electron', 'dist');
const out = path.join(here, 'dist', 'ABIS-win32-x64');

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

if (!fs.existsSync(path.join(electronDist, 'electron.exe'))) {
  console.error('Electron is not installed. Run npm install in the ABIS folder first.');
  process.exit(1);
}
fs.rmSync ? fs.rmSync(out, { recursive: true, force: true }) : fs.rmdirSync(out, { recursive: true });
copyDir(electronDist, out);
fs.renameSync(path.join(out, 'electron.exe'), path.join(out, 'ABIS.exe'));
const def = path.join(out, 'resources', 'default_app.asar');
if (fs.existsSync(def)) fs.unlinkSync(def);

// The app itself: only the files the window needs (no dev dependencies).
const app = path.join(out, 'resources', 'app');
fs.mkdirSync(app, { recursive: true });
for (const f of ['main.js', 'abis.ico']) fs.copyFileSync(path.join(here, f), path.join(app, f));
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({
  name: pkg.name, productName: 'ABIS', version: pkg.version, description: pkg.description, main: 'main.js',
}, null, 2) + '\n');

// Icon, name and version in the exe's Windows properties.
const rcedit = path.join(here, '..', 'node_modules', 'rcedit', 'bin', process.arch === 'x64' ? 'rcedit-x64.exe' : 'rcedit.exe');
execFileSync(rcedit, [path.join(out, 'ABIS.exe'),
  '--set-icon', path.join(here, 'abis.ico'),
  '--set-version-string', 'ProductName', 'ABIS',
  '--set-version-string', 'FileDescription', 'ABIS - Animal Biometric Identification System',
  '--set-version-string', 'CompanyName', 'ABIS',
  '--set-version-string', 'LegalCopyright', 'ABIS',
  '--set-version-string', 'OriginalFilename', 'ABIS.exe',
  '--set-version-string', 'InternalName', 'ABIS',
  '--set-file-version', pkg.version,
  '--set-product-version', pkg.version,
]);
console.log('Built ' + path.join(out, 'ABIS.exe'));
