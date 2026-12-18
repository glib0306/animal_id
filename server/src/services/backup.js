'use strict';
// Full backup, verification and restore (SRS 14). A backup is a folder holding a
// consistent SQLite snapshot, all image files, the model manifest and a
// manifest.json with SHA-256 of every file, so it can be checked on any drive.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const config = require('../config');

function hashFile(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

function walk(dir, base, out) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const rel = base ? base + '/' + name : name;
    if (fs.statSync(p).isDirectory()) walk(p, rel, out); else out.push(rel);
  }
  return out;
}

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}

async function create(db, targetRoot, note) {
  const root = targetRoot || config.BACKUP_DIR;
  const dir = path.join(root, 'abis-backup-' + stamp());
  fs.mkdirSync(path.join(dir, 'images'), { recursive: true });
  await db.backup(path.join(dir, 'abis.sqlite')); // online, consistent snapshot

  for (const rel of walk(config.IMAGES_DIR, '', [])) {
    const dst = path.join(dir, 'images', rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(config.IMAGES_DIR, rel), dst);
  }
  const modelManifest = path.join(config.ROOT, 'models', 'manifest.json');
  if (fs.existsSync(modelManifest)) fs.copyFileSync(modelManifest, path.join(dir, 'models-manifest.json'));

  const files = {};
  for (const rel of walk(dir, '', [])) files[rel] = await hashFile(path.join(dir, rel));
  const counts = {
    animals: db.prepare('SELECT COUNT(*) n FROM animals').get().n,
    embeddings: db.prepare('SELECT COUNT(*) n FROM biometric_embeddings').get().n,
    images: db.prepare('SELECT COUNT(*) n FROM animal_images').get().n,
  };
  const manifest = { format: 'abis-backup/1', created_at: new Date().toISOString(), note: note || null, counts, files };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return { path: dir, counts, files: Object.keys(files).length };
}

async function verify(dir) {
  const problems = [];
  const mf = path.join(dir, 'manifest.json');
  if (!fs.existsSync(mf)) return { ok: false, problems: ['manifest.json missing'] };
  const manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
  for (const rel of Object.keys(manifest.files)) {
    const p = path.join(dir, rel);
    if (!fs.existsSync(p)) { problems.push('missing: ' + rel); continue; }
    if ((await hashFile(p)) !== manifest.files[rel]) problems.push('checksum mismatch: ' + rel);
  }
  let integrity = 'not checked';
  try {
    const bdb = new Database(path.join(dir, 'abis.sqlite'), { readonly: true, fileMustExist: true });
    integrity = bdb.pragma('integrity_check', { simple: true });
    const n = bdb.prepare('SELECT COUNT(*) n FROM animals').get().n;
    if (n !== manifest.counts.animals) problems.push('animal count differs from manifest');
    bdb.close();
    if (integrity !== 'ok') problems.push('sqlite integrity_check: ' + integrity);
  } catch (e) {
    problems.push('database unreadable: ' + e.message);
  }
  return { ok: problems.length === 0, created_at: manifest.created_at, counts: manifest.counts, integrity, problems };
}

function list(root) {
  root = root || config.BACKUP_DIR;
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).filter((n) => n.indexOf('abis-backup-') === 0).sort().reverse().map((n) => {
    const p = path.join(root, n, 'manifest.json');
    let m = null;
    try { m = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { /* incomplete */ }
    return { name: n, path: path.join(root, n), created_at: m && m.created_at, counts: m && m.counts, complete: !!m };
  });
}

/** Restore into the live data folder. The server MUST be stopped (see tools/restore.js). */
async function restore(dir) {
  const v = await verify(dir);
  if (!v.ok) throw new Error('Backup failed verification: ' + v.problems.join('; '));
  const keep = path.join(config.DATA_DIR, 'pre-restore-' + stamp());
  fs.mkdirSync(keep, { recursive: true });
  for (const f of ['abis.sqlite', 'abis.sqlite-wal', 'abis.sqlite-shm']) {
    const p = path.join(path.dirname(config.DB_FILE), f);
    if (fs.existsSync(p)) fs.renameSync(p, path.join(keep, f));
  }
  if (fs.existsSync(config.IMAGES_DIR)) fs.renameSync(config.IMAGES_DIR, path.join(keep, 'images'));
  fs.copyFileSync(path.join(dir, 'abis.sqlite'), config.DB_FILE);
  for (const rel of walk(path.join(dir, 'images'), '', [])) {
    const dst = path.join(config.IMAGES_DIR, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(dir, 'images', rel), dst);
  }
  return { restored_from: dir, previous_data_kept_in: keep, counts: v.counts };
}

module.exports = { create, verify, list, restore };
