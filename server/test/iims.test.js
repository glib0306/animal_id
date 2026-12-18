'use strict';
// Livestock IIMS connector: MES animal register -> ABIS, against a stub IIMS that answers like IIMS 2.0
// (POST /api/auth/login, GET /api/mes/animals with page/pageSize, Bearer tokens).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const request = require('supertest');

if (!process.env.ABIS_DATA_DIR) process.env.ABIS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'abis-iims-'));
process.env.ABIS_ADMIN_PASSWORD = process.env.ABIS_ADMIN_PASSWORD || 'Admin12345x';
const dbmod = require('../src/db');
const { createApp } = require('../src/app');

describe('Livestock IIMS connector', function () {
  let app, db, ctx, session, iims;
  const S = () => ({ Authorization: 'Bearer ' + session });
  const mes = [];          // the stub MES register
  let validToken = null;
  let logins = 0;
  let mustChange = false;
  let pageSizes = [];

  const animal = (o) => Object.assign({ reg_id: null, species: 'Cattle', breed: 'Hanwoo', sex: 'F', birth_date: '2023-04-02',
    rfid: null, individual_no: 'X', visual_id: null, name: null, status: 'active', holding_unit: null }, o);

  before(async () => {
    await new Promise((resolve) => {
      iims = http.createServer((req, res) => {
        let b = '';
        req.on('data', (c) => { b += c; });
        req.on('end', () => {
          res.setHeader('Content-Type', 'application/json');
          const u = new URL(req.url, 'http://x');
          if (req.method === 'POST' && u.pathname === '/api/auth/login') {
            const j = JSON.parse(b);
            if (j.username !== 'abis-sync' || j.password !== 'Sync!Passw0rd') { res.statusCode = 401; return res.end('{"error":"Invalid username or password"}'); }
            logins++;
            validToken = 'tok' + logins;
            return res.end(JSON.stringify({ token: validToken, user: { username: 'abis-sync', must_change_password: mustChange } }));
          }
          if (req.headers.authorization !== 'Bearer ' + validToken) { res.statusCode = 401; return res.end('{"error":"Authentication required"}'); }
          if (u.pathname === '/api/mes/animals') {
            const size = Number(u.searchParams.get('pageSize'));
            const page = Number(u.searchParams.get('page'));
            pageSizes.push(size);
            return res.end(JSON.stringify({ total: mes.length, page, pageSize: size, rows: mes.slice((page - 1) * size, page * size) }));
          }
          res.statusCode = 404; res.end('{"error":"Not found"}');
        });
      }).listen(0, '127.0.0.1', resolve);
    });
    db = dbmod.open(':memory:', () => {});
    app = createApp(db, { log: () => {} });
    ctx = app.locals.ctx;
    let r = await request(app).post('/api/auth/login').send({ username: 'admin', password: process.env.ABIS_ADMIN_PASSWORD });
    session = r.body.token;
    await request(app).post('/api/auth/password').set(S())
      .send({ current_password: process.env.ABIS_ADMIN_PASSWORD, new_password: 'Iims12345678' }).expect(200);
    r = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'Iims12345678' });
    session = r.body.token;
  });
  after(() => iims.close());

  const run = async () => (await request(app).post('/api/integrations/iims/run').set(S()).expect(200)).body;

  it('stores settings without ever returning the password', async () => {
    const r = await request(app).patch('/api/integrations/iims').set(S())
      .send({ url: 'http://127.0.0.1:' + iims.address().port + '/', username: 'abis-sync', password: 'wrong', interval_minutes: 5 }).expect(200);
    assert.strictEqual(r.body.has_password, true);
    assert.ok(!('password' in r.body));
    const all = await request(app).get('/api/integrations').set(S()).expect(200);
    assert.ok(!JSON.stringify(all.body).includes('wrong'));
    await request(app).patch('/api/integrations/iims').set(S()).send({ species_map: { yak: 'unicorn' } }).expect(400);
    await request(app).patch('/api/integrations/iims').set(S()).send({ url: 'ftp://x' }).expect(400);
  });

  it('reports a failed IIMS sign-in', async () => {
    const r = await run();
    assert.strictEqual(r.ok, false);
    assert.ok(/sign-in failed/.test(r.error), r.error);
  });

  it('copies active MES animals, links an animal ABIS already has by RFID, and pages through the register', async () => {
    await request(app).patch('/api/integrations/iims').set(S()).send({ password: 'Sync!Passw0rd' }).expect(200);
    // Registered in ABIS first (e.g. from the Android app), same RFID as in MES.
    const pre = (await request(app).post('/api/animals').set(S()).send({ species: 'cattle', name: 'Field cow', rfid: '410000000000009' })).body;
    for (let i = 1; i <= 205; i++) mes.push(animal({ reg_id: '520000001_25_' + i, individual_no: 'N' + i }));
    mes.push(animal({ reg_id: '520000001_25_900', rfid: '410 000 000 000 009', sex: 'M', name: 'Bull' }));
    mes.push(animal({ reg_id: '520000001_24_7', status: 'sold' }));                 // left the herd: not created
    mes.push(animal({ reg_id: '520000001_24_8', species: 'Yak' }));                 // no ABIS species
    mes.push(animal({ reg_id: '520000001_24_9', species: 'Swine', sex: 'M', breed: 'Duroc' }));
    const r = await run();
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(r.seen, 209);
    assert.strictEqual(r.created, 206);
    assert.strictEqual(r.linked, 1);
    assert.strictEqual(r.skipped_inactive, 1);
    assert.deepStrictEqual(r.skipped_species, { Yak: 1 });
    assert.ok(pageSizes.every((s) => s <= 200));
    const bull = ctx.integration.lookup({ system: 'iims', external_id: '520000001_25_900' })[0];
    assert.strictEqual(bull.abis_id, pre.abis_id);                                   // linked, not duplicated
    assert.strictEqual(bull.sex, 'male');
    const pig = ctx.integration.lookup({ system: 'iims', external_id: '520000001_24_9' })[0];
    assert.strictEqual(pig.species, 'pig');
    assert.strictEqual(pig.breed, 'Duroc');
    const one = ctx.integration.lookup({ system: 'iims', external_id: '520000001_25_1' })[0];
    assert.strictEqual(one.date_of_birth, '2023-04-02');
    assert.strictEqual(one.ear_tag, 'N1');
  });

  it('is idempotent, follows status changes and retires merged records', async () => {
    let r = await run();
    assert.strictEqual(r.created + r.linked + r.updated, 0);
    assert.strictEqual(r.unchanged, 207);
    mes.find((a) => a.reg_id === '520000001_25_1').status = 'dead';
    mes.find((a) => a.reg_id === '520000001_25_2').status = 'merged';
    mes.find((a) => a.reg_id === '520000001_25_3').name = 'Renamed';
    r = await run();
    assert.strictEqual(r.updated, 3);
    assert.strictEqual(ctx.integration.lookup({ system: 'iims', external_id: '520000001_25_1' })[0].status, 'deceased');
    assert.strictEqual(ctx.integration.lookup({ system: 'iims', external_id: '520000001_25_2' })[0].status, 'inactive');
    assert.strictEqual(ctx.integration.lookup({ system: 'iims', external_id: '520000001_25_3' })[0].name, 'Renamed');
  });

  it('applies the species map and never changes species of a linked animal', async () => {
    await request(app).patch('/api/integrations/iims').set(S()).send({ species_map: { Yak: 'cattle' } }).expect(200);
    mes.find((a) => a.reg_id === '520000001_25_4').species = 'Goat'; // a register mistake must not move the biometrics
    const r = await run();
    assert.strictEqual(r.created, 1, JSON.stringify(r)); // the yak, now mapped
    assert.strictEqual(ctx.integration.lookup({ system: 'iims', external_id: '520000001_25_4' })[0].species, 'cattle');
  });

  it('signs in again when the IIMS session has expired', async () => {
    const before = logins;
    validToken = 'expired-elsewhere';
    const r = await run();
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(logins, before + 1);
  });

  it('reports RFID conflicts per animal and keeps going', async () => {
    mes.push(animal({ reg_id: '520000001_26_1', rfid: '410000000000009' })); // same tag as the bull
    const r = await run();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.errors.length, 1);
    assert.strictEqual(r.errors[0].reg_id, '520000001_26_1');
    assert.ok(/RFID/.test(r.errors[0].error));
  });

  it('explains an IIMS account that must change its password', async () => {
    mustChange = true;
    validToken = null;
    await request(app).patch('/api/integrations/iims').set(S()).send({ username: 'abis-sync' }).expect(200); // drops the cached token
    const r = await run();
    mustChange = false;
    assert.strictEqual(r.ok, false);
    assert.ok(/must change its password/.test(r.error), r.error);
  });

  it('feeds the ABIS change feed with the IIMS registration numbers', async () => {
    const f = ctx.integration.feed({ types: 'animal.linked', limit: 1000 });
    assert.ok(f.events.some((e) => e.data.system === 'iims' && e.data.external_id === '520000001_25_900'));
  });
});
