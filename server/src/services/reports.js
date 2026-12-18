'use strict';
// Reporting and recognition metrics (SRS 4.14, 7.3).
//
// Recognition metrics are computed ONLY from operator-verified field events, so
// they describe observed behaviour on this farm, not a lab benchmark:
//   genuine  = verified event whose true identity is a registered animal
//   impostor = verified event whose true identity was a new animal (verified_new)
//   FAR  = confirmed results that were wrong or were a new animal / all verified confirmed results
//   FRR  = genuine events not confirmed as the right animal / genuine events
//   Rank-1 = genuine events whose top candidate was the right animal / genuine events
//   Unknown rejection = impostor events returned as unknown / impostor events

function ratio(n, d) { return d ? Math.round((n / d) * 10000) / 100 : null; }

function topCandidate(ev) {
  try { const c = JSON.parse(ev.candidates || '[]'); return c[0] ? c[0].animal_id : null; } catch (e) { return null; }
}

function metrics(db, where, args) {
  const evs = db.prepare(`SELECT e.*, s.code species FROM identification_events e LEFT JOIN species s ON s.id = e.species_id
    WHERE e.verification_status != 'unverified' AND e.result != 'rejected_image' ${where || ''}`).all(...(args || []));
  const groups = {};
  for (const e of evs) {
    const key = (e.species || 'unspecified') + ' / ' + e.biometric_type;
    const g = groups[key] || (groups[key] = { group: key, verified: 0, genuine: 0, impostor: 0, confirmed_verified: 0,
      false_accepts: 0, false_rejects: 0, rank1_hits: 0, impostor_rejected: 0 });
    g.verified++;
    if (e.result === 'confirmed') {
      g.confirmed_verified++;
      if (e.verification_status === 'verified_wrong' || e.verification_status === 'verified_new') g.false_accepts++;
    }
    if (e.verification_status === 'verified_new') {
      g.impostor++;
      if (e.result === 'unknown') g.impostor_rejected++;
    } else if (e.verified_animal_id) {
      g.genuine++;
      if (!(e.result === 'confirmed' && e.predicted_animal_id === e.verified_animal_id)) g.false_rejects++;
      if (topCandidate(e) === e.verified_animal_id) g.rank1_hits++;
    }
  }
  return Object.keys(groups).sort().map((k) => {
    const g = groups[k];
    return Object.assign(g, {
      far_pct: ratio(g.false_accepts, g.confirmed_verified),
      frr_pct: ratio(g.false_rejects, g.genuine),
      rank1_pct: ratio(g.rank1_hits, g.genuine),
      unknown_rejection_pct: ratio(g.impostor_rejected, g.impostor),
    });
  });
}

function summary(db, from, to) {
  const range = [];
  const args = [];
  if (from) { range.push('created_at >= ?'); args.push(from); }
  if (to) { range.push('created_at <= ?'); args.push(to + ' 23:59:59'); }
  const evWhere = range.length ? ' AND ' + range.map((r) => 'e.' + r).join(' AND ') : '';
  const plainWhere = range.length ? 'WHERE ' + range.join(' AND ') : '';
  return {
    generated_at: new Date().toISOString(),
    period: { from: from || null, to: to || null },
    total_animals: db.prepare("SELECT COUNT(*) n FROM animals WHERE status = 'active'").get().n,
    species_distribution: db.prepare(`SELECT s.name species, COUNT(a.id) animals FROM species s
      LEFT JOIN animals a ON a.species_id = s.id AND a.status = 'active' GROUP BY s.id HAVING animals > 0 ORDER BY animals DESC`).all(),
    breed_distribution: db.prepare(`SELECT s.name species, COALESCE(b.name, '(not set)') breed, COUNT(*) animals
      FROM animals a JOIN species s ON s.id = a.species_id LEFT JOIN breeds b ON b.id = a.breed_id
      WHERE a.status = 'active' GROUP BY s.id, b.id ORDER BY animals DESC`).all(),
    enrollment_status: db.prepare(`SELECT enrollment_status status, COUNT(*) animals FROM animals
      WHERE status = 'active' GROUP BY enrollment_status`).all(),
    daily_identifications: db.prepare(`SELECT date(created_at) day, COUNT(*) total,
      SUM(result = 'confirmed') confirmed, SUM(result = 'uncertain') uncertain, SUM(result = 'unknown') unknown,
      SUM(result = 'rejected_image') rejected_image FROM identification_events ${plainWhere}
      GROUP BY date(created_at) ORDER BY day DESC LIMIT 90`).all(...args),
    unknown_detections: db.prepare(`SELECT status, COUNT(*) records, SUM(sightings) sightings FROM unknown_animals GROUP BY status`).all(),
    camera_performance: db.prepare(`SELECT c.name camera, c.health, c.last_seen_at, COUNT(e.id) events,
      SUM(e.result = 'rejected_image') rejected_images FROM cameras c LEFT JOIN identification_events e ON e.camera_id = c.id
      GROUP BY c.id ORDER BY c.name`).all(),
    model_performance: db.prepare(`SELECT model_version, biometric_type, COUNT(*) events, AVG(similarity) avg_top_similarity,
      SUM(verification_status != 'unverified') verified FROM identification_events e WHERE 1=1 ${evWhere}
      GROUP BY model_version, biometric_type`).all(...args),
    recognition_metrics: metrics(db, evWhere, args),
    // Totals for the chosen period (all days, not only the 90 listed in daily_identifications).
    by_result: db.prepare(`SELECT result, COUNT(*) n FROM identification_events ${plainWhere} GROUP BY result`).all(...args),
    // Species found in the photo, else that of the matched animal (NULL = not determined).
    by_species: db.prepare(`SELECT s.name species, COUNT(*) n FROM identification_events e
      LEFT JOIN animals a ON a.id = e.predicted_animal_id LEFT JOIN species s ON s.id = COALESCE(e.species_id, a.species_id)
      WHERE 1=1 ${evWhere} GROUP BY s.id ORDER BY n DESC`).all(...args),
    top_animals: db.prepare(`SELECT a.id, a.abis_id, a.name, s.name species, COUNT(*) n,
      (SELECT i.id FROM animal_images i WHERE i.animal_id = a.id AND i.purpose = 'enrollment' ORDER BY i.quality_score DESC LIMIT 1) photo_id
      FROM identification_events e JOIN animals a ON a.id = e.predicted_animal_id JOIN species s ON s.id = a.species_id
      WHERE e.result = 'confirmed' ${evWhere} GROUP BY a.id ORDER BY n DESC, a.abis_id LIMIT 5`).all(...args),
    recent_events: db.prepare(`SELECT e.id, e.created_at, e.result, e.similarity, e.image_id, e.predicted_animal_id animal_id,
      a.abis_id, a.name animal_name, u.temp_id, sp.name species, c.name camera, c.location FROM identification_events e
      LEFT JOIN animals a ON a.id = e.predicted_animal_id LEFT JOIN unknown_animals u ON u.id = e.unknown_id
      LEFT JOIN species sp ON sp.id = COALESCE(e.species_id, a.species_id) LEFT JOIN cameras c ON c.id = e.camera_id
      WHERE 1=1 ${evWhere} ORDER BY e.id DESC LIMIT 10`).all(...args),
    metrics_note: 'Computed from operator-verified events only. Unverified events are excluded.',
  };
}

function csv(rows) {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return String(v);
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // block spreadsheet formula injection
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return cols.join(',') + '\r\n' + rows.map((r) => cols.map((c) => esc(r[c])).join(',')).join('\r\n') + '\r\n';
}

module.exports = { summary, metrics, csv };
