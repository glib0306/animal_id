'use strict';
// Client for the local Python AI engine.
const http = require('http');
const FormData = require('form-data');
const config = require('../config');

function request(method, path, form) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, config.AI_URL);
    const headers = form ? form.getHeaders() : {};
    if (config.AI_TOKEN) headers['X-ABIS-Token'] = config.AI_TOKEN;
    const req = http.request({
      method, hostname: url.hostname, port: url.port, path: url.pathname, headers,
      timeout: config.AI_TIMEOUT_MS,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { body = {}; }
        if (res.statusCode >= 400) {
          const err = new Error(body.error || ('AI engine HTTP ' + res.statusCode));
          err.status = res.statusCode === 422 ? 422 : 502;
          return reject(err);
        }
        resolve(body);
      });
    });
    req.on('timeout', () => req.destroy(new Error('AI engine timed out')));
    req.on('error', (e) => {
      const err = new Error('AI engine unavailable: ' + e.message);
      err.status = 503;
      reject(err);
    });
    if (form) form.pipe(req); else req.end();
  });
}

function analyze(buffer, filename, biometricType) {
  const form = new FormData();
  form.append('image', buffer, { filename: filename || 'image.jpg' });
  form.append('biometric_type', biometricType || 'body');
  return request('POST', '/analyze', form);
}

function health() {
  return request('GET', '/health').catch((e) => ({ status: 'offline', error: e.message }));
}

module.exports = { analyze, health };
