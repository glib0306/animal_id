'use strict';
// Animal registration, profiles and biometric enrollment (SRS 4.1, 4.2, 4.11).
const express = require('express');
const ai = require('../services/ai');
const images = require('../services/images');
const { decide, toBlob } = require('../services/matcher');

const FIELDS = ['name', 'breed_id', 'sex', 'date_of_birth', 'color', 'farm_id', 'owner_name',
  'owner_contact', 'rfid', 'ear_tag', 'status'];
const VIEWS = ['front', 'left', 'right', 'region', 'other'];
const ENROLLED_MIN = 3;

function clean(b) {
  const o = {};
  for (const f of FIELDS) if (b[f] !== undefined) o[f] = b[f] === '' ? null : b[f];
  if (o.sex && ['male', 'female', 'unknown'].indexOf(o.sex) < 0) throw Object.assign(new Error('sex must be male, female or unknown'), { status: 400 });
  if (o.date_of_birth && !/^\d{4}-\d{2}-\d{2}$/.test(o.date_of_birth)) throw Object.assign(new Error('date_of_birth must be YYYY-MM-DD'), { status: 400 });
  return o;
}

module.exports = function (ctx) {
  const { db, auth, audit, gallery, upload } = ctx;
  const r = express.Router();

  function nextAbisId(species) {
    const prefix = species.code.slice(0, 3).toUpperCase() + '-' + new Date().getUTCFullYear() + '-';
    const last = db.prepare('SELECT abis_id FROM animals WHERE abis_id LIKE ? ORDER BY abis_id DESC LIMIT 1').get(prefix + '%');
    const n = last ? parseInt(last.abis_id.slice(prefix.length), 10) + 1 : 1;
    return prefix + String(n).padStart(6, '0');
  }

  function refreshEnrollment(animalId) {
    const n = db.prepare(`SELECT COUNT(*) n FROM biometric_embeddings e JOIN biometric_profiles p ON p.id = e.profile_id
      WHERE p.animal_id = ?`).get(animalId).n;
    const st = n === 0 ? 'not_enrolled' : n < ENROLLED_MIN ? 'partial' : 'enrolled';
    db.prepare('UPDATE animals SET enrollment_status = ? WHERE id = ?').run(st, animalId);
    return st;
  }

  // RFID tags are unique regardless of spacing or case.
  function assertTagFree(rfid, exceptId) {
    if (!rfid) return;
    const other = db.prepare("SELECT abis_id FROM animals WHERE REPLACE(UPPER(rfid), ' ', '') = ? AND id != ?")
      .get(String(rfid).replace(/\s+/g, '').toUpperCase(), exceptId || -1);
    if (other) throw Object.assign(new Error('RFID ' + rfid + ' is already used by ' + other.abis_id + '.'), { status: 409 });
  }

  const get = (id) => db.prepare(`SELECT a.*, s.code species, s.name species_name, b.name breed, f.name farm
    FROM animals a JOIN species s ON s.id = a.species_id LEFT JOIN breeds b ON b.id = a.breed_id
    LEFT JOIN farms f ON f.id = a.farm_id WHERE a.id = ?`).get(id);

  r.get('/animals', auth.can('animals.read'), (req, res) => {
    const q = req.query;
    const where = [];
    const args = [];
    if (q.species) { where.push('s.code = ?'); args.push(q.species); }
    if (q.status) { where.push('a.status = ?'); args.push(q.status); }
    if (q.enrollment) { where.push('a.enrollment_status = ?'); args.push(q.enrollment); }
    if (q.farm_id) { where.push('a.farm_id = ?'); args.push(q.farm_id); }
    if (q.search) {
      where.push('(a.abis_id LIKE ? OR a.name LIKE ? OR a.rfid LIKE ? OR a.ear_tag LIKE ?)');
      const s = '%' + q.search + '%';
      args.push(s, s, s, s);
    }
    const limit = Math.min(parseInt(q.limit || '100', 10) || 100, 1000);
    const offset = parseInt(q.offset || '0', 10) || 0;
    const sqlWhere = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const rows = db.prepare(`SELECT a.id, a.abis_id, a.name, s.code species, b.name breed, a.sex, a.color, a.date_of_birth, a.rfid, a.ear_tag,
      a.status, a.enrollment_status, a.registered_at,
      (SELECT i.id FROM animal_images i WHERE i.animal_id = a.id AND i.purpose = 'enrollment' ORDER BY i.quality_score DESC LIMIT 1) photo_id
      FROM animals a JOIN species s ON s.id = a.species_id LEFT JOIN breeds b ON b.id = a.breed_id
      ${sqlWhere} ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
    const total = db.prepare(`SELECT COUNT(*) n FROM animals a JOIN species s ON s.id = a.species_id ${sqlWhere}`).get(...args).n;
    res.json({ total, rows });
  });

  r.get('/animals/:id', auth.can('animals.read'), (req, res) => {
    const a = get(req.params.id);
    if (!a) return res.status(404).json({ error: 'Animal not found.' });
    // biometric_type: from the enrolled embedding made from the photo (NULL for photos not used for matching).
    a.images = db.prepare(`SELECT i.id, i.view, i.quality_score, i.captured_at, i.purpose,
      (SELECT p.biometric_type FROM biometric_embeddings e JOIN biometric_profiles p ON p.id = e.profile_id
        WHERE e.image_id = i.id LIMIT 1) biometric_type
      FROM animal_images i WHERE i.animal_id = ? ORDER BY i.id DESC`).all(a.id);
    a.profiles = db.prepare(`SELECT p.id, p.biometric_type, p.model_version, p.created_at,
      (SELECT COUNT(*) FROM biometric_embeddings e WHERE e.profile_id = p.id) embeddings
      FROM biometric_profiles p WHERE p.animal_id = ?`).all(a.id);
    a.recent_observations = db.prepare(`SELECT o.observed_at, o.location, o.confidence, o.verification_status, c.name camera
      FROM observations o LEFT JOIN cameras c ON c.id = o.camera_id WHERE o.animal_id = ? ORDER BY o.observed_at DESC, o.id DESC LIMIT 20`).all(a.id);
    res.json(a);
  });

  r.post('/animals', auth.can('animals.write'), (req, res) => {
    const sp = db.prepare('SELECT * FROM species WHERE code = ? AND active = 1').get(req.body.species);
    if (!sp) return res.status(400).json({ error: 'Choose a valid species.' });
    const o = clean(req.body);
    assertTagFree(o.rfid);
    // Mobile clients send a client_ref so a retried upload returns the same animal.
    const clientRef = typeof req.body.client_ref === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(req.body.client_ref) ? req.body.client_ref : null;
    if (clientRef) {
      const prev = db.prepare('SELECT id FROM animals WHERE client_ref = ?').get(clientRef);
      if (prev) return res.status(200).json(Object.assign(get(prev.id), { duplicate: true }));
      o.client_ref = clientRef;
    }
    const id = db.transaction(() => {
      const abisId = nextAbisId(sp);
      const cols = Object.keys(o);
      return db.prepare(`INSERT INTO animals (abis_id, species_id, created_by${cols.map((c) => ', ' + c).join('')})
        VALUES (?, ?, ?${cols.map(() => ', ?').join('')})`).run(abisId, sp.id, req.user.id, ...cols.map((c) => o[c])).lastInsertRowid;
    })();
    audit(req.user.id, 'animal.create', 'animal', id);
    res.status(201).json(get(id));
  });

  r.patch('/animals/:id', auth.can('animals.write'), (req, res) => {
    const a = get(req.params.id);
    if (!a) return res.status(404).json({ error: 'Animal not found.' });
    const o = clean(req.body);
    assertTagFree(o.rfid, a.id);
    const cols = Object.keys(o);
    if (cols.length) {
      db.prepare(`UPDATE animals SET ${cols.map((c) => c + ' = ?').join(', ')}, updated_at = datetime('now') WHERE id = ?`)
        .run(...cols.map((c) => o[c]), a.id);
      gallery.invalidate(); // status affects which animals are searchable
    }
    audit(req.user.id, 'animal.update', 'animal', a.id, JSON.stringify(o));
    res.json(get(a.id));
  });

  r.delete('/animals/:id', auth.can('animals.delete'), (req, res) => {
    const a = get(req.params.id);
    if (!a) return res.status(404).json({ error: 'Animal not found.' });
    const files = db.prepare('SELECT file_ref FROM animal_images WHERE animal_id = ?').all(a.id);
    db.transaction(() => {
      db.prepare('UPDATE identification_events SET predicted_animal_id = NULL WHERE predicted_animal_id = ?').run(a.id);
      db.prepare('UPDATE identification_events SET verified_animal_id = NULL WHERE verified_animal_id = ?').run(a.id);
      db.prepare('UPDATE unknown_animals SET resolved_animal_id = NULL WHERE resolved_animal_id = ?').run(a.id);
      db.prepare('DELETE FROM observations WHERE animal_id = ? AND unknown_id IS NULL').run(a.id);
      db.prepare('UPDATE observations SET animal_id = NULL WHERE animal_id = ?').run(a.id);
      db.prepare('DELETE FROM biometric_profiles WHERE animal_id = ?').run(a.id); // cascades embeddings
      db.prepare('UPDATE identification_events SET image_id = NULL WHERE image_id IN (SELECT id FROM animal_images WHERE animal_id = ?)').run(a.id);
      db.prepare('UPDATE observations SET image_id = NULL WHERE image_id IN (SELECT id FROM animal_images WHERE animal_id = ?)').run(a.id);
      db.prepare('DELETE FROM animal_images WHERE animal_id = ?').run(a.id);
      db.prepare('DELETE FROM animals WHERE id = ?').run(a.id);
    })();
    files.forEach((f) => images.remove(f.file_ref));
    gallery.invalidate();
    audit(req.user.id, 'animal.delete', 'animal', a.id, a.abis_id);
    res.json({ ok: true });
  });

  // ---- biometric enrollment (SRS 4.2) ----
  r.post('/animals/:id/enroll', auth.can('enroll.write'), upload.array('images', 12), async (req, res, next) => {
    try {
      const a = get(req.params.id);
      if (!a) return res.status(404).json({ error: 'Animal not found.' });
      const btype = req.body.biometric_type || 'body';
      const view = VIEWS.indexOf(req.body.view) >= 0 ? req.body.view : 'other';
      const force = req.body.force === '1' && req.user.permissions.indexOf('identify.verify') >= 0;
      if (!req.files || !req.files.length) return res.status(400).json({ error: 'Attach at least one image.' });
      const species = db.prepare('SELECT * FROM species WHERE id = ?').get(a.species_id);

      const results = [];
      for (const f of req.files) {
        const item = { file: f.originalname };
        results.push(item);
        let an;
        try {
          if (!images.sniffMime(f.buffer)) throw Object.assign(new Error('Unsupported image format.'), { status: 415 });
          an = await ai.analyze(f.buffer, f.originalname, btype);
        } catch (e) {
          if (e.status === 503) throw e;
          item.status = 'rejected'; item.reason = e.message; continue;
        }
        item.quality = an.quality;
        if (!an.quality.ok) { item.status = 'rejected'; item.reason = an.quality.problems.join('; '); continue; }
        if (an.subjects.length === 0) { item.status = 'rejected'; item.reason = 'No animal detected. Frame the whole animal, or use a close-up biometric type.'; continue; }
        if (an.subjects.length > 1) { item.status = 'rejected'; item.reason = an.subjects.length + ' animals in the photo. Enrollment photos must show one animal.'; continue; }

        const dup = db.prepare("SELECT dhash FROM animal_images WHERE animal_id = ? AND purpose = 'enrollment'").all(a.id)
          .some((x) => images.hamming(x.dhash, an.dhash) <= 4);
        if (dup) { item.status = 'rejected'; item.reason = 'Duplicate of an existing enrollment photo.'; continue; }

        const vec = an.subjects[0].embedding;
        const version = an.embedder_version;
        // Duplicate-identity guard (SRS 4.9): does this look like a different registered animal?
        const others = gallery.search(vec, btype, version, a.species_id, 2, a.id);
        if (others.length && decide(others[0].similarity, others[1] ? others[1].similarity : null, species) === 'confirmed' && !force) {
          const o = db.prepare('SELECT abis_id, name FROM animals WHERE id = ?').get(others[0].animal_id);
          item.status = 'rejected';
          item.reason = 'Matches another registered animal ' + o.abis_id + ' (similarity ' + others[0].similarity + '). Possible duplicate registration.';
          item.possible_duplicate = { animal_id: others[0].animal_id, abis_id: o.abis_id, similarity: others[0].similarity };
          continue;
        }

        const stored = images.save(f.buffer);
        try {
          db.transaction(() => {
            const imgId = db.prepare(`INSERT INTO animal_images (file_ref, sha256, dhash, animal_id, purpose, view,
              quality_score, width, height) VALUES (?, ?, ?, ?, 'enrollment', ?, ?, ?, ?)`).run(
              stored.file_ref, stored.sha256, an.dhash, a.id, view, an.quality.score, an.quality.width, an.quality.height).lastInsertRowid;
            db.prepare('INSERT OR IGNORE INTO biometric_profiles (animal_id, biometric_type, model_version) VALUES (?, ?, ?)')
              .run(a.id, btype, version);
            const prof = db.prepare('SELECT id FROM biometric_profiles WHERE animal_id = ? AND biometric_type = ? AND model_version = ?')
              .get(a.id, btype, version);
            db.prepare(`INSERT INTO biometric_embeddings (profile_id, image_id, vector, dim, model_version, quality_score)
              VALUES (?, ?, ?, ?, ?, ?)`).run(prof.id, imgId, toBlob(vec), vec.length, version, an.quality.score);
            item.image_id = imgId;
          })();
        } catch (e) {
          images.remove(stored.file_ref);
          throw e;
        }
        gallery.invalidate();
        item.status = 'accepted';
      }
      const accepted = results.filter((x) => x.status === 'accepted').length;
      const status = refreshEnrollment(a.id);
      audit(req.user.id, 'animal.enroll', 'animal', a.id, JSON.stringify({ btype, view, accepted, submitted: results.length, force }));
      res.json({ accepted, rejected: results.length - accepted, enrollment_status: status, results });
    } catch (e) { next(e); }
  });

  r.delete('/animals/:id/images/:imageId', auth.can('enroll.write'), (req, res) => {
    const img = db.prepare('SELECT * FROM animal_images WHERE id = ? AND animal_id = ?').get(req.params.imageId, req.params.id);
    if (!img) return res.status(404).json({ error: 'Image not found.' });
    db.transaction(() => {
      db.prepare('DELETE FROM biometric_embeddings WHERE image_id = ?').run(img.id);
      db.prepare('UPDATE identification_events SET image_id = NULL WHERE image_id = ?').run(img.id);
      db.prepare('UPDATE observations SET image_id = NULL WHERE image_id = ?').run(img.id);
      db.prepare('DELETE FROM animal_images WHERE id = ?').run(img.id);
    })();
    images.remove(img.file_ref);
    gallery.invalidate();
    refreshEnrollment(img.animal_id);
    audit(req.user.id, 'image.delete', 'animal', img.animal_id, String(img.id));
    res.json({ ok: true });
  });

  return r;
};
