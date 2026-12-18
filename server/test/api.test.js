'use strict';
// End-to-end API tests with an in-memory database and a stub AI engine that
// returns deterministic embeddings, so the decision logic can be checked exactly.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const request = require('supertest');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abis-test-'));
process.env.ABIS_DATA_DIR = tmp;
process.env.ABIS_ADMIN_PASSWORD = 'Admin12345x';
const config = require('../src/config');
const dbmod = require('../src/db');
const { createApp } = require('../src/app');
const { decide } = require('../src/services/matcher');

const DIM = 16;
// Fake image = PNG signature + marker text, e.g. "A3V1" (animal 3, variant 1), "BLUR", "MULTI", "NONE".
function img(marker) {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('[' + marker + ']' + Math.random())]);
}
function vecFor(marker) {
  const m = /A(\d+)V(\d+)/.exec(marker);
  const v = new Array(DIM).fill(0);
  const a = Number(m[1]);
  const variant = Number(m[2]);
  v[a % DIM] = 1;
  v[(a + 1 + variant) % DIM] += 0.12 * variant; // small per-photo variation
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / n);
}

let fakeAi;
before((done) => {
  fakeAi = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1');
      const marker = (/\[([A-Z0-9]+)\]/.exec(body) || [])[1] || '';
      const q = { ok: marker !== 'BLUR', score: 0.8, width: 640, height: 480, problems: marker === 'BLUR' ? ['image is blurred'] : [] };
      let subjects = [];
      if (/^A\d+V\d+$/.test(marker)) subjects = [{ box: [10, 10, 300, 300], roi_source: 'detector', detection: { species_candidates: ['cattle', 'buffalo'] }, embedding: vecFor(marker) }];
      if (marker === 'MULTI') subjects = [1, 2].map((i) => ({ box: [0, 0, 10, 10], embedding: vecFor('A' + (10 + i) + 'V0') }));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ quality: q, dhash: require('crypto').createHash('md5').update(marker).digest('hex').slice(0, 16),
        embedder_version: 'test-embedder@1', detections: [], subjects }));
    });
  }).listen(0, '127.0.0.1', () => {
    config.AI_URL = 'http://127.0.0.1:' + fakeAi.address().port;
    done();
  });
});
after(() => fakeAi.close());

describe('decision rule', () => {
  const th = { accept_threshold: 0.9, review_threshold: 0.8, min_margin: 0.05 };
  it('confirms only above accept with margin', () => {
    assert.strictEqual(decide(0.95, 0.5, th), 'confirmed');
    assert.strictEqual(decide(0.95, 0.93, th), 'uncertain'); // too close to another animal
    assert.strictEqual(decide(0.85, null, th), 'uncertain');
    assert.strictEqual(decide(0.7, null, th), 'unknown');
    assert.strictEqual(decide(null, null, th), 'unknown');
  });
});

