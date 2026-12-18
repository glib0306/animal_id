'use strict';
// Connector to Livestock IIMS 2.0 (MES is the official animal register).
// Pulls MES animals into ABIS as animals linked by external id (system 'iims' = MES registration number),
// through the same upsert and matching rules as the ERP integration. IIMS sends photos back to ABIS
// through its CPS recognition hook (config "abis" in IIMS), using an ABIS API key with the 'identify' scope.
const http = require('http');
const https = require('https');

// MES species names (configured per site in IIMS) -> ABIS species codes. Extend with the species_map setting.
const SPECIES_ALIASES = {
  cattle: 'cattle', cow: 'cattle', cows: 'cattle', bovine: 'cattle', 'beef cattle': 'cattle', 'dairy cattle': 'cattle', hanwoo: 'cattle',
  buffalo: 'buffalo', 'water buffalo': 'buffalo',
  sheep: 'sheep', ovine: 'sheep',
  goat: 'goat', goats: 'goat', caprine: 'goat',
  pig: 'pig', pigs: 'pig', swine: 'pig', porcine: 'pig', hog: 'pig',
  horse: 'horse', equine: 'horse',
  donkey: 'donkey', camel: 'camel',
  chicken: 'chicken', poultry: 'chicken', hen: 'chicken',
  duck: 'duck', goose: 'goose', turkey: 'turkey', rabbit: 'rabbit',
};
// MES status -> ABIS status. 'merged' records are handled separately.
const STATUS = { active: 'active', sold: 'sold', dead: 'deceased', slaughtered: 'deceased', culled: 'inactive', cancelled: 'inactive' };
const DEFAULTS = { enabled: false, url: 'http://127.0.0.1:8083', username: '', password: '', interval_minutes: 10,
  system: 'iims', species_map: {} };
const PAGE = 200;
// IIMS individual numbers are unique only within a production unit, so they never decide which animal is which:
// an existing ABIS animal is linked only by an earlier link or the same RFID.
const NO_TAG_MATCH = { matchEarTag: false };

function fail(status, message) { return Object.assign(new Error(message), { status }); }

