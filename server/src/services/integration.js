'use strict';
// ERP and farm-system integration (SRS 13): API keys, external-id mapping, the change feed,
// RFID reads, signed webhooks and file-based exchange. Routes and timers call into this module.
//
// Ownership: ABIS owns identity (abis_id, biometrics, sightings). The ERP may maintain the
// master fields (name, sex, birth date, breed, farm, owner, tags, status) through upserts.
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const config = require('../config');
const { csv } = require('./reports');

const SCOPES = {
  'animals:read': 'Read animals, look up by tag or external id',
  'animals:write': 'Create and update animals, manage external-id links',
  'feed:read': 'Read the change feed',
  identify: 'Submit images for identification (camera systems)',
  'rfid:write': 'Submit RFID reader events',
};
const EVENT_TYPES = ['animal.created', 'animal.updated', 'animal.deleted', 'animal.linked', 'animal.unlinked',
  'identification.created', 'identification.verified', 'observation.created', 'observation.updated',
  'observation.deleted', 'unknown.resolved', 'rfid.unmatched'];

const SYSTEM_RE = /^[a-z][a-z0-9_.-]{0,31}$/;
const SEXES = ['male', 'female', 'unknown'];
const STATUSES = ['active', 'inactive', 'sold', 'deceased'];
const TEXT_FIELDS = ['name', 'color', 'owner_name', 'owner_contact', 'rfid', 'ear_tag'];
const WEBHOOK_BATCH = 50;
const WEBHOOK_TIMEOUT_MS = 10000;
const MAX_BACKOFF_MS = 10 * 60 * 1000;
const IMPORT_SETTLE_MS = 5000;   // a file must be unchanged this long before it is imported
const EXPORT_FEED_MAX = 10000;

function fail(status, message) { return Object.assign(new Error(message), { status }); }
const sqlTime = (ms) => new Date(ms === undefined ? Date.now() : ms).toISOString().replace('T', ' ').slice(0, 19);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const normTag = (t) => String(t).replace(/\s+/g, '').toUpperCase();

function cleanSystem(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!SYSTEM_RE.test(s)) throw fail(400, 'system must be 1-32 characters: lowercase letters, digits, _ . - (starting with a letter).');
  return s;
}
function cleanExternalId(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s || s.length > 64 || /[\u0000-\u001f\u007f]/.test(s)) throw fail(400, 'external_id must be 1-64 printable characters.');
  return s;
}

// Device or ERP time -> 'YYYY-MM-DD HH:MM:SS' UTC; null if missing, unparseable or more than a day ahead.
function utcTime(v) {
  if (!v) return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : String(v).replace(' ', 'T') + 'Z');
  if (isNaN(d.getTime()) || d.getTime() > Date.now() + 86400000) return null;
  return sqlTime(d.getTime());
}

// ---- CSV (RFC 4180: quotes, embedded commas/newlines, CRLF, BOM) ----
function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += c;
    } else if (c === '"' && field === '') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (q) throw new Error('Unterminated quoted field.');
  row.push(field);
  if (row.length > 1 || row[0] !== '') rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  return rows.slice(1).map((r, i) => {
    const o = { _line: i + 2 };
    // A blank cell means "leave unchanged"; it is dropped rather than clearing the field.
    head.forEach((h, j) => { if (h && r[j] !== undefined && r[j].trim() !== '') o[h] = r[j].trim(); });
    return o;
  });
}

function writeAtomic(file, data) {
  const tmp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + process.pid + '.tmp');
  fs.writeFileSync(tmp, data, { flag: 'w' });
  try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch (x) { /* ignore */ } throw e; }
}