describe('ABIS API', function () {
  let app, db, token;
  const auth = () => ({ Authorization: 'Bearer ' + token });

  before(() => {
    db = dbmod.open(':memory:', () => {});
    app = createApp(db, { log: () => {} });
  });

  it('rejects unauthenticated access and wrong passwords', async () => {
    await request(app).get('/api/animals').expect(401);
    await request(app).post('/api/auth/login').send({ username: 'admin', password: 'nope' }).expect(401);
  });

  it('forces a password change on first login', async () => {
    const r = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'Admin12345x' }).expect(200);
    token = r.body.token;
    assert.strictEqual(r.body.user.must_change_password, true);
    await request(app).get('/api/animals').set(auth()).expect(403);
    await request(app).post('/api/auth/password').set(auth()).send({ current_password: 'Admin12345x', new_password: 'short' }).expect(400);
    await request(app).post('/api/auth/password').set(auth()).send({ current_password: 'Admin12345x', new_password: 'NewPass12345' }).expect(200);
    await request(app).get('/api/animals').set(auth()).expect(200);
  });

  let a1, a2;
  it('registers animals with generated IDs', async () => {
    a1 = (await request(app).post('/api/animals').set(auth()).send({ species: 'cattle', name: 'Daisy', sex: 'female' }).expect(201)).body;
    a2 = (await request(app).post('/api/animals').set(auth()).send({ species: 'cattle', name: 'Bella' }).expect(201)).body;
    assert.ok(/^CAT-\d{4}-000001$/.test(a1.abis_id), a1.abis_id);
    assert.ok(/^CAT-\d{4}-000002$/.test(a2.abis_id), a2.abis_id);
    await request(app).post('/api/animals').set(auth()).send({ species: 'unicorn' }).expect(400);
    await request(app).post('/api/animals').set(auth()).send({ species: 'cattle', sex: 'x' }).expect(400);
  });

  it('enrolls good photos and rejects bad, multi-animal and duplicate ones', async () => {
    const r = await request(app).post('/api/animals/' + a1.id + '/enroll').set(auth())
      .field('biometric_type', 'body').field('view', 'front')
      .attach('images', img('A1V0'), 'a.png').attach('images', img('A1V1'), 'b.png').attach('images', img('A1V2'), 'c.png')
      .attach('images', img('BLUR'), 'd.png').attach('images', img('MULTI'), 'e.png').attach('images', img('NONE'), 'f.png')
      .attach('images', img('A1V0'), 'dup.png')
      .expect(200);
    assert.strictEqual(r.body.accepted, 3, JSON.stringify(r.body.results));
    assert.strictEqual(r.body.enrollment_status, 'enrolled');
    const reasons = r.body.results.filter((x) => x.status === 'rejected').map((x) => x.reason).join(' | ');
    assert.ok(/blurred/.test(reasons) && /2 animals/.test(reasons) && /No animal/.test(reasons) && /Duplicate/.test(reasons), reasons);
    await request(app).post('/api/animals/' + a2.id + '/enroll').set(auth()).field('biometric_type', 'body')
      .attach('images', img('A2V0'), 'a.png').attach('images', img('A2V1'), 'b.png').expect(200);
  });

  it('blocks enrolling a photo that matches a different animal (duplicate registration guard)', async () => {
    const a3 = (await request(app).post('/api/animals').set(auth()).send({ species: 'cattle' }).expect(201)).body;
    const r = await request(app).post('/api/animals/' + a3.id + '/enroll').set(auth()).attach('images', img('A1V3'), 'x.png').expect(200);
    assert.strictEqual(r.body.accepted, 0);
    assert.strictEqual(r.body.results[0].possible_duplicate.abis_id, a1.abis_id);
  });

  it('identifies a registered animal', async () => {
    const r = await request(app).post('/api/identify').set(auth()).field('species', 'cattle').attach('image', img('A1V3'), 'q.png').expect(200);
    const x = r.body.results[0];
    assert.strictEqual(x.result, 'confirmed');
    assert.strictEqual(x.animal.abis_id, a1.abis_id);
    assert.ok(Number.isInteger(x.animal.photo_id), 'result carries the enrolled reference photo');
    assert.strictEqual(x.candidates[0].abis_id, x.animal.abis_id, 'best candidate is the matched animal, with its ID');
    assert.ok(Number.isInteger(x.candidates[0].photo_id), 'candidates carry a photo');
    assert.ok(x.similarity > 0.9);
  });

  let unknownId;
  it('treats an unregistered animal as unknown and groups re-sightings', async () => {
    const r1 = await request(app).post('/api/identify').set(auth()).field('species', 'cattle').attach('image', img('A7V0'), 'q.png').expect(200);
    assert.strictEqual(r1.body.results[0].result, 'unknown');
    assert.strictEqual(r1.body.results[0].animal, null);
    const r2 = await request(app).post('/api/identify').set(auth()).field('species', 'cattle').attach('image', img('A7V1'), 'q.png').expect(200);
    assert.strictEqual(r2.body.results[0].unknown.temp_id, r1.body.results[0].unknown.temp_id);
    assert.strictEqual(r2.body.results[0].unknown.sightings, 2);
    unknownId = r1.body.results[0].unknown.id;
  });

  it('registers an unknown as a new animal, which is then recognised', async () => {
    const a = (await request(app).post('/api/unknowns/' + unknownId + '/register').set(auth()).send({ species: 'cattle', name: 'Stray' }).expect(201)).body;
    await request(app).post('/api/unknowns/' + unknownId + '/register').set(auth()).send({ species: 'cattle' }).expect(409);
    const r = await request(app).post('/api/identify').set(auth()).field('species', 'cattle').attach('image', img('A7V2'), 'q.png').expect(200);
    assert.strictEqual(r.body.results[0].animal.abis_id, a.abis_id);
  });

  it('reports an unusable image without guessing an identity', async () => {
    const r = await request(app).post('/api/identify').set(auth()).attach('image', img('BLUR'), 'q.png').expect(200);
    assert.ok(r.body.rejected);
    assert.strictEqual(r.body.results.length, 0);
  });

  it('records verification and computes FAR/FRR', async () => {
    const ev = db.prepare("SELECT id FROM identification_events WHERE result = 'confirmed' ORDER BY id LIMIT 1").get();
    await request(app).post('/api/events/' + ev.id + '/verify').set(auth()).send({ correct: true }).expect(200);
    const s = (await request(app).get('/api/reports/summary').set(auth()).expect(200)).body;
    const g = s.recognition_metrics.find((m) => m.group === 'cattle / body');
    assert.ok(g && g.genuine >= 1 && g.rank1_pct === 100, JSON.stringify(s.recognition_metrics));
    const total = s.by_result.reduce((a, r) => a + r.n, 0);
    assert.strictEqual(total, db.prepare('SELECT COUNT(*) n FROM identification_events').get().n);
    assert.strictEqual(s.by_species.reduce((a, r) => a + r.n, 0), total);
    assert.ok(s.top_animals.length >= 1 && s.top_animals[0].abis_id && s.top_animals[0].n >= 1, JSON.stringify(s.top_animals));
    assert.ok(s.recent_events.length >= 1 && s.recent_events.length <= 10);
    const m = (await request(app).get('/api/models').set(auth()).expect(200)).body;
    assert.ok(m.dataset.embeddings >= 1 && m.dataset.identities >= 1 && m.dataset.by_species.length >= 1, JSON.stringify(m.dataset));
    const sys = (await request(app).get('/api/system').set(auth()).expect(200)).body;
    assert.ok(sys.version && sys.database.engine === 'SQLite' && sys.users.length >= 1 && sys.listen.port, JSON.stringify(sys).slice(0, 300));
    const csv = await request(app).get('/api/reports/export/animals.csv').set(auth()).expect(200);
    assert.ok(/abis_id/.test(csv.text));
  });

  it('serves the dashboard and header status', async () => {
    const d = (await request(app).get('/api/dashboard').set(auth()).expect(200)).body;
    assert.ok(d.registered_animals >= 3 && d.identifications_today >= 1, JSON.stringify(d).slice(0, 300));
    const cattle = d.species_counts.find((s) => s.code === 'cattle');
    assert.ok(cattle && cattle.n >= 1 && cattle.enrolled >= 1, JSON.stringify(d.species_counts));
    assert.strictEqual(d.species_counts.length, db.prepare('SELECT COUNT(*) n FROM species WHERE active = 1').get().n);
    assert.strictEqual(d.today_by_species.reduce((a, s) => a + s.n, 0), d.identifications_today);
    const ev = d.recent_events.find((e) => e.result === 'confirmed');
    assert.ok(ev && ev.animal_id && ev.abis_id && ev.species, JSON.stringify(d.recent_events[0]));
    const s = (await request(app).get('/api/status').set(auth()).expect(200)).body;
    assert.ok(s.ai_engine && s.ai_engine.status && s.server_time);
    await request(app).get('/api/status').expect(401);
  });

  it('enforces role permissions', async () => {
    await request(app).post('/api/users').set(auth()).send({ username: 'viewer', password: 'Viewer12345', role: 'readonly' }).expect(201);
    let t = (await request(app).post('/api/auth/login').send({ username: 'viewer', password: 'Viewer12345' }).expect(200)).body.token;
    await request(app).post('/api/auth/password').set({ Authorization: 'Bearer ' + t }).send({ current_password: 'Viewer12345', new_password: 'Viewer123456' }).expect(200);
    const h = { Authorization: 'Bearer ' + t };
    await request(app).get('/api/animals').set(h).expect(200);
    await request(app).post('/api/animals').set(h).send({ species: 'cattle' }).expect(403);
    await request(app).post('/api/identify').set(h).attach('image', img('A1V1'), 'q.png').expect(403);
    await request(app).get('/api/users').set(h).expect(403);
    await request(app).get('/api/system').set(h).expect(403);
  });

  it('creates a backup that verifies', async () => {
    const r = await request(app).post('/api/backups').set(auth()).send({ note: 'test' }).expect(201);
    assert.strictEqual(r.body.verification.ok, true, JSON.stringify(r.body.verification));
    assert.ok(r.body.counts.animals >= 3);
  });

  it('writes audit records', async () => {
    const r = await request(app).get('/api/audit').set(auth()).expect(200);
    const actions = r.body.map((x) => x.action);
    ['login', 'animal.create', 'animal.enroll', 'backup.create'].forEach((a) => assert.ok(actions.indexOf(a) >= 0, a));
  });

  describe('mobile sync idempotency', () => {
    it('returns the same animal when a registration is retried with the same client_ref', async () => {
      const ref = 'phone-0000-1111-aaaa';
      const r1 = await request(app).post('/api/animals').set(auth()).send({ species: 'sheep', name: 'Dolly', client_ref: ref }).expect(201);
      const r2 = await request(app).post('/api/animals').set(auth()).send({ species: 'sheep', name: 'Dolly', client_ref: ref }).expect(200);
      assert.strictEqual(r2.body.id, r1.body.id);
      assert.strictEqual(r2.body.duplicate, true);
    });

    it('does not run a retried identification twice', async () => {
      const ref = 'phone-ident-0001';
      const before = db.prepare('SELECT COUNT(*) n FROM identification_events').get().n;
      const r1 = await request(app).post('/api/identify').set(auth()).field('species', 'cattle').field('client_ref', ref)
        .field('captured_at', '2026-01-02T03:04:05Z').attach('image', img('A1V3'), 'q.png').expect(200);
      const r2 = await request(app).post('/api/identify').set(auth()).field('species', 'cattle').field('client_ref', ref)
        .attach('image', img('A1V3'), 'q.png').expect(200);
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM identification_events').get().n, before + 1);
      assert.strictEqual(r2.body.duplicate, true);
      assert.strictEqual(r2.body.results[0].animal.abis_id, r1.body.results[0].animal.abis_id);
      const obs = db.prepare('SELECT observed_at FROM observations WHERE event_id = ?').get(r1.body.results[0].event_id);
      assert.strictEqual(obs.observed_at, '2026-01-02 03:04:05'); // device capture time kept
    });

    it('accepts observations by ABIS ID, keeps device time, and ignores retries', async () => {
      const a = db.prepare("SELECT abis_id FROM animals WHERE abis_id LIKE 'CAT-%' ORDER BY id LIMIT 1").get();
      const body = { animal_id: a.abis_id, location: 'paddock 3', notes: 'limping', observed_at: '2026-03-04 05:06:07', client_ref: 'phone-obs-0001' };
      const r1 = await request(app).post('/api/observations').set(auth()).send(body).expect(201);
      const r2 = await request(app).post('/api/observations').set(auth()).send(body).expect(200);
      assert.strictEqual(r2.body.id, r1.body.id);
      assert.strictEqual(db.prepare('SELECT observed_at FROM observations WHERE id = ?').get(r1.body.id).observed_at, '2026-03-04 05:06:07');
    });
  });
});
