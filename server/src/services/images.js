'use strict';
// Image storage with unique file references (SRS 6.3).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/bmp': '.bmp', 'image/webp': '.webp' };

function sniffMime(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

function save(buf) {
  const mime = sniffMime(buf);
  if (!mime) {
    const e = new Error('Unsupported image format (use JPEG, PNG, BMP or WebP).');
    e.status = 415;
    throw e;
  }
  const d = new Date();
  const sub = d.getUTCFullYear() + '/' + String(d.getUTCMonth() + 1).padStart(2, '0');
  const name = crypto.randomBytes(16).toString('hex') + EXT[mime];
  const rel = sub + '/' + name;
  const abs = path.join(config.IMAGES_DIR, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buf, { flag: 'wx' });
  return { file_ref: rel, sha256: crypto.createHash('sha256').update(buf).digest('hex'), mime };
}

function absPath(fileRef) {
  const abs = path.resolve(config.IMAGES_DIR, fileRef);
  if (!abs.startsWith(path.resolve(config.IMAGES_DIR) + path.sep)) throw new Error('bad file ref');
  return abs;
}

function remove(fileRef) {
  try { fs.unlinkSync(absPath(fileRef)); } catch (e) { /* already gone */ }
}

function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return 64;
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    let x = parseInt(a.substr(i, 4), 16) ^ parseInt(b.substr(i, 4), 16);
    while (x) { n += x & 1; x >>= 1; }
  }
  return n;
}

module.exports = { save, absPath, remove, hamming, sniffMime };
