'use strict';
// Biometric gallery search and open-set identity decision (SRS 4.8 steps 7-10).
//
// Brute-force cosine search over an in-memory cache of L2-normalised float32
// vectors, grouped by (biometric_type, model_version). This is exact and fast
// enough for tens of thousands of embeddings on a CPU. The search() interface
// is the seam where an ANN index (FAISS/HNSW) would be swapped in later.

function toBlob(vec) {
  const f = Float32Array.from(vec);
  return Buffer.from(f.buffer, f.byteOffset, f.byteLength);
}

function fromBlob(buf) {
  const copy = Buffer.from(buf); // own, aligned memory
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/**
 * Pure decision rule, kept separate so it can be unit tested.
 * best/second: best similarity for the top animal and for the next DIFFERENT animal.
 */
function decide(best, second, th) {
  if (best == null) return 'unknown';
  const margin = best - (second == null ? -1 : second);
  if (best >= th.accept_threshold && margin >= th.min_margin) return 'confirmed';
  if (best >= th.review_threshold) return 'uncertain';
  return 'unknown';
}

class Gallery {
  constructor(db) {
    this.db = db;
    this.cache = new Map(); // key -> [{animal_id, species_id, vec}]
  }

  key(btype, version) { return btype + '|' + version; }

  load(btype, version) {
    const k = this.key(btype, version);
    if (!this.cache.has(k)) {
      const rows = this.db.prepare(`SELECT p.animal_id, a.species_id, e.vector
        FROM biometric_embeddings e
        JOIN biometric_profiles p ON p.id = e.profile_id
        JOIN animals a ON a.id = p.animal_id
        WHERE p.biometric_type = ? AND e.model_version = ? AND a.status = 'active'`).all(btype, version);
      this.cache.set(k, rows.map((r) => ({ animal_id: r.animal_id, species_id: r.species_id, vec: fromBlob(r.vector) })));
    }
    return this.cache.get(k);
  }

  invalidate() { this.cache.clear(); }

  /** Top-k animals by best embedding similarity. speciesId null = all species. */
  search(vec, btype, version, speciesId, k, excludeAnimalId) {
    const q = vec instanceof Float32Array ? vec : Float32Array.from(vec);
    const best = new Map();
    for (const e of this.load(btype, version)) {
      if (speciesId && e.species_id !== speciesId) continue;
      if (excludeAnimalId && e.animal_id === excludeAnimalId) continue;
      const s = dot(q, e.vec);
      const cur = best.get(e.animal_id);
      if (cur === undefined || s > cur) best.set(e.animal_id, s);
    }
    return Array.from(best.entries())
      .map(([animal_id, similarity]) => ({ animal_id, similarity: Math.round(similarity * 10000) / 10000 }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, k || 5);
  }
}

module.exports = { Gallery, decide, toBlob, fromBlob, dot };
