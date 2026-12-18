/* ABIS desktop UI. Plain JavaScript, no build step, works offline. */
(function () {
  'use strict';

  var state = { token: sessionStorage.getItem('abis.token'), user: null, species: [], ws: null, stream: null, timer: null };
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var main = $('#main');

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function can(p) { return state.user && state.user.permissions.indexOf(p) >= 0; }
  function fmt(n, d) { return n == null ? '–' : Number(n).toFixed(d == null ? 3 : d); }
  function pct(n) { return n == null ? '–' : n + '%'; }
  function badge(v) { return '<span class="badge b-' + esc(v) + '">' + esc(String(v).replace(/_/g, ' ')) + '</span>'; }
  function toast(msg, bad) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (bad ? ' bad' : '');
    clearTimeout(toast.t);
    toast.t = setTimeout(function () { t.className = 'toast hidden'; }, 4500);
  }

  // ---------- icons and page header ----------
  // Inline SVG (stroke icons, 24 px grid). No icon font or network request.
  var ICONS = {
    logo: '<path d="M6.5 8.5C4.5 8.5 3 7.4 2.5 5.5c2 0 3.6.4 4.6 1.3M17.5 8.5c2 0 3.5-1.1 4-3-2 0-3.6.4-4.6 1.3"/><path d="M7 6.8C8 4.8 9.8 4 12 4s4 .8 5 2.8c1 2.1.9 5-.1 8-.6 1.8-.9 3.6-.9 5 0 1-1.8 1.7-4 1.7s-4-.7-4-1.7c0-1.4-.3-3.2-.9-5-1-3-1.1-5.9-.1-8z"/><path d="M9.6 10.2h.01M14.4 10.2h.01M10 17.6h.01M14 17.6h.01"/>',
    dashboard: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
    identify: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3"/>',
    animals: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h10M7 13h10M7 17h6"/>',
    register: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M19 8v6M16 11h6"/>',
    enroll: '<path d="M6.5 6.5A8 8 0 0 1 20 12v1.5M4.5 9.5A8 8 0 0 0 4 12v2M8 12a4 4 0 0 1 8 0v2.5a8 8 0 0 1-1.5 4.7M12 12v3.5a6 6 0 0 1-1.6 4.1M8 15.5a9 9 0 0 1-.6 3.5"/>',
    unknowns: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.3a2.6 2.6 0 0 1 5 1c0 1.7-2.5 2.2-2.5 3.9M12 17.2h.01"/>',
    tracking: '<path d="M12 21s-7-6.3-7-11.5a7 7 0 0 1 14 0C19 14.7 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    cameras: '<rect x="2.5" y="6.5" width="13" height="11" rx="2"/><path d="M15.5 10.5l6-3.5v10l-6-3.5"/>',
    models: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/><rect x="10" y="10" width="4" height="4"/><path d="M9.5 2.5v4M14.5 2.5v4M9.5 17.5v4M14.5 17.5v4M2.5 9.5h4M2.5 14.5h4M17.5 9.5h4M17.5 14.5h4"/>',
    reports: '<path d="M3.5 20.5h17M7 17v-6M12 17V6M17 17v-9"/>',
    users: '<circle cx="12" cy="8" r="3.8"/><path d="M4.5 20.5c0-4 3.4-6.5 7.5-6.5s7.5 2.5 7.5 6.5"/>',
    backup: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
    integrations: '<path d="M4 8.5h14l-3.5-3.5M20 15.5H6l3.5 3.5"/>',
    settings: '<path d="M4 6.5h9M17 6.5h3M4 12h3M11 12h9M4 17.5h11M19 17.5h1"/><circle cx="15" cy="6.5" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17.5" r="2"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.5M4 4.5V9h4.5M4 13a8 8 0 0 0 14.6 4.5M20 19.5V15h-4.5"/>',
    logout: '<path d="M14.5 4.5h4.5v15h-4.5M10 8l-4 4 4 4M6 12h10"/>',
    wifi: '<path d="M2 9a15 15 0 0 1 20 0M5.2 12.6a10.5 10.5 0 0 1 13.6 0M8.6 16.1a5.5 5.5 0 0 1 6.8 0M12 19.6h.01"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 2"/>',
    tag: '<path d="M3 12.2V4h8.2l9.3 9.3-8.2 8.2z"/><path d="M7.5 8h.01"/>',
    shield: '<path d="M12 3l8 3v6c0 4.8-3.4 7.9-8 9-4.6-1.1-8-4.2-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
    paw: '<ellipse cx="12" cy="16.5" rx="4.2" ry="3.6"/><ellipse cx="6" cy="11" rx="1.8" ry="2.3"/><ellipse cx="18" cy="11" rx="1.8" ry="2.3"/><ellipse cx="9.3" cy="6.8" rx="1.7" ry="2.3"/><ellipse cx="14.7" cy="6.8" rx="1.7" ry="2.3"/>'
  };
  function icon(name) {
    return '<svg class="i" viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
  }
  Array.prototype.forEach.call(document.querySelectorAll('[data-icon]'), function (el) {
    var label = el.tagName === 'A' ? el.textContent : '';
    el.innerHTML = icon(el.getAttribute('data-icon')) + (label ? '<span class="lbl">' + esc(label) + '</span>' : '');
    if (label) el.title = label;
  });

  var PAGES = {
    dashboard: ['Dashboard', 'System overview and today’s identifications'],
    identify: ['Live Identification', 'Identify animals from a photo or a live camera'],
    animals: ['Animal Registry', 'Registered animals, their tags and enrollment state'],
    register: ['Register Animal', 'Add a new animal to the registry'],
    enroll: ['Biometric Enrollment', 'Reference photos used for biometric matching'],
    unknowns: ['Unknown Animals', 'Animals seen by ABIS but not matched to the registry'],
    tracking: ['Animal Tracking', 'Sightings from identifications and manual observations'],
    cameras: ['Camera & Devices', 'Cameras, capture devices and other inputs connected to ABIS'],
    models: ['AI Model Management', 'Installed models, reference data and the local AI engine'],
    reports: ['Reports & Analytics', 'Identification reports, animal analytics and exports'],
    users: ['User Management', 'Accounts, roles and access'],
    backup: ['Backup & Restore', 'Back up and verify the database and photos'],
    integrations: ['ERP Integration', 'ERP systems, Livestock IIMS, RFID readers and file exchange'],
    settings: ['System Settings', 'System, security, devices, database and decision thresholds']
  };
  function setPage(name) {
    var p = PAGES[name] || PAGES.dashboard;
    var key = PAGES[name] ? name : 'dashboard';
    $('#page-icon').innerHTML = icon(key);
    $('#page-title').textContent = p[0];
    $('#page-sub').textContent = p[1];
    document.title = p[0] + ' – ABIS';
  }

  // Header status: AI engine (polled), local clock, local-network live updates.
  function two(n) { return (n < 10 ? '0' : '') + n; }
  function tickClock() {
    var d = new Date();
    $('#clock').innerHTML = icon('clock') + '<span>' + d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) +
      '&nbsp;&nbsp;' + two(d.getHours()) + ':' + two(d.getMinutes()) + '</span>';
  }
  function setEngine(e) {
    var st = (e && e.status) || 'offline';
    var pill = $('#engine-pill');
    var cls = st === 'ready' ? 'ok' : st === 'offline' || st === 'error' ? 'bad' : 'warn';
    var text = st === 'ready' ? 'AI engine: ready' : st === 'offline' ? 'AI engine: offline' : 'AI engine: ' + st.replace(/_/g, ' ');
    pill.className = 'pill ' + cls;
    pill.innerHTML = '<i class="dot' + (cls === 'ok' ? '' : ' ' + cls) + '"></i><span>' + esc(text) + '</span>';
    pill.title = e && (e.embedder_version || e.error) ? (e.embedder_version ? 'Embedder ' + e.embedder_version : e.error) : 'AI engine state, checked every 30 s';
  }
  function pollStatus() {
    if (!state.token) return;
    GET('/status').then(function (s) { setEngine(s.ai_engine); }).catch(function () { setEngine({ status: 'offline' }); });
  }
  function startHeader() {
    tickClock(); pollStatus();
    clearInterval(state.headerTimer);
    state.headerTimer = setInterval(function () { tickClock(); pollStatus(); }, 30000);
  }
  function setNet(up) {
    $('#net').classList.toggle('down', !up);
    $('#net .dot').className = 'dot' + (up ? '' : ' warn');
    $('#net-state').textContent = up ? 'Local network · live' : 'Local network · reconnecting';
    var live = $('#live-flag');
    if (live) { live.className = 'live' + (up ? '' : ' off'); live.lastChild.textContent = up ? 'LIVE' : 'NOT LIVE'; }
  }

  // ---------- API ----------
  function api(method, url, body, isForm) {
    var opts = { method: method, headers: {} };
    if (state.token) opts.headers.Authorization = 'Bearer ' + state.token;
    if (body && !isForm) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    if (isForm) opts.body = body;
    return fetch('/api' + url, opts).then(function (res) {
      if (res.status === 401 && url !== '/auth/login') { logout(true); throw new Error('Session expired. Sign in again.'); }
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var e = new Error(data.error || ('HTTP ' + res.status));
          e.code = data.code;
          throw e;
        }
        return data;
      });
    });
  }
  var GET = function (u) { return api('GET', u); };
  var POST = function (u, b) { return api('POST', u, b); };

  // Biometric photos need the session header, so load them as blobs.
  var blobCache = {};
  function loadImages(root) {
    Array.prototype.forEach.call((root || document).querySelectorAll('img[data-img]'), function (img) {
      var id = img.getAttribute('data-img');
      if (!id || id === 'null') return;
      if (blobCache[id]) { img.src = blobCache[id]; return; }
      fetch('/api/images/' + id, { headers: { Authorization: 'Bearer ' + state.token } })
        .then(function (r) { return r.ok ? r.blob() : null; })
        .then(function (b) { if (b) { blobCache[id] = URL.createObjectURL(b); img.src = blobCache[id]; } });
    });
  }
  function download(url, name) {
    fetch('/api' + url, { headers: { Authorization: 'Bearer ' + state.token } })
      .then(function (r) { if (!r.ok) throw new Error('Export failed'); return r.blob(); })
      .then(function (b) {
        var a = document.createElement('a');
        a.href = URL.createObjectURL(b); a.download = name; a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
      }).catch(function (e) { toast(e.message, true); });
  }

  // ---------- session ----------
  function showLogin() {
    $('#app-view').classList.add('hidden');
    $('#login-view').classList.remove('hidden');
  }
  function logout(silent) {
    if (!silent && state.token) api('POST', '/auth/logout').catch(function () {});
    state.token = null; state.user = null;
    clearInterval(state.headerTimer);
    sessionStorage.removeItem('abis.token');
    stopCamera();
    if (state.ws) { state.ws.close(); state.ws = null; }
    showLogin();
  }
  $('#login-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var f = ev.target;
    $('#login-error').textContent = '';
    POST('/auth/login', { username: f.username.value, password: f.password.value }).then(function (r) {
      state.token = r.token;
      sessionStorage.setItem('abis.token', r.token);
      f.password.value = '';
      start();
    }).catch(function (e) { $('#login-error').textContent = e.message; });
  });
  $('#logout').addEventListener('click', function () { logout(false); });

  function start() {
    GET('/auth/me').then(function (u) {
      state.user = u;
      $('#login-view').classList.add('hidden');
      $('#app-view').classList.remove('hidden');
      startHeader();
      $('#who').textContent = u.full_name || u.username;
      Array.prototype.forEach.call(document.querySelectorAll('.side a[data-perm]'), function (a) {
        a.classList.toggle('hidden', !can(a.getAttribute('data-perm')));
      });
      if (u.must_change_password) return renderChangePassword();
      return GET('/species').then(function (s) {
        state.species = s;
        connectWs();
        route();
      });
    }).catch(function () { showLogin(); });
  }

  function connectWs() {
    if (state.ws) return;
    var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    var ws = new WebSocket(proto + location.host + '/ws?token=' + encodeURIComponent(state.token));
    state.ws = ws;
    ws.onmessage = function (m) {
      var ev = JSON.parse(m.data);
      if (ev.type === 'identification' && location.hash.indexOf('#/dashboard') === 0) route();
    };
    ws.onopen = function () { setNet(true); };
    ws.onclose = function () { state.ws = null; setNet(false); if (state.token) setTimeout(connectWs, 5000); };
  }

  function speciesOptions(selected, allowBlank) {
    return (allowBlank ? '<option value="">(auto / any)</option>' : '') + state.species.map(function (s) {
      return '<option value="' + esc(s.code) + '"' + (s.code === selected ? ' selected' : '') + '>' + esc(s.name) + '</option>';
    }).join('');
  }
  var BTYPES = ['body', 'face', 'muzzle', 'nose', 'coat', 'ear'];
  function btypeOptions(sel) {
    return BTYPES.map(function (b) { return '<option' + (b === sel ? ' selected' : '') + '>' + b + '</option>'; }).join('');
  }

  // ---------- router ----------
  var routes = {};
  function route() {
    stopCamera();
    var parts = (location.hash || '#/dashboard').slice(2).split('/');
    var name = parts[0] || 'dashboard';
    setPage(name);
    Array.prototype.forEach.call(document.querySelectorAll('.side a'), function (a) {
      a.classList.toggle('active', a.getAttribute('href') === '#/' + name);
    });
    var fn = routes[name] || routes.dashboard;
    // Fresh element so listeners from the previous screen are dropped.
    var fresh = main.cloneNode(false);
    main.parentNode.replaceChild(fresh, main);
    main = fresh;
    main.innerHTML = '<p class="muted">Loading…</p>';
    Promise.resolve(fn(parts.slice(1))).catch(function (e) {
      if (e.code === 'must_change_password') return renderChangePassword();
      main.innerHTML = '<div class="card error">' + esc(e.message) + '</div>';
    });
  }
  window.addEventListener('hashchange', route);

  function renderChangePassword() {
    main.innerHTML = '<div class="card" style="max-width:420px"><h2>Change your password</h2>' +
      '<p class="muted">You are using a temporary password. Choose a new one (10+ characters, letters and numbers).</p>' +
      '<form id="pw" class="grid"><label>Current password<input type="password" name="cur" required></label>' +
      '<label>New password<input type="password" name="nw" required minlength="10"></label>' +
      '<label>Repeat new password<input type="password" name="nw2" required></label>' +
      '<button>Save password</button><p class="error" id="pw-err"></p></form></div>';
    $('#pw').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var f = ev.target;
      if (f.nw.value !== f.nw2.value) { $('#pw-err').textContent = 'Passwords do not match.'; return; }
      POST('/auth/password', { current_password: f.cur.value, new_password: f.nw.value })
        .then(function () { toast('Password changed.'); start(); })
        .catch(function (e) { $('#pw-err').textContent = e.message; });
    });
  }

  // ---------- dashboard ----------
  // Status colours are fixed per result and always shown next to a text label.
  var RESULT_META = {
    confirmed: ['Confirmed', 'var(--ok)'],
    uncertain: ['Uncertain (needs review)', 'var(--warn)'],
    unknown: ['Unknown animal', 'var(--serious)'],
    rejected_image: ['Photo rejected', 'var(--bad)']
  };
  var RESULT_ORDER = ['confirmed', 'uncertain', 'unknown', 'rejected_image'];
  function statCard(cls, ic, label, value, sub, href) {
    return '<a class="stat ' + cls + '" href="' + href + '"><span class="ic">' + icon(ic) + '</span><div><div class="k">' + esc(label) +
      '</div><div class="v">' + esc(value) + '</div><div class="s">' + esc(sub) + '</div></div></a>';
  }
  function hhmm(t) { return t ? String(t).slice(11, 16) : ''; }
  function whoOf(e) { return e.abis_id || e.temp_id || (RESULT_META[e.result] || [e.result])[0]; }
  function eventHref(e) { return e.animal_id ? '#/animals/' + e.animal_id : e.temp_id ? '#/unknowns' : '#/identify'; }

  routes.dashboard = function () {
    return GET('/dashboard').then(function (d) {
      var eng = d.ai_engine || {};
      var m = d.recognition_metrics;
      var live = !!(state.ws && state.ws.readyState === 1);
      var enrolledPct = d.registered_animals ? Math.round(100 * d.enrolled_animals / d.registered_animals) : 0;

      // Latest identification
      var e = d.recent_events[0];
      var latest = '<div class="empty">No identifications yet.<br><a href="#/identify">Identify an animal →</a></div>';
      if (e) {
        var meta = RESULT_META[e.result] || [e.result, 'var(--muted)'];
        latest = '<div class="latest"><div class="shot">' + (e.image_id ? '<img data-img="' + e.image_id + '" alt="Photo of the latest identification">' :
          '<span class="no-shot">' + icon('cameras') + 'No photo kept</span>') +
          '<span class="tag" style="color:' + meta[1] + '">' + esc(whoOf(e)) + (e.similarity != null ? ' · ' + fmt(e.similarity) : '') + '</span></div>' +
          '<div class="facts"><div class="row"><span class="who">' + esc(whoOf(e)) + '</span>' + badge(e.result) + '</div>' +
          (e.animal_name ? '<div class="muted">' + esc(e.animal_name) + '</div>' : '') +
          '<div class="fact"><span>Species</span><span>' + esc(e.species || 'not determined') + '</span></div>' +
          (e.abis_id ? '<div class="fact"><span>Breed / sex</span><span>' + esc([e.breed, e.sex].filter(Boolean).join(' · ') || '–') + '</span></div>' : '') +
          '<div class="fact"><span>Similarity</span><span>' + fmt(e.similarity) + ' <span class="muted small">(cosine, 0–1)</span></span></div>' +
          '<div class="fact"><span>Method</span><span>' + esc(e.biometric_type) + '</span></div>' +
          '<div class="fact"><span>Camera</span><span>' + esc(e.camera || 'this computer / upload') + '</span></div>' +
          '<div class="fact"><span>Time (UTC)</span><span>' + esc(e.created_at) + '</span></div>' +
          '<div class="fact"><span>Checked</span><span>' + badge(e.verification_status) + '</span></div>' +
          '<span class="spacer"></span><div class="row">' +
          (e.animal_id ? '<a class="btn" href="#/animals/' + e.animal_id + '">View profile</a>' : '') +
          (e.temp_id ? '<a class="btn" href="#/unknowns">Review unknown</a>' : '') +
          (can('identify.run') ? '<a class="btn violet" href="#/identify">Identify another</a>' : '') + '</div></div></div>';
      }

      // Today's results: one segmented bar + labelled legend (the legend doubles as the table view).
      var byRes = {};
      d.today_by_result.forEach(function (r) { byRes[r.result] = r.n; });
      var total = d.identifications_today;
      var seg = total ? RESULT_ORDER.filter(function (k) { return byRes[k]; }).map(function (k) {
        return '<span style="flex:' + byRes[k] + ';background:' + RESULT_META[k][1] + '" title="' + esc(RESULT_META[k][0]) + ': ' + byRes[k] +
          ' (' + Math.round(100 * byRes[k] / total) + '%)"></span>';
      }).join('') : '';
      var legend = RESULT_ORDER.map(function (k) {
        var n = byRes[k] || 0;
        return '<span class="sw" style="background:' + RESULT_META[k][1] + '"></span><span>' + esc(RESULT_META[k][0]) + '</span>' +
          '<span class="n">' + n + '</span><span class="p">' + (total ? Math.round(100 * n / total) + '%' : '–') + '</span>';
      }).join('');
      var maxSp = d.today_by_species.reduce(function (a, s) { return Math.max(a, s.n); }, 0);
      var bySpecies = d.today_by_species.length ? '<div class="hbars">' + d.today_by_species.map(function (s) {
        return '<span>' + esc(s.name || 'Not determined') + '</span><span class="track"><span style="width:' + Math.round(100 * s.n / maxSp) +
          '%" title="' + esc(s.name || 'Not determined') + ': ' + s.n + '"></span></span><b class="num">' + s.n + '</b>';
      }).join('') + '</div>' : '<p class="muted small">No identifications today.</p>';

      // Registered animals per species
      var used = d.species_counts.filter(function (s) { return s.n; });
      var unused = d.species_counts.filter(function (s) { return !s.n; });
      var strip = (used.length ? '' : '<p class="muted">No animals registered yet.</p>') + '<div class="species-strip">' + used.map(function (s) {
        return '<a class="sp" href="#/animals"><div class="ic">' + icon('paw') + '</div><div class="nm">' + esc(s.name) +
          '</div><div class="v">' + s.n + '</div><div class="s">' + (s.enrolled || 0) + ' enrolled</div></a>';
      }).join('') + '</div>' +
        (unused.length ? '<p class="small muted" style="margin:12px 0 0">No animals yet: ' + unused.map(function (s) { return esc(s.name); }).join(', ') + '</p>' : '');

      var recent = d.recent_events.slice(0, 8);
      var recentHtml = recent.length ? '<div class="recent">' + recent.map(function (x) {
        return '<a href="' + eventHref(x) + '"><img class="thumb" data-img="' + x.image_id + '" alt=""><span class="id">' + esc(whoOf(x)) + '</span>' +
          '<span class="muted">' + esc(x.species || '–') + '</span><span>' + badge(x.result) + (x.similarity != null ? ' <b class="small">' + fmt(x.similarity) + '</b>' : '') +
          '</span><span class="t">' + esc(hhmm(x.created_at)) + '</span></a>';
      }).join('') + '</div>' : '<p class="muted">No identifications yet.</p>';

      main.innerHTML =
        '<div class="stats">' +
        statCard('blue', 'tag', 'Registered animals', d.registered_animals, d.species_count + ' species in use', '#/animals') +
        statCard('green', 'shield', 'Fully enrolled', d.enrolled_animals, enrolledPct + '% of registered animals', can('enroll.write') ? '#/enroll' : '#/animals') +
        statCard('violet', 'identify', 'Identified today', total, d.active_cameras + ' active camera(s)', '#/identify') +
        statCard('amber', 'unknowns', 'Open unknown animals', d.open_unknowns, 'waiting for review', '#/unknowns') +
        '</div>' +
        '<div class="dash">' +
        '<section class="card"><div class="panel-head">' + icon('cameras') + '<h3>Latest identification</h3><span class="spacer"></span>' +
        '<span id="live-flag" class="live' + (live ? '' : ' off') + '"><i class="dot' + (live ? '' : ' warn') + '"></i>' + (live ? 'LIVE' : 'NOT LIVE') + '</span></div>' + latest + '</section>' +
        '<section class="card"><div class="panel-head"><h3>Identifications <span class="muted">(today)</span></h3></div>' +
        '<div class="row"><span class="big">' + total + '</span><span class="muted">identification event(s) since 00:00 UTC</span></div>' +
        '<div class="seg' + (total ? '' : ' none') + '">' + seg + '</div><div class="legend">' + legend + '</div>' +
        '<h3>By species</h3>' + bySpecies + '</section>' +
        '<section class="card"><div class="panel-head"><h3>Registered animals <span class="muted">(by species)</span></h3></div>' + strip + '</section>' +
        '<section class="card"><div class="panel-head"><h3>Recent identifications</h3><span class="spacer"></span><a href="#/tracking">View all</a></div>' + recentHtml + '</section>' +
        '</div>' +
        '<div class="card" style="margin-top:16px"><div class="panel-head"><h3>Recognition performance <span class="muted">(last 30 days, checked results only)</span></h3>' +
        '<span class="spacer"></span><span class="small muted">AI engine ' + badge(eng.status || 'offline') + ' ' + esc(eng.embedder_version || eng.error || '') + '</span></div>' +
        (m.length ? table(['Species / method', 'Checked', 'Rank-1', 'FAR', 'FRR', 'Unknown rejection'], m.map(function (g) {
          return [esc(g.group), g.verified, pct(g.rank1_pct), pct(g.far_pct), pct(g.frr_pct), pct(g.unknown_rejection_pct)];
        }), [1, 2, 3, 4, 5]) : '<p class="muted">Not measured yet. Accuracy is calculated only from results someone has marked correct or wrong on the Live Identification screen.</p>') +
        '</div>';
      loadImages(main);
    });
  };
  function tile(k, v) { return '<div class="tile"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div>'; }
  function table(head, rows, numCols, rowAttrs) {
    numCols = numCols || [];
    if (!rows.length) return '<p class="muted">Nothing to show.</p>';
    return '<table><thead><tr>' + head.map(function (h, i) { return '<th' + (numCols.indexOf(i) >= 0 ? ' class="num"' : '') + '>' + esc(h) + '</th>'; }).join('') +
      '</tr></thead><tbody>' + rows.map(function (r, ri) {
        return '<tr' + (rowAttrs ? rowAttrs(ri) : '') + '>' + r.map(function (c, i) { return '<td' + (numCols.indexOf(i) >= 0 ? ' class="num"' : '') + '>' + (c == null ? '' : c) + '</td>'; }).join('') + '</tr>';
      }).join('') + '</tbody></table>';
  }

  // ---------- registration ----------
  routes.register = function () {
    return Promise.all([GET('/farms')]).then(function (res) {
      var farms = res[0];
      main.innerHTML = '<form id="reg" class="card">' +
        '<div class="form">' +
        '<label>Species *<select name="species" required>' + speciesOptions('cattle') + '</select></label>' +
        '<label>Breed<select name="breed_id"><option value="">(not set)</option></select></label>' +
        '<label>Name<input name="name"></label>' +
        '<label>Sex<select name="sex"><option value="unknown">unknown</option><option>female</option><option>male</option></select></label>' +
        '<label>Date of birth<input type="date" name="date_of_birth"></label>' +
        '<label>Colour<input name="color"></label>' +
        '<label>Farm<select name="farm_id">' + farms.map(function (f) { return '<option value="' + f.id + '">' + esc(f.name) + '</option>'; }).join('') + '</select></label>' +
        '<label>Owner name<input name="owner_name"></label>' +
        '<label>Owner contact<input name="owner_contact"></label>' +
        '<label>RFID (optional)<input name="rfid"></label>' +
        '<label>Ear tag (optional)<input name="ear_tag"></label>' +
        '</div><p class="muted small">The internal ABIS ID is generated automatically. After saving you will go to biometric enrollment.</p>' +
        '<div class="row"><button>Register animal</button>' +
        (can('species.manage') ? '<span class="spacer"></span><input id="new-breed" placeholder="New breed name"><button type="button" class="secondary" id="add-breed">Add breed</button>' : '') +
        '</div></form>';
      var form = $('#reg');
      function loadBreeds() {
        return GET('/breeds?species=' + encodeURIComponent(form.species.value)).then(function (b) {
          form.breed_id.innerHTML = '<option value="">(not set)</option>' + b.map(function (x) { return '<option value="' + x.id + '">' + esc(x.name) + '</option>'; }).join('');
        });
      }
      form.species.addEventListener('change', loadBreeds);
      loadBreeds();
      var addBreed = $('#add-breed');
      if (addBreed) addBreed.addEventListener('click', function () {
        var name = $('#new-breed').value.trim();
        if (!name) return;
        POST('/breeds', { species: form.species.value, name: name }).then(function (r) {
          $('#new-breed').value = '';
          return loadBreeds().then(function () { form.breed_id.value = r.id; });
        }).catch(function (e) { toast(e.message, true); });
      });
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var body = {};
        Array.prototype.forEach.call(form.elements, function (el) { if (el.name) body[el.name] = el.value; });
        body.breed_id = body.breed_id ? Number(body.breed_id) : null;
        body.farm_id = body.farm_id ? Number(body.farm_id) : null;
        POST('/animals', body).then(function (a) {
          toast('Registered ' + a.abis_id + '. Now enroll photos.');
          location.hash = '#/enroll/' + a.id;
        }).catch(function (e) { toast(e.message, true); });
      });
    });
  };

  // ---------- enrollment ----------
  routes.enroll = function (args) {
    if (!args[0]) {
      return GET('/animals?limit=200').then(function (r) {
        main.innerHTML = '<p class="muted">Choose an animal. Animals need at least 3 accepted photos to be fully enrolled.</p>' +
          animalTable(r.rows, function (a) { return '#/enroll/' + a.id; });
        bindRows(); loadImages(main);
      });
    }
    return GET('/animals/' + args[0]).then(function (a) {
      var sp = state.species.filter(function (s) { return s.code === a.species; })[0] || {};
      main.innerHTML = '<h2>Enroll ' + esc(a.abis_id) + (a.name ? ' · ' + esc(a.name) : '') + ' ' + badge(a.enrollment_status) + '</h2>' +
        '<div class="grid cols-2"><div class="card">' +
        '<p class="muted small">Recommended for ' + esc(sp.name) + ': primary <b>' + esc(sp.primary_biometric) + '</b>, secondary <b>' + esc(sp.secondary_biometric) + '</b>. ' +
        'Take front, left and right photos. For close-up types (muzzle, nose, face, ear, coat) fill the frame with that region.</p>' +
        '<div class="form"><label>Biometric type<select id="btype">' + btypeOptions('body') + '</select></label>' +
        '<label>View<select id="view"><option>front</option><option>left</option><option>right</option><option>region</option><option>other</option></select></label></div>' +
        '<h3>Upload photos</h3><input type="file" id="files" accept="image/*" multiple>' +
        '<h3>Or capture from camera</h3><div class="stage"><video id="video" autoplay playsinline muted></video></div>' +
        '<div class="row" style="margin-top:8px"><button class="secondary" id="cam-on">Start camera</button><button id="snap" disabled>Capture and enroll</button></div>' +
        (can('identify.verify') ? '<label class="row small" style="flex-direction:row;margin-top:10px"><input type="checkbox" id="force"> Enroll even if it resembles another animal (supervisor override)</label>' : '') +
        '<div id="enroll-out" style="margin-top:12px"></div></div>' +
        '<div class="card"><h3 style="margin-top:0">Enrolled photos</h3><div class="gallery">' +
        a.images.filter(function (i) { return i.purpose === 'enrollment'; }).map(function (i) {
          return '<figure><img data-img="' + i.id + '" alt=""><figcaption>' + esc(i.view) + ' · q ' + fmt(i.quality_score, 2) + '</figcaption></figure>';
        }).join('') + '</div>' +
        '<h3>Biometric profiles</h3>' + table(['Type', 'Model version', 'Embeddings'], a.profiles.map(function (p) {
          return [esc(p.biometric_type), '<span class="small">' + esc(p.model_version) + '</span>', p.embeddings];
        }), [2]) + '</div></div>';
      loadImages(main);
      function send(files) {
        var fd = new FormData();
        files.forEach(function (f) { fd.append('images', f.blob || f, f.name || 'capture.jpg'); });
        fd.append('biometric_type', $('#btype').value);
        fd.append('view', $('#view').value);
        if ($('#force') && $('#force').checked) fd.append('force', '1');
        $('#enroll-out').innerHTML = '<p class="muted">Processing ' + files.length + ' photo(s)…</p>';
        return api('POST', '/animals/' + a.id + '/enroll', fd, true).then(function (r) {
          $('#enroll-out').innerHTML = '<p><b>' + r.accepted + '</b> accepted, <b>' + r.rejected + '</b> rejected. Status: ' + badge(r.enrollment_status) + '</p>' +
            r.results.map(function (x) {
              return '<div class="result ' + (x.status === 'accepted' ? 'confirmed' : 'unknown') + '">' + esc(x.file) + ': ' + badge(x.status === 'accepted' ? 'ok' : 'error') + ' ' +
                esc(x.reason || ('quality ' + fmt(x.quality && x.quality.score, 2))) + '</div>';
            }).join('');
          if (r.accepted) setTimeout(function () { routes.enroll([a.id]); }, 1500);
        }).catch(function (e) { $('#enroll-out').innerHTML = '<p class="error">' + esc(e.message) + '</p>'; });
      }
      $('#files').addEventListener('change', function (ev) { if (ev.target.files.length) send(Array.prototype.slice.call(ev.target.files)); });
      $('#cam-on').addEventListener('click', function () { startCamera($('#video')).then(function () { $('#snap').disabled = false; }); });
      $('#snap').addEventListener('click', function () {
        grab($('#video')).then(function (blob) { send([{ blob: blob, name: 'capture.jpg' }]); });
      });
    });
  };

  // ---------- camera helpers (USB webcam via the browser; SRS 4.10) ----------
  function startCamera(video) {
    if (!navigator.mediaDevices) { toast('Camera not available in this window.', true); return Promise.reject(); }
    return navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
      .then(function (s) { state.stream = s; video.srcObject = s; return new Promise(function (r) { video.onloadedmetadata = r; }); })
      .catch(function (e) { toast('Could not open camera: ' + e.message, true); throw e; });
  }
  function stopCamera() {
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    if (state.stream) { state.stream.getTracks().forEach(function (t) { t.stop(); }); state.stream = null; }
  }
  function grab(video) {
    var c = document.createElement('canvas');
    c.width = video.videoWidth; c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    return new Promise(function (r) { c.toBlob(r, 'image/jpeg', 0.92); });
  }

  // ---------- live identification (SRS 5.3) ----------
  var RESULT_HEAD = {
    confirmed: ['✓', 'Identified'],
    uncertain: ['?', 'Possible match'],
    unknown: ['!', 'Unknown animal'],
    rejected_image: ['✗', 'Photo not usable']
  };
  routes.identify = function () {
    return GET('/cameras').then(function (cams) {
      main.innerHTML = '<div class="card toolbar id-bar">' +
        '<label>Species<select id="sp">' + speciesOptions('', true) + '</select></label>' +
        '<label>Biometric method<select id="btype">' + btypeOptions('body') + '</select></label>' +
        '<label>Camera<select id="cam"><option value="">(this computer)</option>' + cams.filter(function (c) { return c.enabled; }).map(function (c) { return '<option value="' + c.id + '">' + esc(c.name) + '</option>'; }).join('') + '</select></label>' +
        '<label>Location<input id="loc" placeholder="e.g. milking parlour"></label><span class="spacer"></span>' +
        '<label class="btn secondary file-btn">' + icon('animals') + 'Choose photo<input type="file" id="file" accept="image/*"></label>' +
        '<button class="qa-b green" id="cam-on" style="padding:7px 14px">' + icon('cameras') + 'Start camera</button>' +
        '<button id="snap" disabled>' + icon('identify') + 'Identify frame</button>' +
        '<label class="row small" style="flex-direction:row;align-self:center"><input type="checkbox" id="auto" disabled> every 3 s</label></div>' +
        '<div class="id-grid"><div>' +
        '<div class="stage"><span class="live off stage-chip" id="stage-chip"><i class="dot warn"></i>NO IMAGE</span><span class="stage-time" id="stage-time"></span>' +
        '<div class="hint" id="hint">No image yet. Choose a photo or start the camera.</div><video id="video" autoplay playsinline muted class="hidden"></video><img id="still" class="hidden" alt=""><canvas id="overlay"></canvas></div>' +
        '<div class="mini-stats" id="today"></div></div>' +
        '<div><div id="results"><section class="card"><div class="panel-head">' + icon('identify') + '<h3>Identification result</h3></div><p class="muted" style="margin:0">' +
        'Choose a photo or start the camera. The result shows the matched animal, the similarity score and the method. ' +
        'Possible matches are never assigned automatically: confirm or correct them here.</p></section></div>' +
        '<section class="card" style="margin-top:16px"><div class="panel-head">' + icon('clock') + '<h3>Recent identifications</h3><span class="spacer"></span><a href="#/tracking">View all</a></div><div id="recent"></div></section>' +
        '</div></div>';
      var busy = false;
      function stamp(text, live) {
        var c = $('#stage-chip');
        c.className = 'live stage-chip' + (live ? '' : ' off');
        c.innerHTML = '<i class="dot' + (live ? '' : ' warn') + '"></i>' + esc(text);
        var d = new Date();
        $('#stage-time').textContent = d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + '  ' + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds());
      }
      function side() {
        GET('/dashboard').then(function (d) {
          var by = {};
          d.today_by_result.forEach(function (r) { by[r.result] = r.n; });
          var box = function (cls, ic, k, v) { return '<div class="ms ' + cls + '"><span class="ic">' + icon(ic) + '</span><div><div class="k">' + esc(k) + '</div><div class="v">' + v + '</div></div></div>'; };
          $('#today').innerHTML = box('blue', 'identify', 'Today', d.identifications_today) + box('green', 'shield', 'Identified', by.confirmed || 0) +
            box('violet', 'unknowns', 'Possible match', by.uncertain || 0) + box('amber', 'unknowns', 'Unknown', by.unknown || 0);
          var rec = d.recent_events.slice(0, 6);
          $('#recent').innerHTML = rec.length ? '<div class="recent">' + rec.map(function (x) {
            return '<a href="' + eventHref(x) + '"><img class="thumb" data-img="' + x.image_id + '" alt=""><span class="id">' + esc(whoOf(x)) + '</span>' +
              '<span class="muted">' + esc(x.species || '–') + '</span><span>' + badge(x.result) + (x.similarity != null ? ' <b class="small">' + fmt(x.similarity) + '</b>' : '') +
              '</span><span class="t">' + esc(hhmm(x.created_at)) + '</span></a>';
          }).join('') + '</div>' : '<p class="muted">No identifications yet.</p>';
          loadImages($('#recent'));
        }).catch(function () { /* side panels are optional */ });
      }
      side();
      function run(blob, name, srcUrl) {
        if (busy) return;
        busy = true;
        var fd = new FormData();
        fd.append('image', blob, name);
        fd.append('biometric_type', $('#btype').value);
        if ($('#sp').value) fd.append('species', $('#sp').value);
        if ($('#cam').value) fd.append('camera_id', $('#cam').value);
        if ($('#loc').value) fd.append('location', $('#loc').value);
        $('#hint').classList.add('hidden');
        if (srcUrl) { var st = $('#still'); st.src = srcUrl; st.classList.remove('hidden'); $('#video').classList.add('hidden'); }
        stamp(srcUrl ? 'PHOTO' : 'LIVE', !srcUrl);
        // The result is still saved by the server; only skip drawing it if the user left this screen meanwhile.
        api('POST', '/identify', fd, true).then(function (r) { if (!$('#still')) return; showResults(r); side(); }).catch(function (e) { toast(e.message, true); })
          .then(function () { busy = false; });
      }
      function showResults(r) {
        var media = $('#still').classList.contains('hidden') ? $('#video') : $('#still');
        drawBoxes(media, r);
        if (r.rejected) {
          $('#results').innerHTML = '<section class="card result rejected_image"><div class="panel-head">' + icon('identify') + '<h3>Identification result</h3><span class="spacer"></span>' +
            '<span class="res-chip rejected_image">✗ Photo not usable</span></div><p style="margin:0">' + esc(r.rejected) + '</p></section>';
          return;
        }
        $('#results').innerHTML = r.results.map(function (x, i) {
          var h = RESULT_HEAD[x.result] || ['', x.result];
          var a = x.animal;
          var photo = a && a.photo_id ? '<img class="ref-photo" data-img="' + a.photo_id + '" alt="Enrolled photo of ' + esc(a.abis_id) + '">' :
            '<div class="ref-photo none">' + icon(x.unknown ? 'unknowns' : 'paw') + '</div>';
          var facts = a ? kv([['Species', esc(speciesName(a.species)) + (a.breed ? ' · ' + esc(a.breed) : '')],
            ['Sex', a.sex === 'female' ? '♀ Female' : a.sex === 'male' ? '♂ Male' : 'Not recorded'], ['Age', esc(ageOf(a.date_of_birth) || 'Not recorded')]]) :
            kv([['Temp ID', esc(x.unknown ? x.unknown.temp_id : '–')], ['Seen', x.unknown ? x.unknown.sightings + ' time(s)' : '–'],
              ['Species', esc(x.species || (x.species_candidates.join(' / ') || 'not determined'))]]);
          var title = a ? '<a class="ref-id" href="#/animals/' + a.id + '">' + esc(a.abis_id) + '</a>' + (a.name ? '<div class="muted">' + esc(a.name) + '</div>' : '') :
            '<div class="ref-id">' + esc(x.unknown ? x.unknown.temp_id : h[1]) + '</div><div class="muted">Not in the registry</div>';
          var cands = x.candidates.slice(0, 5);
          var match = cands.length ? '<h3>Closest matches</h3><div class="cand-strip">' + cands.map(function (c, k) {
            var on = a && c.animal_id === a.id;
            return '<a class="cand' + (on ? ' on' : '') + '" href="#/animals/' + c.animal_id + '" title="' + esc(c.abis_id || '') + '">' +
              (c.photo_id ? '<img data-img="' + c.photo_id + '" alt="">' : '<span class="none">' + icon('paw') + '</span>') +
              '<span class="cid">' + (k + 1) + '. ' + esc(c.abis_id || 'animal #' + c.animal_id) + '</span><b>' + fmt(c.similarity) + '</b></a>';
          }).join('') + '</div>' : '';
          return '<section class="card result ' + x.result + '"' + (i ? ' style="margin-top:12px"' : '') + '><div class="panel-head">' + icon('identify') +
            '<h3>Identification result' + (r.results.length > 1 ? ' <span class="muted">#' + (i + 1) + '</span>' : '') + '</h3><span class="spacer"></span>' +
            '<span class="res-chip ' + x.result + '">' + h[0] + ' ' + esc(h[1]) + '</span></div>' +
            '<div class="ref">' + photo + '<div class="ref-facts">' + title + facts + '</div>' +
            '<div class="score"><div class="k">Similarity</div><div class="v ' + x.result + '">' + fmt(x.similarity) + '</div>' +
            '<div class="s">next ' + fmt(x.second_similarity) + '<br>accept ≥ ' + x.thresholds.accept + '</div></div></div>' +
            (x.result === 'uncertain' ? '<p class="small" style="color:var(--warn);margin:10px 0 0">Close to another animal or below the accept level. Check before you rely on it.</p>' : '') +
            match +
            (can('identify.verify') && x.result !== 'unknown' ? '<div class="row" style="margin-top:12px"><button data-ok="' + x.event_id + '">✓ Correct</button>' +
              '<input placeholder="Actual ABIS ID / blank = new animal" data-fixin="' + x.event_id + '" style="flex:1"><button class="secondary" data-fix="' + x.event_id + '">Wrong</button></div>' : '') +
            (x.result === 'unknown' ? '<div class="small" style="margin-top:10px"><a href="#/unknowns">Resolve in Unknown Animals →</a></div>' : '') +
            '<p class="small muted" style="margin:10px 0 0">' + esc(x.biometric_type) + ' · ' + esc(r.model_version) +
            (x.roi_source === 'full_frame_assumed' ? ' · whole photo used as ' + esc(x.biometric_type) + ' region' : '') + ' · similarity is cosine 0–1, not accuracy</p></section>';
        }).join('');
        loadImages($('#results'));
      }
      $('#results').addEventListener('click', function (ev) {
        var id = ev.target.getAttribute('data-ok') || ev.target.getAttribute('data-fix');
        if (!id) return;
        var body = { correct: !!ev.target.getAttribute('data-ok') };
        var p = Promise.resolve();
        if (!body.correct) {
          var v = $('[data-fixin="' + id + '"]').value.trim();
          if (v) p = GET('/animals?search=' + encodeURIComponent(v)).then(function (r) {
            var m = r.rows.filter(function (a) { return a.abis_id === v; })[0];
            if (!m) throw new Error('No animal with ABIS ID ' + v);
            body.animal_id = m.id;
          });
        }
        p.then(function () { return POST('/events/' + id + '/verify', body); })
          .then(function (r) {
            var st = String(r.verification_status || (body.correct ? 'verified correct' : 'verified wrong')).replace(/_/g, ' ');
            toast('Recorded as ' + st);
            // Keep the answer visible on the result instead of the buttons.
            var row = ev.target.closest('.row');
            row.outerHTML = '<div class="small" style="margin-top:12px;color:' + (body.correct ? 'var(--ok-ink)' : 'var(--warn)') + '">✓ Recorded: ' + esc(st) + '</div>';
            side();
          })
          .catch(function (e) { toast(e.message, true); });
      });
      $('#file').addEventListener('change', function (ev) {
        var f = ev.target.files[0];
        if (f) { stopCamera(); run(f, f.name, URL.createObjectURL(f)); }
      });
      $('#cam-on').addEventListener('click', function () {
        $('#still').classList.add('hidden'); $('#video').classList.remove('hidden'); $('#hint').classList.add('hidden');
        startCamera($('#video')).then(function () { $('#snap').disabled = false; $('#auto').disabled = false; stamp('LIVE', true); });
      });
      $('#snap').addEventListener('click', function () { grab($('#video')).then(function (b) { run(b, 'frame.jpg'); }); });
      $('#auto').addEventListener('change', function (ev) {
        if (state.timer) { clearInterval(state.timer); state.timer = null; }
        if (ev.target.checked) state.timer = setInterval(function () {
          if (state.stream) grab($('#video')).then(function (b) { run(b, 'frame.jpg'); });
        }, 3000);
      });
    });
  };
  function drawBoxes(media, r) {
    var c = $('#overlay');
    var w = r.quality.width, h = r.quality.height;
    c.width = w; c.height = h;
    var g = c.getContext('2d');
    g.clearRect(0, 0, w, h);
    g.lineWidth = Math.max(2, w / 300);
    g.font = Math.max(14, w / 45) + 'px Segoe UI, sans-serif';
    (r.results || []).forEach(function (x, i) {
      var col = x.result === 'confirmed' ? '#0aac23' : x.result === 'uncertain' ? '#fbb315' : x.result === 'unknown' ? '#f18a59' : '#dc3c3d';
      var b = x.box;
      g.strokeStyle = col; g.strokeRect(b[0], b[1], b[2] - b[0], b[3] - b[1]);
      var label = '#' + (i + 1) + ' ' + (x.animal ? x.animal.abis_id : x.unknown ? x.unknown.temp_id : x.result) +
        (x.similarity != null ? ' (' + x.similarity.toFixed(3) + ')' : '');
      var fs = Math.max(14, w / 45), pad = fs * 0.35, tw = g.measureText(label).width;
      var ty = b[1] - fs - 2 * pad < 0 ? b[1] : b[1] - fs - 2 * pad;
      g.fillStyle = col; g.fillRect(b[0], ty, tw + 2 * pad, fs + 2 * pad);
      g.fillStyle = x.result === 'uncertain' ? '#0b0b0b' : '#ffffff';
      g.textBaseline = 'top'; g.fillText(label, b[0] + pad, ty + pad);
    });
  }

  // ---------- database ----------
  function animalTable(rows, hrefFn) {
    return table(['', 'ABIS ID', 'Name', 'Species', 'Breed', 'Sex', 'RFID / tag', 'Status', 'Enrollment'], rows.map(function (a) {
      return ['<img class="thumb" data-img="' + a.photo_id + '" alt="">', '<b>' + esc(a.abis_id) + '</b>', esc(a.name), esc(a.species), esc(a.breed),
        esc(a.sex), esc([a.rfid, a.ear_tag].filter(Boolean).join(' / ')), badge(a.status), badge(a.enrollment_status)];
    }), [], function (i) { return ' class="click" data-href="' + hrefFn(rows[i]) + '"'; });
  }
  function ageOf(dob) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dob || '');
    if (!m) return '';
    var now = new Date(), months = (now.getFullYear() - m[1]) * 12 + (now.getMonth() + 1 - m[2]) - (now.getDate() < +m[3] ? 1 : 0);
    if (months < 0) return '';
    return months < 24 ? months + (months === 1 ? ' month' : ' months') : (months / 12).toFixed(1) + ' years';
  }
  // Photo cards (mockup look). Photos are the animal's best enrollment photo; no photo shows the species name instead.
  function animalCards(rows, hrefFn) {
    if (!rows.length) return '<p class="muted">Nothing to show.</p>';
    return '<div class="acards">' + rows.map(function (a) {
      var sp = a.species ? a.species.charAt(0).toUpperCase() + a.species.slice(1) : '';
      var sex = a.sex === 'female' ? '♀ Female' : a.sex === 'male' ? '♂ Male' : '';
      var facts = [a.name ? sp : '', sex, ageOf(a.date_of_birth), a.breed].filter(Boolean).map(esc).join(' · ');
      var tags = [a.rfid ? 'RFID ' + a.rfid : '', a.ear_tag ? 'tag ' + a.ear_tag : ''].filter(Boolean).map(esc).join(' · ');
      return '<a class="acard" href="' + hrefFn(a) + '"><div class="ph">' +
        (a.photo_id ? '<img data-img="' + a.photo_id + '" alt="Photo of ' + esc(a.abis_id) + '">' : '<span class="none">' + icon('paw') + '<br>No photo yet</span>') +
        '<span class="idchip">' + esc(a.abis_id) + '</span></div><div class="bd"><div class="nm">' + esc(a.name || sp) + '</div>' +
        '<div class="small muted">' + (facts || 'No details yet') + '</div>' + (tags ? '<div class="small muted">' + tags + '</div>' : '') +
        '<div class="bt">' + badge(a.enrollment_status) + (a.status !== 'active' ? ' ' + badge(a.status) : '') + '</div></div></a>';
    }).join('') + '</div>';
  }
  function bindRows() {
    Array.prototype.forEach.call(main.querySelectorAll('tr[data-href]'), function (tr) {
      tr.addEventListener('click', function () { location.hash = tr.getAttribute('data-href'); });
    });
  }

  function speciesName(code) {
    var s = state.species.filter(function (x) { return x.code === code; })[0];
    return s ? s.name : code ? code.charAt(0).toUpperCase() + code.slice(1) : '';
  }
  function sexMark(sex) {
    return sex === 'female' ? '<span class="sex f" title="Female">♀</span>' : sex === 'male' ? '<span class="sex m" title="Male">♂</span>' : '<span class="muted" title="Not recorded">–</span>';
  }
  // Registry table: one click selects the animal for the profile panel, a double click opens the full profile.
  function registryTable(rows, selId) {
    if (!rows.length) return '<div class="empty">No animals match these filters.</div>';
    return table(['Photo', 'Animal ID', 'Species', 'Sex', 'Age', 'Enrollment', 'Status'], rows.map(function (a) {
      return [a.photo_id ? '<img class="thumb" data-img="' + a.photo_id + '" alt="">' : '<span class="thumb none">' + icon('paw') + '</span>',
        '<b>' + esc(a.abis_id) + '</b>' + (a.name ? '<div class="small muted">' + esc(a.name) + '</div>' : ''),
        esc(speciesName(a.species)) + (a.breed ? '<div class="small muted">' + esc(a.breed) + '</div>' : ''),
        sexMark(a.sex), esc(ageOf(a.date_of_birth) || '–'), badge(a.enrollment_status), badge(a.status)];
    }), [], function (i) { return ' class="click' + (rows[i].id === selId ? ' sel' : '') + '" data-aid="' + rows[i].id + '"'; });
  }
  var PAGE = 10;
  routes.animals = function (args) {
    if (args[0]) return renderAnimal(args[0]);
    main.innerHTML = '<div class="card toolbar reg-bar">' +
      '<input id="q" placeholder="Search by ID, name, RFID or ear tag" style="flex:1;min-width:220px">' +
      '<select id="fsp">' + speciesOptions('', true).replace('(auto / any)', 'All species') + '</select>' +
      '<select id="fen"><option value="">All enrollment</option><option value="enrolled">Enrolled</option><option value="partial">Partly enrolled</option><option value="not_enrolled">Not enrolled</option></select>' +
      '<select id="fst"><option value="">All status</option><option value="active" selected>Active</option><option value="inactive">Inactive</option><option value="sold">Sold</option><option value="deceased">Deceased</option></select>' +
      '<div class="seg-toggle" role="group" aria-label="View"><button type="button" data-view="table">Table</button><button type="button" data-view="cards">Cards</button></div>' +
      '<button type="button" class="secondary" id="reload" title="Refresh">' + icon('refresh') + '</button>' +
      (can('animals.write') ? '<a class="btn" href="#/register">' + icon('register') + 'Register animal</a>' : '') +
      '<button type="button" class="qa-b green" id="exp" style="padding:7px 14px">' + icon('backup') + 'Export CSV</button></div><div id="list"></div>';
    var view = localStorage.getItem('abis.registryView2') || 'table';
    var page = 0, selId = null, rows = [];
    function markView() {
      Array.prototype.forEach.call(main.querySelectorAll('[data-view]'), function (b) { b.classList.toggle('on', b.getAttribute('data-view') === view); });
    }
    markView();
    Array.prototype.forEach.call(main.querySelectorAll('[data-view]'), function (b) {
      b.addEventListener('click', function () { view = b.getAttribute('data-view'); localStorage.setItem('abis.registryView2', view); markView(); page = 0; load(); });
    });
    function filters() {
      return '&search=' + encodeURIComponent($('#q').value) + '&species=' + $('#fsp').value + '&enrollment=' + $('#fen').value + '&status=' + $('#fst').value;
    }
    function pager(total) {
      var pages = Math.ceil(total / PAGE);
      if (pages <= 1) return '';
      var nums = [];
      for (var i = 0; i < pages; i++) if (i === 0 || i === pages - 1 || Math.abs(i - page) <= 2) nums.push(i);
      var out = '', prev = -1;
      nums.forEach(function (i) {
        if (i - prev > 1) out += '<span class="muted">…</span>';
        out += '<button type="button" class="pg' + (i === page ? ' on' : '') + '" data-page="' + i + '">' + (i + 1) + '</button>';
        prev = i;
      });
      return '<div class="pager"><button type="button" class="pg" data-page="' + (page - 1) + '"' + (page ? '' : ' disabled') + ' aria-label="Previous page">‹</button>' + out +
        '<button type="button" class="pg" data-page="' + (page + 1) + '"' + (page < pages - 1 ? '' : ' disabled') + ' aria-label="Next page">›</button></div>';
    }
    function load() {
      if (view === 'cards') {
        return GET('/animals?limit=500' + filters()).then(function (r) {
          $('#list').innerHTML = '<p class="muted small">' + r.total + ' animal(s)</p>' + animalCards(r.rows, function (a) { return '#/animals/' + a.id; });
          loadImages(main);
        });
      }
      GET('/animals?limit=' + PAGE + '&offset=' + page * PAGE + filters()).then(function (r) {
        rows = r.rows;
        if (!rows.some(function (a) { return a.id === selId; })) selId = rows.length ? rows[0].id : null;
        var from = r.total ? page * PAGE + 1 : 0, to = page * PAGE + rows.length;
        $('#list').innerHTML = '<div class="reg-grid"><section class="card"><div class="panel-head">' + icon('animals') + '<h3>Registered animals <span class="muted">(' + r.total + ')</span></h3></div>' +
          '<div id="rtab">' + registryTable(rows, selId) + '</div>' +
          '<div class="row reg-foot"><span class="small muted">Showing ' + from + '–' + to + ' of ' + r.total + '</span><span class="spacer"></span>' + pager(r.total) + '</div></section>' +
          '<section class="card" id="prof"></section></div>';
        loadImages($('#rtab'));
        showProfile(selId);
      });
    }
    function showProfile(id) {
      var box = $('#prof');
      Array.prototype.forEach.call(main.querySelectorAll('tr[data-aid]'), function (tr) { tr.classList.toggle('sel', tr.getAttribute('data-aid') === String(id)); });
      if (!id) { box.innerHTML = '<div class="panel-head">' + icon('animals') + '<h3>Animal profile</h3></div><p class="muted">No animal selected.</p>'; return; }
      selId = id;
      GET('/animals/' + id).then(function (a) {
        if (selId !== id) return;
        var hero = a.images.filter(function (i) { return i.purpose === 'enrollment'; })[0] || a.images[0];
        var bio = a.images.filter(function (i) { return i.biometric_type; });
        var tags = [a.rfid ? 'RFID ' + a.rfid : '', a.ear_tag ? 'Ear tag ' + a.ear_tag : ''].filter(Boolean).join(' · ');
        box.innerHTML = '<div class="panel-head">' + icon('animals') + '<h3>Animal profile</h3><span class="spacer"></span>' +
          '<a class="btn" href="#/animals/' + a.id + '">' + (can('animals.write') ? 'Edit' : 'Open') + '</a>' +
          (can('animals.delete') ? '<button type="button" class="danger" id="pdel">Delete</button>' : '') + '</div>' +
          '<div class="prof-top">' + (hero ? '<img class="prof-photo" data-img="' + hero.id + '" alt="Photo of ' + esc(a.abis_id) + '">' :
            '<div class="prof-photo none">' + icon('paw') + '<span>No photo yet</span></div>') +
          '<div class="prof-facts"><div class="row"><span class="prof-id">' + esc(a.abis_id) + '</span>' + badge(a.status) + '</div>' +
          (a.name ? '<div class="prof-name">' + esc(a.name) + '</div>' : '') +
          kv([['Species', esc(a.species_name) + (a.breed ? ' · ' + esc(a.breed) : '')], ['Sex', a.sex === 'female' ? '♀ Female' : a.sex === 'male' ? '♂ Male' : 'Not recorded'],
            ['Age', a.date_of_birth ? esc(ageOf(a.date_of_birth) || '–') + ' <span class="muted small">(' + esc(a.date_of_birth) + ')</span>' : 'Not recorded'],
            ['Tags', esc(tags || 'None')], ['Colour', esc(a.color || '–')], ['Farm', esc(a.farm || '–')],
            ['Registered', esc(String(a.registered_at || '').slice(0, 10))], ['Enrollment', badge(a.enrollment_status)]]) + '</div></div>' +
          '<div class="panel-head" style="margin-top:16px">' + icon('enroll') + '<h3>Biometric data</h3><span class="spacer"></span>' +
          (can('enroll.write') ? '<a href="#/enroll/' + a.id + '">Add photos →</a>' : '') + '</div>' +
          (bio.length ? '<div class="bio-strip">' + bio.slice(0, 6).map(function (i) {
            return '<figure><img data-img="' + i.id + '" alt=""><figcaption>' + esc(i.biometric_type.charAt(0).toUpperCase() + i.biometric_type.slice(1)) + (i.view ? ' · ' + esc(i.view) : '') + '</figcaption></figure>';
          }).join('') + '</div>' : '<p class="muted small">No enrolled photos yet. The animal cannot be identified until photos are enrolled.</p>') +
          '<div class="panel-head" style="margin-top:16px">' + icon('clock') + '<h3>Sightings <span class="muted">(recent)</span></h3><span class="spacer"></span><a href="#/tracking">View all</a></div>' +
          (a.recent_observations.length ? '<div class="hist">' + a.recent_observations.slice(0, 4).map(function (o) {
            var ok = o.verification_status === 'verified' || o.verification_status === 'verified_correct';
            return '<div><span class="hk' + (ok ? ' ok' : '') + '">' + (ok ? '✓' : '•') + '</span><span>' + esc(String(o.observed_at).slice(0, 16)) + ' UTC</span>' +
              '<span class="muted">' + esc(o.camera || o.location || (o.verification_status === 'manual' ? 'entered by hand' : 'photo upload')) + '</span>' +
              '<span class="num">' + (o.confidence != null ? fmt(o.confidence) : '') + '</span></div>';
          }).join('') + '</div>' : '<p class="muted small">Not seen yet.</p>');
        loadImages(box);
        var del = $('#pdel');
        if (del) del.addEventListener('click', function () {
          if (!confirm('Delete ' + a.abis_id + ' with all photos and biometric data? This cannot be undone.')) return;
          api('DELETE', '/animals/' + a.id).then(function () { toast('Deleted.'); selId = null; load(); }).catch(function (e) { toast(e.message, true); });
        });
      }).catch(function (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; });
    }
    $('#list').addEventListener('click', function (ev) {
      var t = ev.target.closest ? ev.target.closest('[data-page],tr[data-aid]') : null;
      if (!t) return;
      if (t.hasAttribute('data-page')) { page = +t.getAttribute('data-page'); load(); return; }
      showProfile(+t.getAttribute('data-aid'));
    });
    $('#list').addEventListener('dblclick', function (ev) {
      var tr = ev.target.closest ? ev.target.closest('tr[data-aid]') : null;
      if (tr) location.hash = '#/animals/' + tr.getAttribute('data-aid');
    });
    var t;
    $('#q').addEventListener('input', function () { clearTimeout(t); t = setTimeout(function () { page = 0; load(); }, 250); });
    ['#fsp', '#fen', '#fst'].forEach(function (s) { $(s).addEventListener('change', function () { page = 0; load(); }); });
    $('#reload').addEventListener('click', load);
    $('#exp').addEventListener('click', function () { download('/reports/export/animals.csv', 'abis-animals.csv'); });
    load();
  };

  function renderAnimal(id) {
    return GET('/animals/' + id).then(function (a) {
      main.innerHTML = '<div class="row"><h2>' + esc(a.abis_id) + (a.name ? ' · ' + esc(a.name) : '') + '</h2><span class="spacer"></span>' +
        (can('enroll.write') ? '<a href="#/enroll/' + a.id + '"><button class="secondary">Enroll photos</button></a>' : '') +
        (can('animals.delete') ? '<button class="danger" id="del">Delete</button>' : '') + '</div>' +
        '<div class="grid cols-2"><form class="card" id="edit"><div class="form">' +
        field('Name', 'name', a.name) + '<label>Species<input value="' + esc(a.species_name) + '" disabled></label>' +
        '<label>Sex<select name="sex">' + ['unknown', 'female', 'male'].map(function (s) { return '<option' + (s === a.sex ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select></label>' +
        field('Date of birth', 'date_of_birth', a.date_of_birth, 'date') + field('Colour', 'color', a.color) +
        field('Owner', 'owner_name', a.owner_name) + field('Owner contact', 'owner_contact', a.owner_contact) +
        field('RFID', 'rfid', a.rfid) + field('Ear tag', 'ear_tag', a.ear_tag) +
        '<label>Status<select name="status">' + ['active', 'inactive', 'sold', 'deceased'].map(function (s) { return '<option' + (s === a.status ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select></label>' +
        '</div><p class="small muted">Registered ' + esc(a.registered_at) + ' · breed ' + esc(a.breed || '–') + ' · farm ' + esc(a.farm || '–') + ' · enrollment ' + badge(a.enrollment_status) + '</p>' +
        (can('animals.write') ? '<button>Save changes</button>' : '') + '</form>' +
        '<div class="card">' + (a.images.length ? '<img class="hero-photo" data-img="' + a.images[0].id + '" alt="Photo of ' + esc(a.abis_id) + '">' : '') +
        '<h3 style="margin-top:0">Photos</h3><div class="gallery">' + a.images.map(function (i) {
          return '<figure><img data-img="' + i.id + '" alt=""><figcaption>' + esc(i.purpose) + ' · ' + esc(i.view || '') + '</figcaption></figure>';
        }).join('') + '</div><h3>Recent observations</h3>' + table(['Time (UTC)', 'Camera', 'Location', 'Confidence', 'Status'], a.recent_observations.map(function (o) {
          return [esc(o.observed_at), esc(o.camera || '–'), esc(o.location || '–'), fmt(o.confidence), esc(o.verification_status)];
        }), [3]) + '</div></div>';
      loadImages(main);
      $('#edit').addEventListener('submit', function (ev) {
        ev.preventDefault();
        var b = {};
        Array.prototype.forEach.call(ev.target.elements, function (el) { if (el.name) b[el.name] = el.value; });
        api('PATCH', '/animals/' + a.id, b).then(function () { toast('Saved.'); }).catch(function (e) { toast(e.message, true); });
      });
      var del = $('#del');
      if (del) del.addEventListener('click', function () {
        if (!confirm('Delete ' + a.abis_id + ' with all photos and biometric data? This cannot be undone.')) return;
        api('DELETE', '/animals/' + a.id).then(function () { toast('Deleted.'); location.hash = '#/animals'; }).catch(function (e) { toast(e.message, true); });
      });
    });
  }
  function field(label, name, value, type) {
    return '<label>' + esc(label) + '<input name="' + name + '" type="' + (type || 'text') + '" value="' + esc(value || '') + '"></label>';
  }

  // ---------- unknowns ----------
  routes.unknowns = function () {
    main.innerHTML = '<div class="row"><span class="spacer"></span><select id="ust"><option>open</option><option>registered</option><option>associated</option><option>dismissed</option></select></div><div id="ul"></div>';
    function load() {
      GET('/unknowns?status=' + $('#ust').value).then(function (rows) {
        var act = can('identify.verify') && $('#ust').value === 'open';
        $('#ul').innerHTML = '<p class="muted small">Unknown records are never treated as confirmed identities. Register them as new animals, or link them to an existing animal.</p>' +
          table(['', 'Temp ID', 'Species', 'Method', 'Sightings', 'First seen', 'Last seen', 'Camera', act ? 'Action' : 'Resolved as'], rows.map(function (u) {
            return ['<img class="thumb" data-img="' + u.photo_id + '" alt="">', '<b>' + esc(u.temp_id) + '</b>', esc(u.species || '–'), esc(u.biometric_type), u.sightings,
              esc(u.first_seen_at), esc(u.last_seen_at), esc(u.camera || '–'),
              act ? '<div class="row"><button data-reg="' + u.id + '" data-sp="' + esc(u.species || '') + '">New animal</button>' +
                '<button class="secondary" data-assoc="' + u.id + '">Link to existing</button><button class="link" data-dis="' + u.id + '">Dismiss</button></div>' : esc(u.resolved_abis_id || '–')];
          }), [4]);
        loadImages(main);
      });
    }
    $('#ust').addEventListener('change', load);
    $('#ul').addEventListener('click', function (ev) {
      var t = ev.target;
      var p;
      if (t.getAttribute('data-reg')) {
        var sp = t.getAttribute('data-sp') || prompt('Species code for the new animal (e.g. cattle, sheep):');
        if (!sp) return;
        var name = prompt('Name for the new animal (optional):') || '';
        p = POST('/unknowns/' + t.getAttribute('data-reg') + '/register', { species: sp, name: name }).then(function (a) { toast('Registered as ' + a.abis_id + '. Add enrollment photos for reliable matching.'); });
      } else if (t.getAttribute('data-assoc')) {
        var id = prompt('ABIS ID of the existing animal:');
        if (!id) return;
        p = POST('/unknowns/' + t.getAttribute('data-assoc') + '/associate', { animal_id: id.trim() }).then(function () { toast('Linked.'); });
      } else if (t.getAttribute('data-dis')) {
        p = POST('/unknowns/' + t.getAttribute('data-dis') + '/dismiss', { reason: prompt('Reason (optional):') || '' });
      }
      if (p) p.then(load).catch(function (e) { toast(e.message, true); });
    });
    load();
  };

  // ---------- small charts (inline SVG, no library) ----------
  var PALETTE = ['#1f7ae0', '#0aac23', '#fbb315', '#7b5cf0', '#e0569b', '#20b7c9', '#f18a59', '#8fa3c4'];
  // Axis top with 4 whole-number steps (1, 2 or 5 x 10^k each).
  function niceMax(v) {
    var raw = Math.max(1, v / 4);
    var p = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var steps = [1, 2, 5, 10];
    for (var i = 0; i < steps.length; i++) if (steps[i] * p >= raw) return 4 * steps[i] * p;
    return 40 * p;
  }
  // Ring chart. parts: [{n, color, label}]
  function donut(parts, big, small) {
    var total = parts.reduce(function (a, p) { return a + p.n; }, 0);
    var c = 2 * Math.PI * 52, off = 0;
    var arcs = parts.filter(function (p) { return p.n; }).map(function (p) {
      var len = c * p.n / total;
      var s = '<circle cx="70" cy="70" r="52" fill="none" stroke="' + p.color + '" stroke-width="18" stroke-dasharray="' + len.toFixed(2) + ' ' +
        (c - len).toFixed(2) + '" stroke-dashoffset="' + (-off).toFixed(2) + '" transform="rotate(-90 70 70)"><title>' + esc(p.label + ': ' + p.n) + '</title></circle>';
      off += len;
      return s;
    }).join('');
    return '<svg class="donut" viewBox="0 0 140 140" role="img" aria-label="' + esc(big + ' ' + small) + '">' +
      '<circle cx="70" cy="70" r="52" fill="none" stroke="#0a1730" stroke-width="18"/>' + arcs +
      '<text x="70" y="70" class="dv">' + esc(big) + '</text><text x="70" y="88" class="dl">' + esc(small) + '</text></svg>';
  }
  // Line + area chart. points: [{label, v}] in time order.
  function lineChart(points, name) {
    var W = 560, H = 210, L = 44, R = 14, T = 12, B = 28;
    var max = niceMax(points.reduce(function (a, p) { return Math.max(a, p.v); }, 0));
    var n = points.length;
    var x = function (i) { return n === 1 ? (L + W - R) / 2 : L + i * (W - L - R) / (n - 1); };
    var y = function (v) { return T + (H - T - B) * (1 - v / max); };
    var grid = '';
    for (var g = 0; g <= 4; g++) {
      var gv = max * g / 4, gy = y(gv);
      grid += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + gy + '" y2="' + gy + '" class="gl"/><text x="' + (L - 8) + '" y="' + (gy + 4) + '" class="ax" text-anchor="end">' +
        gv + '</text>';
    }
    var every = Math.max(1, Math.ceil(n / 8));
    var labels = points.map(function (p, i) {
      // every k-th day, plus the last day when it is not crowded by the one before
      return i % every === 0 || (i === n - 1 && i % every >= every / 2) ?
        '<text x="' + x(i) + '" y="' + (H - 8) + '" class="ax" text-anchor="middle">' + esc(p.label) + '</text>' : '';
    }).join('');
    var line = points.map(function (p, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.v).toFixed(1); }).join(' ');
    var area = n > 1 ? '<path d="' + line + ' L' + x(n - 1).toFixed(1) + ' ' + y(0) + ' L' + x(0).toFixed(1) + ' ' + y(0) + ' Z" fill="url(#lgA)"/>' : '';
    if (n < 4) { // too few days for a line: draw columns
      var bw = 46;
      var cols = points.map(function (p, i) {
        var cx = L + (i + 0.5) * (W - L - R) / n;
        return '<rect x="' + (cx - bw / 2) + '" y="' + y(p.v) + '" width="' + bw + '" height="' + (y(0) - y(p.v)) + '" rx="4" class="col"><title>' + esc(p.label + ': ' + p.v + ' ' + name) + '</title></rect>' +
          '<text x="' + cx + '" y="' + (y(p.v) - 6) + '" class="ax cv" text-anchor="middle">' + p.v + '</text>' +
          '<text x="' + cx + '" y="' + (H - 8) + '" class="ax" text-anchor="middle">' + esc(p.label) + '</text>';
      }).join('');
      return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(name + ' per day') + '">' + grid + cols + '</svg>';
    }
    var dots = points.map(function (p, i) {
      return '<circle cx="' + x(i).toFixed(1) + '" cy="' + y(p.v).toFixed(1) + '" r="4" class="pt"><title>' + esc(p.label + ': ' + p.v + ' ' + name) + '</title></circle>';
    }).join('');
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(name + ' per day') + '">' +
      '<defs><linearGradient id="lgA" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1f7ae0" stop-opacity=".45"/><stop offset="1" stop-color="#1f7ae0" stop-opacity="0"/></linearGradient></defs>' +
      grid + area + (n > 1 ? '<path d="' + line + '" class="ln"/>' : '') + dots + labels + '</svg>';
  }
  // Half-ring gauge for a percentage (null = not measured).
  function gauge(v, label) {
    var arc = 'M20 92 A70 70 0 0 1 160 92';
    return '<svg class="gauge" viewBox="0 0 180 110" role="img" aria-label="' + esc(label + ' ' + (v == null ? 'not measured' : v + '%')) + '">' +
      '<path d="' + arc + '" class="gb"/>' + (v == null ? '' : '<path d="' + arc + '" class="gv" pathLength="100" stroke-dasharray="' + v + ' 100"/>') +
      '<text x="90" y="80" class="dv">' + (v == null ? '–' : esc(v) + '%') + '</text><text x="90" y="100" class="dl">' + esc(label) + '</text>' +
      '<text x="20" y="108" class="ax" text-anchor="middle">0%</text><text x="160" y="108" class="ax" text-anchor="middle">100%</text></svg>';
  }
  function kv(rows) {
    return '<div class="kv">' + rows.map(function (r) {
      return '<span>' + esc(r[0]) + '</span><span>' + (r[1] == null || r[1] === '' ? '–' : r[1]) + '</span>';
    }).join('') + '</div>';
  }
  function fmtBytes(b) {
    if (b == null) return '–';
    var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return (i ? b.toFixed(b < 10 ? 1 : 0) : b) + ' ' + u[i];
  }
  function fmtDur(s) {
    var d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    return (d ? d + ' d ' : '') + (d || h ? h + ' h ' : '') + m + ' min';
  }
  function utcMs(t) { return t ? Date.parse(String(t).replace(' ', 'T') + 'Z') : NaN; }

  // ---------- cameras ----------
  var CAMERA_KIND = { usb: 'USB camera', ip: 'IP camera', rtsp: 'RTSP stream', onvif: 'ONVIF camera', android: 'Android phone', file: 'Video file' };
  routes.cameras = function () {
    return GET('/cameras').then(function (cams) {
      var enabled = cams.filter(function (c) { return c.enabled; });
      var healthy = enabled.filter(function (c) { return c.health === 'ok'; });
      var dayAgo = Date.now() - 864e5;
      var recent = cams.filter(function (c) { return utcMs(c.last_seen_at) > dayAgo; });
      var last = cams.reduce(function (a, c) { return c.last_seen_at && (!a || c.last_seen_at > a) ? c.last_seen_at : a; }, null);
      var selId = cams.length ? cams[0].id : null;

      var tiles = '<a class="cam-tile local" href="#/identify"><div class="ct-head"><i class="dot"></i><b>This computer</b><span class="spacer"></span>' +
        '<span class="badge b-ok">direct</span></div><div class="ct-body">' + icon('cameras') + '<div><div id="local-cams">Checking cameras…</div>' +
        '<div class="small muted">Used directly in Live Identification</div></div></div></a>' +
        enabled.map(function (c) {
          var seen = c.last_seen_at ? 'Last seen ' + c.last_seen_at.slice(0, 16) + ' UTC' : 'Not seen yet';
          var dot = c.health === 'ok' ? '' : c.health === 'error' ? ' bad' : ' warn';
          return '<button type="button" class="cam-tile" data-cam="' + c.id + '"><div class="ct-head"><i class="dot' + dot + '"></i><b>' + esc(c.name) + '</b>' +
            '<span class="spacer"></span>' + badge(c.health) + '</div><div class="ct-body">' + icon('cameras') + '<div><div>' + esc(CAMERA_KIND[c.kind] || c.kind) +
            (c.location ? ' · ' + esc(c.location) : '') + '</div><div class="small muted">' + esc(seen) + '</div></div></div></button>';
        }).join('');

      var list = cams.length ? table(['No.', 'Device name', 'Type', 'Status'], cams.map(function (c, i) {
        return [i + 1, '<b>' + esc(c.name) + '</b>', esc(CAMERA_KIND[c.kind] || c.kind), c.enabled ? badge(c.health === 'ok' ? 'online' : c.health) : badge('disabled')];
      }), [], function (ri) { return ' class="click" data-cam="' + cams[ri].id + '"'; }) :
        '<div class="empty">No network cameras registered yet.' + (can('cameras.manage') ? '<br>Add an IP or RTSP camera below.' : '') + '</div>';

      main.innerHTML =
        '<div class="stats">' +
        statCard('blue', 'cameras', 'Registered cameras', cams.length, enabled.length + ' enabled', '#/cameras') +
        statCard('green', 'shield', 'Reporting OK', healthy.length, 'of ' + enabled.length + ' enabled camera(s)', '#/cameras') +
        statCard('violet', 'clock', 'Seen in last 24 h', recent.length, last ? 'last report ' + last.slice(0, 16) + ' UTC' : 'no reports yet', '#/cameras') +
        statCard('amber', 'identify', 'This computer', '–', 'cameras attached by USB', '#/identify') +
        '</div>' +
        '<div class="cam-grid">' +
        '<section class="card"><div class="panel-head">' + icon('cameras') + '<h3>Camera monitoring <span class="muted">(' + healthy.length + ' / ' + enabled.length + ' reporting OK)</span></h3></div>' +
        '<div class="cam-tiles">' + tiles + '</div>' +
        '<p class="small muted" style="margin:12px 0 0">ABIS does not show network streams here. The capture agent on each camera sends frames to the local server, and each frame appears in Live Identification and Animal Tracking.</p></section>' +
        '<section class="card"><div class="panel-head">' + icon('animals') + '<h3>Device list</h3><span class="spacer"></span>' +
        (can('cameras.manage') ? '<button type="button" id="add-dev">+ Add device</button>' : '') + '</div>' + list + '</section>' +
        '</div>' +
        '<div class="grid cols-3" style="margin-top:16px">' +
        '<section class="card"><div class="panel-head">' + icon('cameras') + '<h3>Camera information</h3></div><div id="cinfo"></div></section>' +
        '<section class="card"><div class="panel-head">' + icon('integrations') + '<h3>Other inputs</h3></div>' +
        kv([['Android app', 'Photos and observations from phones on the farm network'], ['RFID readers', 'Tag reads sent through the integration API'],
          ['ERP / IIMS', 'Animal records exchanged with farm systems']]) +
        '<div class="row" style="margin-top:12px"><a class="btn secondary" href="#/integrations">' + icon('integrations') + 'ERP Integration</a></div></section>' +
        '<section class="card"><div class="panel-head">' + icon('settings') + '<h3>Quick actions</h3></div><div class="qa">' +
        '<a class="qa-b green" href="#/identify">' + icon('identify') + 'Live Identification</a>' +
        (can('cameras.manage') ? '<a class="qa-b blue" href="#add-cam" id="qa-add">' + icon('cameras') + 'Add camera</a>' : '') +
        '<a class="qa-b violet" href="#/tracking">' + icon('tracking') + 'Sightings</a>' +
        '<a class="qa-b amber" href="#/reports">' + icon('reports') + 'Camera report</a></div></section>' +
        '</div>' +
        (can('cameras.manage') ? '<h3 id="add-cam">Add camera</h3><form id="cf" class="card"><div class="form">' +
          '<label>Name<input name="name" required></label><label>Type<select name="kind">' + Object.keys(CAMERA_KIND).map(function (k) {
            return '<option value="' + k + '">' + esc(CAMERA_KIND[k]) + '</option>';
          }).join('') + '</select></label>' +
          '<label>Source (device index or URL)<input name="source"></label><label>Location<input name="location"></label></div>' +
          '<p class="small muted">USB cameras attached to this computer are used directly in Live Identification. IP/RTSP cameras are registered here; the stream capture agent posts frames to /api/identify with this camera ID. Passwords in stream URLs are hidden on screen.</p>' +
          '<button>Add camera</button></form>' : '');

      function showInfo(id) {
        selId = id;
        var c = cams.filter(function (x) { return String(x.id) === String(id); })[0];
        Array.prototype.forEach.call(main.querySelectorAll('[data-cam]'), function (el) { el.classList.toggle('sel', el.getAttribute('data-cam') === String(id)); });
        $('#cinfo').innerHTML = c ? '<div class="cinfo"><div class="cam-art">' + icon('cameras') + '</div>' + kv([
          ['Camera', '<b>' + esc(c.name) + '</b>'], ['Type', esc(CAMERA_KIND[c.kind] || c.kind)], ['Source', '<span class="mono small">' + esc(c.source || '–') + '</span>'],
          ['Location', esc(c.location || '–')], ['Last seen', esc(c.last_seen_at ? c.last_seen_at + ' UTC' : 'never')],
          ['Status', c.enabled ? badge(c.health) : badge('disabled')]]) + '</div>' +
          (can('cameras.manage') ? '<div class="row" style="margin-top:12px"><button type="button" class="secondary" data-toggle="' + c.id + '" data-en="' + c.enabled + '">' +
            (c.enabled ? 'Disable camera' : 'Enable camera') + '</button></div>' : '') :
          '<div class="cinfo"><div class="cam-art">' + icon('cameras') + '</div>' + kv([['Camera', '<b>This computer</b>'], ['Type', 'USB or built-in camera'],
            ['Used by', 'Live Identification'], ['Status', badge('direct')]]) + '</div>' +
          '<p class="small muted" style="margin:10px 0 0">' + (cams.length ? 'Select a network camera to see its details.' : 'No network cameras registered yet.') + '</p>';
      }
      showInfo(selId);

      // Cameras attached to this computer (count only; names need camera permission).
      var lc = $('#local-cams');
      if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
        navigator.mediaDevices.enumerateDevices().then(function (ds) {
          var n = ds.filter(function (d) { return d.kind === 'videoinput'; }).length;
          lc.textContent = n ? n + ' camera(s) found' : 'No camera found';
          var v = main.querySelector('.stat.amber .v');
          if (v) v.textContent = n;
        }).catch(function () { lc.textContent = 'Camera list not available'; });
      } else lc.textContent = 'Camera list not available';

      main.addEventListener('click', function (ev) {
        var t = ev.target.closest ? ev.target.closest('[data-cam],[data-toggle],#add-dev,#qa-add') : ev.target;
        if (!t) return;
        if (t.id === 'add-dev' || t.id === 'qa-add') { ev.preventDefault(); $('#add-cam').scrollIntoView({ behavior: 'smooth' }); $('#cf').name.focus(); return; }
        var tg = t.getAttribute('data-toggle');
        if (tg) { api('PATCH', '/cameras/' + tg, { enabled: t.getAttribute('data-en') !== '1' }).then(route).catch(function (e) { toast(e.message, true); }); return; }
        if (t.getAttribute('data-cam')) showInfo(t.getAttribute('data-cam'));
      });
      var cf = $('#cf');
      if (cf) cf.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var f = ev.target;
        POST('/cameras', { name: f.name.value, kind: f.kind.value, source: f.source.value, location: f.location.value })
          .then(function () { toast('Camera added.'); route(); }).catch(function (e) { toast(e.message, true); });
      });
    });
  };

  // ---------- models ----------
  var KIND_ICON = { detector: 'identify', embedder: 'enroll', classifier: 'tag', segmenter: 'models' };
  function jsonList(s, none) {
    try { var a = JSON.parse(s || 'null'); return a && a.length ? a.join(', ') : none; } catch (e) { return s || none; }
  }
  routes.models = function () {
    return GET('/models').then(function (m) {
      var e = m.engine || {};
      var ds = m.dataset || { by_species: [] };
      var vs = m.versions;
      var emb = vs.filter(function (v) { return v.kind === 'embedder' && v.status === 'active'; })[0] || vs.filter(function (v) { return v.kind === 'embedder'; })[0];
      var det = vs.filter(function (v) { return v.kind === 'detector' && v.status === 'active'; })[0] || vs.filter(function (v) { return v.kind === 'detector'; })[0];
      var engOk = e.status === 'ready';

      var list = table(['No.', 'Kind', 'Model / version', 'Status', 'Embeddings', 'Installed', ''], vs.map(function (v, i) {
        return [i + 1, '<span class="kind">' + icon(KIND_ICON[v.kind] || 'models') + esc(v.kind) + '</span>',
          '<b>' + esc(v.model_name) + '</b><div class="small muted">' + esc(v.version) + '</div>',
          badge(v.status), v.embeddings, '<span class="nowrap">' + esc((v.installed_at || '').slice(0, 10)) + '</span>',
          can('models.manage') && v.status !== 'active' ? '<button class="link" data-act="' + v.id + '">Activate</button>' : ''];
      }), [4], function (ri) { return ' class="click" data-ver="' + vs[ri].id + '"'; });

      var maxId = ds.by_species.reduce(function (a, s) { return Math.max(a, s.identities); }, 0);
      var dataset = (ds.by_species.length ? '<div class="ds-photos">' + ds.by_species.slice(0, 8).map(function (s) {
        return '<figure><img data-img="' + s.photo_id + '" alt=""><figcaption>' + esc(s.species) + ' · ' + s.identities + '</figcaption></figure>';
      }).join('') + '</div>' : '<p class="muted">No animals enrolled yet.</p>') +
        kv([['Enrollment photos', ds.enrollment_images], ['Reference vectors', ds.embeddings], ['Enrolled animals', ds.identities],
          ['Species', ds.by_species.length]]) +
        (ds.by_species.length ? '<div class="hbars" style="margin-top:12px">' + ds.by_species.map(function (s) {
          return '<span>' + esc(s.species) + '</span><span class="track"><span style="width:' + Math.round(100 * s.identities / maxId) + '%"></span></span><b class="num">' + s.identities + '</b>';
        }).join('') + '</div>' : '');

      main.innerHTML =
        '<div class="stats">' +
        statCard(engOk ? 'green' : 'amber', 'models', 'AI engine', engOk ? 'Ready' : String(e.status || 'offline').replace(/_/g, ' '), 'runs on this computer', '#/models') +
        statCard('blue', 'enroll', 'Active embedder', emb ? emb.model_name : '–', emb ? emb.version : 'none installed', '#/models') +
        statCard('violet', 'tag', 'Enrolled animals', ds.identities, 'with reference vectors', can('enroll.write') ? '#/enroll' : '#/animals') +
        statCard('amber', 'animals', 'Reference vectors', ds.embeddings, ds.enrollment_images + ' enrollment photo(s)', '#/models') +
        '</div>' +
        '<div class="mdl-grid">' +
        '<section class="card"><div class="panel-head">' + icon('models') + '<h3>Installed models <span class="muted">(' + vs.length + ')</span></h3></div>' + list + '</section>' +
        '<section class="card"><div class="panel-head">' + icon('models') + '<h3 id="sel-title">Selected model</h3><span class="spacer"></span><span id="sel-badge"></span></div><div id="sel"></div></section>' +
        '</div>' +
        '<div class="grid cols-3" style="margin-top:16px">' +
        '<section class="card"><div class="panel-head">' + icon('animals') + '<h3>Reference dataset</h3></div>' + dataset + '</section>' +
        '<section class="card"><div class="panel-head">' + icon('identify') + '<h3>AI engine</h3><span class="spacer"></span>' + badge(e.status || 'offline') + '</div>' +
        kv([['Runs on', 'This computer (local AI service)'], ['Detector', esc(e.detector_version || (det && det.version) || '–')],
          ['Embedder', esc(e.embedder_version || (emb && emb.version) || '–')], ['Internet', 'Not used'],
          ['Problem', e.error ? '<span class="error">' + esc(e.error) + '</span>' : 'none']]) + '</section>' +
        '<section class="card"><div class="panel-head">' + icon('shield') + '<h3>About the baseline model</h3></div>' +
        '<p class="small muted" style="margin-top:0">The installed embedder is a <b>baseline</b> (generic ImageNet features). It is not trained for individual re-identification, and its accuracy must be measured on your own animals before you rely on it.</p>' +
        '<p class="small muted">Species-specific models (e.g. a cattle muzzle model) are installed by copying the model package into the models folder and restarting the AI engine. After changing the embedder, re-enroll the animals.</p>' +
        '<a href="#/reports">Measured accuracy (checked results) →</a></section>' +
        '</div>';
      loadImages(main);

      function select(id) {
        var v = vs.filter(function (x) { return String(x.id) === String(id); })[0];
        Array.prototype.forEach.call(main.querySelectorAll('[data-ver]'), function (el) { el.classList.toggle('sel', el.getAttribute('data-ver') === String(id)); });
        if (!v) { $('#sel').innerHTML = '<p class="muted">No model installed.</p>'; return; }
        var met = null;
        try { met = JSON.parse(v.metrics || 'null'); } catch (er) { met = null; }
        $('#sel-title').textContent = 'Selected model: ' + v.model_name;
        $('#sel-badge').innerHTML = badge(v.status);
        $('#sel').innerHTML = kv([['Model', '<b>' + esc(v.model_name) + '</b>'], ['Kind', esc(v.kind)], ['Version', esc(v.version)], ['File', esc(v.file_name || '–')],
          ['SHA-256', '<span class="mono small wrap">' + esc(v.sha256 || '–') + '</span>'], ['Species', esc(jsonList(v.species_scope, 'all species'))],
          ['Methods', esc(jsonList(v.biometric_types, '–'))], ['Installed', esc(v.installed_at)], ['Activated', esc(v.activated_at || '–')],
          ['Embeddings', v.embeddings]]) +
          '<h3>Performance</h3>' + (met ? kv(Object.keys(met).map(function (k) { return [k.replace(/_/g, ' '), esc(typeof met[k] === 'object' ? JSON.stringify(met[k]) : met[k])]; })) :
            '<p class="small muted" style="margin:0">Not evaluated on this farm yet. Accuracy is measured in Reports from results someone has checked.</p>');
      }
      select(emb ? emb.id : vs[0] && vs[0].id);
      main.addEventListener('click', function (ev) {
        var id = ev.target.getAttribute('data-act');
        if (id) {
          if (confirm('Activate this model version?')) POST('/models/' + id + '/activate').then(function (r) { toast(r.note); route(); }).catch(function (er) { toast(er.message, true); });
          return;
        }
        var row = ev.target.closest ? ev.target.closest('[data-ver]') : null;
        if (row) select(row.getAttribute('data-ver'));
      });
    });
  };

  // ---------- tracking ----------
  routes.tracking = function () {
    main.innerHTML = '<p class="muted small">Observation history from identifications and manual entries. These are point-in-time sightings at cameras, not continuous GPS tracks.</p>' +
      '<div class="row card" style="margin-bottom:12px"><input id="aid" placeholder="ABIS ID (blank = all)"><label>From<input type="date" id="from"></label><label>To<input type="date" id="to"></label><button id="go">Show</button>' +
      '<span class="spacer"></span><button class="secondary" id="exp">Export CSV</button></div><div id="ol"></div>';
    function load() {
      var v = $('#aid').value.trim();
      var p = v ? GET('/animals?search=' + encodeURIComponent(v)).then(function (r) {
        var m = r.rows.filter(function (a) { return a.abis_id === v; })[0];
        if (!m) throw new Error('No animal ' + v);
        return '&animal_id=' + m.id;
      }) : Promise.resolve('');
      p.then(function (extra) {
        return GET('/observations?from=' + $('#from').value + '&to=' + $('#to').value + extra);
      }).then(function (rows) {
        $('#ol').innerHTML = table(['Time (UTC)', 'Animal', 'Camera', 'Location', 'Confidence', 'Verification', 'Notes'], rows.map(function (o) {
          return [esc(o.observed_at), '<b>' + esc(o.abis_id || o.temp_id) + '</b>' + (o.animal_name ? ' · ' + esc(o.animal_name) : ''), esc(o.camera || '–'),
            esc(o.location || '–'), fmt(o.confidence), esc(o.verification_status), esc(o.notes || '')];
        }), [4]);
      }).catch(function (e) { toast(e.message, true); });
    }
    $('#go').addEventListener('click', load);
    $('#exp').addEventListener('click', function () { download('/reports/export/observations.csv', 'abis-observations.csv'); });
    load();
  };

  // ---------- reports ----------
  var RESULT_SHORT = {
    confirmed: ['Matched (registered)', 'shield', 'var(--ok)'],
    uncertain: ['Possible match (review)', 'unknowns', 'var(--warn)'],
    unknown: ['Unknown animal', 'unknowns', 'var(--serious)'],
    rejected_image: ['Photo not usable', 'cameras', 'var(--bad)']
  };
  routes.reports = function () {
    main.innerHTML = '<div class="card toolbar"><label>From<input type="date" id="from"></label><label>To<input type="date" id="to"></label>' +
      '<button id="go" class="secondary">' + icon('reports') + 'Update report</button><span class="spacer"></span><span class="small muted" id="gen"></span>' +
      '<button id="pdf">Print / Save as PDF</button></div><div id="rep"></div>';
    function load() {
      var from = $('#from').value, to = $('#to').value;
      GET('/reports/summary?from=' + from + '&to=' + to).then(function (r) {
        var period = from || to ? (from || 'start') + ' → ' + (to || 'today') : 'all time';
        $('#gen').textContent = 'Generated ' + String(r.generated_at).replace('T', ' ').slice(0, 19) + ' UTC';
        var byRes = {};
        r.by_result.forEach(function (x) { byRes[x.result] = x.n; });
        var total = r.by_result.reduce(function (a, x) { return a + x.n; }, 0);
        var share = function (n) { return total ? Math.round(1000 * n / total) / 10 + '%' : '–'; };
        var enrolled = (r.enrollment_status.filter(function (x) { return x.status === 'enrolled'; })[0] || { animals: 0 }).animals;

        // Identifications over time (oldest first)
        var days = r.daily_identifications.slice().reverse();
        var overTime = days.length ? lineChart(days.map(function (d) { return { label: d.day.slice(5), v: d.total }; }), 'identifications') +
          (days.length === 1 ? '<p class="small muted" style="margin:6px 0 0">Only one day with identifications in this period.</p>' : '') :
          '<div class="empty">No identifications in this period.</div>';

        // By species (donut + legend)
        var sp = r.by_species.map(function (s, i) { return { label: s.species || 'Not determined', n: s.n, color: s.species ? PALETTE[i % PALETTE.length] : '#5f7397' }; });
        var bySpecies = total ? '<div class="donut-wrap">' + donut(sp, String(total), 'identifications') + '<div class="legend">' + sp.map(function (s) {
          return '<span class="sw" style="background:' + s.color + '"></span><span>' + esc(s.label) + '</span><span class="n">' + s.n + '</span><span class="p">' + share(s.n) + '</span>';
        }).join('') + '</div></div>' : '<div class="empty">No identifications in this period.</div>';

        // Result breakdown
        var results = RESULT_ORDER.map(function (k) {
          var n = byRes[k] || 0, m = RESULT_SHORT[k];
          return '<div class="res-row"><span class="res-ic" style="color:' + m[2] + '">' + icon(m[1]) + '</span><div class="res-b"><div class="row"><b>' + esc(m[0]) + '</b><span class="spacer"></span>' +
            '<b class="num">' + n + '</b><span class="muted num" style="min-width:52px;text-align:right">' + share(n) + '</span></div>' +
            '<div class="bar"><span style="width:' + (total ? 100 * n / total : 0) + '%;background:' + m[2] + '"></span></div></div></div>';
        }).join('');

        // Measured accuracy from checked results only
        var agg = r.recognition_metrics.reduce(function (a, g) {
          ['verified', 'genuine', 'impostor', 'rank1_hits', 'false_accepts', 'confirmed_verified', 'false_rejects', 'impostor_rejected'].forEach(function (k) { a[k] += g[k]; });
          return a;
        }, { verified: 0, genuine: 0, impostor: 0, rank1_hits: 0, false_accepts: 0, confirmed_verified: 0, false_rejects: 0, impostor_rejected: 0 });
        var ratio = function (n, d) { return d ? Math.round(1000 * n / d) / 10 : null; };
        var rank1 = ratio(agg.rank1_hits, agg.genuine);
        var accuracy = '<div class="acc">' + gauge(rank1, 'Rank-1 (checked)') + kv([
          ['Checked results', agg.verified], ['Registered animals', agg.genuine], ['New animals', agg.impostor],
          ['False acceptance', pct(ratio(agg.false_accepts, agg.confirmed_verified))], ['False rejection', pct(ratio(agg.false_rejects, agg.genuine))],
          ['Unknown rejection', pct(ratio(agg.impostor_rejected, agg.impostor))]]) + '</div>' +
          '<p class="small muted" style="margin:8px 0 0">' + (agg.verified ? esc(r.metrics_note) : 'Not measured yet: mark results correct or wrong on the Live Identification screen.') + '</p>';

        // Top identified animals
        var medals = ['#f5c542', '#c9d3e0', '#d98b4a', '#5f7397', '#5f7397'];
        var top = r.top_animals.length ? '<div class="top-list">' + r.top_animals.map(function (a, i) {
          return '<a href="#/animals/' + a.id + '"><span class="medal" style="background:' + medals[i] + '">' + (i + 1) + '</span><img class="thumb" data-img="' + a.photo_id + '" alt="">' +
            '<span><b>' + esc(a.abis_id) + '</b><span class="small muted">' + esc([a.name, a.species].filter(Boolean).join(' · ')) + '</span></span>' +
            '<span class="spacer"></span><b class="num">' + a.n + ' ×</b></a>';
        }).join('') + '</div>' : '<p class="muted">No confirmed identifications in this period.</p>';

        // Recent records
        var recent = r.recent_events.length ? table(['No.', 'Date & time (UTC)', 'Animal', 'Species', 'Result', 'Similarity', 'Camera', 'Location'], r.recent_events.map(function (e, i) {
          return [i + 1, esc(String(e.created_at).slice(0, 16)), '<a class="cell-animal" href="' + eventHref(e) + '"><img class="thumb" data-img="' + e.image_id + '" alt="">' + esc(whoOf(e)) + '</a>',
            esc(e.species || '–'), badge(e.result), e.similarity != null ? fmt(e.similarity) : '–', esc(e.camera || 'upload'), esc(e.location || '–')];
        }), [5]) : '<p class="muted">No identifications in this period.</p>';

        var exp = function (n, label, cls, ic) { return '<button type="button" class="qa-b ' + cls + '" data-exp="' + n + '">' + icon(ic) + esc(label) + '</button>'; };

        $('#rep').innerHTML =
          '<div class="stats">' +
          statCard('blue', 'identify', 'Total identifications', total, period, '#/tracking') +
          statCard('green', 'shield', 'Matched (registered)', byRes.confirmed || 0, share(byRes.confirmed || 0) + ' of identifications', '#/tracking') +
          statCard('amber', 'unknowns', 'Unknown animal detections', byRes.unknown || 0, share(byRes.unknown || 0) + ' of identifications', '#/unknowns') +
          statCard('violet', 'tag', 'Registered animals', r.total_animals, enrolled + ' fully enrolled', '#/animals') +
          '</div>' +
          '<div class="rep-grid">' +
          '<section class="card"><div class="panel-head">' + icon('reports') + '<h3>Identifications over time</h3></div>' + overTime + '</section>' +
          '<section class="card"><div class="panel-head">' + icon('paw') + '<h3>Identifications by species</h3></div>' + bySpecies + '</section>' +
          '<section class="card"><div class="panel-head">' + icon('identify') + '<h3>Identification result</h3></div>' + results + '</section>' +
          '</div>' +
          '<div class="rep-grid b">' +
          '<section class="card"><div class="panel-head">' + icon('animals') + '<h3>Registered animals <span class="muted">(by species)</span></h3></div>' +
          (r.species_distribution.length ? '<div class="hbars">' + r.species_distribution.map(function (s) {
            return '<span>' + esc(s.species) + '</span><span class="track"><span style="width:' + Math.round(100 * s.animals / r.species_distribution[0].animals) + '%"></span></span><b class="num">' + s.animals + '</b>';
          }).join('') + '</div>' : '<p class="muted">No animals registered yet.</p>') +
          '<h3>Enrollment</h3><div class="row">' + r.enrollment_status.map(function (x) { return badge(x.status) + ' <b>' + x.animals + '</b>'; }).join('&nbsp;&nbsp;') + '</div></section>' +
          '<section class="card"><div class="panel-head">' + icon('shield') + '<h3>Identification accuracy <span class="muted">(checked results)</span></h3></div>' + accuracy + '</section>' +
          '<section class="card"><div class="panel-head">' + icon('tag') + '<h3>Top identified animals <span class="muted">(confirmed)</span></h3></div>' + top + '</section>' +
          '</div>' +
          '<div class="rep-grid c">' +
          '<section class="card"><div class="panel-head">' + icon('animals') + '<h3>Recent identification records</h3><span class="spacer"></span><a href="#/tracking">View all</a></div>' + recent + '</section>' +
          '<section class="card no-print"><div class="panel-head">' + icon('backup') + '<h3>Report actions</h3></div><div class="qa">' +
          '<button type="button" class="qa-b violet" id="pdf2">' + icon('reports') + 'Print / PDF</button>' +
          exp('events', 'Identifications CSV', 'blue', 'identify') + exp('animals', 'Animals CSV', 'green', 'animals') +
          exp('observations', 'Sightings CSV', 'amber', 'tracking') + exp('unknowns', 'Unknowns CSV', 'slate', 'unknowns') + exp('metrics', 'Accuracy CSV', 'slate', 'shield') +
          '</div><p class="small muted">CSV files open in Excel. They contain all records, not only this period.</p></section>' +
          '</div>' +
          '<h3>Details</h3><div class="grid cols-2"><div>' +
          '<h3>Daily identifications</h3>' + table(['Day', 'Total', 'Confirmed', 'Uncertain', 'Unknown', 'Bad image'], r.daily_identifications.map(function (x) {
            return [esc(x.day), x.total, x.confirmed, x.uncertain, x.unknown, x.rejected_image];
          }), [1, 2, 3, 4, 5]) +
          '<h3>Breed distribution</h3>' + table(['Species', 'Breed', 'Animals'], r.breed_distribution.map(function (x) { return [esc(x.species), esc(x.breed), x.animals]; }), [2]) +
          '<h3>Unknown animal records</h3>' + table(['Status', 'Records', 'Sightings'], r.unknown_detections.map(function (x) { return [esc(x.status), x.records, x.sightings]; }), [1, 2]) +
          '</div><div>' +
          '<h3>Recognition metrics by species and method</h3>' +
          table(['Species / method', 'Checked', 'Genuine', 'New', 'Rank-1', 'FAR', 'FRR', 'Unk. rej.'], r.recognition_metrics.map(function (g) {
            return [esc(g.group), g.verified, g.genuine, g.impostor, pct(g.rank1_pct), pct(g.far_pct), pct(g.frr_pct), pct(g.unknown_rejection_pct)];
          }), [1, 2, 3, 4, 5, 6, 7]) +
          '<h3>AI model use</h3>' + table(['Model version', 'Method', 'Events', 'Avg top similarity', 'Checked'], r.model_performance.map(function (x) {
            return [esc(x.model_version), esc(x.biometric_type), x.events, fmt(x.avg_top_similarity), x.verified];
          }), [2, 3, 4]) +
          '<h3>Camera activity</h3>' + table(['Camera', 'Health', 'Last seen', 'Events', 'Bad images'], r.camera_performance.map(function (x) {
            return [esc(x.camera), badge(x.health), esc(x.last_seen_at || '–'), x.events, x.rejected_images];
          }), [3, 4]) +
          '</div></div>';
        loadImages($('#rep'));
      }).catch(function (e) { toast(e.message, true); });
    }
    $('#go').addEventListener('click', load);
    $('#pdf').addEventListener('click', function () { window.print(); });
    $('#rep').addEventListener('click', function (ev) {
      var t = ev.target.closest ? ev.target.closest('[data-exp],#pdf2') : ev.target;
      if (!t) return;
      if (t.id === 'pdf2') { window.print(); return; }
      var n = t.getAttribute('data-exp');
      if (n) download('/reports/export/' + n + '.csv', 'abis-' + n + '.csv');
    });
    load();
  };

  // ---------- users ----------
  routes.users = function () {
    return Promise.all([GET('/users'), GET('/roles')]).then(function (res) {
      var users = res[0], roles = res[1];
      var roleSel = function (sel) { return roles.map(function (r) { return '<option value="' + r.code + '"' + (r.code === sel ? ' selected' : '') + '>' + esc(r.name) + '</option>'; }).join(''); };
      main.innerHTML = '' + table(['Username', 'Name', 'Role', 'Active', 'Last login', ''], users.map(function (u) {
        return ['<b>' + esc(u.username) + '</b>', esc(u.full_name || ''), '<select data-role="' + u.id + '">' + roleSel(u.role) + '</select>', u.active ? 'yes' : 'no',
          esc(u.last_login_at || '–'), '<button class="link" data-active="' + u.id + '" data-v="' + u.active + '">' + (u.active ? 'Disable' : 'Enable') + '</button> · <button class="link" data-reset="' + u.id + '">Reset password</button>'];
      })) + '<h3>Add user</h3><form id="uf" class="card"><div class="form"><label>Username<input name="username" required></label><label>Full name<input name="full_name"></label>' +
        '<label>Role<select name="role">' + roleSel('operator') + '</select></label><label>Temporary password<input name="password" type="password" required minlength="10"></label></div>' +
        '<p class="small muted">The user must change the temporary password at first sign-in.</p><button>Create user</button></form>';
      main.addEventListener('change', function (ev) {
        var id = ev.target.getAttribute('data-role');
        if (id) api('PATCH', '/users/' + id, { role: ev.target.value }).then(function () { toast('Role changed.'); }).catch(function (e) { toast(e.message, true); route(); });
      });
      main.addEventListener('click', function (ev) {
        var t = ev.target;
        if (t.getAttribute('data-active')) api('PATCH', '/users/' + t.getAttribute('data-active'), { active: t.getAttribute('data-v') !== '1' }).then(route).catch(function (e) { toast(e.message, true); });
        if (t.getAttribute('data-reset')) {
          var pw = prompt('New temporary password (10+ characters, letters and numbers):');
          if (pw) api('PATCH', '/users/' + t.getAttribute('data-reset'), { password: pw }).then(function () { toast('Password reset.'); }).catch(function (e) { toast(e.message, true); });
        }
      });
      $('#uf').addEventListener('submit', function (ev) {
        ev.preventDefault();
        var f = ev.target;
        POST('/users', { username: f.username.value, full_name: f.full_name.value, role: f.role.value, password: f.password.value })
          .then(function () { toast('User created.'); route(); }).catch(function (e) { toast(e.message, true); });
      });
    });
  };

  // ---------- backup ----------
  routes.backup = function () {
    return GET('/backups').then(function (b) {
      main.innerHTML = '<div class="card"><div class="form"><label>Target folder (blank = ' + esc(b.root) + ')<input id="tgt" placeholder="e.g. E:\\ABIS-backups"></label><label>Note<input id="note"></label></div>' +
        '<div class="row" style="margin-top:10px"><button id="mk">Create full backup</button></div>' +
        '<p class="small muted">A backup contains the database snapshot, all photos and the model manifest, with a SHA-256 checksum per file. It is verified right after it is written. ' +
        'To restore: stop the ABIS server, then run <code>node src/tools/restore.js &lt;backup folder&gt;</code> in the server folder. The current data is kept aside first.</p><div id="bout"></div></div>' +
        '<h3>Backups in default folder</h3>' + table(['Name', 'Created', 'Animals', 'Embeddings', 'Images', ''], b.backups.map(function (x) {
          return [esc(x.name), esc(x.created_at || 'incomplete'), x.counts ? x.counts.animals : '–', x.counts ? x.counts.embeddings : '–', x.counts ? x.counts.images : '–',
            '<button class="link" data-verify="' + esc(x.path) + '">Verify</button>'];
        }), [2, 3, 4]);
      $('#mk').addEventListener('click', function (ev) {
        ev.target.disabled = true;
        $('#bout').innerHTML = '<p class="muted">Writing backup…</p>';
        POST('/backups', { target_dir: $('#tgt').value || undefined, note: $('#note').value }).then(function (r) {
          $('#bout').innerHTML = '<p>' + badge(r.verification.ok ? 'ok' : 'error') + ' ' + esc(r.path) + ' · ' + r.files + ' files' +
            (r.verification.ok ? ' · verified' : ' · ' + esc(r.verification.problems.join('; '))) + '</p>';
        }).catch(function (e) { $('#bout').innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }).then(function () { ev.target.disabled = false; });
      });
      main.addEventListener('click', function (ev) {
        var p = ev.target.getAttribute('data-verify');
        if (p) POST('/backups/verify', { path: p }).then(function (v) {
          toast(v.ok ? 'Backup verified: all checksums match, database integrity ok.' : 'Problems: ' + v.problems.join('; '), !v.ok);
        }).catch(function (e) { toast(e.message, true); });
      });
    });
  };

  // ---------- settings ----------
  // Facts about this installation (read-only) plus the species decision thresholds (editable).
  routes.settings = function () {
    var soft = function (p) { return p.catch(function () { return null; }); };
    return Promise.all([GET('/species'), soft(GET('/system')), soft(GET('/cameras')), soft(GET('/status'))]).then(function (res) {
      var sp = res[0], sys = res[1], cams = res[2] || [], st = res[3] || {};
      var eng = st.ai_engine || {};
      var head = function (ic, t, link, linkText) {
        return '<div class="panel-head">' + icon(ic) + '<h3>' + esc(t) + '</h3><span class="spacer"></span>' + (link ? '<a href="' + link + '">' + esc(linkText) + ' →</a>' : '') + '</div>';
      };
      var on = function (v, yes, no) { return v ? '<span class="badge b-ok">' + esc(yes || 'On') + '</span>' : '<span class="badge b-disabled">' + esc(no || 'Off') + '</span>'; };
      var byKind = {};
      cams.forEach(function (c) { if (c.enabled) byKind[c.kind] = (byKind[c.kind] || 0) + 1; });
      var cards = [];
      if (sys) {
        cards.push('<section class="card">' + head('settings', 'General') + kv([
          ['System name', 'Animal Biometric Identification System (ABIS)'],
          ['Data storage', '<span class="badge b-ok">Local (offline)</span>'],
          ['Server address', '<span class="mono">' + esc(sys.listen.host + ':' + sys.listen.port) + '</span> ' +
            (sys.listen.local_only ? on(true, 'this computer only') : '<span class="badge b-partial">farm network</span>')],
          ['Internet', 'Not used'],
          ['Time', 'Stored in UTC; shown in this computer’s time zone'],
          ['Species in use', sp.length + ' configured']]) + '</section>');
        cards.push('<section class="card">' + head('shield', 'Security') + kv([
          ['Sign-in', 'Username and password'],
          ['Session length', sys.session_hours + ' hours'],
          ['Account lock', 'After ' + sys.login_lock.max_fails + ' failed sign-ins, for ' + sys.login_lock.minutes + ' min'],
          ['Role-based access', on(true)],
          ['Audit log', sys.audit_entries + ' entries']]) + '</section>');
        var users = sys.users.reduce(function (a, r) { return a + r.n; }, 0);
        cards.push('<section class="card">' + head('users', 'Users & roles', can('users.manage') ? '#/users' : null, 'Manage users') +
          table(['Role', 'Users', 'Active'], sys.users.map(function (r) { return ['<b>' + esc(r.name) + '</b>', r.n, r.active || 0]; }), [1, 2]) +
          '<p class="small muted" style="margin:8px 0 0">' + users + ' account(s) in total.</p></section>');
      }
      cards.push('<section class="card">' + head('cameras', 'Devices', '#/cameras', 'Cameras') + kv(
        (Object.keys(byKind).length ? Object.keys(byKind).map(function (k) { return [CAMERA_KIND[k] || k, byKind[k] + ' enabled']; }) : [['Cameras', 'None registered']])
          .concat([['This computer', 'USB cameras used directly'], ['Phones', 'ABIS Android app on the farm network']])) + '</section>');
      cards.push('<section class="card">' + head('models', 'AI & models', '#/models', 'Models') + kv([
        ['AI engine', badge(eng.status || 'offline')], ['Embedder', esc(eng.embedder_version || '–')], ['Runs on', 'This computer'],
        ['Decision', 'Per-species thresholds (below)']]) + '</section>');
      if (sys) {
        cards.push('<section class="card">' + head('backup', 'Database') + kv([
          ['Type', esc(sys.database.engine) + ' (local file)'],
          ['File', '<span class="mono small wrap">' + esc(sys.database.file) + '</span>'],
          ['Size', fmtBytes(sys.database.bytes) + (sys.database.wal_bytes ? ' + ' + fmtBytes(sys.database.wal_bytes) + ' journal' : '')],
          ['Photos', '<span class="mono small wrap">' + esc(sys.folders.images) + '</span>']]) + '</section>');
        var lb = sys.backups.last;
        cards.push('<section class="card">' + head('backup', 'Backup & restore', can('backup.manage') ? '#/backup' : null, 'Back up now') + kv([
          ['Last backup', lb ? esc(String(lb.created_at || '').replace('T', ' ').slice(0, 16)) + ' UTC' : '<span class="badge b-partial">none yet</span>'],
          ['Contents', lb && lb.counts ? lb.counts.animals + ' animals · ' + lb.counts.images + ' photos' : '–'],
          ['Backups kept', sys.backups.count],
          ['Folder', '<span class="mono small wrap">' + esc(sys.folders.backups) + '</span>']]) + '</section>');
        cards.push('<section class="card">' + head('dashboard', 'System information') + kv([
          ['ABIS version', esc(sys.version || '–')],
          ['Platform', esc(sys.platform)],
          ['Node.js', esc(sys.node)],
          ['Running for', fmtDur(sys.uptime_s)],
          ['Memory', fmtBytes(sys.memory.server_rss) + ' used by ABIS · ' + fmtBytes(sys.memory.free) + ' free of ' + fmtBytes(sys.memory.total)]]) + '</section>');
      }

      main.innerHTML = '<div class="set-grid">' + cards.join('') + '</div>' +
        '<section class="card" style="margin-top:16px">' + head('settings', 'Decision thresholds (per species)') +
        '<p class="muted small" style="margin-top:0">Cosine-similarity thresholds per species. <b>Accept</b>: at or above this score (and at least <b>margin</b> above the next animal) the match is confirmed. ' +
        '<b>Review</b>: between review and accept the result is uncertain and needs a person. Below review the animal is treated as unknown. ' +
        'The defaults are not calibrated: set them from the FAR/FRR results in Reports on your own verified data.</p>' +
        table(['Species', 'Primary', 'Secondary', 'Accept', 'Review', 'Margin', ''], sp.map(function (s) {
          return ['<b>' + esc(s.name) + '</b>', esc(s.primary_biometric), esc(s.secondary_biometric || ''),
            '<input type="number" step="0.01" min="0" max="1" value="' + s.accept_threshold + '" data-k="accept_threshold" data-sp="' + s.code + '" style="width:80px">',
            '<input type="number" step="0.01" min="0" max="1" value="' + s.review_threshold + '" data-k="review_threshold" data-sp="' + s.code + '" style="width:80px">',
            '<input type="number" step="0.01" min="0" max="1" value="' + s.min_margin + '" data-k="min_margin" data-sp="' + s.code + '" style="width:80px">',
            '<button class="link" data-save="' + s.code + '">Save</button>'];
        })) + '</section>';
      main.addEventListener('click', function (ev) {
        var code = ev.target.getAttribute('data-save');
        if (!code) return;
        var body = {};
        Array.prototype.forEach.call(main.querySelectorAll('input[data-sp="' + code + '"]'), function (i) { body[i.getAttribute('data-k')] = Number(i.value); });
        api('PATCH', '/species/' + code, body).then(function () { toast('Saved thresholds for ' + code + '.'); return GET('/species'); })
          .then(function (s) { if (s) state.species = s; }).catch(function (e) { toast(e.message, true); });
      });
    });
  };

  // ---------- ERP integration (SRS 13) ----------
  // A new API key or webhook secret is shown once, after the screen reloads.
  var oneTimeSecret = null;
  routes.integrations = function () {
    return GET('/integrations').then(function (d) {
      var x = d.exchange;
      var secret = oneTimeSecret;
      oneTimeSecret = null;
      var scopeBoxes = Object.keys(d.scopes).map(function (k) {
        return '<label class="check"><input type="checkbox" name="scope" value="' + esc(k) + '"><span><b>' + esc(k) + '</b> · ' + esc(d.scopes[k]) + '</span></label>';
      }).join('');
      var typeBoxes = d.event_types.map(function (t) {
        return '<label class="check"><input type="checkbox" name="etype" value="' + esc(t) + '"> ' + esc(t) + '</label>';
      }).join('');
      main.innerHTML = '' +
        '<p class="muted small">Connects ABIS to the farm ERP and other local systems (livestock, health, breeding, feeding, inventory, RFID, cameras, reporting) ' +
        'through the local integration API (<code>/api/integration/v1</code>), signed webhooks or exchange folders. ABIS keeps identity; the ERP keeps its own records ' +
        'and refers to animals by its own ids, which ABIS stores as links. See <code>docs/INTEGRATION.md</code>.</p>' +
        (secret ? '<div class="card secret"><b>' + esc(secret.label) + '</b><p class="small">Copy it now. It is not stored in readable form and will not be shown again.</p>' +
          '<input readonly class="mono" value="' + esc(secret.value) + '" id="secret-val"></div>' : '') +

        iimsSection(d.iims) +

        '<h3>API keys</h3>' +
        table(['Name', 'Key', 'Scopes', 'Created', 'Last used', 'Status', ''], d.keys.map(function (k) {
          return ['<b>' + esc(k.name) + '</b>', '<code>' + esc(k.key_prefix) + '…</code>', esc(k.scopes.join(', ')),
            esc(k.created_at) + (k.created_by ? ' · ' + esc(k.created_by) : ''), esc(k.last_used_at || 'never'),
            k.revoked_at ? badge('revoked') : badge('active'),
            k.revoked_at ? '' : '<button class="link" data-revoke="' + k.id + '">Revoke</button>'];
        })) +
        '<form id="key-form" class="card" style="margin-top:10px"><div class="form"><label>Name<input name="name" required maxlength="60" placeholder="e.g. Herd ERP"></label></div>' +
        '<div class="checks">' + scopeBoxes + '</div><div class="row"><button type="submit">Create API key</button></div></form>' +

        '<h3>Webhooks</h3>' +
        table(['Name', 'URL', 'Events', 'State', 'Delivered up to', 'Waiting', 'Last result', ''], d.webhooks.map(function (w) {
          var state = !w.enabled ? badge('disabled') : w.failures ? badge('retrying') : badge('ok');
          return ['<b>' + esc(w.name) + '</b>', '<code>' + esc(w.url) + '</code>', esc(w.event_types ? w.event_types.join(', ') : 'all'), state,
            w.cursor_seq, w.pending,
            esc(w.last_status || '–') + (w.last_error ? '<div class="small error">' + esc(w.last_error) + (w.next_attempt_at ? ' · next try ' + esc(w.next_attempt_at) : '') + '</div>' : ''),
            '<div class="row"><button class="link" data-wh-toggle="' + w.id + '" data-on="' + (w.enabled ? 1 : 0) + '">' + (w.enabled ? 'Disable' : 'Enable') + '</button>' +
            '<button class="link" data-wh-send="' + w.id + '">Send now</button>' +
            '<button class="link" data-wh-replay="' + w.id + '">Replay from…</button>' +
            '<button class="link" data-wh-del="' + w.id + '">Delete</button></div>'];
        }), [4, 5]) +
        '<form id="wh-form" class="card" style="margin-top:10px"><div class="form">' +
        '<label>Name<input name="name" required maxlength="60"></label>' +
        '<label>URL on the farm network<input name="url" required placeholder="http://192.168.1.20:8080/abis-events"></label>' +
        '<label>Start<select name="start"><option value="now">New events only</option><option value="beginning">Whole retained feed</option></select></label></div>' +
        '<p class="small muted">Events (none ticked = all):</p><div class="checks">' + typeBoxes + '</div>' +
        '<div class="row"><button type="submit">Add webhook</button></div></form>' +

        '<h3>File exchange</h3>' +
        '<div class="card"><p class="small muted">Import: put <code>.csv</code> or <code>.json</code> animal files in <code>' + esc(x.dirs.import) + '</code>. ' +
        'They are read when unchanged for 5 seconds, then moved to <code>processed</code> (or <code>failed</code>) with a <code>.result.json</code> report. ' +
        'Export: <code>' + esc(x.dirs.export) + '</code> receives <code>animals.csv</code> and <code>feed-*.jsonl</code> files; files are written under a temporary name and renamed when complete.</p>' +
        '<div class="form">' +
        '<label class="check"><input type="checkbox" id="x-imp"' + (x.import_enabled ? ' checked' : '') + '> Import files automatically</label>' +
        '<label class="check"><input type="checkbox" id="x-exp"' + (x.export_enabled ? ' checked' : '') + '> Export automatically</label>' +
        '<label>Export every (minutes)<input id="x-int" type="number" min="1" max="1440" value="' + x.export_interval_minutes + '"></label>' +
        '<label>Default system for imported ids<input id="x-sys" value="' + esc(x.default_system) + '"></label>' +
        '<label>Keep feed events (days)<input id="x-ret" type="number" min="30" max="3650" value="' + x.retention_days + '"></label></div>' +
        '<p class="small muted">Feed position: ' + x.latest_seq + ' · exported up to ' + (x.export_cursor == null ? '–' : x.export_cursor) +
        ' · last import ' + esc(x.last_import_at || '–') + ' · last export ' + esc(x.last_export_at || '–') +
        (x.last_error ? '<br><span class="error">' + esc(x.last_error) + '</span>' : '') + '</p>' +
        '<div class="row"><button id="x-save">Save</button><button id="x-run" class="secondary">Run import and export now</button></div><div id="x-out"></div></div>';

      function iimsSection(m) {
        var r = m.last_result;
        var res = !r ? 'Not run yet.' : r.ok
          ? r.seen + ' MES animals read · ' + r.created + ' created · ' + r.linked + ' linked · ' + r.updated + ' updated · ' + r.unchanged + ' unchanged · ' +
            r.skipped_inactive + ' not active (not created)' +
            (Object.keys(r.skipped_species).length ? '<br><span class="error">Species with no ABIS match: ' + esc(Object.keys(r.skipped_species).map(function (k) { return k + ' (' + r.skipped_species[k] + ')'; }).join(', ')) +
              '. Add them to the species map.</span>' : '') +
            (r.errors.length ? '<br><span class="error">' + r.errors.length + ' animals not synced: ' + esc(r.errors.slice(0, 5).map(function (e) { return e.reg_id + ': ' + e.error; }).join(' · ')) + '</span>' : '')
          : '<span class="error">' + esc(r.error) + '</span>';
        return '<h3>Livestock IIMS</h3><div class="card">' +
          '<p class="small muted">Animals registered in IIMS MES are copied into ABIS and linked by their registration number (system <code>' + esc(m.system) + '</code>). ' +
          'An animal already in ABIS with the same RFID is linked rather than duplicated. Animals that have left the herd are not created; linked ones get their new status. ' +
          'In the other direction, IIMS CPS sends identification photos to ABIS: create an API key below with the <b>identify</b> scope and set it in IIMS (<code>abis</code> in iims.config.json).</p>' +
          '<div class="form">' +
          '<label>IIMS address (MES web app)<input id="ii-url" value="' + esc(m.url) + '"></label>' +
          '<label>IIMS user (read access to MES)<input id="ii-user" value="' + esc(m.username) + '" autocomplete="off"></label>' +
          '<label>Password ' + (m.password_from_env ? '(set by ABIS_IIMS_PASSWORD)' : m.has_password ? '(stored; blank = keep)' : '') +
            '<input id="ii-pw" type="password" autocomplete="new-password"' + (m.password_from_env ? ' disabled' : '') + '></label>' +
          '<label>Sync every (minutes)<input id="ii-int" type="number" min="1" max="1440" value="' + m.interval_minutes + '"></label>' +
          '<label class="check"><input type="checkbox" id="ii-on"' + (m.enabled ? ' checked' : '') + '> Sync automatically</label></div>' +
          '<label style="margin-top:10px">Species map (IIMS species name = ABIS code, one per line; common names are known already)<textarea id="ii-map" rows="2">' +
            esc(Object.keys(m.species_map).map(function (k) { return k + ' = ' + m.species_map[k]; }).join('\n')) + '</textarea></label>' +
          '<p class="small">Last sync: ' + esc(m.last_run_at || '–') + '<br>' + res + '</p>' +
          '<div class="row"><button id="ii-save">Save</button><button id="ii-run" class="secondary">Sync now</button></div></div>';
      }
      function iimsBody() {
        var map = {};
        $('#ii-map').value.split(/\n/).forEach(function (l) {
          var p = l.split('=');
          if (p.length === 2 && p[0].trim()) map[p[0].trim()] = p[1].trim();
        });
        var b = { url: $('#ii-url').value, username: $('#ii-user').value, interval_minutes: Number($('#ii-int').value),
          enabled: $('#ii-on').checked, species_map: map };
        if ($('#ii-pw').value) b.password = $('#ii-pw').value;
        return b;
      }
      $('#ii-save').addEventListener('click', function () {
        api('PATCH', '/integrations/iims', iimsBody()).then(function () { toast('IIMS settings saved.'); route(); }).catch(function (e) { toast(e.message, true); });
      });
      $('#ii-run').addEventListener('click', function (ev) {
        ev.target.disabled = true;
        api('PATCH', '/integrations/iims', iimsBody()).then(function () { return POST('/integrations/iims/run', {}); }).then(function (r) {
          toast(r.ok ? 'IIMS sync finished: ' + r.created + ' created, ' + r.linked + ' linked, ' + r.updated + ' updated.' : 'IIMS sync failed: ' + r.error, !r.ok);
          route();
        }).catch(function (e) { toast(e.message, true); ev.target.disabled = false; });
      });

      function ticked(form, name) {
        return Array.prototype.filter.call(form.querySelectorAll('input[name="' + name + '"]'), function (i) { return i.checked; })
          .map(function (i) { return i.value; });
      }
      $('#key-form').addEventListener('submit', function (ev) {
        ev.preventDefault();
        POST('/integrations/keys', { name: ev.target.name.value, scopes: ticked(ev.target, 'scope') }).then(function (k) {
          oneTimeSecret = { label: 'API key for ' + k.name + ' (send it in the X-ABIS-Key header)', value: k.key };
          route();
        }).catch(function (e) { toast(e.message, true); });
      });
      $('#wh-form').addEventListener('submit', function (ev) {
        ev.preventDefault();
        var f = ev.target;
        var types = ticked(f, 'etype');
        POST('/integrations/webhooks', { name: f.name.value, url: f.url.value, start: f.start.value, event_types: types.length ? types : null })
          .then(function (w) {
            oneTimeSecret = { label: 'Signing secret for webhook ' + w.name + ' (verify X-ABIS-Signature with it)', value: w.secret };
            route();
          }).catch(function (e) { toast(e.message, true); });
      });
      $('#x-save').addEventListener('click', function () {
        api('PATCH', '/integrations/exchange', {
          import_enabled: $('#x-imp').checked, export_enabled: $('#x-exp').checked,
          export_interval_minutes: Number($('#x-int').value), default_system: $('#x-sys').value, retention_days: Number($('#x-ret').value),
        }).then(function () { toast('File exchange settings saved.'); route(); }).catch(function (e) { toast(e.message, true); });
      });
      $('#x-run').addEventListener('click', function (ev) {
        ev.target.disabled = true;
        POST('/integrations/exchange/run', {}).then(function (r) {
          var imp = r.imported.map(function (i) {
            return '<li>' + esc(i.file) + ': ' + (i.fatal ? '<span class="error">' + esc(i.fatal) + '</span>'
              : i.rows + ' rows · ' + i.created + ' created · ' + i.linked + ' linked · ' + i.updated + ' updated · ' + i.unchanged + ' unchanged' +
                (i.errors.length ? ' · <span class="error">' + i.errors.length + ' errors (see report)</span>' : '')) + '</li>';
          }).join('');
          $('#x-out').innerHTML = '<p>' + (r.imported.length ? 'Imported:</p><ul>' + imp + '</ul>' : 'No files waiting to import.</p>') +
            '<p>Exported ' + r.exported.animals + ' animals and ' + r.exported.events + ' feed events.</p>';
        }).catch(function (e) { $('#x-out').innerHTML = '<p class="error">' + esc(e.message) + '</p>'; })
          .then(function () { ev.target.disabled = false; });
      });
      main.addEventListener('click', function (ev) {
        var t = ev.target;
        var id;
        if ((id = t.getAttribute('data-revoke'))) {
          if (!confirm('Revoke this key? Systems using it stop working at once.')) return;
          api('DELETE', '/integrations/keys/' + id).then(route).catch(function (e) { toast(e.message, true); });
        } else if ((id = t.getAttribute('data-wh-toggle'))) {
          api('PATCH', '/integrations/webhooks/' + id, { enabled: t.getAttribute('data-on') !== '1' }).then(route).catch(function (e) { toast(e.message, true); });
        } else if ((id = t.getAttribute('data-wh-send'))) {
          POST('/integrations/webhooks/' + id + '/deliver', {}).then(function (r) {
            toast(r.result === 'idle' ? 'Nothing waiting to send.' : r.result === 'sent' ? 'Batch delivered.' : 'Delivery failed: ' + (r.webhook.last_error || ''), r.result === 'failed');
            route();
          }).catch(function (e) { toast(e.message, true); });
        } else if ((id = t.getAttribute('data-wh-replay'))) {
          var seq = prompt('Resend every event after feed position (0 = everything retained):', '0');
          if (seq === null) return;
          api('PATCH', '/integrations/webhooks/' + id, { cursor_seq: Number(seq) }).then(route).catch(function (e) { toast(e.message, true); });
        } else if ((id = t.getAttribute('data-wh-del'))) {
          if (!confirm('Delete this webhook?')) return;
          api('DELETE', '/integrations/webhooks/' + id).then(route).catch(function (e) { toast(e.message, true); });
        }
      });
      var sv = $('#secret-val');
      if (sv) { sv.focus(); sv.select(); }
    });
  };

  if (state.token) start(); else showLogin();
})();
