'use strict';
// Local authentication, sessions and role-based access control (SRS 4.15, 11).
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const config = require('./config');

const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(8).toString('hex'), 10);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function isoIn(ms) {
  return new Date(Date.now() + ms).toISOString().replace('T', ' ').slice(0, 19);
}

function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 10) return 'Password must be at least 10 characters.';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return 'Password must contain letters and numbers.';
  return null;
}

function makeAuth(db, audit) {
  const permsFor = db.prepare(`SELECT p.code FROM role_permissions rp
    JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?`);

  function login(username, password, client) {
    const u = db.prepare(`SELECT u.*, r.code role FROM users u JOIN roles r ON r.id = u.role_id
      WHERE u.username = ?`).get(String(username || ''));
    const now = isoIn(0);
    if (!u || !u.active) {
      bcrypt.compareSync('x', DUMMY_HASH); // same timing as a real check
      audit(null, 'login.failed', 'user', username, null);
      return { error: 'Invalid username or password.' };
    }
    if (u.locked_until && u.locked_until > now) {
      return { error: 'Account locked after repeated failures. Try again later.' };
    }
    if (!bcrypt.compareSync(String(password || ''), u.password_hash)) {
      const fails = u.failed_logins + 1;
      const lock = fails >= config.LOGIN_MAX_FAILS ? isoIn(config.LOGIN_LOCK_MINUTES * 60000) : null;
      db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?')
        .run(lock ? 0 : fails, lock, u.id);
      audit(u.id, 'login.failed', 'user', u.id, lock ? 'locked' : null);
      return { error: 'Invalid username or password.' };
    }
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, client) VALUES (?, ?, ?, ?)')
      .run(sha256(token), u.id, isoIn(config.SESSION_HOURS * 3600000), client || null);
    db.prepare("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = datetime('now') WHERE id = ?")
      .run(u.id);
    audit(u.id, 'login', 'user', u.id, null);
    return { token, user: publicUser(u) };
  }

  function publicUser(u) {
    return {
      id: u.id, username: u.username, full_name: u.full_name, role: u.role,
      must_change_password: !!u.must_change_password,
      permissions: permsFor.all(u.role_id).map((r) => r.code),
    };
  }

  function userFromToken(token) {
    if (!token) return null;
    const row = db.prepare(`SELECT u.*, r.code role FROM sessions s
      JOIN users u ON u.id = s.user_id JOIN roles r ON r.id = u.role_id
      WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.active = 1`).get(sha256(token));
    return row ? publicUser(row) : null;
  }

  function logout(token) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token || ''));
  }

  function tokenOf(req) {
    const h = req.headers.authorization || '';
    return h.startsWith('Bearer ') ? h.slice(7) : null;
  }

  // Middleware: any logged-in user. Users with a temporary password may only change it.
  function required(req, res, next) {
    const user = userFromToken(tokenOf(req));
    if (!user) return res.status(401).json({ error: 'Not logged in.' });
    if (user.must_change_password && req.path !== '/auth/password' && req.path !== '/auth/me') {
      return res.status(403).json({ error: 'Password change required.', code: 'must_change_password' });
    }
    req.user = user;
    req.token = tokenOf(req);
    next();
  }

  function can(perm) {
    return function (req, res, next) {
      if (!req.user || req.user.permissions.indexOf(perm) < 0) {
        return res.status(403).json({ error: 'You do not have permission: ' + perm });
      }
      next();
    };
  }

  return { login, logout, userFromToken, required, can, tokenOf };
}

module.exports = { makeAuth, passwordProblem, sha256 };
