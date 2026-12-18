// CPS animal identification (SRS v1.0 §5.2 FR-REC-001..007; CPS-01/02; VIS-04; FR-AI-009/010/011).
//
// * Images (FR-REC-006): original bytes kept under <data dir>/media/cps/<yyyy-mm>/<sha256>.<ext>, metadata in cps_images.
// * Identification sessions: the readings of one station (RFID reader + scale + camera at one place) that arrive
//   within the fusion window are grouped. A session is decided when the window ends:
//     - exactly one tag read, matching exactly one animal, and no conflicting image  → auto_confirmed;
//     - anything else (no tag, unknown or ambiguous tag, several tags, image disagreeing with the tag) → needs_review.
//   A person confirms, reassigns or rejects; every step is kept in cps_id_reviews (FR-REC-005/007).
//   Readings held in a session are forwarded to MES only once the animal is settled (no record goes to the wrong animal).
// * Visual matching: a deployed AI model for task 'cps.visual_reid' would be used; none can be installed for images in
//   this version, so the BASELINE matcher compares an overall appearance descriptor (image.ts) with confirmed reference
//   images. It does not recognise individuals; its confidence is capped so it always needs a person.
// * Detection / species classification (FR-REC-001/002) need an installed vision model; without one the API says so.
import fs from 'fs';
import path from 'path';
import http from 'http';
import https from 'https';
import type { EventEmitter } from 'events';
import type { Config } from '../../server/src/config';
import type { DomainDb, Row, Param } from '../../server/src/db';
import type { AuditFn } from '../../server/src/core/audit';
import { now, httpErr, paging, sha256 } from '../../server/src/core/util';
import { aiClient } from '../../server/src/ai/contract';
import type { CpsService } from './service';
import type { MesForCps } from './app';
import { EXT, imageInfo, describe, similarity, Descriptor, ImageMime } from './image';

export interface RecognitionDeps { db: DomainDb; audit: AuditFn; config: Config; bus: EventEmitter; cps: CpsService; mes: MesForCps; [k: string]: unknown }

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** Baseline visual confidence never exceeds this, so a person always decides (FR-AI-010). */
export const BASELINE_CAP = 0.6;
const RFID_CONFIDENCE = 0.99;
const VISUAL_MIN_SIMILARITY = 0.75;
const CONFLICT_SIMILARITY = 0.9;
const STATUSES = ['open', 'auto_confirmed', 'needs_review', 'confirmed', 'rejected', 'expired'] as const;
export const DISCLAIMER = 'Confidence is an estimate, not a certainty: a person confirms every identification that is not a single clear tag read (FR-AI-010).';
export const BASELINE_NOTE = 'Baseline matcher: compares overall image appearance (colour histogram and perceptual hashes) with confirmed reference photos. It does not recognise individual animals and is easily misled by background, light and pose, so its confidence is capped at 60 % and a person always confirms.';
const NO_MODEL = 'No vision model installed (FR-AI-002: install an offline model package in AI & Models)';

type User = { username: string } | string | undefined | null;
const uname = (u: User): string => (typeof u === 'string' ? u : (u && u.username) || 'system');
const J = (v: unknown): string => JSON.stringify(v);
const P = <T>(s: unknown, d: T): T => { if (s == null || s === '') return d; try { return JSON.parse(String(s)) as T; } catch (_) { return d; } };

export interface Candidate { animal_id: number; reg_id: string; rfid?: string | null; confidence: number; source: 'rfid' | 'visual-baseline' | 'visual-model' | 'rfid+visual'; similarity?: number; reasons: string[] }

