'use strict';
// Integration API v1 for ERP, RFID and camera systems (SRS 13). Mounted at /api/integration/v1.
// Authentication: header "X-ABIS-Key: abis_..." (created by an administrator, scoped).
const express = require('express');

module.exports = function (ctx) {
  const { db, integration, identifier, upload } = ctx;
  const r = express.Router();

  r.use((req, res, next) => {
    const key = integration.keyFromHeader(req.get('X-ABIS-Key'));
    if (!key) return res.status(401).json({ error: 'Missing, unknown or revoked API key (header X-ABIS-Key).' });
    req.apiKey = key;
    req.actor = { via: 'api', key: key.name };
    next();
  });

  const scope = (s) => (req, res, next) => (req.apiKey.scopes.indexOf(s) >= 0 ? next()
    : res.status(403).json({ error: 'This API key lacks the scope: ' + s }));

  r.get('/ping', (req, res) => {
    res.json({ ok: true, key: req.apiKey.name, scopes: req.apiKey.scopes, server_time: new Date().toISOString(),
      latest_seq: integration.latestSeq(), api_version: 1 });
  });

  r.get('/species', scope('animals:read'), (req, res) => {
    res.json(db.prepare('SELECT code, name, primary_biometric, secondary_biometric FROM species WHERE active = 1 ORDER BY id').all());
  });

  r.get('/animals', scope('animals:read'), (req, res) => res.json(integration.listAnimals(req.query)));
  r.get('/animals/lookup', scope('animals:read'), (req, res) => res.json({ matches: integration.lookup(req.query) }));
  r.get('/animals/by-external/:system/:externalId', scope('animals:read'), (req, res) => {
    const m = integration.lookup({ system: req.params.system, external_id: req.params.externalId });
    if (!m.length) return res.status(404).json({ error: 'No animal is linked to that id.' });
    res.json(m[0]);
  });
  r.get('/animals/:abisId', scope('animals:read'), (req, res) => res.json(integration.animalByAbisId(req.params.abisId)));

  r.put('/animals/by-external/:system/:externalId', scope('animals:write'), (req, res) => {
    const out = integration.upsertAnimal(req.params.system, req.params.externalId, req.body, req.actor);
    res.status(out.action === 'created' ? 201 : 200).json(out);
  });
  r.put('/animals/:abisId/links/:system', scope('animals:write'), (req, res) => {
    res.json(integration.setLink(req.params.abisId, req.params.system, req.body && req.body.external_id, req.actor));
  });
  r.delete('/animals/:abisId/links/:system', scope('animals:write'), (req, res) => {
    res.json(integration.removeLink(req.params.abisId, req.params.system, req.actor));
  });

  r.get('/feed', scope('feed:read'), (req, res) => res.json(integration.feed(req.query)));

  r.post('/rfid-reads', scope('rfid:write'), (req, res) => {
    res.json(integration.rfidReads(req.body && req.body.reads, req.actor));
  });

  // Identification for external camera systems: same pipeline as the desktop, results carry external ids.
  r.post('/identify', scope('identify'), upload.single('image'), async (req, res, next) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'Attach an image in field "image".' });
      const ref = typeof req.body.client_ref === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(req.body.client_ref) ? req.body.client_ref : null;
      if (ref) {
        const prev = db.prepare(`SELECT e.id event_id, e.result, e.similarity, a.abis_id, a.id animal_id FROM identification_events e
          LEFT JOIN animals a ON a.id = e.predicted_animal_id WHERE e.client_ref = ? ORDER BY e.id`).all(ref);
        if (prev.length) {
          const ext = integration.externalIds(prev.filter((p) => p.animal_id).map((p) => p.animal_id));
          prev.forEach((p) => { p.external_ids = p.animal_id ? ext[p.animal_id] || {} : {}; });
          return res.json({ duplicate: true, results: prev });
        }
      }
      let cameraId = null;
      if (req.body.camera_id) {
        const cam = db.prepare('SELECT id FROM cameras WHERE id = ? OR name = ?').get(req.body.camera_id, req.body.camera_id);
        if (!cam) return res.status(400).json({ error: 'Unknown camera: ' + req.body.camera_id });
        cameraId = cam.id;
      }
      const out = await identifier.identify({
        buffer: req.file.buffer, filename: req.file.originalname, biometricType: req.body.biometric_type,
        speciesCode: req.body.species || null, cameraId, location: req.body.location || null, userId: null,
        clientRef: ref, capturedAt: integration.utcTime(req.body.captured_at),
      });
      if (cameraId) db.prepare("UPDATE cameras SET last_seen_at = datetime('now'), health = 'ok' WHERE id = ?").run(cameraId);
      const ids = out.results.filter((x) => x.animal).map((x) => x.animal.id);
      const ext = integration.externalIds(ids);
      out.results.forEach((x) => { if (x.animal) x.animal.external_ids = ext[x.animal.id] || {}; });
      res.json(out);
    } catch (e) { next(e); }
  });

  r.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  return r;
};
