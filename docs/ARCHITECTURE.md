# ABIS architecture

```
 Desktop (Electron 22 / browser)        Android app (not started)
        │  HTTP + WebSocket (localhost / farm LAN)
        ▼
 ┌──────────────── ABIS server (Node 12, Express) ────────────────┐
 │ auth + RBAC · REST API · WebSocket events · reports · backups  │
 │ identification orchestration · gallery search · decision rule  │
 │ SQLite (WAL) ── data/abis.sqlite      photos ── data/images/   │
 └───────────────┬────────────────────────────────────────────────┘
                 │ HTTP on 127.0.0.1 + shared token (X-ABIS-Token)
                 ▼
 ┌──────────── AI engine (Python 3.7, Flask, PyTorch CPU) ────────┐
 │ decode → quality gate → detect → ROI → denoise → embedding     │
 │ models/ (local weight files, SHA-256 in manifest.json)         │
 └────────────────────────────────────────────────────────────────┘
```

## Separation of concerns (SRS 6.1)

* The **AI engine is stateless**: image in, quality report + detections + embeddings out. It never touches the database.
* The **server owns all data** and makes the identity decision. Matching lives in
  `server/src/services/matcher.js` (exact cosine search over an in-memory cache, grouped by biometric type and
  model version). `Gallery.search()` is the place to plug in an ANN index (FAISS/HNSW) when galleries grow
  past roughly 100k embeddings.

## Identification decision (SRS 4.8)

For each detected animal: search the gallery (same biometric type, same embedder version, same species if known),
take the best similarity per animal, then:

| Condition | Result | Effect |
|---|---|---|
| best ≥ accept **and** best − second-best animal ≥ margin | `confirmed` | observation recorded for that animal |
| best ≥ review | `uncertain` | shown with candidates. A person must verify. No observation until verified |
| otherwise | `unknown` | grouped into an open unknown record (re-sightings increment) |
| image fails quality or no animal detected | `rejected_image` | no identity guessed |

Thresholds are per species (`species` table, Settings screen). Embeddings record their model version.
Vectors from different embedder versions are never compared, so changing the embedder means re-enrolling.

## Data model

All SRS 6.2 tables exist (`server/src/db/migrations.js`), plus `sessions`, `role_permissions` and
`schema_migrations`. Migrations are append-only and run at startup inside a transaction.

## Security (SRS 11)

* bcrypt password hashes, 10-character minimum, forced change of temporary passwords, lockout after 5 failures.
* Random 256-bit session tokens, stored only as SHA-256, 12 h expiry. All sessions end on password reset or disable.
* Role permissions are checked per route. There are 5 roles from SRS 4.15.
* Biometric photos are served only to authenticated users (no public static path).
* Audit log for logins, registrations, enrollments, verifications, user changes, exports and backups.
* Both services bind to 127.0.0.1 by default. The AI engine refuses a non-local bind without a token.
* CSP, nosniff and frame-deny headers. CSV export guards against spreadsheet formula injection.

## Integration (SRS 13)

`server/src/services/integration.js`, with routes `routes/integration.js` (API-key auth, `/api/integration/v1`) and
`routes/integrations.js` (admin). Migration 3 adds `animal_external_ids`, `api_keys` (SHA-256 hashes), `webhooks`
and `integration_events`. SQLite triggers on animals, external IDs, identification events, observations and
unknown animals write the change feed, so every client's changes are captured in commit order without code in
each route. A webhook worker (every 5 s) and a file-exchange worker (every 15 s) start with the server. Each
webhook and the export keep their own cursor into the feed. Details: docs/INTEGRATION.md.

## Backups (SRS 14)

`POST /api/backups` writes a folder with an online SQLite snapshot, all photos, the model manifest and a
`manifest.json` of SHA-256 hashes, then verifies it (hashes plus `PRAGMA integrity_check`). Restore runs offline
with `node src/tools/restore.js <folder>`, which verifies first and moves the current data aside before copying.