function makeIntegration(ctx) {
  const { db, audit, gallery } = ctx;
  const log = ctx.log || console.log;

  // ---------------- API keys ----------------
  function createKey(name, scopes, userId) {
    name = String(name || '').trim();
    if (!name || name.length > 60) throw fail(400, 'Give the key a name (up to 60 characters).');
    if (!Array.isArray(scopes) || !scopes.length || scopes.some((s) => !SCOPES[s])) {
      throw fail(400, 'Choose one or more scopes: ' + Object.keys(SCOPES).join(', '));
    }
    const key = 'abis_' + crypto.randomBytes(24).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const id = db.prepare('INSERT INTO api_keys (name, key_prefix, key_hash, scopes, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(name, key.slice(0, 12), sha256(key), JSON.stringify(Array.from(new Set(scopes))), userId || null).lastInsertRowid;
    audit(userId, 'apikey.create', 'api_key', id, JSON.stringify({ name, scopes }));
    return { id, key, name, key_prefix: key.slice(0, 12), scopes };
  }

  const lastUsedWrite = new Map();
  function keyFromHeader(key) {
    if (typeof key !== 'string' || !key.startsWith('abis_') || key.length > 100) return null;
    const row = db.prepare('SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL').get(sha256(key));
    if (!row) return null;
    const now = Date.now();
    if (!lastUsedWrite.has(row.id) || now - lastUsedWrite.get(row.id) > 60000) { // at most one write a minute
      lastUsedWrite.set(row.id, now);
      db.prepare("UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?").run(row.id);
    }
    return { id: row.id, name: row.name, scopes: JSON.parse(row.scopes) };
  }

  function revokeKey(id, userId) {
    const r = db.prepare("UPDATE api_keys SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL").run(id);
    if (!r.changes) throw fail(404, 'Active key not found.');
    audit(userId, 'apikey.revoke', 'api_key', id);
  }

  function listKeys() {
    return db.prepare(`SELECT k.id, k.name, k.key_prefix, k.scopes, k.created_at, k.last_used_at, k.revoked_at,
      u.username created_by FROM api_keys k LEFT JOIN users u ON u.id = k.created_by ORDER BY k.revoked_at IS NOT NULL, k.id DESC`)
      .all().map((k) => Object.assign(k, { scopes: JSON.parse(k.scopes) }));
  }

  // Who made a change: a user session, an API key, or the file importer.
  function auditAs(actor, action, entity, entityId, details) {
    const d = Object.assign({ via: actor.via }, actor.key ? { key: actor.key } : {}, details || {});
    audit(actor.userId || null, action, entity, entityId, JSON.stringify(d));
  }

  // ---------------- animals ----------------
  const animalSql = `SELECT a.id, a.abis_id, a.name, s.code species, b.name breed, a.sex, a.date_of_birth, a.color,
    f.code farm, a.owner_name, a.owner_contact, a.rfid, a.ear_tag, a.status, a.enrollment_status, a.registered_at, a.updated_at
    FROM animals a JOIN species s ON s.id = a.species_id LEFT JOIN breeds b ON b.id = a.breed_id
    LEFT JOIN farms f ON f.id = a.farm_id`;

  function externalIds(animalIds) {
    const out = {};
    if (!animalIds.length) return out;
    for (let i = 0; i < animalIds.length; i += 500) {
      const part = animalIds.slice(i, i + 500);
      db.prepare(`SELECT animal_id, system, external_id FROM animal_external_ids WHERE animal_id IN (${part.map(() => '?').join(',')})`)
        .all(...part).forEach((r) => { (out[r.animal_id] = out[r.animal_id] || {})[r.system] = r.external_id; });
    }
    return out;
  }

  function withExternal(rows) {
    const ext = externalIds(rows.map((r) => r.id));
    rows.forEach((r) => { r.external_ids = ext[r.id] || {}; });
    return rows;
  }

  function animalOut(id) {
    const a = db.prepare(animalSql + ' WHERE a.id = ?').get(id);
    return a ? withExternal([a])[0] : null;
  }

  function animalByAbisId(abisId) {
    const a = db.prepare('SELECT id FROM animals WHERE abis_id = ?').get(String(abisId || ''));
    if (!a) throw fail(404, 'Animal not found: ' + abisId);
    return animalOut(a.id);
  }

  function listAnimals(q) {
    const where = [];
    const args = [];
    if (q.updated_since) {
      const t = utcTime(q.updated_since);
      if (!t) throw fail(400, 'updated_since must be a date-time.');
      where.push('(a.updated_at >= ? OR a.registered_at >= ?)'); args.push(t, t);
    }
    if (q.species) { where.push('s.code = ?'); args.push(q.species); }
    if (q.status) { where.push('a.status = ?'); args.push(q.status); }
    const after = parseInt(q.after_id || '0', 10) || 0;
    where.push('a.id > ?'); args.push(after);
    const limit = Math.min(Math.max(parseInt(q.limit || '500', 10) || 500, 1), 1000);
    const rows = withExternal(db.prepare(`${animalSql} WHERE ${where.join(' AND ')} ORDER BY a.id LIMIT ?`).all(...args, limit));
    return { rows, next_after_id: rows.length ? rows[rows.length - 1].id : after, has_more: rows.length === limit };
  }

  function lookup(q) {
    let rows;
    if (q.abis_id) rows = db.prepare(animalSql + ' WHERE a.abis_id = ?').all(q.abis_id);
    else if (q.rfid) rows = db.prepare(animalSql + " WHERE REPLACE(UPPER(a.rfid), ' ', '') = ?").all(normTag(q.rfid));
    else if (q.ear_tag) {
      rows = db.prepare(animalSql + ' WHERE a.ear_tag = ?' + (q.species ? ' AND s.code = ?' : ''))
        .all(...[q.ear_tag].concat(q.species ? [q.species] : []));
    } else if (q.external_id) {
      rows = db.prepare(animalSql + ' JOIN animal_external_ids x ON x.animal_id = a.id WHERE x.system = ? AND x.external_id = ?')
        .all(cleanSystem(q.system || 'erp'), String(q.external_id));
    } else throw fail(400, 'Give one of abis_id, rfid, ear_tag or external_id (with system).');
    return withExternal(rows);
  }

  // Validate ERP-supplied master fields. undefined = leave unchanged, null = clear.
  function cleanFields(b) {
    const o = {};
    for (const f of TEXT_FIELDS) {
      if (b[f] === undefined) continue;
      if (b[f] === null || String(b[f]).trim() === '') { o[f] = null; continue; }
      const s = String(b[f]).trim();
      if (s.length > 200) throw fail(400, f + ' is longer than 200 characters.');
      o[f] = s;
    }
    if (b.sex !== undefined) {
      const s = b.sex === null ? null : String(b.sex).trim().toLowerCase();
      const m = { m: 'male', f: 'female', u: 'unknown' }[s] || s;
      if (m !== null && SEXES.indexOf(m) < 0) throw fail(400, 'sex must be male, female or unknown.');
      o.sex = m;
    }
    if (b.status !== undefined) {
      const s = b.status === null ? 'active' : String(b.status).trim().toLowerCase();
      if (STATUSES.indexOf(s) < 0) throw fail(400, 'status must be one of ' + STATUSES.join(', ') + '.');
      o.status = s;
    }
    if (b.date_of_birth !== undefined) {
      const d = b.date_of_birth === null ? null : String(b.date_of_birth).trim();
      if (d !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d + 'T00:00:00Z')))) {
        throw fail(400, 'date_of_birth must be YYYY-MM-DD.');
      }
      o.date_of_birth = d;
    }
    return o;
  }

  function nextAbisId(sp) {
    const prefix = sp.code.slice(0, 3).toUpperCase() + '-' + new Date().getUTCFullYear() + '-';
    const last = db.prepare('SELECT abis_id FROM animals WHERE abis_id LIKE ? ORDER BY abis_id DESC LIMIT 1').get(prefix + '%');
    return prefix + String(last ? parseInt(last.abis_id.slice(prefix.length), 10) + 1 : 1).padStart(6, '0');
  }

  function link(animalId, system, externalId) {
    const owner = db.prepare('SELECT animal_id FROM animal_external_ids WHERE system = ? AND external_id = ?').get(system, externalId);
    if (owner && owner.animal_id !== animalId) {
      const o = db.prepare('SELECT abis_id FROM animals WHERE id = ?').get(owner.animal_id);
      throw fail(409, system + ' id ' + externalId + ' is already linked to ' + o.abis_id + '.');
    }
    if (owner) return false;
    const cur = db.prepare('SELECT external_id FROM animal_external_ids WHERE animal_id = ? AND system = ?').get(animalId, system);
    if (cur) {
      const o = db.prepare('SELECT abis_id FROM animals WHERE id = ?').get(animalId);
      throw fail(409, o.abis_id + ' is already linked to ' + system + ' id ' + cur.external_id + '. Unlink it first.');
    }
    db.prepare('INSERT INTO animal_external_ids (animal_id, system, external_id) VALUES (?, ?, ?)').run(animalId, system, externalId);
    return true;
  }

  /**
   * Create or update an animal keyed by the ERP's id. Matching order:
   *   1. existing link (system, external_id)   2. abis_id   3. rfid   4. ear_tag (unique within species)
   *   5. otherwise create (species required).
   * Returns { action: created | linked | updated | unchanged, animal }.
   * opts.matchEarTag = false skips step 4 (for sources whose tag numbers are not unique, such as IIMS individual numbers).
   */
  function upsertAnimal(system, externalId, body, actor, opts) {
    const matchEarTag = !opts || opts.matchEarTag !== false;
    system = cleanSystem(system);
    externalId = cleanExternalId(externalId);
    body = body || {};
    const fields = cleanFields(body);
    let speciesRow = null;
    if (body.species !== undefined && body.species !== null && body.species !== '') {
      speciesRow = db.prepare('SELECT * FROM species WHERE code = ? AND active = 1').get(String(body.species).trim().toLowerCase());
      if (!speciesRow) throw fail(400, 'Unknown species: ' + body.species);
    }

    const result = db.transaction(() => {
      let animal = null;
      let matchedBy = null;
      const linked = db.prepare('SELECT animal_id FROM animal_external_ids WHERE system = ? AND external_id = ?').get(system, externalId);
      if (linked) { animal = db.prepare('SELECT * FROM animals WHERE id = ?').get(linked.animal_id); matchedBy = 'link'; }
      if (body.abis_id) {
        const byAbis = db.prepare('SELECT * FROM animals WHERE abis_id = ?').get(String(body.abis_id));
        if (!byAbis) throw fail(404, 'Animal not found: ' + body.abis_id);
        if (animal && animal.id !== byAbis.id) throw fail(409, system + ' id ' + externalId + ' is linked to ' + animal.abis_id + ', not ' + body.abis_id + '.');
        if (!animal) { animal = byAbis; matchedBy = 'abis_id'; }
      }
      if (!animal && fields.rfid) {
        animal = db.prepare("SELECT * FROM animals WHERE REPLACE(UPPER(rfid), ' ', '') = ?").get(normTag(fields.rfid)) || null;
        if (animal) matchedBy = 'rfid';
      }
      if (!animal && matchEarTag && fields.ear_tag && speciesRow) {
        const m = db.prepare('SELECT * FROM animals WHERE ear_tag = ? AND species_id = ?').all(fields.ear_tag, speciesRow.id);
        if (m.length === 1) { animal = m[0]; matchedBy = 'ear_tag'; }
      }

      const resolved = resolveRefs(body, animal ? animal.species_id : speciesRow && speciesRow.id);
      Object.assign(fields, resolved);
      if (fields.rfid) {
        // Tags are compared without spaces or case: "982 000 123" and "982000123" are the same tag.
        const other = db.prepare("SELECT abis_id FROM animals WHERE REPLACE(UPPER(rfid), ' ', '') = ? AND id != ?")
          .get(normTag(fields.rfid), animal ? animal.id : -1);
        if (other) throw fail(409, 'RFID ' + fields.rfid + ' belongs to another animal (' + other.abis_id + ').');
        if (animal && animal.rfid && normTag(animal.rfid) === normTag(fields.rfid)) delete fields.rfid; // formatting only
      }

      if (!animal) {
        if (!speciesRow) throw fail(400, 'species is required to create a new animal.');
        const cols = Object.keys(fields).filter((c) => fields[c] !== undefined);
        const id = db.prepare(`INSERT INTO animals (abis_id, species_id${cols.map((c) => ', ' + c).join('')})
          VALUES (?, ?${cols.map(() => ', ?').join('')})`).run(nextAbisId(speciesRow), speciesRow.id, ...cols.map((c) => fields[c])).lastInsertRowid;
        link(id, system, externalId);
        return { action: 'created', id };
      }

      if (speciesRow && speciesRow.id !== animal.species_id) {
        throw fail(409, animal.abis_id + ' is registered as a different species. Species is owned by ABIS and cannot be changed by an import.');
      }
      let didLink = false;
      if (matchedBy !== 'link') {
        try { didLink = link(animal.id, system, externalId); } catch (e) {
          if (e.status === 409 && matchedBy === 'rfid') {
            throw fail(409, 'RFID ' + fields.rfid + ' belongs to ' + animal.abis_id + ', which is already linked to another ' + system + ' id. Check for a duplicate tag.');
          }
          throw e;
        }
      }
      const changed = Object.keys(fields).filter((c) => fields[c] !== undefined && fields[c] !== animal[c]);
      if (changed.length) {
        db.prepare(`UPDATE animals SET ${changed.map((c) => c + ' = ?').join(', ')}, updated_at = datetime('now') WHERE id = ?`)
          .run(...changed.map((c) => fields[c]), animal.id);
      }
      return { action: didLink ? 'linked' : changed.length ? 'updated' : 'unchanged', id: animal.id, changed, matchedBy };
    });

    let r;
    try { r = result(); } catch (e) {
      if (/UNIQUE constraint failed: animals\.rfid/.test(e.message)) throw fail(409, 'RFID ' + fields.rfid + ' belongs to another animal.');
      throw e;
    }
    if (r.action !== 'unchanged') {
      gallery.invalidate(); // status changes affect which animals are searchable
      auditAs(actor, 'integration.animal.' + r.action, 'animal', r.id,
        { system, external_id: externalId, matched_by: r.matchedBy, changed: r.changed });
    }
    return { action: r.action, animal: animalOut(r.id) };
  }

  // breed (name) and farm (code) -> ids. Unknown breeds are created; unknown farms are an error.
  function resolveRefs(body, speciesId) {
    const o = {};
    if (body.breed !== undefined) {
      if (body.breed === null || String(body.breed).trim() === '') o.breed_id = null;
      else {
        if (!speciesId) throw fail(400, 'species is needed to set a breed.');
        const name = String(body.breed).trim().slice(0, 80);
        db.prepare('INSERT OR IGNORE INTO breeds (species_id, name) VALUES (?, ?)').run(speciesId, name);
        o.breed_id = db.prepare('SELECT id FROM breeds WHERE species_id = ? AND name = ?').get(speciesId, name).id;
      }
    }
    if (body.farm !== undefined) {
      if (body.farm === null || String(body.farm).trim() === '') o.farm_id = null;
      else {
        const f = db.prepare('SELECT id FROM farms WHERE code = ?').get(String(body.farm).trim());
        if (!f) throw fail(400, 'Unknown farm code: ' + body.farm + '. Create the farm in ABIS first.');
        o.farm_id = f.id;
      }
    }
    return o;
  }

  function setLink(abisId, system, externalId, actor) {
    system = cleanSystem(system);
    externalId = cleanExternalId(externalId);
    const a = animalByAbisId(abisId);
    db.transaction(() => {
      const cur = db.prepare('SELECT external_id FROM animal_external_ids WHERE animal_id = ? AND system = ?').get(a.id, system);
      if (cur && cur.external_id === externalId) return;
      const owner = db.prepare('SELECT animal_id FROM animal_external_ids WHERE system = ? AND external_id = ?').get(system, externalId);
      if (owner) throw fail(409, system + ' id ' + externalId + ' is already linked to another animal.');
      if (cur) db.prepare('UPDATE animal_external_ids SET external_id = ? WHERE animal_id = ? AND system = ?').run(externalId, a.id, system);
      else db.prepare('INSERT INTO animal_external_ids (animal_id, system, external_id) VALUES (?, ?, ?)').run(a.id, system, externalId);
    })();
    auditAs(actor, 'integration.link', 'animal', a.id, { system, external_id: externalId });
    return animalOut(a.id);
  }

  function removeLink(abisId, system, actor) {
    system = cleanSystem(system);
    const a = animalByAbisId(abisId);
    const r = db.prepare('DELETE FROM animal_external_ids WHERE animal_id = ? AND system = ?').run(a.id, system);
    if (!r.changes) throw fail(404, a.abis_id + ' has no ' + system + ' link.');
    auditAs(actor, 'integration.unlink', 'animal', a.id, { system });
    return animalOut(a.id);
  }

  // ---------------- change feed ----------------
  function latestSeq() {
    return db.prepare('SELECT COALESCE(MAX(seq), 0) n FROM integration_events').get().n;
  }

  function readEvents(after, limit, types) {
    const args = [after];
    let typeSql = '';
    if (types && types.length) { typeSql = ` AND type IN (${types.map(() => '?').join(',')})`; args.push(...types); }
    const rows = db.prepare(`SELECT * FROM integration_events WHERE seq > ?${typeSql} ORDER BY seq LIMIT ?`).all(...args, limit);
    // Add the animal's current external ids so the ERP can file the event under its own id.
    const ids = [];
    const parsed = rows.map((r) => {
      const d = JSON.parse(r.payload);
      const aid = r.entity === 'animal' ? r.entity_id : d.animal_id;
      if (aid && !d.external_ids) ids.push(aid);
      return { r, d, aid };
    });
    const ext = externalIds(Array.from(new Set(ids)));
    return parsed.map(({ r, d, aid }) => {
      if (!d.external_ids) d.external_ids = aid ? ext[aid] || {} : {};
      return { seq: r.seq, type: r.type, entity: r.entity, entity_id: r.entity_id, created_at: r.created_at, data: d };
    });
  }

  function parseTypes(t) {
    if (!t) return null;
    const list = (Array.isArray(t) ? t : String(t).split(',')).map((x) => String(x).trim()).filter(Boolean);
    const bad = list.filter((x) => EVENT_TYPES.indexOf(x) < 0);
    if (bad.length) throw fail(400, 'Unknown event type: ' + bad.join(', '));
    return list.length ? list : null;
  }

  function feed(q) {
    const after = Math.max(parseInt(q.after || '0', 10) || 0, 0);
    const limit = Math.min(Math.max(parseInt(q.limit || '200', 10) || 200, 1), 1000);
    const types = parseTypes(q.types);
    const events = readEvents(after, limit, types);
    return { events, next_after: events.length ? events[events.length - 1].seq : after,
      has_more: events.length === limit, latest_seq: latestSeq() };
  }

  // ---------------- RFID reads ----------------
  function rfidReads(reads, actor) {
    if (!Array.isArray(reads) || !reads.length) throw fail(400, 'Send {"reads": [{"tag": "...", "read_at": "...", "reader": "..."}]}.');
    if (reads.length > 500) throw fail(400, 'At most 500 reads per request.');
    const out = { received: reads.length, recorded: 0, duplicates: 0, unmatched: 0, invalid: 0, results: [] };
    const findTag = db.prepare("SELECT id, abis_id FROM animals WHERE REPLACE(UPPER(rfid), ' ', '') = ?");
    db.transaction(() => {
      for (const rd of reads) {
        const tag = rd && rd.tag != null ? normTag(rd.tag) : '';
        if (!tag || tag.length > 64) { out.invalid++; out.results.push({ tag: rd && rd.tag, status: 'invalid', reason: 'tag missing or too long' }); continue; }
        const readAt = utcTime(rd.read_at) || sqlTime();
        const reader = rd.reader ? String(rd.reader).slice(0, 60) : null;
        const location = rd.location ? String(rd.location).slice(0, 120) : null;
        // Same reader + tag + time = same read, so a resent batch is not recorded twice.
        const ref = typeof rd.read_id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(rd.read_id) ? rd.read_id
          : 'rfid-' + sha256([reader, tag, readAt].join('|')).slice(0, 40);
        const a = findTag.get(tag);
        if (!a) {
          const seen = db.prepare(`SELECT 1 FROM integration_events WHERE type = 'rfid.unmatched' AND created_at >= datetime('now', '-7 days')
            AND json_extract(payload, '$.read_ref') = ?`).get(ref);
          if (!seen) {
            db.prepare("INSERT INTO integration_events (type, entity, payload) VALUES ('rfid.unmatched', 'rfid', ?)")
              .run(JSON.stringify({ tag, read_at: readAt, reader, location, read_ref: ref }));
          }
          out.unmatched++; out.results.push({ tag, status: 'unmatched' });
          continue;
        }
        const prev = db.prepare('SELECT id FROM observations WHERE client_ref = ?').get(ref);
        if (prev) { out.duplicates++; out.results.push({ tag, status: 'duplicate', abis_id: a.abis_id, observation_id: prev.id }); continue; }
        const id = db.prepare(`INSERT INTO observations (animal_id, observed_at, location, notes, verification_status, client_ref)
          VALUES (?, ?, ?, ?, 'rfid', ?)`).run(a.id, readAt, location, reader ? 'RFID reader ' + reader : 'RFID read', ref).lastInsertRowid;
        out.recorded++; out.results.push({ tag, status: 'recorded', abis_id: a.abis_id, observation_id: id });
      }
    })();
    if (out.recorded) auditAs(actor, 'integration.rfid', 'observation', null, { recorded: out.recorded, unmatched: out.unmatched });
    return out;
  }

  // ---------------- webhooks ----------------
  function cleanUrl(u) {
    let p;
    try { p = new URL(String(u || '')); } catch (e) { throw fail(400, 'Enter a valid http:// or https:// URL.'); }
    if (p.protocol !== 'http:' && p.protocol !== 'https:') throw fail(400, 'Webhook URL must be http:// or https://.');
    return p.toString();
  }

  function createWebhook(b, userId) {
    const name = String(b.name || '').trim();
    if (!name || name.length > 60) throw fail(400, 'Give the webhook a name (up to 60 characters).');
    const url = cleanUrl(b.url);
    const types = parseTypes(b.event_types);
    const secret = crypto.randomBytes(32).toString('hex');
    // Start from now by default; 'beginning' replays the whole retained feed.
    const cursor = b.start === 'beginning' ? 0 : latestSeq();
    let id;
    try {
      id = db.prepare(`INSERT INTO webhooks (name, url, secret, event_types, cursor_seq, created_by) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(name, url, secret, types ? JSON.stringify(types) : null, cursor, userId || null).lastInsertRowid;
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw fail(409, 'A webhook with that name exists.');
      throw e;
    }
    audit(userId, 'webhook.create', 'webhook', id, JSON.stringify({ name, url: maskUrl(url), types }));
    return Object.assign(webhookOut(id), { secret });
  }

  function maskUrl(u) { return u ? String(u).replace(/\/\/([^:/@]+):([^@]+)@/, '//$1:****@') : u; }

  function webhookOut(id) {
    const w = db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id);
    if (!w) return null;
    const out = Object.assign({}, w, { url: maskUrl(w.url), event_types: w.event_types ? JSON.parse(w.event_types) : null,
      enabled: !!w.enabled, pending: db.prepare('SELECT COUNT(*) n FROM integration_events WHERE seq > ?').get(w.cursor_seq).n });
    delete out.secret;
    return out;
  }

  function listWebhooks() {
    return db.prepare('SELECT id FROM webhooks ORDER BY id').all().map((w) => webhookOut(w.id));
  }

  function updateWebhook(id, b, userId) {
    const w = db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id);
    if (!w) throw fail(404, 'Webhook not found.');
    const upd = {};
    if (b.url !== undefined) upd.url = cleanUrl(b.url);
    if (b.enabled !== undefined) upd.enabled = b.enabled ? 1 : 0;
    if (b.event_types !== undefined) { const t = parseTypes(b.event_types); upd.event_types = t ? JSON.stringify(t) : null; }
    if (b.cursor_seq !== undefined) {
      const c = Number(b.cursor_seq);
      if (!Number.isInteger(c) || c < 0 || c > latestSeq()) throw fail(400, 'cursor_seq must be between 0 and ' + latestSeq() + '.');
      upd.cursor_seq = c;
    }
    if (b.enabled || b.cursor_seq !== undefined || b.url !== undefined) { upd.failures = 0; upd.next_attempt_at = null; }
    const cols = Object.keys(upd);
    if (cols.length) db.prepare(`UPDATE webhooks SET ${cols.map((c) => c + ' = ?').join(', ')} WHERE id = ?`).run(...cols.map((c) => upd[c]), id);
    audit(userId, 'webhook.update', 'webhook', id, JSON.stringify(Object.assign({}, upd, upd.url ? { url: maskUrl(upd.url) } : {})));
    return webhookOut(id);
  }

  function deleteWebhook(id, userId) {
    if (!db.prepare('DELETE FROM webhooks WHERE id = ?').run(id).changes) throw fail(404, 'Webhook not found.');
    audit(userId, 'webhook.delete', 'webhook', id);
  }

  function sign(secret, timestamp, body) {
    return 'sha256=' + crypto.createHmac('sha256', secret).update(timestamp + '.' + body).digest('hex');
  }

  function post(url, body, headers) {
    return new Promise((resolve) => {
      const u = new URL(url);
      const mod = u.protocol === 'https:' ? https : http;
      const req = mod.request(u, { method: 'POST', timeout: WEBHOOK_TIMEOUT_MS,
        headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
          'User-Agent': 'ABIS-webhook/1' }, headers) }, (res) => {
        res.resume(); // drain; the body is not used
        res.on('end', () => resolve({ status: res.statusCode }));
        res.on('error', (e) => resolve({ error: e.message }));
      });
      req.on('timeout', () => req.destroy(new Error('timed out after ' + WEBHOOK_TIMEOUT_MS / 1000 + ' s')));
      req.on('error', (e) => resolve({ error: e.message }));
      req.end(body);
    });
  }

  /** Deliver the next batch to one webhook. Returns 'idle' | 'sent' | 'failed'. */
  async function deliverOnce(id) {
    const w = db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id);
    if (!w || !w.enabled) return 'idle';
    const batch = readEvents(w.cursor_seq, WEBHOOK_BATCH, null);
    if (!batch.length) return 'idle';
    const last = batch[batch.length - 1].seq;
    const types = w.event_types ? JSON.parse(w.event_types) : null;
    const events = types ? batch.filter((e) => types.indexOf(e.type) >= 0) : batch;
    if (!events.length) { // nothing this hook subscribes to: skip past
      db.prepare('UPDATE webhooks SET cursor_seq = ? WHERE id = ? AND cursor_seq = ?').run(last, w.id, w.cursor_seq);
      return 'sent';
    }
    const body = JSON.stringify({ webhook: w.name, first_seq: events[0].seq, last_seq: last, events });
    const ts = String(Math.floor(Date.now() / 1000));
    const res = await post(w.url, body, { 'X-ABIS-Timestamp': ts, 'X-ABIS-Signature': sign(w.secret, ts, body),
      'X-ABIS-Delivery': w.id + '-' + events[0].seq + '-' + last });
    if (res.status >= 200 && res.status < 300) {
      // Only advance if nobody moved the cursor meanwhile (e.g. an admin replay).
      db.prepare(`UPDATE webhooks SET cursor_seq = ?, failures = 0, next_attempt_at = NULL, last_attempt_at = datetime('now'),
        last_status = ?, last_error = NULL WHERE id = ? AND cursor_seq = ?`).run(last, String(res.status), w.id, w.cursor_seq);
      return 'sent';
    }
    const failures = w.failures + 1;
    const wait = Math.min(MAX_BACKOFF_MS, 5000 * Math.pow(2, Math.min(failures - 1, 10)));
    const error = res.error || 'HTTP ' + res.status;
    db.prepare(`UPDATE webhooks SET failures = ?, next_attempt_at = ?, last_attempt_at = datetime('now'), last_status = ?,
      last_error = ? WHERE id = ?`).run(failures, sqlTime(Date.now() + wait), res.status ? String(res.status) : 'error', error.slice(0, 300), w.id);
    if (failures === 1 || failures % 10 === 0) log('Webhook "' + w.name + '" delivery failed (' + failures + 'x): ' + error);
    return 'failed';
  }

  let webhookBusy = false;
  async function webhookTick() {
    if (webhookBusy) return;
    webhookBusy = true;
    try {
      const due = db.prepare(`SELECT id FROM webhooks WHERE enabled = 1 AND (next_attempt_at IS NULL OR next_attempt_at <= ?)`).all(sqlTime());
      for (const w of due) {
        for (let i = 0; i < 20; i++) { // up to 1000 events per hook per tick
          if (await deliverOnce(w.id) !== 'sent') break;
        }
      }
    } catch (e) { log('Webhook worker error: ' + (e.stack || e.message)); } finally { webhookBusy = false; }
  }

  // ---------------- file exchange ----------------
  const exchangeDirs = () => {
    const root = config.EXCHANGE_DIR;
    return { root, import: path.join(root, 'import'), processed: path.join(root, 'import', 'processed'),
      failed: path.join(root, 'import', 'failed'), export: path.join(root, 'export') };
  };
  const EXCHANGE_DEFAULTS = { import_enabled: false, export_enabled: false, export_interval_minutes: 15, export_cursor: null,
    default_system: 'erp', retention_days: 365 };

  function exchangeSettings() {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'integration.exchange'").get();
    return Object.assign({}, EXCHANGE_DEFAULTS, row ? JSON.parse(row.value) : {});
  }
  function saveExchange(s) {
    db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES ('integration.exchange', ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(JSON.stringify(s));
  }
  function updateExchange(b, userId) {
    const s = exchangeSettings();
    if (b.import_enabled !== undefined) s.import_enabled = !!b.import_enabled;
    if (b.export_enabled !== undefined) {
      s.export_enabled = !!b.export_enabled;
      if (s.export_enabled && s.export_cursor === null) s.export_cursor = latestSeq(); // first export starts from now
    }
    if (b.export_interval_minutes !== undefined) {
      const n = Number(b.export_interval_minutes);
      if (!Number.isInteger(n) || n < 1 || n > 1440) throw fail(400, 'Export interval must be 1-1440 minutes.');
      s.export_interval_minutes = n;
    }
    if (b.default_system !== undefined) s.default_system = cleanSystem(b.default_system);
    if (b.retention_days !== undefined) {
      const n = Number(b.retention_days);
      if (!Number.isInteger(n) || n < 30 || n > 3650) throw fail(400, 'Feed retention must be 30-3650 days.');
      s.retention_days = n;
    }
    saveExchange(s);
    audit(userId, 'integration.exchange.update', 'setting', 'integration.exchange', JSON.stringify(b));
    return exchangeStatus();
  }
  function exchangeStatus() {
    const d = exchangeDirs();
    return Object.assign(exchangeSettings(), { dirs: d, latest_seq: latestSeq() });
  }

  function parseImportFile(name, text) {
    if (/\.json$/i.test(name)) {
      const j = JSON.parse(text.replace(/^﻿/, ''));
      const list = Array.isArray(j) ? j : j && Array.isArray(j.animals) ? j.animals : null;
      if (!list) throw new Error('JSON must be an array of animals or {"animals": [...]}.');
      return list.map((o, i) => Object.assign({ _line: i + 1 }, o));
    }
    return parseCsv(text);
  }

  /** Import every settled *.csv / *.json in the import folder. */
  function importOnce(actor) {
    const d = exchangeDirs();
    [d.import, d.processed, d.failed].forEach((p) => fs.mkdirSync(p, { recursive: true }));
    const s = exchangeSettings();
    const reports = [];
    const files = fs.readdirSync(d.import).filter((f) => /\.(csv|json)$/i.test(f) && !f.startsWith('.')).sort();
    for (const f of files) {
      const full = path.join(d.import, f);
      let st;
      try { st = fs.statSync(full); } catch (e) { continue; }
      if (!st.isFile() || Date.now() - st.mtimeMs < IMPORT_SETTLE_MS) continue; // still being written
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
      const report = { file: f, started_at: new Date().toISOString(), rows: 0, created: 0, linked: 0, updated: 0,
        unchanged: 0, errors: [] };
      let target = d.processed;
      try {
        const rows = parseImportFile(f, fs.readFileSync(full, 'utf8'));
        report.rows = rows.length;
        for (const row of rows) {
          try {
            const ext = row.external_id;
            if (ext === undefined || ext === null || ext === '') throw fail(400, 'external_id is missing.');
            const body = Object.assign({}, row);
            delete body._line; delete body.external_id; delete body.system;
            const r = upsertAnimal(row.system || s.default_system, ext, body, actor);
            report[r.action]++;
          } catch (e) {
            if (!e.status) throw e; // database or programming error: stop and retry the file later
            report.errors.push({ line: row._line, external_id: row.external_id, error: e.message });
          }
        }
      } catch (e) {
        if (e.code === 'SQLITE_BUSY' || e.code === 'EBUSY' || e.code === 'EPERM') { log('Import of ' + f + ' postponed: ' + e.message); continue; }
        report.fatal = e.message;
        target = d.failed;
      }
      report.finished_at = new Date().toISOString();
      try {
        fs.renameSync(full, path.join(target, stamp + '-' + f));
        writeAtomic(path.join(target, stamp + '-' + f + '.result.json'), JSON.stringify(report, null, 2));
      } catch (e) { log('Could not move imported file ' + f + ': ' + e.message); }
      auditAs(actor, 'integration.import', 'file', null, { file: f, rows: report.rows, errors: report.errors.length, fatal: report.fatal });
      reports.push(report);
    }
    if (reports.length) { s.last_import_at = sqlTime(); saveExchange(Object.assign(exchangeSettings(), { last_import_at: s.last_import_at })); }
    return reports;
  }

  /** Write animals.csv (full snapshot) and the feed since the last export as a JSON Lines file. */
  function exportOnce() {
    const d = exchangeDirs();
    fs.mkdirSync(d.export, { recursive: true });
    const s = exchangeSettings();
    const out = { animals: 0, events: 0, files: [] };

    const animals = withExternal(db.prepare(animalSql + ' ORDER BY a.id').all());
    const systems = Array.from(new Set([].concat(...animals.map((a) => Object.keys(a.external_ids))))).sort();
    const rows = animals.map((a) => {
      const r = Object.assign({}, a);
      delete r.external_ids; delete r.owner_contact;
      systems.forEach((sys) => { r['ext_' + sys] = a.external_ids[sys] || null; });
      return r;
    });
    const header = ['id', 'abis_id', 'name', 'species', 'breed', 'sex', 'date_of_birth', 'color', 'farm', 'owner_name', 'rfid',
      'ear_tag', 'status', 'enrollment_status', 'registered_at', 'updated_at'].concat(systems.map((x) => 'ext_' + x));
    writeAtomic(path.join(d.export, 'animals.csv'), rows.length ? csv(rows) : header.join(',') + '\r\n');
    out.animals = rows.length; out.files.push('animals.csv');

    let cursor = s.export_cursor === null ? 0 : s.export_cursor;
    const events = readEvents(cursor, EXPORT_FEED_MAX, null);
    if (events.length) {
      const first = events[0].seq;
      const last = events[events.length - 1].seq;
      const name = 'feed-' + String(first).padStart(12, '0') + '-' + String(last).padStart(12, '0') + '.jsonl';
      writeAtomic(path.join(d.export, name), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
      cursor = last;
      out.events = events.length; out.files.push(name);
    }
    saveExchange(Object.assign(exchangeSettings(), { export_cursor: cursor, last_export_at: sqlTime() }));
    return out;
  }

  function prune() {
    const days = exchangeSettings().retention_days;
    const r = db.prepare("DELETE FROM integration_events WHERE created_at < datetime('now', ?)").run('-' + days + ' days');
    if (r.changes) log('Pruned ' + r.changes + ' integration events older than ' + days + ' days');
  }

  // ---------------- background timers ----------------
  const timers = [];
  let lastExport = 0;
  let lastPrune = 0;
  function start() {
    timers.push(setInterval(webhookTick, 5000));
    timers.push(setInterval(() => {
      try {
        const s = exchangeSettings();
        if (s.import_enabled) importOnce({ via: 'file' });
        if (s.export_enabled && Date.now() - lastExport >= s.export_interval_minutes * 60000) {
          lastExport = Date.now();
          exportOnce();
        }
        if (Date.now() - lastPrune > 86400000) { lastPrune = Date.now(); prune(); }
      } catch (e) {
        log('File exchange error: ' + (e.stack || e.message));
        try { saveExchange(Object.assign(exchangeSettings(), { last_error: sqlTime() + ' ' + e.message })); } catch (x) { /* ignore */ }
      }
    }, 15000));
    timers.forEach((t) => t.unref && t.unref());
  }
  function stop() { timers.splice(0).forEach(clearInterval); }

  return {
    SCOPES, EVENT_TYPES,
    createKey, keyFromHeader, revokeKey, listKeys,
    animalOut, animalByAbisId, listAnimals, lookup, upsertAnimal, setLink, removeLink, externalIds,
    feed, latestSeq, rfidReads,
    createWebhook, listWebhooks, updateWebhook, deleteWebhook, deliverOnce, webhookTick, sign,
    exchangeStatus, updateExchange, importOnce, exportOnce, prune,
    start, stop, auditAs, utcTime,
  };
}

module.exports = { makeIntegration, parseCsv, SCOPES, EVENT_TYPES };
