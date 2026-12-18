'use strict';
// ERP integration (SRS 13): API keys, upsert by external id, change feed, RFID reads,
// signed webhooks and file exchange.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const request = require('supertest');

if (!process.env.ABIS_DATA_DIR) process.env.ABIS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'abis-int-'));
process.env.ABIS_ADMIN_PASSWORD = process.env.ABIS_ADMIN_PASSWORD || 'Admin12345x';
const config = require('../src/config');
const dbmod = require('../src/db');
const { createApp } = require('../src/app');
const { parseCsv } = require('../src/services/integration');

function img(marker) {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('[' + marker + ']' + Math.random())]);
}
// Stub AI: "A<n>V<v>" -> one animal whose embedding points along axis n.
function vec(marker) {
  const m = /A(\d+)V(\d+)/.exec(marker);
  const v = new Array(16).fill(0);
  v[Number(m[1]) % 16] = 1;
  v[(Number(m[1]) + 1 + Number(m[2])) % 16] += 0.1 * Number(m[2]);
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / n);
}

describe('ERP integration', function () {
  let app, db, ctx, session, fakeAi, oldAi, oldExchange;
  const S = () => ({ Authorization: 'Bearer ' + session });
  const keys = {};
  const V1 = '/api/integration/v1';

  before(async () => {
    await new Promise((resolve) => {
      fakeAi = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const marker = (/\[([A-Z0-9]+)\]/.exec(Buffer.concat(chunks).toString('latin1')) || [])[1] || '';
          const subjects = /^A\d+V\d+$/.test(marker) ? [{ box: [0, 0, 100, 100], roi_source: 'detector',
            detection: { species_candidates: ['cattle'] }, embedding: vec(marker) }] : [];
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ quality: { ok: true, score: 0.8, width: 640, height: 480, problems: [] },
            dhash: crypto.createHash('md5').update(marker).digest('hex').slice(0, 16),
            embedder_version: 'test-embedder@1', detections: [], subjects }));
        });
      }).listen(0, '127.0.0.1', resolve);
    });
    oldAi = config.AI_URL;
    config.AI_URL = 'http://127.0.0.1:' + fakeAi.address().port;
    oldExchange = config.EXCHANGE_DIR;
    config.EXCHANGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'abis-exchange-'));

    db = dbmod.open(':memory:', () => {});
    app = createApp(db, { log: () => {} });
    ctx = app.locals.ctx;
    let r = await request(app).post('/api/auth/login').send({ username: 'admin', password: process.env.ABIS_ADMIN_PASSWORD });
    session = r.body.token;
    await request(app).post('/api/auth/password').set(S())
      .send({ current_password: process.env.ABIS_ADMIN_PASSWORD, new_password: 'Integr8tion1' }).expect(200);
    r = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'Integr8tion1' }).expect(200);
    session = r.body.token;
  });

  after(() => {
    fakeAi.close();
    config.AI_URL = oldAi;
    config.EXCHANGE_DIR = oldExchange;
  });

  const K = (name) => ({ 'X-ABIS-Key': keys[name] });

  describe('API keys', () => {
    it('are created by an administrator, shown once and stored only as a hash', async () => {
      const r = await request(app).post('/api/integrations/keys').set(S())
        .send({ name: 'ERP', scopes: ['animals:read', 'animals:write', 'feed:read', 'identify'] }).expect(201);
      assert.ok(/^abis_[A-Za-z0-9_-]{30,}$/.test(r.body.key));
      keys.erp = r.body.key;
      const row = db.prepare('SELECT * FROM api_keys WHERE id = ?').get(r.body.id);
      assert.notStrictEqual(row.key_hash, r.body.key);
      const list = await request(app).get('/api/integrations').set(S()).expect(200);
      assert.ok(!JSON.stringify(list.body).includes(r.body.key));
      keys.rfid = (await request(app).post('/api/integrations/keys').set(S()).send({ name: 'Reader', scopes: ['rfid:write'] })).body.key;
      await request(app).post('/api/integrations/keys').set(S()).send({ name: 'Bad', scopes: ['root'] }).expect(400);
    });

    it('authenticate integration calls and enforce scopes', async () => {
      await request(app).get(V1 + '/ping').expect(401);
      await request(app).get(V1 + '/ping').set('X-ABIS-Key', 'abis_wrong').expect(401);
      const r = await request(app).get(V1 + '/ping').set(K('erp')).expect(200);
      assert.strictEqual(r.body.key, 'ERP');
      await request(app).get(V1 + '/animals').set(K('rfid')).expect(403);
      // A session token is not an API key, and an API key is not a session.
      await request(app).get(V1 + '/ping').set(S()).expect(401);
      await request(app).get('/api/animals').set('Authorization', 'Bearer ' + keys.erp).expect(401);
    });

    it('need the integrations.manage permission to administer', async () => {
      const u = await request(app).post('/api/users').set(S())
        .send({ username: 'mgr', full_name: 'M', role: 'farm_manager', password: 'Manager12345' });
      assert.ok(u.status === 201 || u.status === 200, JSON.stringify(u.body));
      db.prepare('UPDATE users SET must_change_password = 0 WHERE username = ?').run('mgr');
      const t = (await request(app).post('/api/auth/login').send({ username: 'mgr', password: 'Manager12345' })).body.token;
      await request(app).get('/api/integrations').set('Authorization', 'Bearer ' + t).expect(403);
    });

    it('stop working when revoked', async () => {
      const k = (await request(app).post('/api/integrations/keys').set(S()).send({ name: 'Temp', scopes: ['feed:read'] })).body;
      await request(app).get(V1 + '/feed').set('X-ABIS-Key', k.key).expect(200);
      await request(app).delete('/api/integrations/keys/' + k.id).set(S()).expect(200);
      await request(app).get(V1 + '/feed').set('X-ABIS-Key', k.key).expect(401);
    });
  });

  describe('animal master data from the ERP', () => {
    let cow;
    it('creates an animal keyed by the ERP id', async () => {
      const r = await request(app).put(V1 + '/animals/by-external/erp/COW-100').set(K('erp'))
        .send({ species: 'cattle', name: 'Daisy', sex: 'F', date_of_birth: '2022-03-01', breed: 'Holstein',
          farm: 'FARM-001', rfid: '982 000123456789', ear_tag: 'UK123' }).expect(201);
      assert.strictEqual(r.body.action, 'created');
      cow = r.body.animal;
      assert.ok(/^CAT-\d{4}-\d{6}$/.test(cow.abis_id));
      assert.deepStrictEqual(cow.external_ids, { erp: 'COW-100' });
      assert.strictEqual(cow.sex, 'female');
      assert.strictEqual(cow.breed, 'Holstein');
    });

    it('is idempotent and updates only what changed', async () => {
      let r = await request(app).put(V1 + '/animals/by-external/erp/COW-100').set(K('erp')).send({ name: 'Daisy' }).expect(200);
      assert.strictEqual(r.body.action, 'unchanged');
      r = await request(app).put(V1 + '/animals/by-external/erp/COW-100').set(K('erp')).send({ status: 'sold' }).expect(200);
      assert.strictEqual(r.body.action, 'updated');
      assert.strictEqual(r.body.animal.status, 'sold');
      assert.strictEqual(r.body.animal.name, 'Daisy');
      await request(app).put(V1 + '/animals/by-external/erp/COW-100').set(K('erp')).send({ status: 'active' }).expect(200);
    });

    it('links an animal registered in ABIS by its RFID instead of duplicating it', async () => {
      const a = (await request(app).post('/api/animals').set(S()).send({ species: 'cattle', name: 'Bella', rfid: '982000999' })).body;
      const r = await request(app).put(V1 + '/animals/by-external/erp/COW-200').set(K('erp'))
        .send({ species: 'cattle', rfid: '982 000 999', name: 'Bella' }).expect(200);
      assert.strictEqual(r.body.action, 'linked');
      assert.strictEqual(r.body.animal.abis_id, a.abis_id);
      // The same animal cannot be linked to a second ERP id.
      const c = await request(app).put(V1 + '/animals/by-external/erp/COW-201').set(K('erp'))
        .send({ abis_id: a.abis_id }).expect(409);
      assert.ok(/already linked/.test(c.body.error));
    });

    it('refuses changes ABIS owns and invalid data', async () => {
      await request(app).put(V1 + '/animals/by-external/erp/COW-100').set(K('erp')).send({ species: 'goat' }).expect(409);
      await request(app).put(V1 + '/animals/by-external/erp/NEW-1').set(K('erp')).send({ name: 'No species' }).expect(400);
      await request(app).put(V1 + '/animals/by-external/erp/NEW-1').set(K('erp')).send({ species: 'cattle', farm: 'NOPE' }).expect(400);
      await request(app).put(V1 + '/animals/by-external/erp/NEW-1').set(K('erp')).send({ species: 'cattle', sex: 'x' }).expect(400);
      await request(app).put(V1 + '/animals/by-external/ERP%20X/NEW-1').set(K('erp')).send({ species: 'cattle' }).expect(400);
      const r = await request(app).put(V1 + '/animals/by-external/erp/COW-100').set(K('erp')).send({ rfid: '982000999' }).expect(409);
      assert.ok(/another animal/.test(r.body.error), r.body.error);
    });

    it('looks animals up by tag, ERP id or ABIS id', async () => {
      let r = await request(app).get(V1 + '/animals/lookup?rfid=982000123456789').set(K('erp')).expect(200);
      assert.strictEqual(r.body.matches.length, 1);
      assert.strictEqual(r.body.matches[0].abis_id, cow.abis_id);
      r = await request(app).get(V1 + '/animals/by-external/erp/COW-100').set(K('erp')).expect(200);
      assert.strictEqual(r.body.abis_id, cow.abis_id);
      await request(app).get(V1 + '/animals/by-external/erp/NOPE').set(K('erp')).expect(404);
      r = await request(app).get(V1 + '/animals/' + cow.abis_id).set(K('erp')).expect(200);
      assert.deepStrictEqual(r.body.external_ids, { erp: 'COW-100' });
      r = await request(app).get(V1 + '/animals?limit=1').set(K('erp')).expect(200);
      assert.strictEqual(r.body.rows.length, 1);
      assert.strictEqual(r.body.has_more, true);
      const r2 = await request(app).get(V1 + '/animals?after_id=' + r.body.next_after_id).set(K('erp')).expect(200);
      assert.ok(r2.body.rows.every((x) => x.id > r.body.next_after_id));
    });

    it('moves and removes links', async () => {
      let r = await request(app).put(V1 + '/animals/' + cow.abis_id + '/links/herdbook').set(K('erp')).send({ external_id: 'HB-1' }).expect(200);
      assert.deepStrictEqual(r.body.external_ids, { erp: 'COW-100', herdbook: 'HB-1' });
      r = await request(app).delete(V1 + '/animals/' + cow.abis_id + '/links/herdbook').set(K('erp')).expect(200);
      assert.deepStrictEqual(r.body.external_ids, { erp: 'COW-100' });
    });
  });

  describe('change feed', () => {
    it('lists changes in order with the ERP ids attached', async () => {
      const r = await request(app).get(V1 + '/feed?after=0&limit=1000').set(K('erp')).expect(200);
      const types = r.body.events.map((e) => e.type);
      assert.ok(types.indexOf('animal.created') >= 0 && types.indexOf('animal.linked') >= 0 && types.indexOf('animal.updated') >= 0);
      const seqs = r.body.events.map((e) => e.seq);
      assert.deepStrictEqual(seqs, seqs.slice().sort((a, b) => a - b));
      const sold = r.body.events.find((e) => e.type === 'animal.updated' && e.data.status === 'sold');
      assert.deepStrictEqual(sold.data.external_ids, { erp: 'COW-100' });
      assert.ok(!('owner_contact' in sold.data));
    });

    it('filters by type and pages with after', async () => {
      const r = await request(app).get(V1 + '/feed?types=animal.linked&limit=1').set(K('erp')).expect(200);
      assert.strictEqual(r.body.events.length, 1);
      assert.strictEqual(r.body.events[0].type, 'animal.linked');
      const r2 = await request(app).get(V1 + '/feed?types=animal.linked&after=' + r.body.next_after).set(K('erp')).expect(200);
      assert.ok(r2.body.events.every((e) => e.seq > r.body.next_after));
      await request(app).get(V1 + '/feed?types=nonsense').set(K('erp')).expect(400);
    });

    it('records identifications from camera systems with the ERP id of the match', async () => {
      const a = (await request(app).get(V1 + '/animals/by-external/erp/COW-100').set(K('erp'))).body;
      await request(app).post('/api/animals/' + a.id + '/enroll').set(S()).field('biometric_type', 'body')
        .attach('images', img('A5V0'), 'a.png').attach('images', img('A5V1'), 'b.png').expect(200);
      const cam = await request(app).post('/api/cameras').set(S()).send({ name: 'Gate cam', kind: 'ip', source: 'http://10.0.0.5/snap' });
      assert.ok(cam.status < 300, JSON.stringify(cam.body));
      const r = await request(app).post(V1 + '/identify').set(K('erp')).field('species', 'cattle').field('camera_id', 'Gate cam')
        .field('client_ref', 'cam-0001-abcdef').attach('image', img('A5V2'), 'x.png').expect(200);
      assert.strictEqual(r.body.results[0].result, 'confirmed');
      assert.deepStrictEqual(r.body.results[0].animal.external_ids, { erp: 'COW-100' });
      const again = await request(app).post(V1 + '/identify').set(K('erp')).field('client_ref', 'cam-0001-abcdef')
        .attach('image', img('A5V2'), 'x.png').expect(200);
      assert.strictEqual(again.body.duplicate, true);
      const f = await request(app).get(V1 + '/feed?types=identification.created,observation.created').set(K('erp')).expect(200);
      const ev = f.body.events.find((e) => e.type === 'identification.created');
      assert.strictEqual(ev.data.result, 'confirmed');
      assert.strictEqual(ev.data.camera, 'Gate cam');
      assert.deepStrictEqual(ev.data.external_ids, { erp: 'COW-100' });
      assert.ok(f.body.events.some((e) => e.type === 'observation.created' && e.data.abis_id === a.abis_id));
    });
  });

  describe('RFID reads', () => {
    const reads = [
      { tag: '982000123456789', read_at: '2026-12-01T08:00:00Z', reader: 'parlour-1', location: 'Milking parlour' },
      { tag: '999 999', read_at: '2026-12-01T08:00:05Z', reader: 'parlour-1' },
      { tag: '' },
    ];
    it('records known tags as observations and reports unknown tags', async () => {
      const r = await request(app).post(V1 + '/rfid-reads').set(K('rfid')).send({ reads }).expect(200);
      assert.strictEqual(r.body.recorded, 1);
      assert.strictEqual(r.body.unmatched, 1);
      assert.strictEqual(r.body.invalid, 1);
      const o = db.prepare('SELECT * FROM observations WHERE id = ?').get(r.body.results[0].observation_id);
      assert.strictEqual(o.verification_status, 'rfid');
      assert.strictEqual(o.observed_at, '2026-12-01 08:00:00');
    });

    it('ignores a resent batch', async () => {
      const before = db.prepare("SELECT COUNT(*) n FROM integration_events WHERE type = 'rfid.unmatched'").get().n;
      const r = await request(app).post(V1 + '/rfid-reads').set(K('rfid')).send({ reads }).expect(200);
      assert.strictEqual(r.body.recorded, 0);
      assert.strictEqual(r.body.duplicates, 1);
      assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM integration_events WHERE type = 'rfid.unmatched'").get().n, before);
    });

    it('requires the rfid:write scope', async () => {
      await request(app).post(V1 + '/rfid-reads').set(K('erp')).send({ reads }).expect(403);
    });
  });

  describe('webhooks', () => {
    let receiver;
    let received = [];
    let respond = 200;
    let hook;

    before((done) => {
      receiver = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
          res.statusCode = respond;
          res.end();
        });
      }).listen(0, '127.0.0.1', done);
    });
    after(() => receiver.close());

    it('delivers signed batches and advances the cursor', async () => {
      const r = await request(app).post('/api/integrations/webhooks').set(S())
        .send({ name: 'ERP hook', url: 'http://127.0.0.1:' + receiver.address().port + '/abis', start: 'beginning' }).expect(201);
      hook = r.body;
      assert.ok(/^[0-9a-f]{64}$/.test(hook.secret));
      assert.strictEqual(hook.cursor_seq, 0);
      await ctx.integration.webhookTick();
      assert.ok(received.length >= 1);
      const first = received[0];
      const expected = 'sha256=' + crypto.createHmac('sha256', hook.secret)
        .update(first.headers['x-abis-timestamp'] + '.' + first.body).digest('hex');
      assert.strictEqual(first.headers['x-abis-signature'], expected);
      const body = JSON.parse(first.body);
      assert.strictEqual(body.events[0].seq, 1);
      const w = (await request(app).get('/api/integrations').set(S())).body.webhooks[0];
      assert.strictEqual(w.cursor_seq, ctx.integration.latestSeq());
      assert.strictEqual(w.pending, 0);
      assert.ok(!('secret' in w));
    });

    it('backs off on failure without losing events', async () => {
      respond = 503;
      received = [];
      await request(app).put(V1 + '/animals/by-external/erp/COW-100').set(K('erp')).send({ color: 'black and white' }).expect(200);
      const cursor = db.prepare('SELECT cursor_seq FROM webhooks WHERE id = ?').get(hook.id).cursor_seq;
      await ctx.integration.webhookTick();
      let w = db.prepare('SELECT * FROM webhooks WHERE id = ?').get(hook.id);
      assert.strictEqual(w.cursor_seq, cursor);
      assert.strictEqual(w.failures, 1);
      assert.ok(w.next_attempt_at > new Date().toISOString().replace('T', ' ').slice(0, 19));
      await ctx.integration.webhookTick(); // not due yet
      assert.strictEqual(received.length, 1);
      respond = 204;
      await request(app).post('/api/integrations/webhooks/' + hook.id + '/deliver').set(S()).expect(200); // manual retry
      w = db.prepare('SELECT * FROM webhooks WHERE id = ?').get(hook.id);
      assert.strictEqual(w.failures, 0);
      assert.strictEqual(w.cursor_seq, ctx.integration.latestSeq());
      assert.strictEqual(JSON.parse(received[1].body).events[0].data.color, 'black and white');
    });

    it('only sends the event types it subscribes to', async () => {
      await request(app).patch('/api/integrations/webhooks/' + hook.id).set(S()).send({ event_types: ['rfid.unmatched'] }).expect(200);
      received = [];
      await request(app).put(V1 + '/animals/by-external/erp/COW-100').set(K('erp')).send({ color: 'red' }).expect(200);
      await ctx.integration.webhookTick();
      assert.strictEqual(received.length, 0);
      assert.strictEqual(db.prepare('SELECT cursor_seq FROM webhooks WHERE id = ?').get(hook.id).cursor_seq, ctx.integration.latestSeq());
    });
  });

  describe('file exchange', () => {
    const dirs = () => ctx.integration.exchangeStatus().dirs;
    const drop = (name, text) => {
      fs.mkdirSync(dirs().import, { recursive: true });
      const f = path.join(dirs().import, name);
      fs.writeFileSync(f, text);
      const old = new Date(Date.now() - 60000);
      fs.utimesSync(f, old, old); // settled
      return f;
    };

    it('parses CSV with quotes, commas and blank cells', () => {
      const rows = parseCsv('﻿external_id,name,color\r\nX1,"Smith, ""Old"" Bess",\r\n\r\nX2,Rosie,brown\n');
      assert.strictEqual(rows.length, 2);
      assert.strictEqual(rows[0].name, 'Smith, "Old" Bess');
      assert.ok(!('color' in rows[0]));
      assert.strictEqual(rows[1].color, 'brown');
    });

    it('imports a CSV, reports bad rows and moves the file', () => {
      drop('herd.csv', 'external_id,species,name,sex,rfid\nF-1,goat,Nanny,female,\nF-2,sheep,Dolly,f,111\nF-3,,No species,,\nCOW-100,cattle,Daisy May,,\n');
      drop('partial.csv.tmp', 'ignored');
      const fresh = path.join(dirs().import, 'fresh.json');
      fs.writeFileSync(fresh, '[]'); // still being written (too new)
      const [rep] = ctx.integration.importOnce({ via: 'file' });
      assert.strictEqual(rep.rows, 4);
      assert.strictEqual(rep.created, 2);
      assert.strictEqual(rep.updated, 1);
      assert.strictEqual(rep.errors.length, 1);
      assert.strictEqual(rep.errors[0].line, 4);
      assert.ok(!fs.existsSync(path.join(dirs().import, 'herd.csv')));
      assert.ok(fs.readdirSync(dirs().processed).some((f) => /herd\.csv\.result\.json$/.test(f)));
      assert.ok(fs.existsSync(fresh));
      const d = db.prepare("SELECT a.name FROM animals a JOIN animal_external_ids x ON x.animal_id = a.id WHERE x.external_id = 'COW-100'").get();
      assert.strictEqual(d.name, 'Daisy May');
      fs.unlinkSync(fresh);
    });

    it('imports JSON and moves unreadable files to failed', () => {
      drop('more.json', JSON.stringify({ animals: [{ system: 'erp', external_id: 'F-4', species: 'pig', name: 'Babe' }] }));
      drop('broken.json', '{not json');
      const reps = ctx.integration.importOnce({ via: 'file' });
      const broken = reps.find((r) => r.file === 'broken.json');
      assert.ok(broken.fatal);
      assert.ok(fs.readdirSync(dirs().failed).some((f) => /broken\.json$/.test(f)));
      assert.strictEqual(reps.find((r) => r.file === 'more.json').created, 1);
    });

    it('exports the herd and the feed atomically, continuing from the last export', () => {
      const out = ctx.integration.exportOnce();
      assert.ok(out.animals >= 5);
      const csvText = fs.readFileSync(path.join(dirs().export, 'animals.csv'), 'utf8');
      assert.ok(/^id,abis_id,.*ext_erp/.test(csvText));
      assert.ok(csvText.includes('COW-100'));
      const feedFile = out.files.find((f) => /^feed-\d{12}-\d{12}\.jsonl$/.test(f));
      const lines = fs.readFileSync(path.join(dirs().export, feedFile), 'utf8').trim().split('\n').map(JSON.parse);
      assert.strictEqual(lines[lines.length - 1].seq, ctx.integration.latestSeq());
      assert.ok(!fs.readdirSync(dirs().export).some((f) => /\.tmp$/.test(f)));
      const again = ctx.integration.exportOnce();
      assert.strictEqual(again.events, 0);
    });
  });

  // In its own describe so it runs last (mocha runs a suite's own tests before its nested suites).
  describe('deletion', () => {
    it('reports a deleted animal with its ERP id', async () => {
      const a = (await request(app).get(V1 + '/animals/by-external/erp/F-4').set(K('erp'))).body;
      await request(app).delete('/api/animals/' + a.id).set(S()).expect(200);
      const r = await request(app).get(V1 + '/feed?types=animal.deleted').set(K('erp')).expect(200);
      const ev = r.body.events.find((e) => e.entity_id === a.id);
      assert.deepStrictEqual(ev.data.external_ids, { erp: 'F-4' });
      await request(app).get(V1 + '/animals/by-external/erp/F-4').set(K('erp')).expect(404);
    });
  });
});
