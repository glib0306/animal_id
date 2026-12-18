# ABIS ↔ Livestock IIMS 2.0

This connection works in two directions.

| Direction | What moves | Where it runs | Changes to IIMS |
|---|---|---|---|
| IIMS → ABIS | MES animal register (registration number, species, breed, sex, birth date, RFID, visual ID, status) | ABIS server, periodic pull from the IIMS MES API | none |
| ABIS → IIMS | Biometric matches for photos taken at CPS recognition stations | IIMS CPS recognition, calling the ABIS integration API | `server/src/config.ts`, `cps/api/recognition.ts` (opt-in hook) |

Both directions are **off by default**. All traffic stays on the closed farm network. Neither ABIS nor IIMS may be
reachable from the internet.

## 1. IIMS → ABIS: animal register sync

ABIS signs in to the IIMS MES API (`/api/auth/login`), then reads `GET /api/mes/animals?all=1` in pages of 200. For each
animal it calls the same upsert the ERP API uses, keyed by the IIMS registration number (`reg_id`) under the external
system `iims`.

Matching order: existing `iims` link → RFID (spaces and case ignored) → create a new ABIS animal. **Ear-tag matching is
off for this sync**, because IIMS individual numbers are unique only within a production unit. Two animals in
different units can share one.

| IIMS field | ABIS field |
|---|---|
| `reg_id` | external ID (system `iims`) |
| `species` | species code, through built-in aliases (Cattle/Cow/Hanwoo → cattle, Pig/Swine → pig, ...) or the species map |
| `rfid` | RFID |
| `visual_id`, else `individual_no` | ear tag (display only, not used for matching) |
| `breed`, `sex`, `birth_date` | same |
| `status` active / sold / dead, slaughtered / culled, cancelled / merged | active / sold / deceased / inactive / inactive |

Animals that are not active in IIMS are created in ABIS only if they are already linked. Status changes are always
carried over. Species is never changed on an animal that is already linked.

**Setup**

1. In IIMS, create a user that can read MES animals and has already changed its first-login password.
2. In ABIS, sign in as an administrator and open **ERP Integration → Livestock IIMS**.
3. Set the address of the IIMS MES web app, for example `http://192.168.1.20:8083`, then the user name, the
   password and the interval.
4. If IIMS uses species names ABIS does not know, add lines such as `Korean native = cattle` to the species map.
5. Press **Sync now** and read the result line (created / updated / linked / skipped / errors). Then switch
   automatic sync on.

The password is stored in the ABIS database and is never sent back to the browser. To keep it out of the database,
set `ABIS_IIMS_URL`, `ABIS_IIMS_USER` and `ABIS_IIMS_PASSWORD` in the ABIS server's environment instead. Environment
values take priority.

Error messages are written for the operator. Examples: 'The IIMS account "x" must change its password first',
"IIMS refused: ... The account needs read access to MES", "RFID X belongs to CAT-..., which is already linked to
another iims id. Check for a duplicate tag." Each run is recorded in the audit log.

## 2. ABIS → IIMS: biometric candidates in CPS recognition

When a CPS recognition session has photos and ABIS is configured, IIMS sends each photo to
`POST /api/integration/v1/identify` on ABIS. If the ABIS animal is linked to an IIMS registration number, the match
appears as a `visual-model` candidate.

| ABIS result | IIMS candidate |
|---|---|
| `confirmed` | confidence = min(0.95, similarity); similarity is set, so the existing tag-swap check can fire |
| `uncertain` | confidence = min(0.5, similarity); no similarity, so it never raises a conflict alone |
| `unknown`, rejected photo, unlinked ABIS animal | no candidate, a note for the reviewer |

The IIMS rules stay as they are:

- **Only a single RFID read auto-confirms.** ABIS matches are capped at 95 % and never confirm a session alone.
- If a tag is read and ABIS confidently matches a *different* animal (similarity ≥ 0.9), the session goes to review as
  a possible tag swap.
- If ABIS cannot be reached, IIMS falls back to its built-in matcher and records the reason in the session notes.
  After a 401, 403 or 5xx response, the rest of that session's photos are not sent.

Requests carry `client_ref = iims-<sha256 of the photo>`, so a retried session does not create duplicate ABIS
identification records.

**Setup**

1. In ABIS, under **ERP Integration → API keys**, create a key named "IIMS CPS" with **only** the `identify` scope.
   Copy the key; it is shown once.
2. Start ABIS with `ABIS_HOST=0.0.0.0` so the IIMS PC can reach it. Do this on the closed LAN only.
3. In IIMS, add this to `server/iims.config.json`:

   ```json
   "abis": { "url": "http://192.168.1.10:8420", "key": "abis_...", "system": "iims", "timeoutMs": 30000 }
   ```

   Or set the environment variables `IIMS_ABIS_URL`, `IIMS_ABIS_KEY`, and optionally `IIMS_ABIS_SYSTEM` and
   `IIMS_ABIS_TIMEOUT_MS`. The hook is active only when both a URL and a key are set. `system` must match the ABIS
   sync's system name (`iims`).
4. Rebuild and restart IIMS: `npm run build`, then start it as usual. **The running IIMS keeps the old behaviour until
   it is rebuilt.**
5. Run section 1 first, so that ABIS animals carry IIMS registration numbers. Otherwise every ABIS match is reported
   as "not linked to an IIMS registration number".

## 3. Files in this folder

| File | Purpose |
|---|---|
| `iims-abis-hook.patch` | Every change made to IIMS: `server/src/config.ts`, `cps/api/recognition.ts`, new test `server/test/abis.test.ts` |
| `original/config.ts`, `original/recognition.ts` | The IIMS files exactly as they were before the change |

None of the IIMS changes are committed. `recognition.ts` and most of `cps/` were already untracked in the IIMS
repository, so git cannot restore them. Use the backups for that.

**To remove the hook** from IIMS, run this in the IIMS repository:

```bash
git apply -R --ignore-whitespace ../animal_ID/integrations/iims/iims-abis-hook.patch
```

Or copy the two files in `original/` back over `server/src/config.ts` and `cps/api/recognition.ts`, and delete
`server/test/abis.test.ts`. Then rebuild. Leaving out the `abis` config has the same effect without changing any code.

## 4. Verification (2026-12-18)

- ABIS: 50 tests pass, 9 of them for the IIMS sync against a stub MES API.
- IIMS (isolated copy): typecheck passes; 276 tests pass, 0 fail, including 7 new ABIS hook tests and the 8 existing
  recognition tests.
- End to end, with a real ABIS server, the real AI engine and an isolated IIMS copy:
  - The sync linked an existing ABIS animal by RFID and created the other animal.
  - Photo only: needs review, with an ABIS candidate at 95 % (similarity 0.968).
  - Tag + photo: auto-confirmed (similarity 0.994).
  - Photo of a horse: needs review, with "matches no registered animal".
  - Each call took about 1.1–1.4 s on CPU.

  The test photos were edited copies of one picture, not separate photos of the same animal. Accuracy on real
  station photos has not been measured yet.
