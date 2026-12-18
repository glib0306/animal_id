# ABIS integration guide (ERP, RFID, cameras, reporting)

This guide is for developers and farm IT staff who connect a livestock ERP or another farm system to ABIS
(SRS section 13). Everything runs on the farm network. Nothing needs the internet.

## 1. Who owns what

| Data | Owner | How the other side gets it |
|---|---|---|
| Animal identity: ABIS ID, photos, biometric profiles, sightings, identification results | **ABIS** | Change feed, webhooks, export folder |
| Health, treatments, breeding, feeding, inventory, finance | **ERP** | Not sent to ABIS. The ERP files them under its own animal ID |
| Master fields: name, sex, birth date, breed, farm, owner, RFID, ear tag, status (active/sold/deceased) | Either side; the last write wins | ERP → ABIS by upsert; ABIS → ERP by feed |
| Species | **ABIS** (fixed once the animal is enrolled, because biometric search is per species) | Read only for the ERP |

The link between the two is the **external ID**: ABIS stores the ERP's ID for each animal (`system` = `erp`, or any
name you choose, such as `herdbook`). One animal has at most one ID per system. Every ABIS response and event about
an animal includes `external_ids`, for example `{"erp": "COW-100"}`. The ERP never needs to store ABIS's internal numbers.

## 2. Pick a method

| Need | Use |
|---|---|
| ERP creates or updates animals in ABIS | API `PUT /animals/by-external/...`, or CSV/JSON files in the import folder |
| ERP learns about identifications, sightings and new animals as they happen | Webhooks (push) or `GET /feed` (pull) |
| ERP cannot call HTTP at all | File exchange: import folder in, export folder out |
| RFID readers (parlour, gate, scale) | `POST /rfid-reads` |
| Fixed cameras or a camera system | `POST /identify` |
| Reporting tools | `GET /animals`, export folder `animals.csv`, or the CSV exports in the Reports screen |

## 3. Setup

1. The ERP and ABIS must be on the same closed network. Start the ABIS server with `ABIS_HOST=0.0.0.0` (it listens on
   127.0.0.1 only by default). **Never expose port 8420 to the internet** (SRS 9.5). Traffic is plain HTTP, so use a
   trusted LAN or VLAN.
2. Sign in as an administrator and open **ERP Integration**.
3. Create an API key for each system, with only the scopes it needs. The key is shown **once**. ABIS stores only its
   SHA-256 hash. If a key is lost, revoke it and create a new one.

| Scope | Allows |
|---|---|
| `animals:read` | List animals, look up by tag, ABIS ID or external ID, list species |
| `animals:write` | Create and update animals by external ID, add or remove links |
| `feed:read` | Read the change feed |
| `identify` | Submit photos for identification |
| `rfid:write` | Submit RFID reads |

Send the key in the `X-ABIS-Key` header on every call. Base URL: `http://<abis-pc>:8420/api/integration/v1`.

```bash
curl -H "X-ABIS-Key: abis_..." http://192.168.1.10:8420/api/integration/v1/ping
```

Errors are JSON `{"error": "..."}` with status 400 (bad input), 401 (bad or revoked key), 403 (missing scope),
404 (not found) or 409 (conflict, such as an ID already linked to another animal). Times are UTC,
`YYYY-MM-DD HH:MM:SS`. Input times may be ISO 8601 with a zone; a time without a zone is taken as UTC.

## 4. Animals

### Create or update by ERP ID

```
PUT /animals/by-external/{system}/{external_id}
{"species": "cattle", "name": "Daisy", "sex": "female", "date_of_birth": "2022-03-01",
 "breed": "Holstein", "farm": "FARM-001", "rfid": "982 000123456789", "ear_tag": "UK123",
 "owner_name": "North unit", "status": "active"}
```

ABIS finds the animal in this order:

1. an existing link for `{system, external_id}`;
2. `abis_id`, if you send one (use it to link an animal that was registered in ABIS first);
3. the same RFID (spaces and case are ignored);
4. the same ear tag within the species, only if exactly one animal has it;
5. otherwise it creates a new animal, and `species` is required.

The response is `{"action": "created" | "linked" | "updated" | "unchanged", "animal": {...}}`, with status 201 when
created, otherwise 200. Repeating the same call is safe.

Field rules: a field you leave out is not changed, and `null` clears it. `sex` accepts `male`, `female`, `unknown`
(or `m`, `f`, `u`). `status` accepts `active`, `inactive`, `sold`, `deceased`. Animals that are not `active` are left
out of identification searches. An unknown `breed` is created under the species. An unknown `farm` code is an
error, so create farms in ABIS first. Trying to change an animal's species returns 409. So does an RFID already
used by another animal, or an external ID already linked to a different animal.

