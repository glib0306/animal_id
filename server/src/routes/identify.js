'use strict';
// Identification, verification, unknown animals and observations (SRS 4.8, 4.9, 4.13, 5.3).
const express = require('express');
const fs = require('fs');
const images = require('../services/images');

module.exports = function (ctx) {
  const { db, auth, audit, gallery, upload, identifier, notify } = ctx;
  const r = express.Router();

  function cleanRef(v) {
    return typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : null;
  }

  // Device capture time -> 'YYYY-MM-DD HH:MM:SS' UTC. Rejects unparseable or future (>1 day) values.
  function utcTime(v) {
    if (!v) return null;
    const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : String(v).replace(' ', 'T') + 'Z');
    if (isNaN(d.getTime()) || d.getTime() > Date.now() + 86400000) return null;
    return d.toISOString().replace('T', ' ').slice(0, 19);
  }

  function previousIdentification(clientRef) {
    const evs = db.prepare(`SELECT e.*, a.abis_id, a.name animal_name, s.code species_code, u.temp_id, u.sightings
      FROM identification_events e LEFT JOIN animals a ON a.id = e.predicted_animal_id
      LEFT JOIN species s ON s.id = e.species_id LEFT JOIN unknown_animals u ON u.id = e.unknown_id
      WHERE e.client_ref = ? ORDER BY e.id`).all(clientRef);
    if (!evs.length) return null;
    const out = { duplicate: true, image_id: evs[0].image_id, model_version: evs[0].model_version, results: [] };
    if (evs[0].result === 'rejected_image') { out.rejected = 'Image was rejected when first uploaded.'; return out; }
    out.results = evs.map((e) => ({
      event_id: e.id, result: e.result, box: JSON.parse(e.box || 'null'), similarity: e.similarity,
      second_similarity: e.second_similarity, biometric_type: e.biometric_type, species: e.species_code,
      species_candidates: [], candidates: JSON.parse(e.candidates || '[]'),
      animal: e.predicted_animal_id ? { id: e.predicted_animal_id, abis_id: e.abis_id, name: e.animal_name, species: e.species_code } : null,
      unknown: e.unknown_id ? { id: e.unknown_id, temp_id: e.temp_id, sightings: e.sightings } : null,
    }));
    return out;
  }

  r.post('/identify', auth.can('identify.run'), upload.single('image'), async (req, res, next) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'Attach an image in field "image".' });
      const clientRef = cleanRef(req.body.client_ref);
      if (clientRef) {
        const prev = previousIdentification(clientRef);
        if (prev) return res.json(prev); // retried upload from a mobile client
      }
      const out = await identifier.identify({
        buffer: req.file.buffer, filename: req.file.originalname,
        biometricType: req.body.biometric_type, speciesCode: req.body.species || null,
        cameraId: req.body.camera_id ? Number(req.body.camera_id) : null,
        location: req.body.location || null, userId: req.user.id,
        clientRef, capturedAt: utcTime(req.body.captured_at),
      });
      if (req.body.camera_id) {
        db.prepare("UPDATE cameras SET last_seen_at = datetime('now'), health = 'ok' WHERE id = ?").run(Number(req.body.camera_id));
      }
      res.json(out);
    } catch (e) { next(e); }
  });

  // Images are sensitive biometric data: served only to logged-in users.
  r.get('/images/:id', auth.can('animals.read'), (req, res) => {
    const img = db.prepare('SELECT file_ref FROM animal_images WHERE id = ?').get(req.params.id);
    if (!img) return res.status(404).end();
    const p = images.absPath(img.file_ref);
    if (!fs.existsSync(p)) return res.status(410).json({ error: 'Image file missing on disk.' });
    res.set('Cache-Control', 'private, max-age=3600');
    res.sendFile(p);
  });

  r.get('/events', auth.can('animals.read'), (req, res) => {
    const q = req.query;
    const where = [];
    const args = [];
    if (q.result) { where.push('e.result = ?'); args.push(q.result); }
    if (q.verification) { where.push('e.verification_status = ?'); args.push(q.verification); }
    if (q.from) { where.push('e.created_at >= ?'); args.push(q.from); }
    if (q.to) { where.push('e.created_at <= ?'); args.push(q.to + ' 23:59:59'); }
    const limit = Math.min(parseInt(q.limit || '100', 10) || 100, 1000);
    res.json(db.prepare(`SELECT e.*, a.abis_id, a.name animal_name, s.code species, u.temp_id unknown_temp_id, c.name camera
      FROM identification_events e LEFT JOIN animals a ON a.id = e.predicted_animal_id
      LEFT JOIN species s ON s.id = e.species_id LEFT JOIN unknown_animals u ON u.id = e.unknown_id
      LEFT JOIN cameras c ON c.id = e.camera_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY e.id DESC LIMIT ?`).all(...args, limit));
  });

  // Manual verification of a confirmed or uncertain result (SRS 4.8 "verification status", 5.3).
  r.post('/events/:id/verify', auth.can('identify.verify'), (req, res) => {
    const ev = db.prepare('SELECT * FROM identification_events WHERE id = ?').get(req.params.id);
    if (!ev) return res.status(404).json({ error: 'Event not found.' });
    if (ev.result === 'unknown' || ev.result === 'rejected_image') {
      return res.status(400).json({ error: 'Resolve unknown results from the Unknown Animals screen.' });
    }
    const correct = req.body.correct === true;
    let animalId = correct ? ev.predicted_animal_id : (req.body.animal_id ? Number(req.body.animal_id) : null);
    if (animalId && !db.prepare('SELECT id FROM animals WHERE id = ?').get(animalId)) {
      return res.status(400).json({ error: 'Animal not found.' });
    }
    const status = correct ? 'verified_correct' : (animalId ? 'verified_wrong' : 'verified_new');
    db.transaction(() => {
      db.prepare(`UPDATE identification_events SET verification_status = ?, verified_animal_id = ?, verified_by = ?,
        verified_at = datetime('now') WHERE id = ?`).run(status, animalId, req.user.id, ev.id);
      db.prepare('DELETE FROM observations WHERE event_id = ?').run(ev.id);
      if (animalId) {
        db.prepare(`INSERT INTO observations (animal_id, event_id, observed_at, camera_id, confidence, image_id, verification_status)
          VALUES (?, ?, ?, ?, ?, ?, 'verified')`).run(animalId, ev.id, ev.created_at, ev.camera_id, ev.similarity, ev.image_id);
      }
    })();
    audit(req.user.id, 'event.verify', 'identification_event', ev.id, JSON.stringify({ status, animalId }));
    res.json({ ok: true, verification_status: status });
  });

  // ---- unknown animals (SRS 4.9) ----
  r.get('/unknowns', auth.can('animals.read'), (req, res) => {
    const status = req.query.status || 'open';
    res.json(db.prepare(`SELECT u.id, u.temp_id, u.biometric_type, u.model_version, u.sightings, u.first_seen_at,
      u.last_seen_at, u.status, s.code species, c.name camera, a.abis_id resolved_abis_id,
      (SELECT i.id FROM animal_images i WHERE i.unknown_id = u.id ORDER BY i.id DESC LIMIT 1) photo_id
      FROM unknown_animals u LEFT JOIN species s ON s.id = u.species_id LEFT JOIN cameras c ON c.id = u.camera_id
      LEFT JOIN animals a ON a.id = u.resolved_animal_id
      WHERE u.status = ? ORDER BY u.last_seen_at DESC LIMIT 500`).all(status));
  });

  function loadOpenUnknown(id) {
    const u = db.prepare('SELECT * FROM unknown_animals WHERE id = ?').get(id);
    if (!u) throw Object.assign(new Error('Unknown animal record not found.'), { status: 404 });
    if (u.status !== 'open') throw Object.assign(new Error('This record is already resolved.'), { status: 409 });
    return u;
  }

  // Attach the unknown's representative embedding and images to an animal.
  function absorb(u, animalId, eventStatus, userId) {
    db.prepare('INSERT OR IGNORE INTO biometric_profiles (animal_id, biometric_type, model_version) VALUES (?, ?, ?)')
      .run(animalId, u.biometric_type, u.model_version);
    const prof = db.prepare('SELECT id FROM biometric_profiles WHERE animal_id = ? AND biometric_type = ? AND model_version = ?')
      .get(animalId, u.biometric_type, u.model_version);
    const img = db.prepare('SELECT id, quality_score FROM animal_images WHERE unknown_id = ? ORDER BY quality_score DESC LIMIT 1').get(u.id);
    db.prepare(`INSERT INTO biometric_embeddings (profile_id, image_id, vector, dim, model_version, quality_score)
      VALUES (?, ?, ?, ?, ?, ?)`).run(prof.id, img ? img.id : null, u.vector, u.vector.length / 4, u.model_version, img ? img.quality_score : null);
    db.prepare('UPDATE animal_images SET animal_id = ? WHERE unknown_id = ? AND animal_id IS NULL').run(animalId, u.id);
    db.prepare('UPDATE observations SET animal_id = ?, verification_status = ? WHERE unknown_id = ?').run(animalId, 'verified', u.id);
    db.prepare(`UPDATE identification_events SET verification_status = ?, verified_animal_id = ?, verified_by = ?,
      verified_at = datetime('now') WHERE unknown_id = ?`).run(eventStatus, animalId, userId, u.id);
    db.prepare(`UPDATE unknown_animals SET status = ?, resolved_animal_id = ?, resolved_by = ?, resolved_at = datetime('now')
      WHERE id = ?`).run(eventStatus === 'verified_new' ? 'registered' : 'associated', animalId, userId, u.id);
    const n = db.prepare(`SELECT COUNT(*) n FROM biometric_embeddings e JOIN biometric_profiles p ON p.id = e.profile_id
      WHERE p.animal_id = ?`).get(animalId).n;
    db.prepare('UPDATE animals SET enrollment_status = ? WHERE id = ?').run(n >= 3 ? 'enrolled' : 'partial', animalId);
  }

  r.post('/unknowns/:id/register', auth.can('identify.verify'), (req, res) => {
    const u = loadOpenUnknown(req.params.id);
    const spCode = req.body.species;
    const sp = spCode ? db.prepare('SELECT * FROM species WHERE code = ?').get(spCode)
      : db.prepare('SELECT * FROM species WHERE id = ?').get(u.species_id);
    if (!sp) return res.status(400).json({ error: 'Choose the species for the new animal.' });
    const animalId = db.transaction(() => {
      const prefix = sp.code.slice(0, 3).toUpperCase() + '-' + new Date().getUTCFullYear() + '-';
      const last = db.prepare('SELECT abis_id FROM animals WHERE abis_id LIKE ? ORDER BY abis_id DESC LIMIT 1').get(prefix + '%');
      const abisId = prefix + String(last ? parseInt(last.abis_id.slice(prefix.length), 10) + 1 : 1).padStart(6, '0');
      const id = db.prepare(`INSERT INTO animals (abis_id, name, species_id, sex, color, created_by) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(abisId, req.body.name || null, sp.id, req.body.sex || 'unknown', req.body.color || null, req.user.id).lastInsertRowid;
      absorb(u, id, 'verified_new', req.user.id);
      return id;
    })();
    gallery.invalidate();
    audit(req.user.id, 'unknown.register', 'unknown_animal', u.id, String(animalId));
    res.status(201).json(db.prepare('SELECT id, abis_id FROM animals WHERE id = ?').get(animalId));
  });

  r.post('/unknowns/:id/associate', auth.can('identify.verify'), (req, res) => {
    const u = loadOpenUnknown(req.params.id);
    const a = db.prepare('SELECT id, abis_id FROM animals WHERE id = ? OR abis_id = ?').get(req.body.animal_id, req.body.animal_id);
    if (!a) return res.status(400).json({ error: 'Animal not found.' });
    db.transaction(() => absorb(u, a.id, 'verified_wrong', req.user.id))();
    gallery.invalidate();
    audit(req.user.id, 'unknown.associate', 'unknown_animal', u.id, a.abis_id);
    res.json({ ok: true, animal: a });
  });

  r.post('/unknowns/:id/dismiss', auth.can('identify.verify'), (req, res) => {
    const u = loadOpenUnknown(req.params.id);
    db.prepare("UPDATE unknown_animals SET status = 'dismissed', resolved_by = ?, resolved_at = datetime('now') WHERE id = ?")
      .run(req.user.id, u.id);
    audit(req.user.id, 'unknown.dismiss', 'unknown_animal', u.id, req.body.reason || null);
    res.json({ ok: true });
  });

  r.get('/observations', auth.can('animals.read'), (req, res) => {
    const q = req.query;
    const where = [];
    const args = [];
    if (q.animal_id) { where.push('o.animal_id = ?'); args.push(q.animal_id); }
    if (q.camera_id) { where.push('o.camera_id = ?'); args.push(q.camera_id); }
    if (q.from) { where.push('o.observed_at >= ?'); args.push(q.from); }
    if (q.to) { where.push('o.observed_at <= ?'); args.push(q.to + ' 23:59:59'); }
    res.json(db.prepare(`SELECT o.*, a.abis_id, a.name animal_name, u.temp_id, c.name camera
      FROM observations o LEFT JOIN animals a ON a.id = o.animal_id LEFT JOIN unknown_animals u ON u.id = o.unknown_id
      LEFT JOIN cameras c ON c.id = o.camera_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY o.observed_at DESC LIMIT 1000`).all(...args));
  });

  r.post('/observations', auth.can('animals.write'), (req, res) => {
    const b = req.body;
    // animal_id may be the numeric id or the ABIS ID (mobile clients use ABIS IDs).
    const a = db.prepare('SELECT id FROM animals WHERE id = ? OR abis_id = ?').get(b.animal_id, b.animal_id);
    if (!a) return res.status(400).json({ error: 'Animal not found.' });
    const clientRef = cleanRef(b.client_ref);
    if (clientRef) {
      const prev = db.prepare('SELECT id FROM observations WHERE client_ref = ?').get(clientRef);
      if (prev) return res.status(200).json({ id: prev.id, duplicate: true });
    }
    const id = db.prepare(`INSERT INTO observations (animal_id, camera_id, location, notes, verification_status, observed_at, client_ref)
      VALUES (?, ?, ?, ?, 'manual', COALESCE(?, datetime('now')), ?)`).run(a.id, b.camera_id || null, b.location || null,
      b.notes || null, utcTime(b.observed_at), clientRef).lastInsertRowid;
    audit(req.user.id, 'observation.create', 'observation', id);
    res.status(201).json({ id });
  });

  return r;
};
