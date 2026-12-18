'use strict';
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const DATA_DIR = process.env.ABIS_DATA_DIR || path.join(ROOT, 'data');

module.exports = {
  ROOT,
  DATA_DIR,
  DB_FILE: process.env.ABIS_DB_FILE || path.join(DATA_DIR, 'abis.sqlite'),
  IMAGES_DIR: path.join(DATA_DIR, 'images'),
  BACKUP_DIR: process.env.ABIS_BACKUP_DIR || path.join(DATA_DIR, 'backups'),
  LOG_DIR: path.join(DATA_DIR, 'logs'),
  // File-based ERP data exchange (SRS 13): <dir>/import and <dir>/export.
  EXCHANGE_DIR: process.env.ABIS_EXCHANGE_DIR || path.join(DATA_DIR, 'exchange'),
  // Listen on localhost by default. Set ABIS_HOST=0.0.0.0 only on a closed farm LAN.
  HOST: process.env.ABIS_HOST || '127.0.0.1',
  PORT: parseInt(process.env.ABIS_PORT || '8420', 10),
  AI_URL: process.env.ABIS_AI_URL || 'http://127.0.0.1:5055',
  AI_TOKEN: process.env.ABIS_AI_TOKEN || '',
  AI_TIMEOUT_MS: 60000,
  SESSION_HOURS: 12,
  MAX_UPLOAD_BYTES: 15 * 1024 * 1024,
  LOGIN_MAX_FAILS: 5,
  LOGIN_LOCK_MINUTES: 15,
};