export function createRecognitionService(deps: RecognitionDeps) {
  const { db, audit, config, bus, cps, mes } = deps;
  /** Readings that become MES records once the animal is settled. */
  const FORWARDABLE: readonly string[] = cps.FORWARDED;
  /** Forward state of a reading held by an open identification session ('hold' is the service's own state for suspect readings). */
  const HELD = 'session';
  let stopped = false;
  const ai = aiClient(config);
  const opts = { windowMs: 20000, explicitMs: 5 * 60000, sweepMs: 2000 };
  const emit = (data: unknown): void => { bus.emit('broadcast', { topic: 'cps.recognition', data }); };
  let timer: NodeJS.Timeout | null = null;

  // All session changes run one after another (bus events, uploads, sweeps, reviews).
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  }

  // ------------------------------------------------------------ model availability
  let modelCache: { at: number; value: Record<string, boolean> } | null = null;
  async function models(): Promise<Record<string, boolean>> {
    if (modelCache && Date.now() - modelCache.at < 60000) return modelCache.value;
    const value: Record<string, boolean> = {};
    for (const task of ['cps.visual_reid', 'cps.detection', 'cps.species']) {
      try { value[task] = (await ai.model(task)).source === 'deployed'; } catch (_) { value[task] = false; }
    }
    modelCache = { at: Date.now(), value };
    return value;
  }

  // ------------------------------------------------------------ images (FR-REC-006)
  function fetchUrl(url: string): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      let u: URL; try { u = new URL(url); } catch (_) { return reject(httpErr(400, 'Snapshot URL is not valid')); }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(httpErr(400, 'Snapshot URL must be http or https'));
      const lib = u.protocol === 'https:' ? https : http;
      const rq = lib.get(u, { timeout: 10000 }, (res) => {
        if ((res.statusCode || 500) >= 400) { res.resume(); return reject(httpErr(502, `Camera answered HTTP ${res.statusCode}`)); }
        const chunks: Buffer[] = []; let n = 0;
        res.on('data', (c: Buffer) => { n += c.length; if (n > MAX_IMAGE_BYTES) { rq.destroy(); reject(httpErr(413, 'Image larger than 10 MB')); } else chunks.push(c); });
        res.on('end', () => resolve(Buffer.concat(chunks)));
      });
      rq.on('timeout', () => rq.destroy(new Error('timeout')));
      rq.on('error', (e) => reject(httpErr(502, `Camera not reachable: ${e.message}`)));
      return undefined;
    });
  }

  const imgRow = (r: Row | undefined | null): Row | null => {
    if (!r) return null;
    const meta = P<Row>(r.metadata, {});
    return Object.assign({}, r, { metadata: meta, descriptor: undefined, descriptor_available: !!r.descriptor });
  };

  async function stationOf(deviceCode: string | null | undefined): Promise<string | null> {
    if (!deviceCode) return null;
    const d = await db.get('SELECT device_code, station FROM cps_devices WHERE device_code = ?', [deviceCode]);
    if (!d) throw httpErr(400, `Device ${deviceCode} is not registered`);
    return d.station || null;
  }

  async function addImage(b: Row, user: User): Promise<{ image: Row; duplicate: boolean; session_id: number | null }> {
    let buf: Buffer;
    if (b.url) buf = await fetchUrl(String(b.url));
    else if (b.data) {
      const s = String(b.data); const m = /^data:([^;,]+)?(;base64)?,/.exec(s);
      buf = Buffer.from(m ? s.slice(m[0].length) : s, 'base64');
    } else throw httpErr(400, 'Send the image as data (base64 or data URL) or a snapshot url');
    if (!buf.length) throw httpErr(400, 'The image is empty');
    if (buf.length > MAX_IMAGE_BYTES) throw httpErr(413, 'Image larger than 10 MB');
    const info = imageInfo(buf);
    if (!info) throw httpErr(415, 'Only JPEG, PNG or WebP images are accepted');
    const station = b.station ? String(b.station) : await stationOf(b.device_code);
    let ref: Row | null = null;
    if (b.reference_reg_id) {
      ref = await mes.findByRegId(String(b.reference_reg_id));
      if (!ref) throw httpErr(400, `Unknown registration number ${b.reference_reg_id}`);
    }
    const sha = sha256(buf);
    let row = await db.get('SELECT * FROM cps_images WHERE sha256 = ?', [sha]);
    const duplicate = !!row;
    if (!row) {
      const captured = b.captured_at ? new Date(String(b.captured_at)) : new Date();
      if (isNaN(captured.getTime())) throw httpErr(400, 'captured_at is not a valid timestamp');
      const month = now().slice(0, 7);
      const dir = path.join(config.dataDir, 'media', 'cps', month);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, sha + EXT[info.mime]);
      if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
      const d = describe(buf);
      const meta = { exif: info.exif, client: b.metadata && typeof b.metadata === 'object' ? b.metadata : null, source: b.url ? 'snapshot-url' : 'upload', descriptor: d.descriptor ? d.descriptor.source : null, descriptor_reason: d.reason || null };
      await db.run(`INSERT INTO cps_images (sha256, device_code, station, path, mime, width, height, bytes, captured_at, metadata, descriptor, username, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, [sha, b.device_code || null, station, path.relative(config.dataDir, file), info.mime, info.width, info.height, buf.length,
        captured.toISOString(), J(meta), d.descriptor ? J(d.descriptor) : null, uname(user), now()]);
      row = (await db.get('SELECT * FROM cps_images WHERE sha256 = ?', [sha]))!;
      await audit({ module: 'CPS', action: 'image.store', username: uname(user), entity: 'image', entityId: String(row.id), detail: { sha256: sha, station } });
    }
    if (ref && !row.animal_id) {
      await db.run('UPDATE cps_images SET animal_id = ?, reg_id = ? WHERE id = ?', [ref.id, ref.reg_id, row.id]);
      await history({ image_id: row.id, action: 'reference_added', to_animal: ref.reg_id, username: uname(user), note: 'Reference photo added by upload' });
      row = (await db.get('SELECT * FROM cps_images WHERE id = ?', [row.id]))!;
    }
    let sessionId: number | null = null;
    if (station && !ref) sessionId = await serial(() => joinSession(station, { image: row! }));
    emit({ kind: 'image', id: row.id });
    return { image: imgRow(row)!, duplicate, session_id: sessionId };
  }

  async function listImages(q: Row) {
    const where: string[] = []; const p: Param[] = [];
    if (q.station) { where.push('station = ?'); p.push(String(q.station)); }
    if (q.reg_id) { where.push('reg_id = ?'); p.push(String(q.reg_id)); }
    if (q.references === '1' || q.references === true) where.push('animal_id IS NOT NULL');
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const pg = paging(q);
    const total: number = (await db.get(`SELECT COUNT(*) AS c FROM cps_images ${w}`, p))!.c;
    const rows = await db.all(`SELECT * FROM cps_images ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, p.concat([pg.size, pg.offset]));
    return { total, page: pg.page, pageSize: pg.size, rows: rows.map((r) => imgRow(r)) };
  }
  async function getImage(id: number): Promise<Row> {
    const r = imgRow(await db.get('SELECT * FROM cps_images WHERE id = ?', [id]));
    if (!r) throw httpErr(404, 'Image not found');
    return r;
  }
  async function imageFile(id: number): Promise<{ file: string; mime: string }> {
    const r = await db.get('SELECT * FROM cps_images WHERE id = ?', [id]);
    if (!r) throw httpErr(404, 'Image not found');
    const file = path.resolve(config.dataDir, r.path);
    if (!fs.existsSync(file)) throw httpErr(410, 'The image file is missing from the media folder');
    return { file, mime: r.mime };
  }

  /** FR-REC-001/002: detection and species need an installed model; never invented. */
  async function analyze(id: number): Promise<Row> {
    const img = await getImage(id);
    const m = await models();
    const available = !!(m['cps.detection'] || m['cps.species']);
    if (!available) {
      return { image_id: img.id, available: false, reason: NO_MODEL, detections: [], species: null,
        baseline: { descriptor: img.descriptor_available, note: img.descriptor_available ? 'An appearance descriptor exists for the baseline matcher; it does not detect or classify animals.' : (img.metadata.descriptor_reason || null) } };
    }
    // A deployed model answers through the engine; its output is shown as an estimate only.
    const out: Row = { image_id: img.id, available: true, detections: [], species: null };
    for (const task of ['cps.detection', 'cps.species'].filter((t) => m[t])) {
      try {
        const r = await ai.predict({ task, rows: [{ id: `image:${img.id}`, x: { image_sha256: img.sha256, width: img.width, height: img.height } }] });
        out[task === 'cps.species' ? 'species' : 'detections'] = r.predictions.map((p) => ({ label: p.label, confidence: p.confidence, model: r.model }));
        out.disclaimer = r.disclaimer;
      } catch (e) { out.error = (e as Error).message; }
    }
    return out;
  }

  // ------------------------------------------------------------ sessions
  async function history(h: { session_id?: number | null; image_id?: number | null; action: string; from_animal?: string | null; to_animal?: string | null; username: string; note?: string | null }) {
    await db.run('INSERT INTO cps_id_reviews (session_id, image_id, action, from_animal, to_animal, username, note, created_at) VALUES (?,?,?,?,?,?,?,?)',
      [h.session_id || null, h.image_id || null, h.action, h.from_animal || null, h.to_animal || null, h.username, h.note || null, now()]);
  }

  async function openAt(station: string, explicit = false): Promise<Row> {
    const since = new Date(Date.now() - opts.windowMs).toISOString();
    const open = explicit ? null : await db.get("SELECT * FROM cps_id_sessions WHERE station = ? AND status = 'open' AND (started_at >= ? OR method = 'explicit') ORDER BY id DESC LIMIT 1", [station, since]);
    if (open) return open;
    const ts = now();
    await db.run('INSERT INTO cps_id_sessions (station, started_at, status, method, image_ids, event_ids, created_at) VALUES (?,?,?,?,?,?,?)',
      [station, ts, 'open', explicit ? 'explicit' : null, '[]', '[]', ts]);
    const s = (await db.get("SELECT * FROM cps_id_sessions WHERE station = ? AND status = 'open' ORDER BY id DESC LIMIT 1", [station]))!;
    emit({ kind: 'session', id: s.id, status: 'open' });
    return s;
  }

  /** Adds an acquisition event or an image to the station's open session (creating one). */
  async function joinSession(station: string, what: { event?: Row; image?: Row }): Promise<number> {
    const s = await openAt(station);
    if (what.event) {
      const ids = P<number[]>(s.event_ids, []);
      if (!ids.includes(what.event.id)) ids.push(what.event.id);
      const tag = what.event.animal_rfid || (what.event.data_type === 'animal_id' ? what.event.value_text : null);
      await db.run('UPDATE cps_id_sessions SET event_ids = ?, rfid = COALESCE(rfid, ?) WHERE id = ?', [J(ids), tag || null, s.id]);
      // Hold the reading until the animal is settled, so nothing is forwarded to the wrong animal.
      if (what.event.forward_state === 'pending' && FORWARDABLE.includes(what.event.data_type)) {
        await db.run("UPDATE cps_acquisition_events SET forward_state = ?, forward_error = ? WHERE id = ? AND forward_state = 'pending'", [HELD, `identification session ${s.id}`, what.event.id]);
      }
    }
    if (what.image) {
      const ids = P<number[]>(s.image_ids, []);
      if (!ids.includes(what.image.id)) ids.push(what.image.id);
      await db.run('UPDATE cps_id_sessions SET image_ids = ? WHERE id = ?', [J(ids), s.id]);
      if (!what.image.session_id) await db.run('UPDATE cps_images SET session_id = ? WHERE id = ?', [s.id, what.image.id]);
    }
    return s.id;
  }

  async function onEvent(ev: Row): Promise<void> {
    if (stopped || !ev || ev.status === 'rejected' || !ev.device_code) return;
    const d = await db.get('SELECT station FROM cps_devices WHERE device_code = ?', [ev.device_code]);
    if (!d || !d.station) return;
    const id = await joinSession(d.station, { event: ev });
    emit({ kind: 'session', id, status: 'open' });
  }

  async function visualCandidates(images: Row[], station: string | null): Promise<{ list: Candidate[]; usedModel: boolean; note: string | null }> {
    const withDesc = images.filter((i) => i.descriptor);
    if (!images.length) return { list: [], usedModel: false, note: null };
    const m = await models();
    if (m['cps.visual_reid']) {
      const list: Candidate[] = [];
      for (const img of images) {
        try {
          const r = await ai.predict({ task: 'cps.visual_reid', rows: [{ id: `image:${img.id}`, x: { image_sha256: img.sha256, station } }] });
          for (const p of r.predictions) {
            if (!p.label) continue;
            const a = await mes.findByRegId(String(p.label));
            if (a) list.push({ animal_id: a.id, reg_id: a.reg_id, rfid: a.rfid, confidence: Math.min(0.95, p.confidence), source: 'visual-model', reasons: [`Model ${r.model.model_code} ${r.model.version || ''}: estimate`] });
          }
        } catch (_) { /* fall back to the baseline below */ }
      }
      if (list.length) return { list, usedModel: true, note: null };
    }
    if (!withDesc.length) return { list: [], usedModel: false, note: P<Row>(images[0].metadata, {}).descriptor_reason || 'No appearance descriptor for these images' };
    const gallery = await db.all('SELECT id, animal_id, reg_id, station, descriptor FROM cps_images WHERE animal_id IS NOT NULL AND descriptor IS NOT NULL');
    const best = new Map<number, { reg_id: string; sim: number; sameStation: boolean }>();
    for (const img of withDesc) {
      const d = P<Descriptor | null>(img.descriptor, null); if (!d) continue;
      for (const g of gallery) {
        const gd = P<Descriptor | null>(g.descriptor, null); if (!gd) continue;
        const sim = similarity(d, gd);
        const cur = best.get(g.animal_id);
        if (!cur || sim > cur.sim) best.set(g.animal_id, { reg_id: g.reg_id, sim, sameStation: !!station && g.station === station });
      }
    }
    const list: Candidate[] = Array.from(best.entries()).filter(([, v]) => v.sim >= VISUAL_MIN_SIMILARITY)
      .sort((a, b) => b[1].sim - a[1].sim).slice(0, 3)
      .map(([id, v]) => ({ animal_id: id, reg_id: v.reg_id, confidence: Math.round(Math.min(BASELINE_CAP, v.sim * BASELINE_CAP) * 1000) / 1000, similarity: v.sim, source: 'visual-baseline' as const,
        reasons: [`Appearance similarity ${(v.sim * 100).toFixed(0)} % to a confirmed photo${v.sameStation ? ' from this station' : ''} (baseline, not individual recognition)`] }));
    return { list, usedModel: false, note: gallery.length ? null : 'No confirmed reference photos yet: the baseline matcher has nothing to compare with' };
  }

  /** Decides a session when its window ends (or when closed by hand). */
  async function finalize(id: number, by: string): Promise<Row> {
    const s = await db.get('SELECT * FROM cps_id_sessions WHERE id = ?', [id]);
    if (!s) throw httpErr(404, 'Session not found');
    if (s.status !== 'open') return s;
    const evIds = P<number[]>(s.event_ids, []); const imIds = P<number[]>(s.image_ids, []);
    const events = evIds.length ? await db.all(`SELECT * FROM cps_acquisition_events WHERE id IN (${evIds.map(() => '?').join(',')})`, evIds) : [];
    const images = imIds.length ? await db.all(`SELECT * FROM cps_images WHERE id IN (${imIds.map(() => '?').join(',')})`, imIds) : [];
    const ts = now();
    if (!events.length && !images.length) {
      await db.run("UPDATE cps_id_sessions SET status = 'expired', closed_at = ?, reasons = ? WHERE id = ?", [ts, J(['No readings or images arrived before the session closed']), id]);
      await history({ session_id: id, action: 'expired', username: by, note: 'No readings or images' });
      emit({ kind: 'session', id, status: 'expired' });
      return (await db.get('SELECT * FROM cps_id_sessions WHERE id = ?', [id]))!;
    }
    const tags = Array.from(new Set(events.map((e) => e.animal_rfid || (e.data_type === 'animal_id' ? e.value_text : null)).filter((t): t is string => !!t)));
    const reasons: string[] = []; let cands: Candidate[] = []; let rfidAnimal: Candidate | null = null;
    let mesDown = false;
    for (const tag of tags) {
      try {
        const r = await cps.identify(tag);
        if (!r.matches.length) reasons.push(`Tag ${tag} is not registered to any animal`);
        else if (r.matches.length > 1) reasons.push(`Tag ${tag} matches ${r.matches.length} animals (${r.matches.map((a) => a.reg_id).join(', ')})`);
        r.matches.forEach((a) => cands.push({ animal_id: a.id, reg_id: a.reg_id, rfid: a.rfid, confidence: r.matches.length === 1 && tags.length === 1 ? RFID_CONFIDENCE : 0.5, source: 'rfid', reasons: [`Tag ${tag} read at the station`] }));
        if (r.matches.length === 1 && tags.length === 1) rfidAnimal = cands[cands.length - 1];
      } catch (e) { mesDown = true; reasons.push(`MES could not be asked about tag ${tag}: ${(e as Error).message}`); }
    }
    if (tags.length > 1) reasons.push(`Several different tags were read in one session: ${tags.join(', ')}`);
    const vis = await visualCandidates(images, s.station);
    if (vis.note && images.length) reasons.push(vis.note);
    let conflict = false;
    for (const v of vis.list) {
      const same = cands.find((c) => c.animal_id === v.animal_id);
      if (same) { same.source = 'rfid+visual'; same.similarity = v.similarity; same.reasons.push(v.reasons[0]); continue; }
      cands.push(v);
    }
    if (rfidAnimal && vis.list.length) {
      const top = vis.list[0];
      const own = vis.list.find((v) => v.animal_id === rfidAnimal!.animal_id);
      if (top.animal_id !== rfidAnimal.animal_id && (top.similarity || 0) >= CONFLICT_SIMILARITY && (!own || (own.similarity || 0) < (top.similarity || 0) - 0.05)) {
        conflict = true;
        reasons.push(`Possible tag swap or mis-read: the image looks most like ${top.reg_id} (similarity ${((top.similarity || 0) * 100).toFixed(0)} %), not the tag's animal ${rfidAnimal.reg_id}`);
      }
    }
    if (!tags.length && !vis.list.length) reasons.push(images.length ? 'No tag was read and no confirmed photo looks similar' : 'No tag was read: the readings cannot be linked to an animal automatically');
    cands = cands.sort((a, b) => b.confidence - a.confidence);
    const auto = !!rfidAnimal && !conflict && !mesDown && tags.length === 1;
    const method = tags.length ? (cands.some((c) => c.source === 'rfid+visual') ? 'rfid+visual' : 'rfid') : vis.list.length ? (vis.usedModel ? 'visual' : 'visual-baseline') : 'manual';
    const top = cands[0] || null;
    const status = auto ? 'auto_confirmed' : 'needs_review';
    await db.run('UPDATE cps_id_sessions SET status = ?, closed_at = ?, candidates = ?, reasons = ?, chosen_animal_id = ?, chosen_reg_id = ?, confidence = ?, method = ? WHERE id = ?',
      [status, ts, J(cands), J(reasons), auto ? rfidAnimal!.animal_id : null, auto ? rfidAnimal!.reg_id : null, top ? top.confidence : null, method, id]);
    if (auto) {
      const r = await settleEvents(events, rfidAnimal!.reg_id, 'cps-recognition');
      await markReferences(images, rfidAnimal!.animal_id, rfidAnimal!.reg_id);
      await history({ session_id: id, action: 'auto_confirmed', to_animal: rfidAnimal!.reg_id, username: by, note: `Single tag read (${tags[0]})${r.failed.length ? `; ${r.failed.length} reading(s) not accepted by MES` : ''}` });
    } else {
      // Keep the readings for the reviewer: assignable, never forwarded on a guess.
      for (const e of events) {
        if (FORWARDABLE.includes(e.data_type) && e.status !== 'rejected' && e.value_num != null && [HELD, 'n/a'].includes(e.forward_state)) {
          await db.run("UPDATE cps_acquisition_events SET forward_state = 'review', forward_error = ? WHERE id = ?", [`awaiting identification review (session ${id})`, e.id]);
        }
      }
      await history({ session_id: id, action: 'needs_review', from_animal: top ? top.reg_id : null, username: by, note: reasons.join(' | ') || null });
    }
    emit({ kind: 'session', id, status });
    return (await db.get('SELECT * FROM cps_id_sessions WHERE id = ?', [id]))!;
  }

  /** Forwards the session's held readings to MES for the settled animal. */
  async function settleEvents(events: Row[], regId: string, user: string): Promise<{ assigned: number[]; failed: { id: number; error: string }[]; already: number[]; suspect: number[] }> {
    const out = { assigned: [] as number[], failed: [] as { id: number; error: string }[], already: [] as number[], suspect: [] as number[] };
    for (const e0 of events) {
      const e = await db.get('SELECT * FROM cps_acquisition_events WHERE id = ?', [e0.id]);
      if (!e || !FORWARDABLE.includes(e.data_type) || e.status === 'rejected' || e.value_num == null) continue;
      if (e.forward_state === 'done' || e.forward_state === 'pending') { out.already.push(e.id); continue; }
      // Suspect readings and readings from an out-of-calibration scale keep their own review (Readings page).
      if (e.forward_state === 'hold') { out.suspect.push(e.id); continue; }
      await db.run("UPDATE cps_acquisition_events SET forward_state = 'review' WHERE id = ?", [e.id]);
      try { await cps.assignEvent(e.id, regId, user); out.assigned.push(e.id); } catch (err) {
        out.failed.push({ id: e.id, error: (err as Error).message });
        await db.run('UPDATE cps_acquisition_events SET forward_error = ? WHERE id = ?', [String((err as Error).message).slice(0, 190), e.id]);
      }
    }
    return out;
  }
  async function markReferences(images: Row[], animalId: number, regId: string): Promise<void> {
    for (const i of images) if (!i.animal_id) await db.run('UPDATE cps_images SET animal_id = ?, reg_id = ? WHERE id = ?', [animalId, regId, i.id]);
  }

  async function sessionDetail(id: number): Promise<Row> {
    const s = await db.get('SELECT * FROM cps_id_sessions WHERE id = ?', [id]);
    if (!s) throw httpErr(404, 'Session not found');
    const evIds = P<number[]>(s.event_ids, []); const imIds = P<number[]>(s.image_ids, []);
    const events = evIds.length ? await db.all(`SELECT * FROM cps_acquisition_events WHERE id IN (${evIds.map(() => '?').join(',')}) ORDER BY id`, evIds) : [];
    const images = imIds.length ? await db.all(`SELECT * FROM cps_images WHERE id IN (${imIds.map(() => '?').join(',')}) ORDER BY id`, imIds) : [];
    const hist = await db.all('SELECT * FROM cps_id_reviews WHERE session_id = ? ORDER BY id', [id]);
    return Object.assign(shape(s), { events, images: images.map((i) => imgRow(i)), history: hist, disclaimer: DISCLAIMER });
  }
  const shape = (s: Row): Row => Object.assign({}, s, { candidates: P<Candidate[]>(s.candidates, []), reasons: P<string[]>(s.reasons, []), image_ids: P<number[]>(s.image_ids, []), event_ids: P<number[]>(s.event_ids, []) });

  async function listSessions(q: Row) {
    const where: string[] = []; const p: Param[] = [];
    if (q.status) { const st = String(q.status).split(','); where.push(`status IN (${st.map(() => '?').join(',')})`); p.push(...st); }
    if (q.station) { where.push('station = ?'); p.push(String(q.station)); }
    if (q.reg_id) { where.push('chosen_reg_id = ?'); p.push(String(q.reg_id)); }
    if (q.from) { where.push('started_at >= ?'); p.push(String(q.from)); }
    if (q.to) { where.push('started_at <= ?'); p.push(String(q.to) + 'T23:59:59.999Z'); }
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const pg = paging(q);
    const total: number = (await db.get(`SELECT COUNT(*) AS c FROM cps_id_sessions ${w}`, p))!.c;
    const rows = await db.all(`SELECT * FROM cps_id_sessions ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, p.concat([pg.size, pg.offset]));
    return { total, page: pg.page, pageSize: pg.size, rows: rows.map(shape) };
  }

  async function openSession(b: Row, user: User): Promise<Row> {
    if (!b.station) throw httpErr(400, 'station is required');
    const s = await serial(() => openAt(String(b.station), true));
    await history({ session_id: s.id, action: 'opened', username: uname(user), note: 'Opened by hand' });
    return shape(s);
  }
  const close = (id: number, user: User): Promise<Row> => serial(() => finalize(id, uname(user))).then(shape);

  async function resolveAnimal(b: Row, s: Row): Promise<Row> {
    let reg: string | null = b.reg_id ? String(b.reg_id) : null;
    if (!reg && b.animal_id) { const c = P<Candidate[]>(s.candidates, []).find((x) => x.animal_id === Number(b.animal_id)); reg = c ? c.reg_id : null; }
    if (!reg) throw httpErr(400, 'Give the registration number (reg_id) of the animal');
    const a = await mes.findByRegId(reg);
    if (!a) throw httpErr(400, `Unknown registration number ${reg}`);
    if (a.status && a.status !== 'active') throw httpErr(400, `${a.reg_id} is not an active animal (${a.status})`);
    return a;
  }

  function review(id: number, action: 'confirm' | 'reject' | 'reassign', b: Row, user: User): Promise<Row> {
    return serial(async () => {
      let s = await db.get('SELECT * FROM cps_id_sessions WHERE id = ?', [id]);
      if (!s) throw httpErr(404, 'Session not found');
      const by = uname(user); const note = b.note ? String(b.note).slice(0, 1000) : null;
      if (s.status === 'open') s = await finalize(id, by);
      const evIds = P<number[]>(s.event_ids, []); const imIds = P<number[]>(s.image_ids, []);
      const events = evIds.length ? await db.all(`SELECT * FROM cps_acquisition_events WHERE id IN (${evIds.map(() => '?').join(',')})`, evIds) : [];
      const images = imIds.length ? await db.all(`SELECT * FROM cps_images WHERE id IN (${imIds.map(() => '?').join(',')})`, imIds) : [];
      const top = P<Candidate[]>(s.candidates, [])[0];
      let result: Row = {};
      if (action === 'confirm') {
        if (s.status !== 'needs_review') throw httpErr(409, `Only sessions waiting for review can be confirmed (this one is ${s.status})`);
        const a = await resolveAnimal(b, s);
        result = await settleEvents(events, a.reg_id, by);
        await markReferences(images, a.id, a.reg_id);
        const manual = !top || top.animal_id !== a.id;
        await db.run("UPDATE cps_id_sessions SET status = 'confirmed', chosen_animal_id = ?, chosen_reg_id = ?, method = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?",
          [a.id, a.reg_id, manual ? 'manual' : s.method, by, now(), note, id]);
        await history({ session_id: id, action: 'confirmed', from_animal: top ? top.reg_id : null, to_animal: a.reg_id, username: by, note });
      } else if (action === 'reject') {
        if (!note) throw httpErr(400, 'A note is required to reject');
        if (s.status !== 'needs_review') throw httpErr(409, `Only sessions waiting for review can be rejected (this one is ${s.status})`);
        await db.run("UPDATE cps_id_sessions SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?", [by, now(), note, id]);
        await history({ session_id: id, action: 'rejected', from_animal: top ? top.reg_id : null, username: by, note });
        result = { readings_left_for_review: events.filter((e) => FORWARDABLE.includes(e.data_type)).length };
      } else {
        if (!note) throw httpErr(400, 'A note is required to reassign');
        if (s.status !== 'confirmed' && s.status !== 'auto_confirmed') throw httpErr(409, `Only confirmed sessions can be reassigned (this one is ${s.status})`);
        const a = await resolveAnimal(b, s);
        if (a.id === s.chosen_animal_id) throw httpErr(400, 'The session is already assigned to this animal');
        const r = await settleEvents(events, a.reg_id, by);
        for (const i of images) if (i.animal_id === s.chosen_animal_id) await db.run('UPDATE cps_images SET animal_id = ?, reg_id = ? WHERE id = ?', [a.id, a.reg_id, i.id]);
        await db.run("UPDATE cps_id_sessions SET status = 'confirmed', chosen_animal_id = ?, chosen_reg_id = ?, method = 'manual', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?",
          [a.id, a.reg_id, by, now(), note, id]);
        await history({ session_id: id, action: 'reassigned', from_animal: s.chosen_reg_id, to_animal: a.reg_id, username: by, note });
        result = Object.assign(r, r.already.length ? { warning: `${r.already.length} reading(s) were already recorded in MES for ${s.chosen_reg_id}; correct them in MES (records are not moved automatically).` } : {});
      }
      await audit({ module: 'CPS', action: `identification.${action}`, username: by, entity: 'id_session', entityId: String(id), detail: { reg_id: b.reg_id || null, note } });
      emit({ kind: 'session', id, status: action });
      return Object.assign(await sessionDetail(id), { result });
    });
  }

  async function listHistory(q: Row) {
    const where: string[] = []; const p: Param[] = [];
    if (q.session_id) { where.push('session_id = ?'); p.push(Number(q.session_id)); }
    if (q.reg_id) { where.push('(to_animal = ? OR from_animal = ?)'); p.push(String(q.reg_id), String(q.reg_id)); }
    if (q.action) { where.push('action = ?'); p.push(String(q.action)); }
    const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const pg = paging(q);
    const total: number = (await db.get(`SELECT COUNT(*) AS c FROM cps_id_reviews ${w}`, p))!.c;
    const rows = await db.all(`SELECT * FROM cps_id_reviews ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, p.concat([pg.size, pg.offset]));
    return { total, page: pg.page, pageSize: pg.size, rows };
  }

  async function gallery(ref: string): Promise<Row> {
    let animals: Row[] = [];
    const a = await mes.findByRegId(ref);
    if (a) animals = [a]; else animals = await mes.findByRfid(ref);
    if (!animals.length) throw httpErr(404, 'No animal with this registration number or tag');
    const ids = animals.map((x) => x.id);
    const rows = await db.all(`SELECT * FROM cps_images WHERE animal_id IN (${ids.map(() => '?').join(',')}) ORDER BY id DESC`, ids);
    return { animals: animals.map((x) => ({ id: x.id, reg_id: x.reg_id, rfid: x.rfid })), images: rows.map((r) => imgRow(r)), history: (await listHistory({ reg_id: animals[0].reg_id, pageSize: 100 })).rows };
  }

  async function summary(): Promise<Row> {
    const day = new Date(); day.setHours(0, 0, 0, 0);
    const today = await db.all('SELECT status, COUNT(*) AS n FROM cps_id_sessions WHERE started_at >= ? GROUP BY status', [day.toISOString()]);
    const by: Record<string, number> = {}; STATUSES.forEach((s) => { by[s] = 0; }); today.forEach((r) => { by[r.status] = r.n; });
    const decided = by.auto_confirmed + by.needs_review + by.confirmed + by.rejected;
    const pending: number = (await db.get("SELECT COUNT(*) AS c FROM cps_id_sessions WHERE status = 'needs_review'"))!.c;
    const imgs = (await db.get('SELECT COUNT(*) AS c, SUM(CASE WHEN animal_id IS NOT NULL THEN 1 ELSE 0 END) AS refs FROM cps_images'))!;
    const m = await models();
    return {
      today: by, auto_confirm_rate: decided ? Math.round((by.auto_confirmed / decided) * 1000) / 10 : null, pending_reviews: pending,
      images: imgs.c, reference_images: Number(imgs.refs || 0),
      models: { visual_reid: !!m['cps.visual_reid'], detection: !!m['cps.detection'], species: !!m['cps.species'], note: m['cps.visual_reid'] ? null : NO_MODEL },
      baseline: BASELINE_NOTE, disclaimer: DISCLAIMER
    };
  }

  const meta = () => ({ window_ms: opts.windowMs, explicit_window_ms: opts.explicitMs, baseline_cap: BASELINE_CAP, statuses: STATUSES, max_image_bytes: MAX_IMAGE_BYTES, baseline: BASELINE_NOTE, disclaimer: DISCLAIMER, no_model: NO_MODEL });

  async function sweep(): Promise<number> {
    const auto = new Date(Date.now() - opts.windowMs).toISOString();
    const explicit = new Date(Date.now() - opts.explicitMs).toISOString();
    const due = await db.all("SELECT id FROM cps_id_sessions WHERE status = 'open' AND ((method IS NULL AND started_at < ?) OR (method = 'explicit' AND started_at < ?))", [auto, explicit]);
    for (const d of due) await serial(() => finalize(d.id, 'system')).catch(() => undefined);
    return due.length;
  }

  // Readings of station devices join sessions as they are stored (awaited by ingest, so the forwarder never sees them first).
  cps.onReading((ev) => serial(() => onEvent(ev)));

  return {
    meta, summary, addImage, listImages, getImage, imageFile, analyze, listSessions, sessionDetail, openSession, close,
    confirm: (id: number, b: Row, u: User) => review(id, 'confirm', b, u),
    reject: (id: number, b: Row, u: User) => review(id, 'reject', b, u),
    reassign: (id: number, b: Row, u: User) => review(id, 'reassign', b, u),
    listHistory, gallery, sweep,
    /** Waits until queued session work is done (tests). */
    idle: () => serial(async () => undefined),
    configure(o: Partial<typeof opts>) { Object.assign(opts, o); },
    async start(): Promise<void> {
      stopped = false;
      if (timer) return;
      timer = setInterval(() => { void sweep().catch(() => undefined); }, opts.sweepMs);
      if (timer.unref) timer.unref();
    },
    async stop(): Promise<void> { stopped = true; if (timer) clearInterval(timer); timer = null; }
  };
}
export type RecognitionService = ReturnType<typeof createRecognitionService>;
export type { ImageMime };
