'use strict';
// Versioned schema migrations (SRS 12.4). Append new entries; never edit applied ones.

// JSON snapshot of an animal row for the integration change feed (x = NEW or OLD).
// owner_contact is personal data and is left out of the feed.
function animalJson(x) {
  return `json_object('id', ${x}.id, 'abis_id', ${x}.abis_id, 'name', ${x}.name,
    'species', (SELECT code FROM species WHERE id = ${x}.species_id),
    'breed', (SELECT name FROM breeds WHERE id = ${x}.breed_id),
    'sex', ${x}.sex, 'date_of_birth', ${x}.date_of_birth, 'color', ${x}.color,
    'farm', (SELECT code FROM farms WHERE id = ${x}.farm_id), 'owner_name', ${x}.owner_name,
    'rfid', ${x}.rfid, 'ear_tag', ${x}.ear_tag, 'status', ${x}.status,
    'enrollment_status', ${x}.enrollment_status, 'registered_at', ${x}.registered_at, 'updated_at', ${x}.updated_at)`;
}

function observationJson(x) {
  return `json_object('observation_id', ${x}.id, 'animal_id', ${x}.animal_id,
    'abis_id', (SELECT abis_id FROM animals WHERE id = ${x}.animal_id),
    'unknown_temp_id', (SELECT temp_id FROM unknown_animals WHERE id = ${x}.unknown_id),
    'observed_at', ${x}.observed_at, 'location', ${x}.location,
    'camera', (SELECT name FROM cameras WHERE id = ${x}.camera_id), 'confidence', ${x}.confidence,
    'verification_status', ${x}.verification_status, 'event_id', ${x}.event_id, 'notes', ${x}.notes)`;
}

const ANIMAL_COLS = ['name', 'species_id', 'breed_id', 'sex', 'date_of_birth', 'color', 'farm_id', 'owner_name',
  'rfid', 'ear_tag', 'status', 'enrollment_status'];

