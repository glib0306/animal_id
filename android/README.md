# ABIS Android app

Field app for registering, photographing and identifying animals (SRS 3.1B, 9.4). Plain Java on the
Android 6 framework (minSdk 23). It has **no third-party libraries**, so it builds offline from the cached
toolchain and has no library advisories to patch.

| | |
|---|---|
| Package | `org.abis.mobile` |
| minSdk / target / compile | 23 (Android 6.0) / 28 / 28 |
| Gradle / Android Gradle Plugin | 5.4.1 / 3.4.0 (SRS 9.5) |
| APK size | ~75 KB (debug) |

## What it does

| Screen | Function |
|---|---|
| Sign in | Server address on the farm network, username and password. Forced change of temporary passwords. |
| Identify animal | Take a photo (camera app), pick one from the gallery, or **share** a photo to "Identify with ABIS". Shows confirmed / uncertain / unknown with similarity. Supervisors can mark results correct or wrong, or register an unknown animal on the spot. |
| Register animal | Animal details plus biometric photos, each tagged with method (body, face, muzzle, ...) and view (front, left, right, region). |
| Animals / profile | Search (server, or the list cached at the last sync when offline), details, enrollment photos, recent observations, add photos. |
| Record observation | Animal, location, notes, with the phone's time. |
| Sync queue | Everything recorded on the phone, its state, server refusals, and results of identifications done offline. |

## Offline behaviour

Every action is written to a local SQLite queue first, then sent. Without a connection it stays queued and
is sent automatically when the home screen opens on the farm network, or with **Sync now**.

* Each item carries a `client_ref` UUID. The server ignores retries, so a dropped connection never creates
  duplicate animals, observations or identifications.
* Photos and observations for an animal registered offline wait until the registration reaches the server.
* The phone's capture time is kept as the observation time, not the upload time.
* If the server refuses an item (bad data, duplicate animal, rejected photo), it is marked and the reason shown.
* Identification itself needs the server (the AI runs there). Offline photos are identified at the next sync.

## Build

Use **JDK 11** (Android Studio's bundled JBR works) or JDK 8u40 or later. The installed **JDK 1.8.0_20 cannot
build it**: its bytecode verifier rejects code inside AGP 3.4 ("Uninitialized object exists on backward branch").

```bat
cd android
set JAVA_HOME=C:\Program Files\Android\Android Studio\jre
gradlew --offline assembleDebug testDebugUnitTest
adb install -r app\build\outputs\apk\debug\app-debug.apk
```

`local.properties` (not in git) points at the SDK: `sdk.dir=C\:/Users/<you>/AppData/Local/Android/Sdk`.
For release, set up a signing key and run `gradlew assembleRelease`.

## Connecting phones to the server

The server listens on localhost by default. For phones on the farm Wi-Fi, start it with
`set ABIS_HOST=0.0.0.0`, allow TCP 8420 in Windows Firewall for the **private** network only, and enter
`http://<server-PC-IP>:8420` in the app. Traffic is plain HTTP (no public CA on an offline farm LAN). Use it
only on a closed network, as in docs/LEGACY_ENV.md.

## Tests

* `gradlew testDebugUnitTest`: 6 JVM tests of the sync engine against a fake server: offline registration →
  enrollment → observation ordering, unreachable server keeps work queued, refused registration fails its
  dependants, missing photo, address normalisation, multipart length.
* Manual run on an Android 14 emulator against the real server and AI engine (2026-12-18): sign-in, animal
  list, identify (confirmed HOR-2026-000001 at 0.983), verify, offline identify + register with 3 gallery
  photos + observation, then reconnect and sync. All 6 items arrived. The server's duplicate-animal guard
  rejected 2 photos, and the phone showed the reason.
* **Not yet tested:** the camera-app capture path (that emulator image has no camera app; the app shows "No
  camera app found, use the gallery" there), and a real Android 6 device.
