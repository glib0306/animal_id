'use strict';
// Dashboard, species/breeds, farms, cameras, AI models, reports, audit, backup, settings.
const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('os');
const ai = require('../services/ai');
const backup = require('../services/backup');
const reports = require('../services/reports');
const config = require('../config');

const CAMERA_KINDS = ['usb', 'ip', 'rtsp', 'onvif', 'android', 'file'];

// Hide credentials embedded in camera URLs (rtsp://user:pass@host).
function maskSource(s) { return s ? String(s).replace(/\/\/([^:/@]+):([^@]+)@/, '//$1:****@') : s; }

module.exports = function (ctx) {
  const { db, auth, audit, gallery } = ctx;
  const r = express.Router();

  // Small status call for the desktop header (AI engine state, server clock).
  r.get('/status', auth.required, async (req, res, next) => {
    try {
      const e = await ai.health();
      res.json({ server_time: new Date().toISOString(), ai_engine: { status: e.status || 'offline', embedder_version: e.embedder_version || null, error: e.error || null } });
    } catch (err) { next(err); }
  });

  r.get('/dashboard', auth.can('animals.read'), async (req, res, next) => {
    try {
      const one = (sql) => db.prepare(sql).get().n;
      res.json({
        registered_animals: one("SELECT COUNT(*) n FROM animals WHERE status = 'active'"),
        species_count: one("SELECT COUNT(DISTINCT species_id) n FROM animals WHERE status = 'active'"),
        enrolled_animals: one("SELECT COUNT(*) n FROM animals WHERE status = 'active' AND enrollment_status = 'enrolled'"),
        identifications_today: one("SELECT COUNT(*) n FROM identification_events WHERE date(created_at) = date('now')"),
        open_unknowns: one("SELECT COUNT(*) n FROM unknown_animals WHERE status = 'open'"),
        active_cameras: one('SELECT COUNT(*) n FROM cameras WHERE enabled = 1'),
        today_by_result: db.prepare(`SELECT result, COUNT(*) n FROM identification_events
          WHERE date(created_at) = date('now') GROUP BY result`).all(),
        recognition_metrics: reports.metrics(db, " AND e.created_at >= datetime('now', '-30 days')", []),
        ai_engine: await ai.health(),
        // Active animals per species, including species with none yet, in the configured order.
        species_counts: db.prepare(`SELECT s.code, s.name, COUNT(a.id) n,
          SUM(CASE WHEN a.enrollment_status = 'enrolled' THEN 1 ELSE 0 END) enrolled
          FROM species s LEFT JOIN animals a ON a.species_id = s.id AND a.status = 'active'
          WHERE s.active = 1 GROUP BY s.id ORDER BY s.id`).all(),
        // Today's identifications by species: the species found in the photo, else that of the matched animal
        // (NULL = not determined, e.g. an unknown animal photographed without choosing a species).
        today_by_species: db.prepare(`SELECT s.code, s.name, COUNT(*) n FROM identification_events e
          LEFT JOIN animals a ON a.id = e.predicted_animal_id
          LEFT JOIN species s ON s.id = COALESCE(e.species_id, a.species_id) WHERE date(e.created_at) = date('now')
          GROUP BY s.id ORDER BY n DESC`).all(),
        recent_events: db.prepare(`SELECT e.id, e.created_at, e.result, e.similarity, e.biometric_type, e.image_id,
          e.verification_status, e.predicted_animal_id animal_id, a.abis_id, a.name animal_name, b.name breed, a.sex,
          sp.name species, u.temp_id, c.name camera FROM identification_events e
          LEFT JOIN animals a ON a.id = e.predicted_animal_id LEFT JOIN unknown_animals u ON u.id = e.unknown_id
          LEFT JOIN breeds b ON b.id = a.breed_id LEFT JOIN species sp ON sp.id = COALESCE(e.species_id, a.species_id)
          LEFT JOIN cameras c ON c.id = e.camera_id ORDER BY e.id DESC LIMIT 15`).all(),
      });
    } catch (e) { next(e); }
  });

  // ---- species & breeds ----
  r.get('/species', auth.required, (req, res) => {
    res.json(db.prepare('SELECT * FROM species WHERE active = 1 ORDER BY id').all());
  });

  r.patch('/species/:code', auth.can('species.manage'), (req, res) => {
    const sp = db.prepare('SELECT * FROM species WHERE code = ?').get(req.params.code);
    if (!sp) return res.status(404).json({ error: 'Species not found.' });
    const b = req.body;
    const num = (v, lo, hi) => (typeof v === 'number' && v >= lo && v <= hi ? v : undefined);
    const upd = {
      accept_threshold: num(b.accept_threshold, 0, 1), review_threshold: num(b.review_threshold, 0, 1),
      min_margin: num(b.min_margin, 0, 1),
    };
    const accept = upd.accept_threshold !== undefined ? upd.accept_threshold : sp.accept_threshold;
    const review = upd.review_threshold !== undefined ? upd.review_threshold : sp.review_threshold;
    if (review > accept) return res.status(400).json({ error: 'Review threshold must not exceed the accept threshold.' });
    const cols = Object.keys(upd).filter((k) => upd[k] !== undefined);
    if (cols.length) db.prepare(`UPDATE species SET ${cols.map((c) => c + ' = ?').join(', ')} WHERE id = ?`).run(...cols.map((c) => upd[c]), sp.id);
    audit(req.user.id, 'species.update', 'species', sp.code, JSON.stringify(upd));
    res.json(db.prepare('SELECT * FROM species WHERE id = ?').get(sp.id));
  });

  r.post('/species', auth.can('species.manage'), (req, res) => {
    const b = req.body;
    if (!/^[a-z][a-z0-9_]{1,30}$/.test(b.code || '') || !b.name) return res.status(400).json({ error: 'code (lowercase) and name required.' });
    try {
      db.prepare(`INSERT INTO species (code, name, primary_biometric, secondary_biometric, is_wildlife) VALUES (?, ?, ?, ?, ?)`)
        .run(b.code, b.name, b.primary_biometric || 'body', b.secondary_biometric || null, b.is_wildlife ? 1 : 0);
    } catch (e) {
      if (/UNIQUE/.test(e.message)) return res.status(409).json({ error: 'Species code exists.' });
      throw e;
    }
    audit(req.user.id, 'species.create', 'species', b.code);
    res.status(201).json({ ok: true });
  });

  r.get('/breeds', auth.required, (req, res) => {
    res.json(db.prepare(`SELECT b.id, b.name, s.code species FROM breeds b JOIN species s ON s.id = b.species_id
      ${req.query.species ? 'WHERE s.code = ?' : ''} ORDER BY b.name`).all(...(req.query.species ? [req.query.species] : [])));
  });

  r.post('/breeds', auth.can('species.manage'), (req, res) => {
    const sp = db.prepare('SELECT id FROM species WHERE code = ?').get(req.body.species);
    if (!sp || !req.body.name) return res.status(400).json({ error: 'species and name required.' });
    const info = db.prepare('INSERT OR IGNORE INTO breeds (species_id, name) VALUES (?, ?)').run(sp.id, String(req.body.name).trim());
    audit(req.user.id, 'breed.create', 'breed', req.body.name);
    res.status(201).json({ id: info.lastInsertRowid || db.prepare('SELECT id FROM breeds WHERE species_id = ? AND name = ?').get(sp.id, String(req.body.name).trim()).id });
  });

  r.get('/farms', auth.required, (req, res) => res.json(db.prepare('SELECT * FROM farms ORDER BY name').all()));
  r.post('/farms', auth.can('settings.manage'), (req, res) => {
    if (!req.body.code || !req.body.name) return res.status(400).json({ error: 'code and name required.' });
    const id = db.prepare('INSERT INTO farms (code, name, location) VALUES (?, ?, ?)').run(req.body.code, req.body.name, req.body.location || null).lastInsertRowid;
    audit(req.user.id, 'farm.create', 'farm', id);
    res.status(201).json({ id });
  });

  // ---- cameras (SRS 4.10). Stream capture runs in the client/edge; the server keeps config + health. ----
  r.get('/cameras', auth.can('animals.read'), (req, res) => {
    res.json(db.prepare('SELECT * FROM cameras ORDER BY name').all().map((c) => Object.assign(c, { source: maskSource(c.source) })));
  });

  r.post('/cameras', auth.can('cameras.manage'), (req, res) => {
    const b = req.body;
    if (!b.name || CAMERA_KINDS.indexOf(b.kind) < 0) return res.status(400).json({ error: 'name and kind (' + CAMERA_KINDS.join('/') + ') required.' });
    try {
      const id = db.prepare('INSERT INTO cameras (name, kind, source, location, farm_id) VALUES (?, ?, ?, ?, ?)')
        .run(b.name, b.kind, b.source || null, b.location || null, b.farm_id || null).lastInsertRowid;
      audit(req.user.id, 'camera.create', 'camera', id, b.kind);
      res.status(201).json({ id });
    } catch (e) {
      if (/UNIQUE/.test(e.message)) return res.status(409).json({ error: 'Camera name exists.' });
      throw e;
    }
  });

  r.patch('/cameras/:id', auth.can('cameras.manage'), (req, res) => {
    const b = req.body;
    const allowed = ['name', 'source', 'location', 'enabled', 'health'];
    const cols = allowed.filter((k) => b[k] !== undefined);
    if (cols.length) {
      db.prepare(`UPDATE cameras SET ${cols.map((c) => c + ' = ?').join(', ')} WHERE id = ?`)
        .run(...cols.map((c) => (typeof b[c] === 'boolean' ? (b[c] ? 1 : 0) : b[c])), req.params.id);
    }
    audit(req.user.id, 'camera.update', 'camera', req.params.id, JSON.stringify(cols));
    res.json({ ok: true });
  });

  r.post('/cameras/:id/heartbeat', auth.can('identify.run'), (req, res) => {
    db.prepare("UPDATE cameras SET last_seen_at = datetime('now'), health = ? WHERE id = ?")
      .run(req.body.health === 'error' ? 'error' : 'ok', req.params.id);
    res.json({ ok: true });
  });

  r.delete('/cameras/:id', auth.can('cameras.manage'), (req, res) => {
    db.prepare('UPDATE cameras SET enabled = 0 WHERE id = ?').run(req.params.id); // keep history references
    audit(req.user.id, 'camera.disable', 'camera', req.params.id);
    res.json({ ok: true });
  });

  // ---- AI models (SRS 4.12) ----
  r.get('/models', auth.can('animals.read'), async (req, res, next) => {
    try {
      const rows = db.prepare(`SELECT v.*, m.name model_name, m.kind,
        (SELECT COUNT(*) FROM biometric_embeddings e WHERE e.model_version = v.version) embeddings
        FROM model_versions v JOIN ai_models m ON m.id = v.model_id ORDER BY m.kind, v.installed_at DESC`).all();
      const one = (sql) => db.prepare(sql).get().n;
      // What the active embedder has been given to match against (enrollment photos and their vectors).
      const dataset = {
        enrollment_images: one("SELECT COUNT(*) n FROM animal_images WHERE purpose = 'enrollment'"),
        embeddings: one('SELECT COUNT(*) n FROM biometric_embeddings'),
        identities: one('SELECT COUNT(DISTINCT p.animal_id) n FROM biometric_profiles p JOIN biometric_embeddings e ON e.profile_id = p.id'),
        by_species: db.prepare(`SELECT s.name species, COUNT(DISTINCT p.animal_id) identities, COUNT(e.id) embeddings,
          (SELECT i.id FROM animal_images i JOIN animals a2 ON a2.id = i.animal_id WHERE a2.species_id = s.id AND i.purpose = 'enrollment'
            ORDER BY i.quality_score DESC LIMIT 1) photo_id
          FROM biometric_embeddings e JOIN biometric_profiles p ON p.id = e.profile_id JOIN animals a ON a.id = p.animal_id
          JOIN species s ON s.id = a.species_id GROUP BY s.id ORDER BY identities DESC`).all(),
      };
      res.json({ engine: await ai.health(), versions: rows, dataset });
    } catch (e) { next(e); }
  });

  r.post('/models/:id/activate', auth.can('models.manage'), (req, res) => {
    const v = db.prepare('SELECT v.*, m.kind FROM model_versions v JOIN ai_models m ON m.id = v.model_id WHERE v.id = ?').get(req.params.id);
    if (!v) return res.status(404).json({ error: 'Model version not found.' });
    db.transaction(() => {
      db.prepare(`UPDATE model_versions SET status = 'inactive' WHERE status = 'active' AND model_id IN
        (SELECT id FROM ai_models WHERE kind = ?)`).run(v.kind);
      db.prepare("UPDATE model_versions SET status = 'active', activated_at = datetime('now') WHERE id = ?").run(v.id);
    })();
    gallery.invalidate();
    audit(req.user.id, 'model.activate', 'model_version', v.version);
    res.json({ ok: true, note: 'Embeddings from other embedder versions are not compared; re-enroll animals after changing the embedder.' });
  });

  // ---- reports (SRS 4.14) ----
  r.get('/reports/summary', auth.can('reports.read'), (req, res) => {
    res.json(reports.summary(db, req.query.from, req.query.to));
  });

  const EXPORTS = {
    animals: `SELECT a.abis_id, a.name, s.name species, b.name breed, a.sex, a.date_of_birth, a.color, a.rfid, a.ear_tag,
      a.status, a.enrollment_status, a.registered_at FROM animals a JOIN species s ON s.id = a.species_id
      LEFT JOIN breeds b ON b.id = a.breed_id ORDER BY a.abis_id`,
    events: `SELECT e.id, e.created_at, e.result, a.abis_id predicted, e.similarity, e.second_similarity, e.biometric_type,
      e.model_version, e.verification_status, va.abis_id verified_as, c.name camera FROM identification_events e
      LEFT JOIN animals a ON a.id = e.predicted_animal_id LEFT JOIN animals va ON va.id = e.verified_animal_id
      LEFT JOIN cameras c ON c.id = e.camera_id ORDER BY e.id`,
    observations: `SELECT o.observed_at, COALESCE(a.abis_id, u.temp_id) animal, c.name camera, o.location, o.confidence,
      o.verification_status, o.notes FROM observations o LEFT JOIN animals a ON a.id = o.animal_id
      LEFT JOIN unknown_animals u ON u.id = o.unknown_id LEFT JOIN cameras c ON c.id = o.camera_id ORDER BY o.observed_at`,
    unknowns: `SELECT u.temp_id, s.name species, u.biometric_type, u.sightings, u.first_seen_at, u.last_seen_at, u.status,
      a.abis_id resolved_as FROM unknown_animals u LEFT JOIN species s ON s.id = u.species_id
      LEFT JOIN animals a ON a.id = u.resolved_animal_id ORDER BY u.id`,
  };

  r.get('/reports/export/:name.csv', auth.can('reports.read'), (req, res) => {
    let rows;
    if (req.params.name === 'metrics') rows = reports.metrics(db, '', []);
    else if (EXPORTS[req.params.name]) rows = db.prepare(EXPORTS[req.params.name]).all();
    else return res.status(404).json({ error: 'Unknown export.' });
    audit(req.user.id, 'report.export', 'report', req.params.name);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="abis-' + req.params.name + '.csv"');
    res.send('﻿' + reports.csv(rows));
  });

  r.get('/audit', auth.can('audit.read'), (req, res) => {
    res.json(db.prepare(`SELECT l.*, u.username FROM audit_logs l LEFT JOIN users u ON u.id = l.user_id
      ORDER BY l.id DESC LIMIT ?`).all(Math.min(parseInt(req.query.limit || '200', 10) || 200, 2000)));
  });

  // ---- backup (SRS 14). Restore is an offline CLI step: tools/restore.js ----
  r.get('/backups', auth.can('backup.manage'), (req, res) => res.json({ root: config.BACKUP_DIR, backups: backup.list() }));

  r.post('/backups', auth.can('backup.manage'), async (req, res, next) => {
    try {
      const target = req.body.target_dir ? path.resolve(String(req.body.target_dir)) : null;
      if (target && !fs.existsSync(target)) return res.status(400).json({ error: 'Target folder does not exist (is the drive connected?).' });
      const out = await backup.create(db, target, req.body.note);
      const v = await backup.verify(out.path);
      audit(req.user.id, 'backup.create', 'backup', out.path, JSON.stringify({ verified: v.ok }));
      res.status(201).json(Object.assign(out, { verification: v }));
    } catch (e) { next(e); }
  });

  r.post('/backups/verify', auth.can('backup.manage'), async (req, res, next) => {
    try {
      const dir = path.resolve(String(req.body.path || ''));
      if (!fs.existsSync(path.join(dir, 'manifest.json'))) return res.status(400).json({ error: 'Not a backup folder.' });
      const v = await backup.verify(dir);
      audit(req.user.id, 'backup.verify', 'backup', dir, JSON.stringify({ ok: v.ok }));
      res.json(v);
    } catch (e) { next(e); }
  });

  // System information for the settings page. Read-only facts about this installation.
  r.get('/system', auth.can('settings.manage'), (req, res) => {
    const size = (f) => { try { return fs.statSync(f).size; } catch (e) { return null; } };
    const backups = backup.list();
    const last = backups.filter((b) => b.complete)[0];
    let version = null;
    try { version = require('../../package.json').version; } catch (e) { /* ignore */ }
    res.json({
      version,
      node: process.version,
      platform: os.type() + ' ' + os.release() + ' (' + process.arch + ')',
      uptime_s: Math.round(process.uptime()),
      memory: { total: os.totalmem(), free: os.freemem(), server_rss: process.memoryUsage().rss },
      listen: { host: config.HOST, port: config.PORT, local_only: config.HOST === '127.0.0.1' || config.HOST === 'localhost' },
      database: { engine: 'SQLite', file: config.DB_FILE, bytes: size(config.DB_FILE), wal_bytes: size(config.DB_FILE + '-wal') },
      folders: { data: config.DATA_DIR, images: config.IMAGES_DIR, backups: config.BACKUP_DIR, exchange: config.EXCHANGE_DIR },
      backups: { count: backups.length, last: last ? { name: last.name, created_at: last.created_at, counts: last.counts } : null },
      users: db.prepare(`SELECT r.code, r.name, COUNT(u.id) n, SUM(u.active) active FROM roles r
        LEFT JOIN users u ON u.role_id = r.id GROUP BY r.id ORDER BY r.id`).all(),
      session_hours: config.SESSION_HOURS,
      login_lock: { max_fails: config.LOGIN_MAX_FAILS, minutes: config.LOGIN_LOCK_MINUTES },
      audit_entries: db.prepare('SELECT COUNT(*) n FROM audit_logs').get().n,
    });
  });

  r.get('/settings', auth.can('settings.manage'), (req, res) => res.json(db.prepare('SELECT * FROM system_settings').all()));
  r.put('/settings/:key', auth.can('settings.manage'), (req, res) => {
    db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(req.params.key, JSON.stringify(req.body.value));
    audit(req.user.id, 'settings.update', 'setting', req.params.key);
    res.json({ ok: true });
  });

  return r;
};