module.exports = [
  {
    id: 1,
    name: 'initial schema',
    sql: `
CREATE TABLE farms (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  location TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE species (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  primary_biometric TEXT NOT NULL,
  secondary_biometric TEXT,
  -- open-set decision thresholds on cosine similarity (SRS 4.8 step 9)
  accept_threshold REAL NOT NULL DEFAULT 0.92,
  review_threshold REAL NOT NULL DEFAULT 0.82,
  min_margin REAL NOT NULL DEFAULT 0.03,
  is_wildlife INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE breeds (
  id INTEGER PRIMARY KEY,
  species_id INTEGER NOT NULL REFERENCES species(id),
  name TEXT NOT NULL,
  UNIQUE (species_id, name)
);

CREATE TABLE animals (
  id INTEGER PRIMARY KEY,
  abis_id TEXT NOT NULL UNIQUE,               -- generated internal ID
  name TEXT,
  species_id INTEGER NOT NULL REFERENCES species(id),
  breed_id INTEGER REFERENCES breeds(id),
  sex TEXT CHECK (sex IN ('male','female','unknown')),
  date_of_birth TEXT,
  color TEXT,
  farm_id INTEGER REFERENCES farms(id),
  owner_name TEXT,
  owner_contact TEXT,
  rfid TEXT UNIQUE,
  ear_tag TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','sold','deceased')),
  enrollment_status TEXT NOT NULL DEFAULT 'not_enrolled'
    CHECK (enrollment_status IN ('not_enrolled','partial','enrolled')),
  registered_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_by INTEGER REFERENCES users(id)
);
CREATE INDEX ix_animals_species ON animals(species_id);
CREATE INDEX ix_animals_farm ON animals(farm_id);

CREATE TABLE ai_models (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('detector','classifier','embedder','segmenter')),
  description TEXT
);

CREATE TABLE model_versions (
  id INTEGER PRIMARY KEY,
  model_id INTEGER NOT NULL REFERENCES ai_models(id),
  version TEXT NOT NULL UNIQUE,              -- e.g. baseline-resnet50-imagenet@1.0.0
  file_name TEXT,
  sha256 TEXT,
  species_scope TEXT,                         -- JSON array of species codes, NULL = all
  biometric_types TEXT,                       -- JSON array
  status TEXT NOT NULL DEFAULT 'installed' CHECK (status IN ('installed','active','inactive','retired')),
  metrics TEXT,                               -- JSON evaluation results
  installed_at TEXT NOT NULL DEFAULT (datetime('now')),
  activated_at TEXT
);

CREATE TABLE animal_images (
  id INTEGER PRIMARY KEY,
  file_ref TEXT NOT NULL UNIQUE,              -- relative path under data/images
  sha256 TEXT NOT NULL,
  dhash TEXT,
  animal_id INTEGER REFERENCES animals(id),
  unknown_id INTEGER REFERENCES unknown_animals(id),
  purpose TEXT NOT NULL CHECK (purpose IN ('enrollment','identification','profile')),
  view TEXT,                                  -- front/left/right/region
  quality_score REAL,
  width INTEGER, height INTEGER,
  captured_at TEXT NOT NULL DEFAULT (datetime('now')),
  camera_id INTEGER REFERENCES cameras(id)
);
CREATE INDEX ix_images_animal ON animal_images(animal_id);

CREATE TABLE biometric_profiles (
  id INTEGER PRIMARY KEY,
  animal_id INTEGER NOT NULL REFERENCES animals(id) ON DELETE CASCADE,
  biometric_type TEXT NOT NULL,
  model_version TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (animal_id, biometric_type, model_version)
);

CREATE TABLE biometric_embeddings (
  id INTEGER PRIMARY KEY,
  profile_id INTEGER NOT NULL REFERENCES biometric_profiles(id) ON DELETE CASCADE,
  image_id INTEGER REFERENCES animal_images(id),
  vector BLOB NOT NULL,                       -- float32 little-endian, L2-normalised
  dim INTEGER NOT NULL,
  model_version TEXT NOT NULL,
  quality_score REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_emb_profile ON biometric_embeddings(profile_id);

CREATE TABLE cameras (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('usb','ip','rtsp','onvif','android','file')),
  source TEXT,                                -- device index, URL (credentials kept out of logs)
  location TEXT,
  farm_id INTEGER REFERENCES farms(id),
  enabled INTEGER NOT NULL DEFAULT 1,
  last_seen_at TEXT,
  health TEXT NOT NULL DEFAULT 'unknown'
);

CREATE TABLE unknown_animals (
  id INTEGER PRIMARY KEY,
  temp_id TEXT NOT NULL UNIQUE,
  species_id INTEGER REFERENCES species(id),
  biometric_type TEXT NOT NULL,
  model_version TEXT NOT NULL,
  vector BLOB NOT NULL,                       -- representative embedding
  sightings INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  camera_id INTEGER REFERENCES cameras(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','registered','associated','dismissed')),
  resolved_animal_id INTEGER REFERENCES animals(id),
  resolved_by INTEGER REFERENCES users(id),
  resolved_at TEXT
);

CREATE TABLE identification_events (
  id INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  image_id INTEGER REFERENCES animal_images(id),
  camera_id INTEGER REFERENCES cameras(id),
  species_id INTEGER REFERENCES species(id),
  biometric_type TEXT NOT NULL,
  model_version TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('confirmed','uncertain','unknown','rejected_image')),
  predicted_animal_id INTEGER REFERENCES animals(id),
  unknown_id INTEGER REFERENCES unknown_animals(id),
  similarity REAL,
  second_similarity REAL,
  candidates TEXT,                            -- JSON top-k
  box TEXT,                                   -- JSON [x1,y1,x2,y2]
  verification_status TEXT NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified','verified_correct','verified_wrong','verified_new')),
  verified_animal_id INTEGER REFERENCES animals(id),
  verified_by INTEGER REFERENCES users(id),
  verified_at TEXT,
  user_id INTEGER REFERENCES users(id)
);
CREATE INDEX ix_events_created ON identification_events(created_at);

CREATE TABLE observations (
  id INTEGER PRIMARY KEY,
  animal_id INTEGER REFERENCES animals(id),
  unknown_id INTEGER REFERENCES unknown_animals(id),
  event_id INTEGER REFERENCES identification_events(id),
  observed_at TEXT NOT NULL DEFAULT (datetime('now')),
  camera_id INTEGER REFERENCES cameras(id),
  location TEXT,
  confidence REAL,
  image_id INTEGER REFERENCES animal_images(id),
  verification_status TEXT NOT NULL DEFAULT 'unverified',
  notes TEXT,
  CHECK (animal_id IS NOT NULL OR unknown_id IS NOT NULL)
);
CREATE INDEX ix_obs_animal ON observations(animal_id, observed_at);

CREATE TABLE roles (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
);

CREATE TABLE permissions (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  description TEXT
);

CREATE TABLE role_permissions (
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT,
  password_hash TEXT NOT NULL,
  role_id INTEGER NOT NULL REFERENCES roles(id),
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  client TEXT
);

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  details TEXT
);
CREATE INDEX ix_audit_at ON audit_logs(at);

CREATE TABLE system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`,
  },
  {
    id: 2,
    name: 'client references for idempotent mobile sync',
    sql: `
ALTER TABLE animals ADD COLUMN client_ref TEXT;
CREATE UNIQUE INDEX ux_animals_client_ref ON animals(client_ref) WHERE client_ref IS NOT NULL;
ALTER TABLE observations ADD COLUMN client_ref TEXT;
CREATE UNIQUE INDEX ux_observations_client_ref ON observations(client_ref) WHERE client_ref IS NOT NULL;
ALTER TABLE identification_events ADD COLUMN client_ref TEXT;
CREATE INDEX ix_events_client_ref ON identification_events(client_ref) WHERE client_ref IS NOT NULL;
`,
  },
  {
    id: 3,
    name: 'ERP integration: external ids, API keys, webhooks, change feed',
    sql: `
CREATE TABLE animal_external_ids (
  id INTEGER PRIMARY KEY,
  animal_id INTEGER NOT NULL REFERENCES animals(id) ON DELETE CASCADE,
  system TEXT NOT NULL,                       -- e.g. 'erp', 'herdbook'
  external_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (system, external_id),
  UNIQUE (animal_id, system)
);

CREATE TABLE api_keys (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,                   -- first characters, for recognising a key in lists
  key_hash TEXT NOT NULL UNIQUE,              -- SHA-256 of the full key; the key itself is never stored
  scopes TEXT NOT NULL,                       -- JSON array
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE TABLE webhooks (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,                       -- HMAC signing secret (needed in clear to sign)
  event_types TEXT,                           -- JSON array, NULL = all
  enabled INTEGER NOT NULL DEFAULT 1,
  cursor_seq INTEGER NOT NULL DEFAULT 0,      -- last feed seq delivered
  failures INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  last_attempt_at TEXT,
  last_status TEXT,
  last_error TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Ordered change feed. Written by triggers so every change is captured,
-- whichever client (desktop, mobile, integration API, file import) made it.
CREATE TABLE integration_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_ievents_created ON integration_events(created_at);

CREATE TRIGGER tr_feed_animal_ins AFTER INSERT ON animals BEGIN
  INSERT INTO integration_events (type, entity, entity_id, payload)
  VALUES ('animal.created', 'animal', NEW.id, ${animalJson('NEW')});
END;

CREATE TRIGGER tr_feed_animal_upd AFTER UPDATE ON animals
WHEN ${ANIMAL_COLS.map((c) => 'OLD.' + c + ' IS NOT NEW.' + c).join(' OR ')}
BEGIN
  INSERT INTO integration_events (type, entity, entity_id, payload)
  VALUES ('animal.updated', 'animal', NEW.id, ${animalJson('NEW')});
END;

-- BEFORE so the external ids (deleted by cascade) are still there to include.
CREATE TRIGGER tr_feed_animal_del BEFORE DELETE ON animals BEGIN
  INSERT INTO integration_events (type, entity, entity_id, payload)
  VALUES ('animal.deleted', 'animal', OLD.id, json_set(${animalJson('OLD')}, '$.external_ids',
    json((SELECT json_group_object(system, external_id) FROM animal_external_ids WHERE animal_id = OLD.id))));
END;

CREATE TRIGGER tr_feed_link_ins AFTER INSERT ON animal_external_ids BEGIN
  INSERT INTO integration_events (type, entity, entity_id, payload)
  VALUES ('animal.linked', 'animal', NEW.animal_id, json_object('animal_id', NEW.animal_id,
    'abis_id', (SELECT abis_id FROM animals WHERE id = NEW.animal_id), 'system', NEW.system, 'external_id', NEW.external_id));
END;

CREATE TRIGGER tr_feed_link_upd AFTER UPDATE ON animal_external_ids BEGIN
  INSERT INTO integration_events (type, entity, entity_id, payload)
  VALUES ('animal.linked', 'animal', NEW.animal_id, json_object('animal_id', NEW.animal_id,
    'abis_id', (SELECT abis_id FROM animals WHERE id = NEW.animal_id), 'system', NEW.system, 'external_id', NEW.external_id,
    'previous_external_id', OLD.external_id));
END;

CREATE TRIGGER tr_feed_link_del AFTER DELETE ON animal_external_ids
WHEN EXISTS (SELECT 1 FROM animals WHERE id = OLD.animal_id)
BEGIN
  INSERT INTO integration_events (type, entity, entity_id, payload)
  VALUES ('animal.unlinked', 'animal', OLD.animal_id, json_object('animal_id', OLD.animal_id,
    'abis_id', (SELECT abis_id FROM animals WHERE id = OLD.animal_id), 'system', OLD.system, 'external_id', OLD.external_id));
END;

CREATE TRIGGER tr_feed_ident_ins AFTER INSERT ON identification_events
WHEN NEW.result != 'rejected_image'
BEGIN
  INSERT INTO integration_events (type, entity, entity_id, payload)
  VALUES ('identification.created', 'identification', NEW.id, json_object('event_id', NEW.id,
    'created_at', NEW.created_at, 'result', NEW.result, 'animal_id', NEW.predicted_animal_id,
    'abis_id', (SELECT abis_id FROM animals WHERE id = NEW.predicted_animal_id),
    'unknown_temp_id', (SELECT temp_id FROM unknown_animals WHERE id = NEW.unknown_id),
    'similarity', NEW.similarity, 'species', (SELECT code FROM species WHERE id = NEW.species_id),
    'biometric_type', NEW.biometric_type, 'camera', (SELECT name FROM cameras WHERE id = NEW.camera_id),
    'model_version', NEW.model_version));
END;

CREATE TRIGGER tr_feed_ident_verify AFTER UPDATE OF verification_status ON identification_events
WHEN NEW.verification_status IS NOT OLD.verification_status
BEGIN
  INSERT INTO integration_events (type, entity, entity_id, payload)
  VALUES ('identification.verified', 'identification', NEW.id, json_object('event_id', NEW.id,
    'result', NEW.result, 'verification_status', NEW.verification_status,
    'predicted_abis_id', (SELECT abis_id FROM animals WHERE id = NEW.predicted_animal_id),
    'animal_id', NEW.verified_animal_id, 'abis_id', (SELECT abis_id FROM animals WHERE id = NEW.verified_animal_id),
    'verified_at', NEW.verified_at));
END;

CREATE TRIGGER tr_feed_obs_ins AFTER INSERT ON observations BEGIN
  INSERT INTO integration_events (type, entity, entity_id, payload)
  VALUES ('observation.created', 'observation', NEW.id, ${observationJson('NEW')});
END;

CREATE TRIGGER tr_feed_obs_upd AFTER UPDATE OF animal_id, verification_status ON observations
WHEN NEW.animal_id IS NOT OLD.animal_id OR NEW.verification_status IS NOT OLD.verification_status
BEGIN
  INSERT INTO integration_events (type, entity, entity_id, payload)
  VALUES ('observation.updated', 'observation', NEW.id, ${observationJson('NEW')});
END;

CREATE TRIGGER tr_feed_obs_del AFTER DELETE ON observations BEGIN
  INSERT INTO integration_events (type, entity, entity_id, payload)
  VALUES ('observation.deleted', 'observation', OLD.id, ${observationJson('OLD')});
END;

CREATE TRIGGER tr_feed_unknown_resolved AFTER UPDATE OF status ON unknown_animals
WHEN OLD.status = 'open' AND NEW.status != 'open'
BEGIN
  INSERT INTO integration_events (type, entity, entity_id, payload)
  VALUES ('unknown.resolved', 'unknown', NEW.id, json_object('unknown_id', NEW.id, 'temp_id', NEW.temp_id,
    'status', NEW.status, 'animal_id', NEW.resolved_animal_id,
    'abis_id', (SELECT abis_id FROM animals WHERE id = NEW.resolved_animal_id), 'resolved_at', NEW.resolved_at));
END;
`,
  },
];
