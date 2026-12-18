'use strict';
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const config = require('./config');
const { makeAuth } = require('./auth');
const { Gallery } = require('./services/matcher');
const { makeIdentifier } = require('./services/identify');
const { makeIntegration } = require('./services/integration');
const { makeIimsSync } = require('./services/iims');

// Register the installed model files (models/manifest.json) in the model registry.
function syncModels(db) {
  const mf = path.join(config.ROOT, 'models', 'manifest.json');
  if (!fs.existsSync(mf)) return;
  const manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
  const versionOf = { detector: 'fasterrcnn-mbv3-coco@1.0.0', embedder: 'baseline-resnet50-imagenet@1.0.0' };
  db.transaction(() => {
    for (const m of manifest.models) {
      const kind = m.key === 'detector' ? 'detector' : 'embedder';
      db.prepare('INSERT OR IGNORE INTO ai_models (name, kind, description) VALUES (?, ?, ?)').run(m.arch, kind, m.purpose);
      const modelId = db.prepare('SELECT id FROM ai_models WHERE name = ?').get(m.arch).id;
      const version = m.version || versionOf[kind];
      const exists = db.prepare('SELECT id FROM model_versions WHERE version = ?').get(version);
      if (!exists) {
        const active = db.prepare(`SELECT COUNT(*) n FROM model_versions v JOIN ai_models a ON a.id = v.model_id
          WHERE a.kind = ? AND v.status = 'active'`).get(kind).n === 0;
        db.prepare(`INSERT INTO model_versions (model_id, version, file_name, sha256, biometric_types, status, activated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`).run(modelId, version, m.file, m.sha256,
          kind === 'embedder' ? JSON.stringify(['body', 'face', 'muzzle', 'nose', 'coat', 'ear']) : null,
          active ? 'active' : 'installed', active ? new Date().toISOString() : null);
      }
    }
  })();
}

function createApp(db, opts) {
  opts = opts || {};
  const log = opts.log || console.log;
  const audit = (userId, action, entity, entityId, details) => {
    db.prepare('INSERT INTO audit_logs (user_id, action, entity, entity_id, details) VALUES (?, ?, ?, ?, ?)')
      .run(userId || null, action, entity || null, entityId == null ? null : String(entityId), details || null);
  };
  const auth = makeAuth(db, audit);
  const gallery = new Gallery(db);
  const listeners = new Set();
  const notify = (msg) => listeners.forEach((fn) => { try { fn(msg); } catch (e) { /* ignore */ } });
  const identifier = makeIdentifier(db, gallery, notify);
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.MAX_UPLOAD_BYTES, files: 12, fields: 30 },
  });
  syncModels(db);

  const ctx = { db, auth, audit, gallery, upload, identifier, notify, log };
  ctx.integration = makeIntegration(ctx);
  ctx.iims = makeIimsSync(ctx);
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:");
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  // Integration API (API-key auth) comes before the session-authenticated API.
  app.use('/api/integration/v1', require('./routes/integration')(ctx));

  const api = express.Router();
  api.use(require('./routes/auth')(ctx)); // login is public; everything after it requires a session
  api.use(require('./routes/animals')(ctx));
  api.use(require('./routes/identify')(ctx));
  api.use(require('./routes/admin')(ctx));
  api.use(require('./routes/integrations')(ctx));
  api.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use('/api', api);

  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) return res.status(400).json({ error: err.message });
    const status = err.status || err.statusCode || 500;
    if (status >= 500) log('ERROR ' + req.method + ' ' + req.path + ': ' + (err.stack || err.message));
    res.status(status).json({ error: status >= 500 && status !== 503 && status !== 502 ? 'Internal server error.' : err.message });
  });

  app.locals.ctx = ctx;
  app.locals.subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  return app;
}

module.exports = { createApp };