function makeIimsSync(ctx) {
  const { db, integration, audit } = ctx;
  const log = ctx.log || console.log;
  let token = null;
  let running = false;

  function settings() {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'integration.iims'").get();
    const s = Object.assign({}, DEFAULTS, row ? JSON.parse(row.value) : {});
    // Environment variables override the stored settings (keeps the password out of the database if preferred).
    if (process.env.ABIS_IIMS_URL) s.url = process.env.ABIS_IIMS_URL;
    if (process.env.ABIS_IIMS_USER) s.username = process.env.ABIS_IIMS_USER;
    if (process.env.ABIS_IIMS_PASSWORD) s.password = process.env.ABIS_IIMS_PASSWORD;
    return s;
  }
  function save(s) {
    db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES ('integration.iims', ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(JSON.stringify(s));
  }
  function stored() {
    const row = db.prepare("SELECT value FROM system_settings WHERE key = 'integration.iims'").get();
    return Object.assign({}, DEFAULTS, row ? JSON.parse(row.value) : {});
  }

  /** Settings for the admin screen: never the password itself. */
  function status() {
    const s = settings();
    const out = Object.assign({}, s, { has_password: !!s.password, password_from_env: !!process.env.ABIS_IIMS_PASSWORD });
    delete out.password;
    return out;
  }

  function update(b, userId) {
    const s = stored();
    if (b.url !== undefined) {
      let u;
      try { u = new URL(String(b.url)); } catch (e) { throw fail(400, 'Enter the IIMS address, e.g. http://192.168.1.5:8083'); }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw fail(400, 'The IIMS address must be http:// or https://');
      s.url = u.toString().replace(/\/+$/, '');
    }
    if (b.username !== undefined) s.username = String(b.username).trim().slice(0, 100);
    if (b.password) s.password = String(b.password); // blank = keep the stored password
    if (b.enabled !== undefined) s.enabled = !!b.enabled;
    if (b.interval_minutes !== undefined) {
      const n = Number(b.interval_minutes);
      if (!Number.isInteger(n) || n < 1 || n > 1440) throw fail(400, 'Sync interval must be 1-1440 minutes.');
      s.interval_minutes = n;
    }
    if (b.species_map !== undefined) {
      if (!b.species_map || typeof b.species_map !== 'object' || Array.isArray(b.species_map)) throw fail(400, 'species_map must be an object, e.g. {"Hanwoo cattle": "cattle"}.');
      const known = new Set(db.prepare('SELECT code FROM species').all().map((r) => r.code));
      const m = {};
      for (const k of Object.keys(b.species_map)) {
        const v = String(b.species_map[k]).trim().toLowerCase();
        if (!known.has(v)) throw fail(400, 'Unknown ABIS species code: ' + v);
        m[String(k).trim().toLowerCase()] = v;
      }
      s.species_map = m;
    }
    token = null; // address or account may have changed
    save(s);
    const shown = Object.assign({}, b);
    if (shown.password) shown.password = '(changed)';
    audit(userId, 'integration.iims.update', 'setting', 'integration.iims', JSON.stringify(shown));
    return status();
  }

  function request(s, method, path, body, auth) {
    return new Promise((resolve, reject) => {
      let u;
      try { u = new URL(s.url + path); } catch (e) { return reject(new Error('IIMS address is not valid')); }
      const data = body ? JSON.stringify(body) : null;
      const headers = { Accept: 'application/json' };
      if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
      if (auth) headers.Authorization = 'Bearer ' + auth;
      const req = (u.protocol === 'https:' ? https : http).request(u, { method, headers, timeout: 30000 }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let j = {};
          try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { /* not JSON */ }
          resolve({ status: res.statusCode, body: j });
        });
      });
      req.on('timeout', () => req.destroy(new Error('IIMS did not answer within 30 s')));
      req.on('error', (e) => reject(new Error('IIMS not reachable at ' + s.url + ': ' + e.message)));
      req.end(data);
    });
  }

  async function login(s) {
    if (!s.username || !s.password) throw fail(400, 'Set the IIMS user name and password first.');
    const r = await request(s, 'POST', '/api/auth/login', { username: s.username, password: s.password });
    if (r.status !== 200 || !r.body.token) throw fail(502, 'IIMS sign-in failed: ' + (r.body.error || 'HTTP ' + r.status));
    if (r.body.user && r.body.user.must_change_password) {
      throw fail(502, 'The IIMS account "' + s.username + '" must change its password first. Sign in to IIMS with it once.');
    }
    token = r.body.token;
  }

  async function get(s, path) {
    if (!token) await login(s);
    let r = await request(s, 'GET', path, null, token);
    if (r.status === 401) { await login(s); r = await request(s, 'GET', path, null, token); }
    if (r.status === 403) throw fail(502, 'IIMS refused: ' + (r.body.error || 'no access') + '. The account needs read access to MES.');
    if (r.status !== 200) throw fail(502, 'IIMS answered HTTP ' + r.status + (r.body.error ? ': ' + r.body.error : ''));
    return r.body;
  }

  function speciesOf(s, name) {
    const k = String(name || '').trim().toLowerCase();
    return s.species_map[k] || SPECIES_ALIASES[k] || null;
  }

  /** ABIS fields from one MES animal. ABIS owns species once set; IIMS supplies the register fields. */
  function fieldsOf(a, species) {
    const sex = { M: 'male', F: 'female' }[String(a.sex || '').toUpperCase()] || 'unknown';
    const dob = a.birth_date && /^\d{4}-\d{2}-\d{2}/.test(a.birth_date) ? String(a.birth_date).slice(0, 10) : null;
    return {
      species, name: a.name || null, sex, date_of_birth: dob, breed: a.breed || null,
      rfid: a.rfid || null, ear_tag: a.visual_id || a.individual_no || null, owner_name: a.holding_unit || null,
    };
  }

  /** One full pass over the MES register. */
  async function runOnce(actor) {
    if (running) throw fail(409, 'A sync with IIMS is already running.');
    running = true;
    const s = settings();
    const out = { started_at: new Date().toISOString(), seen: 0, created: 0, linked: 0, updated: 0, unchanged: 0,
      skipped_inactive: 0, skipped_species: {}, errors: [] };
    actor = actor || { via: 'iims' };
    try {
      for (let page = 1; ; page++) {
        const r = await get(s, '/api/mes/animals?all=1&pageSize=' + PAGE + '&page=' + page);
        const rows = Array.isArray(r.rows) ? r.rows : [];
        for (const a of rows) {
          out.seen++;
          if (!a.reg_id) continue;
          try {
            const linked = integration.lookup({ system: s.system, external_id: a.reg_id }).length > 0;
            if (a.status === 'merged') {
              // The kept record carries on under its own number; the merged one is retired here.
              if (linked) { const u = integration.upsertAnimal(s.system, a.reg_id, { status: 'inactive' }, actor, NO_TAG_MATCH); out[u.action]++; } else out.skipped_inactive++;
              continue;
            }
            const st = STATUS[a.status] || 'inactive';
            if (st !== 'active' && !linked) { out.skipped_inactive++; continue; } // do not create animals that have left
            const species = speciesOf(s, a.species);
            if (!species) { out.skipped_species[a.species] = (out.skipped_species[a.species] || 0) + 1; continue; }
            const body = Object.assign(fieldsOf(a, species), { status: st });
            if (linked) delete body.species; // never changed from IIMS once linked
            const u = integration.upsertAnimal(s.system, a.reg_id, body, actor, NO_TAG_MATCH);
            out[u.action]++;
          } catch (e) {
            if (!e.status) throw e;
            if (out.errors.length < 50) out.errors.push({ reg_id: a.reg_id, error: e.message });
            else out.more_errors = (out.more_errors || 0) + 1;
          }
        }
        if (rows.length < PAGE || out.seen >= (r.total || 0)) break;
      }
      out.ok = true;
    } catch (e) {
      out.ok = false;
      out.error = e.message;
      if (!e.status) log('IIMS sync error: ' + (e.stack || e.message));
    } finally {
      running = false;
    }
    out.finished_at = new Date().toISOString();
    const st = stored();
    st.last_run_at = out.finished_at;
    st.last_result = out;
    save(st);
    if (!out.ok || out.created || out.linked || out.updated || out.errors.length) {
      audit(actor.userId || null, 'integration.iims.sync', 'setting', 'integration.iims', JSON.stringify({ ok: out.ok, error: out.error,
        created: out.created, linked: out.linked, updated: out.updated, errors: out.errors.length }));
    }
    return out;
  }

  let timer = null;
  let lastAuto = 0;
  function start() {
    timer = setInterval(() => {
      const s = settings();
      if (!s.enabled || running || Date.now() - lastAuto < s.interval_minutes * 60000) return;
      lastAuto = Date.now();
      runOnce({ via: 'iims' }).then((r) => { if (!r.ok) log('IIMS sync failed: ' + r.error); });
    }, 30000);
    if (timer.unref) timer.unref();
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }

  return { status, update, runOnce, start, stop, speciesOf };
}

module.exports = { makeIimsSync, SPECIES_ALIASES };