### Read

| Call | Returns |
|---|---|
| `GET /animals?after_id=0&limit=500[&updated_since=...][&species=cattle][&status=active]` | `{rows, next_after_id, has_more}`. Page by passing `next_after_id` back |
| `GET /animals/lookup?rfid=...` (or `ear_tag=...&species=...`, `abis_id=...`, `external_id=...&system=erp`) | `{matches: [...]}` |
| `GET /animals/by-external/{system}/{external_id}` | One animal, or 404 |
| `GET /animals/{abis_id}` | One animal |
| `GET /species` | Species codes |

### Links

```
PUT    /animals/{abis_id}/links/{system}   {"external_id": "HB-1"}   add or change
DELETE /animals/{abis_id}/links/{system}                              remove
```

**First sync:** page through `GET /animals`, match each animal to your records, and `PUT` the links (send `abis_id`).
After that, follow the feed.

## 5. Change feed

Every change is recorded as a numbered event by database triggers, so changes from the desktop, the Android app,
the API and file imports all appear, in commit order. `seq` only goes up.

```
GET /feed?after=0&limit=200[&types=identification.created,observation.created]
→ {"events": [...], "next_after": 1234, "has_more": false, "latest_seq": 1234}
```

```json
{"seq": 1201, "type": "identification.created", "entity": "identification", "entity_id": 88,
 "created_at": "2026-12-18 07:41:10",
 "data": {"event_id": 88, "result": "confirmed", "abis_id": "CAT-2026-000004", "similarity": 0.971,
          "species": "cattle", "biometric_type": "muzzle", "camera": "Parlour exit", "external_ids": {"erp": "COW-100"}}}
```

| Type | When |
|---|---|
| `animal.created` / `animal.updated` / `animal.deleted` | Master or enrollment fields changed. `deleted` carries the last state and its external IDs |
| `animal.linked` / `animal.unlinked` | An external ID was added, changed or removed |
| `identification.created` | A photo was identified: `confirmed`, `uncertain` or `unknown`. Rejected photos are not sent |
| `identification.verified` | A person confirmed or corrected a result |
| `observation.created` / `observation.updated` / `observation.deleted` | A sighting (camera, manual, RFID) was recorded, reassigned or removed |
| `unknown.resolved` | An unknown animal was registered, linked to an existing animal, or dismissed |
| `rfid.unmatched` | An RFID reader saw a tag that no animal has |

Store `next_after` after you have processed a page, and pass it back next time. Treat delivery as **at least
once**: use `seq` to ignore an event you have already handled. `uncertain` results are for review only. Only
`confirmed` results, verified results and observations should change ERP records. Events are kept for 365 days by
default (configurable, 30–3650). Restoring an ABIS backup takes the feed back to the backup's position, so
consumers that track `seq` should resynchronise with `GET /animals` after a restore.

Typical ERP uses: animal health and breeding modules use `observation.created` and `identification.verified` to
confirm which animal was treated or served. The livestock register uses `animal.*`. Feeding and inventory modules
use RFID observations as head counts by location. Reporting uses the feed or the export folder.

## 6. Webhooks

Add a webhook under **ERP Integration** with a URL on the farm network. ABIS posts feed events in order, in batches
of up to 50, every few seconds:

```
POST <your url>
Content-Type: application/json
X-ABIS-Timestamp: 1766043670
X-ABIS-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>" with the webhook secret>
X-ABIS-Delivery: <webhook id>-<first seq>-<last seq>

{"webhook": "ERP events", "first_seq": 1201, "last_seq": 1250, "events": [ ...same shape as /feed... ]}
```

* Reply with any 2xx status once the batch is safely stored. Anything else, or no reply within 10 s, counts as a
  failure. ABIS then retries the same batch after 5 s, 10 s, 20 s and so on, up to every 10 minutes, and never skips
  ahead. Events wait in ABIS while your system is down.
* The secret is shown once, when the webhook is created. Check the signature, and reject timestamps that are more
  than 5 minutes old.
* A webhook can subscribe to some event types only. Other events are skipped. **Replay from…** resends from any
  feed position. **Start** decides whether a new webhook begins with new events only or with the whole retained feed.

Verifying in Node.js:

```js
const crypto = require('crypto');
function valid(secret, req, rawBody) {
  const ts = req.headers['x-abis-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const want = 'sha256=' + crypto.createHmac('sha256', secret).update(ts + '.' + rawBody).digest('hex');
  const got = String(req.headers['x-abis-signature'] || '');
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
```

Python 3.7:

