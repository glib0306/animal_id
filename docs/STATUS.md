# Implementation status against the SRS (updated 2026-12-18, ERP and Livestock IIMS integration added)

Legend: **Done** = built and tested · **Baseline** = works end to end, but needs a trained or validated model
before production use · **Partial** · **Not started**

## Verified so far

* `server`: 51 automated tests pass (`npm test`). Core API (18, including the dashboard and header status): auth, forced password change, RBAC, registration,
  enrollment quality, multi-animal and duplicate rejection, duplicate-identity guard, confirmed/unknown decisions,
  unknown grouping and registration, verification metrics, CSV export, backup verification, audit log, mobile sync
  idempotency. ERP integration (24): API keys and scopes, upsert and matching rules, links, change feed, camera
  identification, RFID reads, signed webhooks with backoff, CSV/JSON import, atomic export. Livestock IIMS sync (9)
  against a stub MES API: login and re-login, paging, species and status mapping, RFID linking, no ear-tag matching.
* `ai_engine`: 5 unit tests pass (quality gate, near-duplicate hash).
* ERP integration live run (2026-12-18) on a copy of the test database: migration 3 applied to existing data; a script
  acting as the ERP linked an existing animal, created one, sent RFID reads, and received signed webhook batches.
  The background workers imported a CSV (bad species row reported) and wrote the export folder. Key creation in the
  ERP Integration screen was checked in headless Edge.
* Live run with both real services on real photos (Wikimedia Commons). A horse and a cow were each identified
  from a photo variant not used for enrollment (cosine 0.977 / 0.968, `confirmed`). A herd photo of 5 unregistered
  cows gave 5 `unknown` results (0.16–0.29), and the repeat photo was grouped into the same 5 unknown records.
  Backup verified. WebSocket events delivered.
* Livestock IIMS end to end (2026-12-18): real ABIS server and AI engine, plus an isolated copy of IIMS with the CPS
  hook (IIMS suite: 276 passed, 0 failed). The sync linked one animal by RFID and created one. At the CPS station:
  photo only → needs review with ABIS candidate at 95 %; tag + photo → auto-confirmed; horse photo → needs review,
  "unknown". See [integrations/iims/README.md](../integrations/iims/README.md).
* Dark UI to match the supplied mockups (2026-12-18). Desktop: every screen rendered in headless Edge against a copy
  of the live-run data with the real AI engine, with no script errors; a photo was identified through the
  Live Identification screen. Android: rebuilt (6 unit tests pass), installed on the emulator; home, registry,
  profile and sync-queue result screens checked. Figures in the mockups that ABIS does not produce (accuracy
  percentages, FPS, iris and nose-print matching, health and milk records) were left out. The dashboard shows only
  measured values, and accuracy stays "not measured" until results are checked.
* Desktop Animal Registry (2026-12-18):
  * Photo cards by default: best enrollment photo, ID chip, name, sex, age and breed, enrollment badge.
  * A Cards/Table switch, remembered per PC.
  * The profile now opens with a large photo.
  * Checked in headless Edge, no script errors.
