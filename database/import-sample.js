'use strict';
// Adds the virtual sample data from database/animal.sql to an existing ABIS database, keeping everything
// already in it (user accounts, settings, real animals).
//
//   node database/import-sample.js [target.sqlite] [script.sql]
//   (defaults: data/abis.sqlite and database/animal.sql)
//
// A backup copy of the target is written first (data/backups/before-sample-<time>.sqlite).
// It stops without changing anything if a sample ABIS ID, RFID, temp ID or camera name is already used.
// Rows are linked to the target's own species, farms and breeds by code/name, not by number.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const Database = require(path.join(ROOT, 'server', 'node_modules', 'better-sqlite3'));
const target = process.argv[2] || path.join(ROOT, 'data', 'abis.sqlite');
const sqlFile = process.argv[3] || path.join(__dirname, 'animal.sql');
if (!fs.existsSync(target)) { console.error('No database at ' + target); process.exit(1); }

(async () => {
  const src = new Database(':memory:');
  src.exec(fs.readFileSync(sqlFile, 'utf8'));
  const db = new Database(target);
  db.pragma('busy_timeout = 10000');
  db.pragma('foreign_keys = ON');

  // ---- refuse on any clash, before writing anything ----
  const clash = [];
  const has = (sql, v) => !!db.prepare(sql).get(v);
  src.prepare('SELECT abis_id, rfid FROM animals').all().forEach((a) => {
    if (has('SELECT 1 FROM animals WHERE abis_id = ?', a.abis_id)) clash.push('ABIS ID ' + a.abis_id);
    if (a.rfid && has('SELECT 1 FROM animals WHERE rfid = ?', a.rfid)) clash.push('RFID ' + a.rfid);
  });
  src.prepare('SELECT temp_id FROM unknown_animals').all().forEach((u) => {
    if (has('SELECT 1 FROM unknown_animals WHERE temp_id = ?', u.temp_id)) clash.push('temp ID ' + u.temp_id);
  });
  src.prepare('SELECT name FROM cameras').all().forEach((c) => {
    if (has('SELECT 1 FROM cameras WHERE name = ?', c.name)) clash.push('camera ' + c.name);
  });
  if (clash.length) {
    console.error('Not imported: already in the database: ' + clash.slice(0, 10).join(', ') + (clash.length > 10 ? ' …' : ''));
    process.exit(1);
  }

  // ---- backup ----
  const dir = path.join(path.dirname(target), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const backupFile = path.join(dir, 'before-sample-' + stamp + '.sqlite');
  await db.backup(backupFile);
  console.log('Backup: ' + backupFile);

  // ---- id maps by natural key ----
  const species = {}; // sample species id -> target species id
  src.prepare('SELECT id, code FROM species').all().forEach((s) => {
    const t = db.prepare('SELECT id FROM species WHERE code = ?').get(s.code);
    if (!t) throw new Error('Species ' + s.code + ' is missing in the target database.');
    species[s.id] = t.id;
  });
  const farms = {}, breeds = {}, cams = {}, animals = {}, unknowns = {}, events = {};
  const n = {};
  const count = (k) => { n[k] = (n[k] || 0) + 1; };
  const cols = (t) => src.prepare('PRAGMA table_info(' + t + ')').all().map((c) => c.name).filter((c) => c !== 'id');
  function insert(table, row, map) {
    const c = cols(table);
    const r = Object.assign({}, row, map);
    return db.prepare('INSERT INTO ' + table + ' (' + c.join(', ') + ') VALUES (' + c.map(() => '?').join(', ') + ')')
      .run(c.map((k) => (r[k] === undefined ? null : r[k]))).lastInsertRowid;
  }

  db.transaction(() => {
    src.prepare('SELECT * FROM farms').all().forEach((f) => {
      const t = db.prepare('SELECT id FROM farms WHERE code = ?').get(f.code);
      farms[f.id] = t ? t.id : (count('farms'), insert('farms', f));
    });
    src.prepare('SELECT * FROM breeds').all().forEach((b) => {
      const sid = species[b.species_id];
      const t = db.prepare('SELECT id FROM breeds WHERE species_id = ? AND name = ?').get(sid, b.name);
      breeds[b.id] = t ? t.id : (count('breeds'), insert('breeds', b, { species_id: sid }));
    });
    src.prepare('SELECT * FROM cameras').all().forEach((c) => {
      cams[c.id] = insert('cameras', c, { farm_id: c.farm_id && farms[c.farm_id] }); count('cameras');
    });
    const ref = (m, v) => (v == null ? null : m[v]);
    src.prepare('SELECT * FROM animals ORDER BY id').all().forEach((a) => {
      animals[a.id] = insert('animals', a, { species_id: species[a.species_id], breed_id: ref(breeds, a.breed_id), farm_id: ref(farms, a.farm_id),
        created_by: null }); count('animals');
    });
    src.prepare('SELECT * FROM unknown_animals ORDER BY id').all().forEach((u) => {
      unknowns[u.id] = insert('unknown_animals', u, { species_id: ref(species, u.species_id), camera_id: ref(cams, u.camera_id),
        resolved_animal_id: ref(animals, u.resolved_animal_id), resolved_by: null }); count('unknown animals');
    });
    src.prepare('SELECT * FROM identification_events ORDER BY id').all().forEach((e) => {
      let cand = e.candidates;
      try { cand = JSON.stringify(JSON.parse(e.candidates || '[]').map((c) => Object.assign({}, c, { animal_id: animals[c.animal_id] }))); } catch (er) { /* keep */ }
      events[e.id] = insert('identification_events', e, { camera_id: ref(cams, e.camera_id), species_id: ref(species, e.species_id), image_id: null,
        predicted_animal_id: ref(animals, e.predicted_animal_id), unknown_id: ref(unknowns, e.unknown_id), verified_animal_id: ref(animals, e.verified_animal_id),
        candidates: cand, verified_by: null, user_id: null }); count('identifications');
    });
    src.prepare('SELECT * FROM observations ORDER BY id').all().forEach((o) => {
      insert('observations', o, { animal_id: ref(animals, o.animal_id), unknown_id: ref(unknowns, o.unknown_id), event_id: ref(events, o.event_id),
        camera_id: ref(cams, o.camera_id), image_id: null }); count('sightings');
    });
    db.prepare("INSERT INTO audit_logs (user_id, action, entity, entity_id, details) VALUES (NULL, 'sample.import', 'database', NULL, ?)")
      .run(JSON.stringify(Object.assign({ source: path.basename(sqlFile) }, n)));
  })();

  const bad = db.pragma('foreign_key_check');
  db.close();
  src.close();
  console.log('Added: ' + Object.keys(n).map((k) => n[k] + ' ' + k).join(', '));
  if (bad.length) console.error('Warning: ' + bad.length + ' foreign key problem(s); restore the backup above if ABIS misbehaves.');
})().catch((e) => { console.error('Not imported: ' + e.message); process.exit(1); });
