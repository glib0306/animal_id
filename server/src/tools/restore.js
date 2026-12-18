'use strict';
// Restore a verified backup. STOP the ABIS server first.
// Usage: node src/tools/restore.js <backup-folder>
const backup = require('../services/backup');

const dir = process.argv[2];
if (!dir) {
  console.error('Usage: node src/tools/restore.js <backup-folder>');
  process.exit(2);
}
backup.restore(dir).then((r) => {
  console.log('Restored from', r.restored_from);
  console.log('Previous data kept in', r.previous_data_kept_in);
  console.log('Counts', JSON.stringify(r.counts));
}).catch((e) => {
  console.error('Restore failed:', e.message);
  process.exit(1);
});
