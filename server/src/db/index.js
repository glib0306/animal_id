'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const migrations = require('./migrations');

const PERMISSIONS = {
  'animals.read': 'View animals and profiles',
  'animals.write': 'Register and edit animals',
  'animals.delete': 'Delete animals',
  'enroll.write': 'Enroll biometric images',
  'identify.run': 'Run identification',
  'identify.verify': 'Verify identification results and resolve unknowns',
  'cameras.manage': 'Configure cameras',
  'models.manage': 'Install, activate and roll back AI models',
  'species.manage': 'Manage species, breeds and thresholds',
  'reports.read': 'View and export reports',
  'users.manage': 'Manage user accounts',
  'backup.manage': 'Create and verify backups',
  'audit.read': 'Read the audit log',
  'settings.manage': 'Change system settings',
  'integrations.manage': 'Manage ERP integration: API keys, webhooks, file exchange',
};

const ALL = Object.keys(PERMISSIONS);
const ROLES = {
  admin: { name: 'Administrator', perms: ALL },
  farm_manager: {
    name: 'Farm manager',
    perms: ['animals.read', 'animals.write', 'enroll.write', 'identify.run', 'identify.verify',
      'cameras.manage', 'species.manage', 'reports.read', 'audit.read'],
  },
  operator: {
    name: 'Animal registration operator',
    perms: ['animals.read', 'animals.write', 'enroll.write', 'identify.run'],
  },
  ai_admin: {
    name: 'AI model administrator',
    perms: ['animals.read', 'identify.run', 'models.manage', 'species.manage', 'reports.read'],
  },
  readonly: { name: 'Read-only user', perms: ['animals.read', 'reports.read'] },
};

// SRS 2.1 species table.
const SPECIES = [
  ['cattle', 'Cattle', 'muzzle', 'coat'],
  ['buffalo', 'Buffalo', 'face', 'body'],
  ['sheep', 'Sheep', 'face', 'ear'],
  ['goat', 'Goat', 'face', 'ear'],
  ['pig', 'Pig', 'face', 'ear'],
  ['horse', 'Horse', 'face', 'coat'],
  ['donkey', 'Donkey', 'face', 'coat'],
  ['camel', 'Camel', 'face', 'body'],
  ['chicken', 'Chicken', 'face', 'body'],
  ['duck', 'Duck', 'face', 'body'],
  ['goose', 'Goose', 'face', 'body'],
  ['turkey', 'Turkey', 'face', 'body'],
  ['rabbit', 'Rabbit', 'face', 'ear'],
];

function migrate(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const done = new Set(db.prepare('SELECT id FROM schema_migrations').all().map((r) => r.id));
  for (const m of migrations) {
    if (done.has(m.id)) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (id, name) VALUES (?, ?)').run(m.id, m.name);
    })();
  }
}

function seed(db, log) {
  db.transaction(() => {
    const insPerm = db.prepare('INSERT OR IGNORE INTO permissions (code, description) VALUES (?, ?)');
    for (const code of ALL) insPerm.run(code, PERMISSIONS[code]);
    const insRole = db.prepare('INSERT OR IGNORE INTO roles (code, name) VALUES (?, ?)');
    const link = db.prepare(`INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      SELECT r.id, p.id FROM roles r, permissions p WHERE r.code = ? AND p.code = ?`);
    for (const code of Object.keys(ROLES)) {
      insRole.run(code, ROLES[code].name);
      for (const p of ROLES[code].perms) link.run(code, p);
    }
    const insSp = db.prepare(`INSERT OR IGNORE INTO species (code, name, primary_biometric, secondary_biometric)
      VALUES (?, ?, ?, ?)`);
    for (const s of SPECIES) insSp.run(s[0], s[1], s[2], s[3]);
    db.prepare("INSERT OR IGNORE INTO farms (code, name) VALUES ('FARM-001', 'Default farm')").run();
  })();

  const admins = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  if (admins === 0) {
    const password = process.env.ABIS_ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64');
    const role = db.prepare("SELECT id FROM roles WHERE code = 'admin'").get().id;
    db.prepare(`INSERT INTO users (username, full_name, password_hash, role_id, must_change_password)
      VALUES ('admin', 'Administrator', ?, ?, 1)`).run(bcrypt.hashSync(password, 10), role);
    if (!process.env.ABIS_ADMIN_PASSWORD) {
      log('First run: created user "admin" with temporary password: ' + password);
      log('You will be asked to change it at first login.');
    }
  }
}

function open(file, log) {
  log = log || console.log;
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');   // crash-safe, readers don't block the writer
  db.pragma('foreign_keys = ON');
  db.pragma('synchronous = FULL');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  seed(db, log);
  return db;
}

module.exports = { open, PERMISSIONS, ROLES };
