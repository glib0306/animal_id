'use strict';
// Identification engine orchestration (SRS 4.8, 4.9, 4.13).
const ai = require('./ai');
const images = require('./images');
const { decide, toBlob, fromBlob, dot } = require('./matcher');

function tempId(db) {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const n = db.prepare("SELECT COUNT(*) n FROM unknown_animals WHERE temp_id LIKE ?").get('UNK-' + day + '-%').n;
  return 'UNK-' + day + '-' + String(n + 1).padStart(4, '0');
}

function makeIdentifier(db, gallery, notify) {
  const speciesBy = {
    code: db.prepare('SELECT * FROM species WHERE code = ?'),
    id: db.prepare('SELECT * FROM species WHERE id = ?'),
  };

  // Re-sightings of the same unknown animal are grouped instead of creating a new record each time.
  function matchUnknown(vec, btype, version, speciesId, threshold) {
    const rows = db.prepare(`SELECT id, vector, species_id FROM unknown_animals
      WHERE status = 'open' AND biometric_type = ? AND model_version = ?`).all(btype, version);
    let best = null;
    for (const r of rows) {
      if (speciesId && r.species_id && r.species_id !== speciesId) continue;
      const s = dot(vec, fromBlob(r.vector));
      if (s >= threshold && (!best || s > best.s)) best = { id: r.id, s };
    }
    return best;
  }

  /**
   * opts: { buffer, filename, biometricType, speciesCode, cameraId, location, userId }
   * Returns { image_id, quality, results: [...] } with one result per detected subject.
   */
  async function identify(opts) {
    const btype = opts.biometricType || 'body';
    const species = opts.speciesCode ? speciesBy.code.get(opts.speciesCode) : null;
    if (opts.speciesCode && !species) {
      const e = new Error('Unknown species: ' + opts.speciesCode); e.status = 400; throw e;
    }

    const analysis = await ai.analyze(opts.buffer, opts.filename, btype);
    const stored = images.save(opts.buffer);
    const imageId = db.prepare(`INSERT INTO animal_images (file_ref, sha256, dhash, purpose, quality_score,
      width, height, camera_id) VALUES (?, ?, ?, 'identification', ?, ?, ?, ?)`).run(
      stored.file_ref, stored.sha256, analysis.dhash, analysis.quality.score,
      analysis.quality.width, analysis.quality.height, opts.cameraId || null).lastInsertRowid;

    const version = analysis.embedder_version;
    const out = { image_id: imageId, quality: analysis.quality, detections: analysis.detections,
      model_version: version, results: [] };

    if (!analysis.quality.ok || analysis.subjects.length === 0) {
      const reason = !analysis.quality.ok ? analysis.quality.problems.join('; ') : 'No animal detected in the image.';
      const ev = db.prepare(`INSERT INTO identification_events (image_id, camera_id, species_id, biometric_type,
        model_version, result, user_id, client_ref) VALUES (?, ?, ?, ?, ?, 'rejected_image', ?, ?)`).run(
        imageId, opts.cameraId || null, species ? species.id : null, btype, version, opts.userId || null, opts.clientRef || null);
      out.rejected = reason;
      out.event_ids = [ev.lastInsertRowid];
      return out;
    }

    for (const subj of analysis.subjects) {
      const vec = Float32Array.from(subj.embedding);
      // Species: operator's choice wins; else a single unambiguous detector candidate.
      let sp = species;
      const cands = (subj.detection && subj.detection.species_candidates) || [];
      if (!sp && cands.length === 1) sp = speciesBy.code.get(cands[0]) || null;
      const th = sp || { accept_threshold: 0.92, review_threshold: 0.82, min_margin: 0.03 };

      const top = gallery.search(vec, btype, version, sp ? sp.id : null, 5);
      const best = top[0] ? top[0].similarity : null;
      const second = top[1] ? top[1].similarity : null;
      const result = decide(best, second, th);

      const tx = db.transaction(() => {
        let unknownId = null;
        if (result === 'unknown') {
          const prev = matchUnknown(vec, btype, version, sp ? sp.id : null, th.accept_threshold);
          if (prev) {
            unknownId = prev.id;
            db.prepare(`UPDATE unknown_animals SET sightings = sightings + 1, last_seen_at = datetime('now'),
              camera_id = COALESCE(?, camera_id) WHERE id = ?`).run(opts.cameraId || null, unknownId);
          } else {
            unknownId = db.prepare(`INSERT INTO unknown_animals (temp_id, species_id, biometric_type, model_version,
              vector, camera_id) VALUES (?, ?, ?, ?, ?, ?)`).run(
              tempId(db), sp ? sp.id : null, btype, version, toBlob(vec), opts.cameraId || null).lastInsertRowid;
          }
          db.prepare('UPDATE animal_images SET unknown_id = COALESCE(unknown_id, ?) WHERE id = ?').run(unknownId, imageId);
        }
        const predicted = result === 'unknown' ? null : top[0].animal_id;
        const evId = db.prepare(`INSERT INTO identification_events (image_id, camera_id, species_id, biometric_type,
          model_version, result, predicted_animal_id, unknown_id, similarity, second_similarity, candidates, box, user_id, client_ref)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          imageId, opts.cameraId || null, sp ? sp.id : null, btype, version, result, predicted, unknownId,
          best, second, JSON.stringify(top), JSON.stringify(subj.box), opts.userId || null, opts.clientRef || null).lastInsertRowid;
        // Observation records (SRS 4.13). Uncertain matches are not observations of a confirmed animal.
        if (result !== 'uncertain') {
          db.prepare(`INSERT INTO observations (animal_id, unknown_id, event_id, camera_id, location, confidence, image_id,
            observed_at) VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`).run(predicted, unknownId, evId,
            opts.cameraId || null, opts.location || null, best, imageId, opts.capturedAt || null);
        }
        return { evId, unknownId, predicted };
      });
      const r = tx();

      const animalRow = db.prepare(`SELECT a.id, a.abis_id, a.name, s.code species, a.sex, a.date_of_birth, b.name breed,
        (SELECT i.id FROM animal_images i WHERE i.animal_id = a.id AND i.purpose = 'enrollment' ORDER BY i.quality_score DESC LIMIT 1) photo_id
        FROM animals a JOIN species s ON s.id = a.species_id LEFT JOIN breeds b ON b.id = a.breed_id WHERE a.id = ?`);
      const animal = r.predicted ? animalRow.get(r.predicted) : null;
      // Closest enrolled animals with their ID and photo, so the user can compare (mockup "Match Results (Top 3)").
      const candidates = top.map((c) => {
        const a = animalRow.get(c.animal_id);
        return a ? { ...c, abis_id: a.abis_id, name: a.name, photo_id: a.photo_id } : c;
      });
      const unknown = r.unknownId ? db.prepare('SELECT id, temp_id, sightings FROM unknown_animals WHERE id = ?').get(r.unknownId) : null;
      const item = {
        event_id: r.evId, result, box: subj.box, roi_source: subj.roi_source,
        species: sp ? sp.code : null, species_candidates: cands,
        similarity: best, second_similarity: second, biometric_type: btype,
        animal, unknown, candidates,
        thresholds: { accept: th.accept_threshold, review: th.review_threshold, margin: th.min_margin },
      };
      out.results.push(item);
      if (notify) notify({ type: 'identification', at: new Date().toISOString(), image_id: imageId, ...item, candidates: undefined });
    }
    return out;
  }

  return { identify };
}

module.exports = { makeIdentifier };
