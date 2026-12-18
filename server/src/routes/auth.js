'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { passwordProblem } = require('../auth');

module.exports = function (ctx) {
  const { db, auth, audit } = ctx;
  const r = express.Router();

  r.post('/auth/login', (req, res) => {
    const out = auth.login(req.body.username, req.body.password, req.get('user-agent'));
    if (out.error) return res.status(401).json(out);
    res.json(out);
  });

  r.use(auth.required);

  r.get('/auth/me', (req, res) => res.json(req.user));

  r.post('/auth/logout', (req, res) => {
    auth.logout(req.token);
    audit(req.user.id, 'logout', 'user', req.user.id);
    res.json({ ok: true });
  });

  r.post('/auth/password', (req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!bcrypt.compareSync(String(req.body.current_password || ''), u.password_hash)) {
      return res.status(400).json({ error: 'Current password is wrong.' });
    }
    const problem = passwordProblem(req.body.new_password);
    if (problem) return res.status(400).json({ error: problem });
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?')
      .run(bcrypt.hashSync(req.body.new_password, 10), u.id);
    // End every other session of this user.
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(u.id, require('../auth').sha256(req.token));
    audit(u.id, 'password.change', 'user', u.id);
    res.json({ ok: true });
  });

  // ---- user management (SRS 4.15) ----
  r.get('/users', auth.can('users.manage'), (req, res) => {
    res.json(db.prepare(`SELECT u.id, u.username, u.full_name, r.code role, u.active, u.last_login_at, u.created_at
      FROM users u JOIN roles r ON r.id = u.role_id ORDER BY u.username`).all());
  });

  r.get('/roles', auth.can('users.manage'), (req, res) => {
    res.json(db.prepare('SELECT code, name FROM roles ORDER BY id').all());
  });

  r.post('/users', auth.can('users.manage'), (req, res) => {
    const b = req.body;
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(b.username || '')) return res.status(400).json({ error: 'Username: 3-32 letters, digits, _ . -' });
    const problem = passwordProblem(b.password);
    if (problem) return res.status(400).json({ error: problem });
    const role = db.prepare('SELECT id FROM roles WHERE code = ?').get(b.role);
    if (!role) return res.status(400).json({ error: 'Unknown role.' });
    try {
      const id = db.prepare(`INSERT INTO users (username, full_name, password_hash, role_id, must_change_password)
        VALUES (?, ?, ?, ?, 1)`).run(b.username, b.full_name || null, bcrypt.hashSync(b.password, 10), role.id).lastInsertRowid;
      audit(req.user.id, 'user.create', 'user', id, b.role);
      res.status(201).json({ id });
    } catch (e) {
      if (/UNIQUE/.test(e.message)) return res.status(409).json({ error: 'Username already exists.' });
      throw e;
    }
  });

  r.patch('/users/:id', auth.can('users.manage'), (req, res) => {
    const id = Number(req.params.id);
    const b = req.body;
    if (id === req.user.id && (b.active === false || (b.role && b.role !== 'admin'))) {
      return res.status(400).json({ error: 'You cannot disable or demote your own account.' });
    }
    if (b.role) {
      const role = db.prepare('SELECT id FROM roles WHERE code = ?').get(b.role);
      if (!role) return res.status(400).json({ error: 'Unknown role.' });
      db.prepare('UPDATE users SET role_id = ? WHERE id = ?').run(role.id, id);
    }
    if (typeof b.active === 'boolean') {
      db.prepare('UPDATE users SET active = ? WHERE id = ?').run(b.active ? 1 : 0, id);
      if (!b.active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    }
    if (b.password) {
      const problem = passwordProblem(b.password);
      if (problem) return res.status(400).json({ error: problem });
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(bcrypt.hashSync(b.password, 10), id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    }
    audit(req.user.id, 'user.update', 'user', id, JSON.stringify({ role: b.role, active: b.active, password_reset: !!b.password }));
    res.json({ ok: true });
  });

  return r;
};
