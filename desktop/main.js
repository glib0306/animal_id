'use strict';
// ABIS desktop shell (ABIS.exe). Starts the local AI engine and ABIS server if they are not
// already running, shows the ABIS UI in a window, and stops what it started when closed.
// Everything stays on this computer: both services listen on 127.0.0.1 only.
// Electron 22.3.x is the last release line that runs on Windows 7.
const { app, BrowserWindow, session, shell, dialog } = require('electron');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const PORT = parseInt(process.env.ABIS_PORT || '8420', 10);
const SERVER_URL = process.env.ABIS_SERVER_URL || 'http://127.0.0.1:' + PORT;
const children = [];
let win = null;
let quitting = false;

// The ABIS folder holds server/ and ai_engine/. Found from ABIS_ROOT, an abis-root.txt next to
// the exe, or by walking up from the exe / this file (dist/ABIS-win32-x64/ABIS.exe → ABIS folder).
function findRoot() {
  const ok = (d) => d && fs.existsSync(path.join(d, 'server', 'src', 'index.js')) && fs.existsSync(path.join(d, 'ai_engine', 'run_ai.py'));
  if (ok(process.env.ABIS_ROOT)) return process.env.ABIS_ROOT;
  const exeDir = path.dirname(process.execPath);
  try {
    const t = fs.readFileSync(path.join(exeDir, 'abis-root.txt'), 'utf8').trim();
    if (ok(t)) return t;
  } catch (e) { /* no file */ }
  for (const start of [exeDir, __dirname]) {
    let d = start;
    for (let i = 0; i < 6; i++) {
      if (ok(d)) return d;
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
  }
  return null;
}

function reachable(url, timeoutMs) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => { res.resume(); resolve(res.statusCode < 500); });
    req.on('error', () => resolve(false));
    req.setTimeout(timeoutMs || 1500, () => { req.destroy(); resolve(false); });
  });
}

async function waitFor(url, seconds) {
  for (let i = 0; i < seconds * 2; i++) {
    if (await reachable(url)) return true;
    if (quitting) return false;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

// Start one service hidden, with its console output kept in data/logs.
function start(name, cmd, args, cwd, env, logDir, onLine) {
  fs.mkdirSync(logDir, { recursive: true });
  const log = fs.createWriteStream(path.join(logDir, name + '-console.log'), { flags: 'a' });
  const child = spawn(cmd, args, { cwd, env, windowsHide: true });
  const pipe = (s) => s.on('data', (b) => {
    log.write(b);
    if (onLine) String(b).split(/\r?\n/).forEach(onLine);
  });
  pipe(child.stdout); pipe(child.stderr);
  child.on('error', (e) => log.write('\n[ABIS.exe] could not start ' + cmd + ': ' + e.message + '\n'));
  child.on('exit', (code) => { log.write('\n[ABIS.exe] ' + name + ' exited with code ' + code + '\n'); log.end(); });
  children.push(child);
  return child;
}

function page(title, text, spin) {
  return 'data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><html><body style="margin:0;height:100vh;display:flex;' +
    'align-items:center;justify-content:center;background:#081329;color:#e7eef9;font:15px Segoe UI,sans-serif"><div style="text-align:center;max-width:620px">' +
    (spin ? '<div style="width:46px;height:46px;margin:0 auto 18px;border:4px solid #1e3763;border-top-color:#3b8ff0;border-radius:50%;animation:s 1s linear infinite"></div>' +
      '<style>@keyframes s{to{transform:rotate(360deg)}}</style>' : '') +
    '<div style="font-size:30px;font-weight:800;letter-spacing:1px">ABIS</div><h2 style="font-weight:600">' + title + '</h2>' +
    '<p style="color:#92a3c2;line-height:1.5">' + text + '</p></div></body></html>');
}

async function boot() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1024, minHeight: 640, title: 'ABIS', backgroundColor: '#081329', show: false,
    icon: path.join(__dirname, 'abis.ico'),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  // Camera only for the ABIS server origin (USB webcam enrollment/identification).
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    cb(permission === 'media' && (details.requestingUrl || '').indexOf(SERVER_URL) === 0);
  });
  // Never navigate away from the local server; open other links outside.
  win.webContents.on('will-navigate', (e, url) => {
    if (url.indexOf(SERVER_URL) !== 0) { e.preventDefault(); shell.openExternal(url); }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadURL(page('Starting…', 'Starting the ABIS server and AI engine on this computer.', true));

  if (!(await reachable(SERVER_URL))) {
    const root = findRoot();
    if (!root) {
      win.loadURL(page('ABIS folder not found', 'ABIS.exe could not find the ABIS folder (with server and ai_engine). ' +
        'Put a file abis-root.txt next to ABIS.exe containing the ABIS folder path, or set ABIS_ROOT.'));
      return;
    }
    const dataDir = process.env.ABIS_DATA_DIR || path.join(root, 'data');
    const logDir = path.join(dataDir, 'logs');
    const env = Object.assign({}, process.env, {
      ABIS_AI_TOKEN: process.env.ABIS_AI_TOKEN || crypto.randomBytes(16).toString('hex'),
      ABIS_PORT: String(PORT),
    });
    delete env.ELECTRON_RUN_AS_NODE;
    start('ai-engine', 'python', ['-I', 'run_ai.py'], path.join(root, 'ai_engine'), env, logDir);
    let firstPassword = null;
    start('server', 'node', [path.join('src', 'index.js')], path.join(root, 'server'), env, logDir, (line) => {
      const m = /First run: created user "([^"]+)" with temporary password: (\S+)/.exec(line);
      if (m) firstPassword = { user: m[1], password: m[2] };
    });
    if (!(await waitFor(SERVER_URL, 90))) {
      if (!quitting) win.loadURL(page('ABIS server did not start', 'See ' + path.join(logDir, 'server-console.log') +
        '. ABIS needs Node.js 12 and Python 3.7 with the AI packages installed on this computer.'));
      return;
    }
    if (firstPassword) {
      dialog.showMessageBox(win, {
        type: 'info', title: 'ABIS first start',
        message: 'An administrator account was created.',
        detail: 'User name: ' + firstPassword.user + '\nTemporary password: ' + firstPassword.password +
          '\n\nWrite it down now. You will choose a new password when you sign in.',
      });
    }
  }
  win.loadURL(SERVER_URL).catch(() => {
    win.loadURL(page('ABIS server is not running', 'Could not open ' + SERVER_URL + '.'));
  });
}

function stopChildren() {
  quitting = true;
  for (const c of children) { try { if (c.exitCode === null) c.kill(); } catch (e) { /* already gone */ } }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(boot);
  app.on('window-all-closed', () => { stopChildren(); app.quit(); });
  app.on('before-quit', stopChildren);
}
