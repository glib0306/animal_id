'use strict';
// Builds an ABIS database file (SQLite) from an SQL script such as database/animal.sql.
//
//   node database/build-db.js database/animal.sql C:\path\to\folder\abis.sqlite
//
// It never overwrites: if the target file exists it stops. To try the sample with ABIS, build into an
// empty folder and start ABIS with ABIS_DATA_DIR set to that folder (or move your current
// data\abis.sqlite aside first, with ABIS stopped).
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const Database = require(path.join(ROOT, 'server', 'node_modules', 'better-sqlite3'));
const [sqlFile, outFile] = process.argv.slice(2);
if (!sqlFile || !outFile) {
  console.error('Usage: node database/build-db.js <script.sql> <new-database.sqlite>');
  process.exit(1);
}
if (fs.existsSync(outFile)) {
  console.error('Not overwriting existing ' + outFile + '. Move it aside or choose another name.');
  process.exit(1);
}
fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
const db = new Database(outFile);
try {
  db.exec(fs.readFileSync(sqlFile, 'utf8'));
  db.pragma('foreign_keys = ON');
  const bad = db.pragma('foreign_key_check');
  const ok = db.pragma('integrity_check', { simple: true });
  if (bad.length || ok !== 'ok') throw new Error('Check failed: ' + (bad.length ? bad.length + ' foreign key problem(s)' : ok));
  const n = (t) => db.prepare('SELECT COUNT(*) n FROM ' + t).get().n;
  console.log('Built ' + outFile + ': ' + n('animals') + ' animals, ' + n('identification_events') + ' identifications, ' +
    n('observations') + ' sightings, ' + n('unknown_animals') + ' unknown animals, ' + n('cameras') + ' cameras.');
  db.close();
} catch (e) {
  db.close();
  fs.unlinkSync(outFile);
  console.error(e.message);
  process.exit(1);
}