* Android green redesign to match the mobile mockups (2026-12-18):
  * Farm-photo banner and login hero image, cropped from the supplied mockups.
  * Bottom navigation (Home, Animals, Identify, Sync).
  * Registry shows photo cards with species chips, sex and age (from date of birth), and an enrollment pill.
  * Profile shows a large photo.
  * Real animal photos come through a memory and disk thumbnail cache (Thumbs.java), so photos opened before still show offline.
  * Home screen: a connection card that turns amber offline, with a hint when the server address is 127.0.0.1, plus cached dashboard figures, latest identification and recent photos.
  * Local DB is now version 2 (photo_id and date_of_birth columns; the upgrade is automatic).
  * Builds, and the 6 unit tests pass.
  * Checked on LDPlayer (Android 14, 1080x1920), installed over the previous version so the DB v1 to v2 upgrade ran:
    * home, registry with species filter, profile, Identify and Sync screens;
    * offline: amber card with the 127.0.0.1 tip, registry from the saved list with cached photos;
    * "Retry now" goes back online.
    * Fixed on the way: a tile label wrapping mid-word, the enrollment badge being cut off, the title bar, banner margins, and the offline text.
  * Identification from the phone, checked on LDPlayer:
    * A gallery photo returned CONFIRMED, with the matched animal's enrolled photo shown beside its name (the identify API now returns animal.photo_id).
    * "Correct" recorded "verified correct" on the server and on the card.
    * A drawing and a plant photo were rejected as "No animal detected".
    * The 0.989 similarity came from a photo that is also enrolled, so it shows the pipeline works, not real accuracy.
  * Forms: every text field and dropdown is now a filled, rounded box (focus outline in green).
  * Register checked on LDPlayer: "Daisy" saved as CAT-2026-000003 and listed as "♀ Female · 2.8 years".
  * Animal profile redesigned:
    * large photo, or a "No photos yet" placeholder; tap a small photo to show it large;
    * name with ID and enrollment badges;
    * details as label/value rows, leaving out empty fields;
    * observations as rows.
  * Desktop Live Identification uses the new animal.photo_id (one request fewer), and keeps "✓ Recorded" on the result after Correct / Wrong.
  * Second mockup round (2026-12-18), checked on LDPlayer:
    * splash screen with the ABIS artwork (Downloads "Futuristic ABIS Livestock Biometrics Splash Screen"); the picture's own progress bar is cropped off and a real 1.5 s bar is drawn instead;
    * five tabs: Dashboard, Animals, Identify, Reports, Settings (the sync queue now opens from Settings and the Dashboard);
    * every sub-screen has the round back button with a title and subtitle;
    * Dashboard: welcome hero, Live Identification card, six gradient tiles, stats strip;
    * registry cards: large photo, ID chip, enrollment pill, sex and age;
    * new Reports screen with server figures only: totals, today's results as bars, animals by species (ring chart), recent activity with photos. There is no accuracy figure because nothing measures one yet;
    * new Settings screen: server, user and role, last sync, items waiting, device, AI engine status from the server, app version.
    * An observation saved on the phone ("barn B", Daisy) arrived on the server ("✓ Sent").
  * Third round (2026-12-18), checked on LDPlayer:
    * Identification result: big status ("Identified" + similarity), the enrolled photo beside ID / name / species / breed / sex / age, and "Closest matches" (top 3 with photos and scores; the matched one highlighted). Horse test: HOR-2026-000001 at 0.989, next best a cow at 0.301. IDs wrap instead of being cut in narrow dialogs.
    * Server: identify `candidates` now carry abis_id, name and photo_id; the matched `animal` also has sex, date_of_birth and breed. The profile's `images` carry the biometric_type they were enrolled as. Test added; 51 passing. The desktop result lists candidates by ABIS ID.
    * Animal profile: photo beside the ID, name, sex, birth date with age and RFID/tag; cards for identification photos (labelled Body / Face …), basic information, and recent activity (✓ for verified).
    * Register / enrollment: step bar (Info → Photos → Save), front / left / right checklist ticked from the photos really added, dashed "+ Add" tile, button "✓ Register animal" / "✓ Enroll photos".
  * Not yet tested on Android 6. Lint needs jars that aren't cached offline.
* **Desktop mockup round (2026-12-18).** The sidebar, top bar and dashboard already matched. Four pages were reworked, using real data only (no made-up accuracy, FPS, device health or training figures). Checked in headless Edge at 1600×900, with no JS errors:
  * Reports & Analytics: KPI cards for the period, identifications per day (a line, or columns when there are fewer than 4 days), species donut, result breakdown, Rank-1 gauge and FAR/FRR from checked results only ("not measured" until someone checks results), top identified animals, recent records, export buttons, and the detail tables below.
  * AI Model Management: engine / embedder / enrolled / vector cards, the installed-models list with a selected-model panel (SHA-256, scope, methods, dates, stored evaluation if any), reference dataset photos per species, AI engine facts, and the baseline-model note.
  * Camera & Devices: camera counts, "This computer" tile (cameras found by the browser), one tile per network camera with health and last report, device list, camera details with enable/disable, other inputs (Android, RFID, ERP), and quick actions. Network streams are not shown.
  * System Settings: cards for General (local-only address), Security, Users & roles, Devices, AI & models, Database (file and size), Backup (last backup) and System information, plus the threshold table.
  * Animal Registry: paged table (photo, ID and name, species and breed, ♀/♂, age, enrollment, status; 10 per page) with an Animal profile panel beside it for the selected row (photo, facts, biometric photos labelled by type, recent sightings, Edit / Delete). A double click opens the full profile. The card view is still there as a toggle.
  * Live Identification: toolbar on top; the image with a PHOTO / LIVE chip and the time; today's counts under it. The result card has a big status ("✓ Identified" / "Possible match" / "Unknown animal"), the enrolled photo with species / sex / age, a similarity box (with the next-best score and the accept level), "Closest matches" tiles with photos, and Correct / Wrong. Recent identifications are listed below. Checked with a horse photo (HOR-2026-000001, 0.993, next 0.301) and a cow photo (CAT-2026-000001, 0.994, next 0.299).
  * Server: `/reports/summary` adds by_result, by_species, top_animals and recent_events for the period; `/models` adds a dataset summary; new `GET /api/system` (settings.manage) returns read-only installation facts. Checks for these were added to the existing tests; 51 passing.
* **Sample photos (2026-12-18).** Freely licensed Wikimedia Commons photos were enrolled through the normal enrollment API (quality, one-animal and duplicate checks) for 47 sample animals, mostly cattle plus buffalo and camels; photos of herds were rejected as "several animals". The download was stopped by request, so the other species still have no photos. Authors and licences: `database/SAMPLE_PHOTO_CREDITS.csv`. Backup taken first: `data/backups/before-sample-photos-2026-12-18.sqlite`.
* **Fix:** leaving Live Identification while a result was pending showed "Cannot read properties of null (reading 'classList')" on the next screen. The result is now skipped if the screen is gone (it is still saved by the server).
* **Publications:** `PHDthesis.pdf`, `SCIjournal.pdf` and `userguide.pdf`, built from `docs/publications/` (see README). Results come from a baseline evaluation on Commons photos of distinct animals; it is not a field accuracy measurement.
* **Not yet verified:** the desktop UI inside Electron, a person clicking through every form, Windows 7, and real independent photos of the same animal (the live test used altered copies
  of one photo, which is much easier than a real second photo).

