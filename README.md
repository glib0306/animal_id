# ABIS – Animal Biometric Identification System

Offline, multi-species animal identification from photos, following [docs/ABIS_SRS.md](docs/ABIS_SRS.md).
This repository covers **Phases 1–3 (core), Phase 5 (Android) and Phase 7 (ERP integration, including Livestock IIMS 2.0)** of the SRS plan. See [docs/STATUS.md](docs/STATUS.md) for what is
done, what is a baseline, and what is not started.

## Layout

| Folder | What it is | Runs on |
|---|---|---|
| `server/` | Local server: REST API, WebSocket events, SQLite database, auth/RBAC, backups, reports, and the desktop web UI (`server/public`) | Node.js 12 |
| `ai_engine/` | AI engine: image validation, animal detection, biometric embeddings | Python 3.7, CPU |
| `desktop/` | Electron shell that opens the server UI as a desktop app | Electron 22.3 (last for Win 7) |
| `android/` | Field app: register, photograph, identify, observe; works offline and syncs over farm Wi-Fi | Android 6+ (Java, Gradle 5.4.1, AGP 3.4.0) |
| `models/` | Model weight files + `manifest.json` (SHA-256). Not in git. | – |
| `data/` | Database, photos, logs, backups. Created on first run. Not in git. | – |
| `docs/` | SRS, architecture, legacy-environment notes, status, [integration guide](docs/INTEGRATION.md) | – |
| `integrations/iims/` | Livestock IIMS 2.0 connector notes, the IIMS-side patch and backups of the original IIMS files | – |

## First-time setup (needs internet once)

```bat
npm ci                                                        :: in the ABIS folder: one shared node_modules for server, desktop and database
python -m pip install -r ai_engine\requirements.txt -f https://download.pytorch.org/whl/torch_stable.html
python -I ai_engine\tools\fetch_models.py
```

On Windows with npm 6, if `npm ci` fails with `ENOENT ... rename ... .DELETE`, copy the root `package.json` and `package-lock.json` to a folder outside the
project, run it there (or run it with VS Code closed) and move `node_modules` into the ABIS folder. Antivirus or editor file watchers cause it.

For offline machines, copy the whole folder including `node_modules` (in the ABIS folder) and `models/` on removable media.
Python wheels can be prepared with `pip download -r ai_engine/requirements.txt -d wheels` and installed with
`pip install --no-index -f wheels -r ai_engine/requirements.txt`.

## Run

Double-click **`desktop\dist\ABIS-win32-x64\ABIS.exe`**. It starts the AI engine and the server in the
background (no console windows), opens ABIS in its own window, and stops both when the window is closed.
If ABIS is already running (for example from `start-abis.bat`), it just opens the window. On a first start it
shows the temporary `admin` password in a message box. Console output goes to `data\logs\*-console.log`.
ABIS.exe looks for the ABIS folder above itself; if you move the `ABIS-win32-x64` folder elsewhere, put a file
`abis-root.txt` next to ABIS.exe containing the ABIS folder path. Node.js 12 and Python 3.7 (with the AI packages)
must still be installed. Rebuild the exe with `npm run dist` in the ABIS folder.

Without the exe:

```bat
start-abis.bat
```

Then open http://127.0.0.1:8420, or run the desktop shell (`npm run desktop` in the ABIS folder).
On first start the server window prints a temporary `admin` password. You must change it at first sign-in.

Both services listen on localhost only. To serve Android or other PCs on a closed farm LAN, set
`ABIS_HOST=0.0.0.0` for the server only. Never expose it to the internet (see docs/LEGACY_ENV.md).

## Sample database (virtual data)

`database/animal.sql` is a complete ABIS database (SQLite) filled with made-up data for demos and testing:
157 animals of 13 species on 3 farms, 5 cameras, 610 identifications and 601 sightings over 30 days, and 14 unknown
animals. Everything is marked as sample data ("(sample)" names, RFID numbers starting with 999, camera addresses
192.0.2.x, model version `sample-virtual@1`). It has no photos, so its animals cannot be matched by the AI until real
photos are enrolled. It has no user accounts; ABIS creates the admin account on first start.

```bat
node database\build-db.js database\animal.sql C:\ABIS-demo\abis.sqlite
set ABIS_DATA_DIR=C:\ABIS-demo
start-abis.bat
```

`build-db.js` never overwrites an existing file. Recreate the SQL with `node database\make-animal-sql.js`
(same seed, same file).

## Publications (thesis, journal article, user guide)

`PHDthesis.pdf`, `SCIjournal.pdf` and `userguide.pdf` are built from the HTML sources in `docs/publications/`
(`thesis.html`, `paper.html`, `userguide.html`, shared `style.css`). Results sections live in `parts/<doc>/*.html`
and take their numbers from `data/experiment.json` (the baseline evaluation on Wikimedia Commons photos), so the
text and the measurements cannot drift apart. Screenshots are in `img/`.

```bat
cd docs\publications
python -I build.py            &rem all three, or: python -I build.py thesis
```

The build prints with Microsoft Edge (headless) and needs `pypdf`. Author, university, supervisor and funding
fields are marked placeholders to fill in before submission.

## Connecting an ERP or other farm systems

Livestock ERPs, RFID readers, camera systems and reporting tools connect through a local integration API with
scoped keys, signed webhooks, or import/export folders (`data/exchange/`). An administrator sets them up on the
**ERP Integration** screen. See [docs/INTEGRATION.md](docs/INTEGRATION.md).

Livestock IIMS 2.0 has a ready connector. ABIS pulls the IIMS animal register, and IIMS CPS recognition can ask
ABIS about station photos. See [integrations/iims/README.md](integrations/iims/README.md).

## Tests

```bat
npm test                                                      :: API, decision logic, ERP integration (stub AI engine)
cd ai_engine && python -I -m unittest discover -s tests -t .   :: image quality checks
cd android && gradlew --offline testDebugUnitTest                 :: Android sync engine (JDK 11 or 8u40+)
```

## Typical workflow

1. **Animal Registration**: create the animal. An ID like `CAT-2026-000001` is generated.
2. **Biometric Enrollment**: upload or capture at least 3 photos (front, left, right; or close-ups for muzzle or face).
   Blurred, dark, multi-animal and duplicate photos are rejected. A photo that matches a *different* registered
   animal is blocked as a possible duplicate registration.
3. **Live Identification**: upload a photo or use the webcam. Each detected animal gets `confirmed`, `uncertain`
   or `unknown`. Only `confirmed` names an animal automatically. Operators mark results correct or wrong, and
   those verifications feed the FAR/FRR/Rank-1 figures in Reports.
4. **Unknown Animals**: re-sightings of the same unknown are grouped. Register it as a new animal, link it to an
   existing one, or dismiss it.
5. **Settings**: tune accept/review thresholds per species using the measured FAR/FRR.
