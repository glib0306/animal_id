# Legacy environment: pinned versions, compatibility and risks (SRS 9.5)

## Pinned runtime versions

| Component | Version | Verified on this dev machine |
|---|---|---|
| Node.js | 12.22.12 (npm 6.14.16) | yes |
| Python | 3.7.9 64-bit | yes |
| JDK | 1.8.0_20 installed, **too old for AGP 3.4** (verifier bug). The Android build uses Android Studio's JDK 11; a current JDK 8 update (8u40+) should also work | yes (JDK 11) |
| OS | target Windows 7 64-bit | **dev machine is Windows 11; Win 7 not yet tested** |

## Server (Node 12) – exact versions in `server/package.json` + `package-lock.json`

| Package | Version | Why this version |
|---|---|---|
| express | 4.22.3 | latest 4.x, `node >= 0.10`; fixes path-to-regexp/body-parser/qs advisories in 4.18 |
| better-sqlite3 | 7.6.2 | prebuilt Windows x64 binary for Node 12 ABI, so no compiler needed. SQLite 3.39.1 |
| multer | 2.5.0 | `node >= 10.16`; fixes the multer 1.x DoS advisories |
| bcryptjs | 2.4.3 | pure JS, no native build |
| ws | 7.5.10 | last line supporting Node 8+ (ws 8 also works on 10+, but 7.x is kept for stability) |
| form-data | 4.0.4 | `node >= 6` |
| mocha / supertest (dev) | 9.2.2 / 6.1.6 | supertest 6.3+ pulls superagent 8, which uses `node:` imports that Node 12 cannot load |

## AI engine (Python 3.7) – `ai_engine/requirements.txt`

torch 1.13.1+cpu and torchvision 0.14.1+cpu are the last releases with Python 3.7 wheels. opencv-python-headless
4.5.5.64 and Flask 2.2.5 also support 3.7. ONNX Runtime is not used yet: models run in PyTorch directly.
FAISS is not used: exact search runs in the server (see ARCHITECTURE.md).

**Windows 7 caveat:** PyTorch 1.13 wheels are built for Windows 10. They often run on Windows 7 SP1 with
the KB2533623 and VC++ 2015-2022 redistributable updates, but that is **not verified**. Test on the real Win 7
machine before relying on it. If torch fails there, the fallback is to export the models to ONNX and run them
with an older onnxruntime that supports Win 7.

## Android (`android/`)

Gradle 5.4.1 and AGP 3.4.0 as specified. compileSdk/targetSdk 28, minSdk 23 (Android 6). No runtime
dependencies. Test-only: junit 4.12, org.json 20180813. Cleartext HTTP is enabled for the farm LAN through
`network_security_config.xml`.

## Desktop

Electron **22.3.27** is the last Electron line that supports Windows 7/8.1. The shell is in `desktop/` but has
not been installed or tested yet. The same UI runs in any Chromium-based browser at http://127.0.0.1:8420.

## Known residual advisories (npm audit, December 2026)

* **ws 7.5.10**: DoS advisories (many headers, tiny fragments, pong flood). Mitigation: the server listens on
  localhost by default, and WebSocket connections without a valid session are closed immediately. If a farm LAN is
  enabled, keep it closed.
* **form-data 4.0.4**: CRLF injection through field names. The server only sends fixed field names to the AI engine.
* js-yaml, minimatch, nanoid, serialize-javascript, diff, glob: come in through **mocha** (dev/test only) and are
  not shipped at runtime.

## Security and end-of-life risks

Node 12 (EOL April 2022), Python 3.7 (EOL June 2023) and Windows 7 (EOL January 2020) receive no security fixes.
Required controls:

1. Never expose the ABIS server or AI engine to the internet. No port forwarding, and no public Wi-Fi on the LAN.
2. Keep both services on `127.0.0.1` unless a closed farm LAN is needed. Then expose only the server, behind
   the farm router's firewall.
3. Move updates and models in on scanned removable media only.
4. Keep regular verified backups on external drives (Backup screen).
5. Plan a move to supported runtimes (Node 20+, Python 3.11+, Windows 10/11). The code avoids newer syntax and
   APIs so this upgrade is a version bump, not a rewrite.