## By SRS section

| SRS | Item | Status | Notes |
|---|---|---|---|
| 4.1 | Animal registration | Done | Generated IDs (`CAT-2026-000001`), all listed fields, RFID/ear tag optional |
| 4.2 | Biometric enrollment | Done | Multiple photos and views, quality gate, duplicate-photo removal, multiple profiles per animal |
| 4.3 | Animal detection | Baseline | COCO Faster R-CNN: finds cow/sheep/horse/bird/etc. No goat/pig/camel/rabbit classes |
| 4.4–4.7 | Face / muzzle / nose / body-pattern recognition | Baseline | One generic ImageNet embedder for all types. Close-up types use the operator-framed photo as the region. **Needs species- and region-specific trained models** |
| 4.8 | Identification engine | Done | Open-set decision with per-species accept/review/margin. Never auto-assigns when uncertain |
| 4.9 | Unknown animals | Done | Temp IDs, re-sighting grouping, register/link/dismiss, duplicate-registration guard |
| 4.10 | Cameras | Partial | USB webcam in UI (capture and 3 s auto mode). Camera registry plus health. **No RTSP/IP/ONVIF capture agent yet** |
| 4.11 | Database management | Done | All 6.2 tables, WAL, transactions, migrations, CSV export. Bulk CSV import not built |
| 4.12 | AI model management | Partial | Registry with SHA-256, versions, activation, embeddings tied to version. Model testing/evaluation UI not built |
| 4.13 | Tracking / observations | Done | Sighting history per animal and camera. Manual observations |
| 4.14 | Reports | Done | All 12 items. CSV export. PDF via Print → Save as PDF |
| 4.15 | User management | Done | 5 roles, 15 permissions |
| 5 | UI screens | Done (mostly untested in browser) | All 13 SRS screens plus ERP Integration. Only the ERP Integration screen has been checked in a browser (headless Edge) |
| 7.3 | Performance targets | **Not met / not measured** | Accuracy can't be claimed until it's tested on independent animals. Response time on this i5-10210U laptop: about 2.5–9 s per photo (target < 3 s) |
| 8–9 | Desktop (Electron) | Partial | Shell written, pinned to Electron 22.3.27, not installed or tested |
| 9.4 | Android app | Done (core), see android/README.md | Register, enroll, identify, verify, profiles, observations, offline queue with idempotent sync. Tested on an Android 14 emulator; not yet on Android 6 or with a camera app |
| 10 | Offline operation | Done for server and AI | No network calls at runtime. Models are local |
| 11 | Security | Done, except encrypted backups | Backups are checksummed but **not encrypted** yet |
| 13 | ERP integration | Done (generic), see docs/INTEGRATION.md | Scoped API keys, external-ID mapping, change feed from database triggers, signed webhooks with retry, RFID reads, camera identification, CSV/JSON import folder, export folder. Tested against a stub ERP, not yet against a real farm ERP product |
| 14 | Backup and restore | Done | Verified backups to any folder or drive. Offline restore CLI. Incremental backup not built |
| 16 Ph 6 | Biometric fusion, multi-species model training | **Not started** | |

## Recommended next steps (in order)

1. **Collect a real dataset** (e.g. 30+ cattle, 5+ muzzle and body photos each, taken on different days), then
   measure Rank-1, FAR and FRR for the baseline. This decides whether the baseline is usable at all, and gives the
   real thresholds.
2. **Train a cattle muzzle embedding model** (metric learning on muzzle crops) plus a muzzle region detector, and
   export them as model packages. The pipeline already has the hook (`REGION_MODELS` in `ai_engine/abis_ai/pipeline.py`).
3. **Speed:** export the models to ONNX with int8 quantisation, or use the 320 px MobileNet detector, to reach < 3 s on CPU.
4. Click-through test of the UI, then install and test the Electron shell, then test on a real Windows 7 machine.
5. RTSP/IP camera capture agent (OpenCV `VideoCapture` posting frames to `/api/identify`).
6. Encrypted backups (AES-256-GCM with a passphrase).
7. Android: test on a real Android 6 phone, including the camera-app path. Add a release signing key. Optional HTTPS with a farm-local certificate.
8. ERP: connect the farm's actual ERP product (or a test copy) through the API or the exchange folders, and agree
   which fields each side owns. Add HTTPS if the network between them cannot be trusted.
9. Livestock IIMS: rebuild the production IIMS with the CPS hook, then measure ABIS candidates on real station photos
   before relying on the tag-swap warning.
