'use strict';
// Generates database/animal.sql: the full ABIS SQLite schema plus VIRTUAL sample data.
//
//   node database/make-animal-sql.js            (run from the ABIS folder)
//
// The schema comes from the server's own migrations, so the file always matches what ABIS expects.
// The data is made up (fixed random seed, so the output is repeatable) and is marked as sample data:
//   * farm names and owners say "sample", camera names end in "(sample)"
//   * RFID numbers start with 999 (the ISO 11784 test-tag range); camera addresses are 192.0.2.x (documentation range)
//   * every event, unknown animal and observation uses model version "sample-virtual@1", so ABIS never
//     compares them with real photos, and Reports show them under that version
// It has no photos, no biometric vectors and no user accounts. ABIS creates the admin account on first start.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const dbmod = require(path.join(ROOT, 'server', 'src', 'db'));
const OUT = process.argv[2] || path.join(__dirname, 'animal.sql');
const MODEL = 'sample-virtual@1';
const TODAY = new Date(Date.UTC(2026, 11, 18, 12, 0, 0)); // fixed so the file is repeatable

// ---------- repeatable random numbers ----------
let seed = 20261218;
function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }
const pick = (a) => a[Math.floor(rnd() * a.length)];
const between = (a, b) => a + rnd() * (b - a);
const int = (a, b) => Math.floor(between(a, b + 1));
const two = (n) => (n < 10 ? '0' : '') + n;
function ts(d) { return d.getUTCFullYear() + '-' + two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate()) + ' ' + two(d.getUTCHours()) + ':' + two(d.getUTCMinutes()) + ':' + two(d.getUTCSeconds()); }
function day(d) { return ts(d).slice(0, 10); }
// n days before TODAY at hour h (random working hours if not given; today only up to 11:59 so nothing is in the future)
function daysAgo(n, h, m) {
  const d = new Date(TODAY.getTime() - n * 864e5);
  d.setUTCHours(h == null ? (n === 0 ? int(5, 11) : int(5, 18)) : h, m == null ? int(0, 59) : m, int(0, 59));
  return d;
}

const db = dbmod.open(':memory:', () => {});
const sp = {};
db.prepare('SELECT * FROM species').all().forEach((s) => { sp[s.code] = s; });

// ---------- farms ----------
db.prepare("UPDATE farms SET name = 'Main farm', created_at = ? WHERE code = 'FARM-001'").run(ts(daysAgo(700, 9, 0)));
db.prepare('UPDATE schema_migrations SET applied_at = ?').run(ts(daysAgo(700, 9, 0)));
const farmIns = db.prepare('INSERT INTO farms (code, name, location, created_at) VALUES (?, ?, ?, ?)');
const farms = [db.prepare("SELECT id FROM farms WHERE code = 'FARM-001'").get().id,
  farmIns.run('SMP-A', 'Green Valley (sample)', 'Sample district A', ts(daysAgo(600, 9, 0))).lastInsertRowid,
  farmIns.run('SMP-B', 'Hillside (sample)', 'Sample district B', ts(daysAgo(540, 9, 0))).lastInsertRowid];

// ---------- breeds ----------
const BREEDS = {
  cattle: ['Holstein Friesian', 'Jersey', 'Hanwoo', 'Angus', 'Simmental'], buffalo: ['Murrah', 'Nili-Ravi'],
  sheep: ['Merino', 'Suffolk', 'Dorper'], goat: ['Boer', 'Saanen', 'Nubian'], pig: ['Large White', 'Duroc', 'Landrace'],
  horse: ['Thoroughbred', 'Arabian', 'Jeju'], donkey: ['Standard donkey'], camel: ['Dromedary'], chicken: ['Leghorn', 'Rhode Island Red'],
  duck: ['Pekin'], goose: ['Embden'], turkey: ['Broad Breasted White'], rabbit: ['New Zealand White', 'Rex'],
};
const breedIds = {};
const brIns = db.prepare('INSERT INTO breeds (species_id, name) VALUES (?, ?)');
Object.keys(BREEDS).forEach((c) => { breedIds[c] = BREEDS[c].map((n) => brIns.run(sp[c].id, n).lastInsertRowid); });