```python
import hmac, hashlib, time
def valid(secret, headers, raw_body):  # raw_body: bytes
    ts = headers['X-ABIS-Timestamp']
    if abs(time.time() - int(ts)) > 300:
        return False
    want = 'sha256=' + hmac.new(secret.encode(), ts.encode() + b'.' + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(want, headers.get('X-ABIS-Signature', ''))
```

## 7. RFID readers

```
POST /rfid-reads
{"reads": [{"tag": "982 000123456789", "read_at": "2026-12-18T07:40:00Z", "reader": "parlour-1",
            "location": "Milking parlour", "read_id": "optional-unique-id"}]}
→ {"received": 1, "recorded": 1, "duplicates": 0, "unmatched": 0, "invalid": 0, "results": [...]}
```

Up to 500 reads per call. A known tag becomes an observation (`verification_status` = `rfid`) and an
`observation.created` event. An unknown tag becomes an `rfid.unmatched` event. A resent batch is not recorded
twice: a read is identified by `read_id`, or else by reader, tag and time.

## 8. Cameras

```
POST /identify   (multipart/form-data)
  image=<jpeg/png>  species=cattle  biometric_type=body|face|muzzle|...  camera_id=<id or name>
  location=...  captured_at=<ISO time>  client_ref=<8-64 chars, makes retries safe>
```

The response is the same as the desktop's identification, and a matched animal includes its `external_ids`.
Register the camera under **Camera Management** first, so its name appears in events and its health is updated.

## 9. File exchange

For systems that only read and write files. The folders are under `data/exchange/`, or under `ABIS_EXCHANGE_DIR`
if set. Point a shared folder or a scheduled copy job at them. Turn on automatic import and export under **ERP Integration**.

### Import: `exchange/import/`

Put `.csv` or `.json` files here. A file is read once it has not changed for 5 seconds. Files whose names start
with `.` are skipped, and so is any extension other than `.csv` and `.json`, so write to `herd.csv.tmp` and rename
it when done. Each row is the same upsert as `PUT /animals/by-external/...`.

```csv
system,external_id,abis_id,species,name,sex,date_of_birth,breed,farm,rfid,ear_tag,owner_name,owner_contact,color,status
erp,COW-100,,cattle,Daisy,female,2022-03-01,Holstein,FARM-001,982000123456789,UK123,,,,active
```

* Only `external_id` is required. `system` defaults to the setting (default `erp`). Column order does not matter,
  and you can leave columns out. UTF-8, comma-separated, double quotes as in RFC 4180.
* **A blank CSV cell leaves the field unchanged.** To clear a field, use JSON with `null`.
* JSON: an array of objects, or `{"animals": [...]}`, with the same keys.

After import, the file moves to `import/processed/` with a `<name>.result.json` report: counts, plus each failed
row's line number and reason. Good rows are saved even when other rows fail. A file that cannot be read at all
(for example, broken JSON) moves to `import/failed/` with its report.

### Export: `exchange/export/`

At the set interval (default 15 minutes), ABIS writes:

* `animals.csv`: all animals, one `ext_<system>` column per linked system, rewritten each time;
* `feed-<first seq>-<last seq>.jsonl`: one feed event per line, covering events since the previous export. After
  the first run, new files contain only new events.

Each file is written under a temporary `.name.tmp` name and then renamed, so a reader never sees half a file. The
ERP should delete or move feed files after reading them. If `animals.csv` is locked by a reader at that moment, the
export is retried at the next interval.

## 10. Livestock IIMS 2.0

IIMS has its own connector, which needs no IIMS-side code for the animal register:

* **IIMS → ABIS:** the ABIS server pulls the MES animal register every few minutes and links animals by IIMS
  registration number (system `iims`). Set it up under **ERP Integration → Livestock IIMS**.
* **ABIS → IIMS:** an opt-in hook in IIMS CPS recognition sends station photos to `/identify` (a key with the
  `identify` scope) and shows ABIS matches as candidates. These candidates never auto-confirm a session. A
  disagreeing match flags a possible tag swap.

Setup, field mapping, the IIMS patch and how to revert it: [integrations/iims/README.md](../integrations/iims/README.md).

## 11. Limits and security notes

* API keys are stored as SHA-256 hashes. Webhook secrets are stored in the database in readable form, because ABIS
  needs them to sign. Protect the data folder and the backups.
* Key creation and revocation, webhook changes, upserts, link changes, RFID batches and file imports are all
  recorded in the audit log, with the key name or `file` as the source.
* There is no TLS. Use a closed network.
* Body size limit: 1 MB for JSON, 15 MB per image. At most 500 RFID reads per call.