// ---------- cameras ----------
const camIns = db.prepare(`INSERT INTO cameras (name, kind, source, location, farm_id, enabled, last_seen_at, health)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
const cams = [
  ['Barn A gate (sample)', 'rtsp', 'rtsp://192.0.2.11/stream1', 'Barn A', farms[0], 1, ts(daysAgo(0, 11, 40)), 'ok'],
  ['Milking parlour (sample)', 'rtsp', 'rtsp://192.0.2.12/stream1', 'Milking parlour', farms[0], 1, ts(daysAgo(0, 11, 52)), 'ok'],
  ['Feeding area (sample)', 'onvif', 'http://192.0.2.13/onvif/device_service', 'Feeding area', farms[1], 1, ts(daysAgo(1, 17, 5)), 'ok'],
  ['Hillside entrance (sample)', 'ip', 'http://192.0.2.14/video', 'Entrance', farms[2], 1, ts(daysAgo(3, 8, 15)), 'error'],
  ['Old pen camera (sample)', 'usb', '1', 'Pen 4', farms[0], 0, ts(daysAgo(41, 10, 0)), 'unknown'],
].map((c) => ({ id: camIns.run.apply(camIns, c).lastInsertRowid, location: c[3], enabled: c[5] }));
const liveCams = cams.filter((c) => c.enabled);

// ---------- animals ----------
const COUNTS = { cattle: 64, buffalo: 8, sheep: 18, goat: 16, pig: 14, horse: 10, donkey: 3, camel: 2, chicken: 8, duck: 4, goose: 2, turkey: 2, rabbit: 6 };
const AGE_YEARS = { cattle: [0.3, 9], buffalo: [0.5, 10], sheep: [0.3, 7], goat: [0.3, 8], pig: [0.2, 3], horse: [1, 18], donkey: [1, 15],
  camel: [2, 15], chicken: [0.2, 3], duck: [0.2, 4], goose: [0.3, 6], turkey: [0.2, 2], rabbit: [0.2, 5] };
const COLORS = { cattle: ['black and white', 'brown', 'red and white', 'black', 'fawn'], buffalo: ['black', 'dark grey'],
  sheep: ['white', 'white with black face', 'cream'], goat: ['white', 'brown and white', 'black', 'tan'], pig: ['pink', 'red-brown', 'white'],
  horse: ['bay', 'grey', 'chestnut', 'black'], donkey: ['grey', 'brown'], camel: ['tan'], chicken: ['white', 'red-brown'], duck: ['white'],
  goose: ['white'], turkey: ['white'], rabbit: ['white', 'grey', 'brown'] };
const NAMES = ['Daisy', 'Bella', 'Luna', 'Rosie', 'Molly', 'Clover', 'Buttercup', 'Hazel', 'Maple', 'Willow', 'Poppy', 'Ruby', 'Bonnie',
  'Duke', 'Max', 'Bruno', 'Oscar', 'Teddy', 'Biscuit', 'Pepper', 'Ginger', 'Coco', 'Honey', 'Misty', 'Storm', 'Shadow', 'Sunny',
  'Pearl', 'Olive', 'Fern', 'Ivy', 'Jasper', 'Milo', 'Rocky', 'Toffee', 'Snowy', 'Patch', 'Dot', 'Lily', 'Nala', 'Hope', 'Star'];
const OWNERS = ['Sample owner A', 'Sample owner B', 'Sample owner C', 'Sample cooperative'];
const anIns = db.prepare(`INSERT INTO animals (abis_id, name, species_id, breed_id, sex, date_of_birth, color, farm_id, owner_name,
  rfid, ear_tag, status, enrollment_status, registered_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'not_enrolled', ?, ?)`);
const animals = [];
let tagNo = 1;
Object.keys(COUNTS).forEach((code) => {
  const regs = [];
  for (let i = 0; i < COUNTS[code]; i++) regs.push(daysAgo(int(2, 560)));
  regs.sort((a, b) => a - b);
  const perYear = {};
  regs.forEach((reg) => {
    const y = reg.getUTCFullYear();
    perYear[y] = (perYear[y] || 0) + 1;
    const abis = code.slice(0, 3).toUpperCase() + '-' + y + '-' + String(perYear[y]).padStart(6, '0');
    const age = AGE_YEARS[code];
    const dob = rnd() < 0.85 ? day(new Date(TODAY.getTime() - between(age[0], age[1]) * 365.25 * 864e5)) : null;
    const status = rnd() < 0.9 ? 'active' : pick(['sold', 'inactive', 'deceased']);
    const isFlock = ['chicken', 'duck', 'goose', 'turkey'].indexOf(code) >= 0;
    const row = {
      abis_id: abis, name: !isFlock && rnd() < 0.7 ? pick(NAMES) : null, species: code, species_id: sp[code].id,
      breed_id: breedIds[code] && rnd() < 0.9 ? pick(breedIds[code]) : null, sex: rnd() < 0.08 ? 'unknown' : rnd() < 0.62 ? 'female' : 'male',
      dob, color: pick(COLORS[code]), farm: pick(farms), owner: pick(OWNERS),
      rfid: rnd() < 0.8 ? '999' + String(100000000000 + tagNo * 7919 + int(0, 7000)).slice(-12) : null,
      tag: 'SMP-' + String(tagNo).padStart(5, '0'), status, regDate: reg, reg: ts(reg), btype: sp[code].primary_biometric,
    };
    tagNo++;
    row.id = anIns.run(row.abis_id, row.name, row.species_id, row.breed_id, row.sex, row.dob, row.color, row.farm, row.owner,
      row.rfid, row.tag, row.status, row.reg, row.reg).lastInsertRowid;
    animals.push(row);
  });
});
const active = animals.filter((a) => a.status === 'active');

// ---------- unknown animals (vectors are placeholders under the sample model version) ----------
const unkIns = db.prepare(`INSERT INTO unknown_animals (temp_id, species_id, biometric_type, model_version, vector, sightings,
  first_seen_at, last_seen_at, camera_id, status) VALUES (?, ?, ?, ?, zeroblob(16), ?, ?, ?, ?, ?)`);
const unknowns = [];
const unkPerDay = {};
for (let i = 0; i < 14; i++) {
  const first = daysAgo(int(1, 28));
  const d = day(first).replace(/-/g, '');
  unkPerDay[d] = (unkPerDay[d] || 0) + 1;
  const code = pick(['cattle', 'cattle', 'cattle', 'goat', 'sheep', 'pig']);
  const status = i < 10 ? 'open' : 'dismissed';
  const cam = pick(liveCams);
  const u = { temp_id: 'UNK-' + d + '-' + String(unkPerDay[d]).padStart(4, '0'), species: code, cam: cam.id, location: cam.location,
    first, sightings: 0, btype: sp[code].primary_biometric };
  u.id = unkIns.run(u.temp_id, sp[code].id, u.btype, MODEL, 1, ts(first), ts(first), cam.id, status).lastInsertRowid;
  unknowns.push(u);
}

// ---------- identification events + the observations they create ----------
const evIns = db.prepare(`INSERT INTO identification_events (created_at, camera_id, species_id, biometric_type, model_version, result,
  predicted_animal_id, unknown_id, similarity, second_similarity, candidates, box, verification_status, verified_animal_id, verified_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const obIns = db.prepare(`INSERT INTO observations (animal_id, unknown_id, event_id, observed_at, camera_id, location, confidence,
  verification_status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const r3 = (x) => Math.round(x * 1000) / 1000;
const regular = active.filter((a) => ['cattle', 'goat', 'sheep', 'buffalo'].indexOf(a.species) >= 0);
const events = [];
for (let n = 0; n < 30; n++) {
  const perDay = Math.round(between(12, 26) * (n < 7 ? 1.25 : 1)) - (n % 7 === 6 ? 6 : 0);
  for (let k = 0; k < perDay; k++) events.push(daysAgo(n));
}
events.sort((a, b) => a - b);
let unkCursor = 0;
events.forEach((when) => {
  const t = ts(when);
  const cam = rnd() < 0.85 ? pick(liveCams) : null;
  const roll = rnd();
  const result = roll < 0.72 ? 'confirmed' : roll < 0.82 ? 'uncertain' : roll < 0.92 ? 'unknown' : 'rejected_image';
  const box = JSON.stringify([int(40, 300), int(30, 200), int(500, 900), int(380, 700)]);
  if (result === 'rejected_image') {
    evIns.run(t, cam && cam.id, null, 'body', MODEL, result, null, null, null, null, '[]', null, 'unverified', null, null);
    return;
  }
  if (result === 'unknown') {
    const seen = unknowns.filter((x) => x.first <= when);
    const u = seen.length ? seen[unkCursor++ % seen.length] : unknowns[0];
    if (when < u.first) u.first = when;
    const s = r3(between(0.45, 0.8));
    const near = pick(active.filter((a) => a.species === u.species).concat(active)).id;
    const vs = rnd() < 0.25 ? 'verified_new' : 'unverified';
    const id = evIns.run(t, u.cam, sp[u.species].id, u.btype, MODEL, result, null, u.id, s, r3(s - between(0.01, 0.1)),
      JSON.stringify([{ animal_id: near, similarity: s }]), box, vs, null, vs === 'unverified' ? null : t).lastInsertRowid;
    obIns.run(null, u.id, id, t, u.cam, u.location, s, vs === 'verified_new' ? 'verified' : 'unverified', null);
    u.sightings++;
    u.last = when;
    return;
  }
  // only animals already registered at that time
  const known = (list) => list.filter((x) => x.regDate <= when);
  const a = rnd() < 0.8 && known(regular).length ? pick(known(regular)) : pick(known(active).length ? known(active) : active);
  const s = result === 'confirmed' ? r3(between(0.925, 0.995)) : r3(between(0.83, 0.915));
  const second = r3(result === 'confirmed' ? between(0.35, s - 0.04) : between(s - 0.03, s - 0.005));
  const other = pick(known(active).filter((x) => x.id !== a.id).concat(active.filter((x) => x.id !== a.id)).slice(0, 40));
  const cands = [{ animal_id: a.id, similarity: s }, { animal_id: other.id, similarity: second },
    { animal_id: pick(active).id, similarity: r3(second - between(0.02, 0.2)) }];
  let vs = 'unverified', va = null;
  const v = rnd();
  if (result === 'confirmed' && v < 0.22) { vs = 'verified_correct'; va = a.id; }
  else if (result === 'confirmed' && v < 0.235) { vs = 'verified_wrong'; va = other.id; }
  else if (result === 'uncertain' && v < 0.5) { if (rnd() < 0.7) { vs = 'verified_correct'; va = a.id; } else { vs = 'verified_wrong'; va = other.id; } }
  const id = evIns.run(t, cam && cam.id, a.species_id, a.btype, MODEL, result, a.id, null, s, second, JSON.stringify(cands), box,
    vs, va, vs === 'unverified' ? null : t).lastInsertRowid;
  obIns.run(va || a.id, null, id, t, cam && cam.id, cam ? cam.location : 'photo upload', s, vs === 'unverified' ? 'unverified' : 'verified', null);
});
const unkUpd = db.prepare('UPDATE unknown_animals SET sightings = ?, first_seen_at = ?, last_seen_at = ? WHERE id = ?');
unknowns.forEach((u) => unkUpd.run(Math.max(1, u.sightings), ts(u.first), ts(u.last || u.first), u.id));
// Temp IDs carry the first-seen day (UNK-YYYYMMDD-nnnn, numbered per day), so set them once first_seen is final.
db.prepare("UPDATE unknown_animals SET temp_id = 'tmp-' || id").run();
const unkId = db.prepare('UPDATE unknown_animals SET temp_id = ? WHERE id = ?');
const perDay = {};
unknowns.slice().sort((x, y) => x.first - y.first).forEach((u) => {
  const d = day(u.first).replace(/-/g, '');
  perDay[d] = (perDay[d] || 0) + 1;
  unkId.run('UNK-' + d + '-' + String(perDay[d]).padStart(4, '0'), u.id);
});

// Manual sightings entered by hand (e.g. from the Android app).
for (let i = 0; i < 40; i++) {
  const a = pick(active);
  const ago = Math.min(int(0, 45), Math.floor((TODAY - a.regDate) / 864e5));
  obIns.run(a.id, null, null, ts(daysAgo(ago)), null, pick(['Pasture 1', 'Pasture 2', 'Barn A', 'Vet pen', 'Hillside field']),
    null, 'manual', pick(['Seen grazing (sample)', 'Moved to new pen (sample)', 'Health check done (sample)', 'Counted at gate (sample)']));
}

// Enrollment stays "not_enrolled": the sample has no photos, so these animals cannot be matched until real photos are enrolled.

// ---------- write the SQL file ----------
db.prepare('DELETE FROM integration_events').run(); // the change feed starts empty; triggers will fill it from now on
db.prepare("DELETE FROM sqlite_sequence WHERE name = 'integration_events'").run();
const SKIP = new Set(['users', 'sessions', 'audit_logs', 'integration_events', 'sqlite_sequence']);
function lit(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  if (Buffer.isBuffer(v)) return "X'" + v.toString('hex') + "'";
  return "'" + String(v).replace(/'/g, "''") + "'";
}
const objs = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all();
const tables = objs.filter((o) => o.type === 'table');
const counts = {};
const out = [];
out.push('-- animal.sql: ABIS database (SQLite) with VIRTUAL sample data.');
out.push('-- Generated by database/make-animal-sql.js on ' + day(TODAY) + ' (fixed seed; run it again for the same file).');
out.push('-- Everything in it is made up: "(sample)" names, RFID 999…, camera addresses 192.0.2.x, model version ' + MODEL + '.');
out.push('-- No photos, biometric vectors or user accounts. ABIS creates the admin account on first start.');
out.push('-- Build a database file from it:  node database/build-db.js database/animal.sql <folder>\\abis.sqlite');
out.push('');
out.push('PRAGMA foreign_keys=OFF;');
out.push('BEGIN TRANSACTION;');
tables.forEach((t) => {
  out.push(t.sql + ';');
  if (SKIP.has(t.name)) return;
  const rows = db.prepare('SELECT * FROM "' + t.name + '"').raw().all();
  counts[t.name] = rows.length;
  rows.forEach((r) => out.push('INSERT INTO "' + t.name + '" VALUES(' + r.map(lit).join(',') + ');'));
});
objs.filter((o) => o.type === 'index').forEach((o) => out.push(o.sql + ';'));
objs.filter((o) => o.type === 'trigger').forEach((o) => out.push(o.sql + ';'));
out.push('COMMIT;');
out.push('');
fs.writeFileSync(OUT, out.join('\n'));
db.close();
console.log('Wrote ' + OUT);
Object.keys(counts).filter((k) => counts[k]).forEach((k) => console.log('  ' + k.padEnd(22) + counts[k]));
