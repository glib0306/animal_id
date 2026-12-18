'use strict';
// ABIS local server entry point.
const fs = require('fs');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');
const config = require('./config');
const db = require('./db');
const { createApp } = require('./app');

fs.mkdirSync(config.LOG_DIR, { recursive: true });
const logFile = fs.createWriteStream(path.join(config.LOG_DIR, 'server.log'), { flags: 'a' });
function log(msg) {
  const line = new Date().toISOString() + ' ' + msg;
  console.log(line);
  logFile.write(line + '\n');
}

process.on('uncaughtException', (e) => { log('FATAL ' + (e.stack || e)); process.exit(1); });
process.on('unhandledRejection', (e) => log('UNHANDLED ' + (e && e.stack ? e.stack : e)));

const database = db.open(config.DB_FILE, log);
const app = createApp(database, { log });
const server = http.createServer(app);

// Live identification events for the desktop UI (SRS 4.10 notifications).
const wss = new WebSocket.Server({ server, path: '/ws', maxPayload: 64 * 1024 });
wss.on('connection', (ws, req) => {
  const token = new URL(req.url, 'http://x').searchParams.get('token');
  const user = app.locals.ctx.auth.userFromToken(token);
  if (!user) return ws.close(4401, 'unauthorized');
  const off = app.locals.subscribe((msg) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  });
  ws.on('close', off);
});

server.listen(config.PORT, config.HOST, () => {
  log('ABIS server listening on http://' + config.HOST + ':' + config.PORT);
  log('Database: ' + config.DB_FILE);
  log('AI engine: ' + config.AI_URL);
  app.locals.ctx.integration.start(); // webhook delivery and file exchange
  app.locals.ctx.iims.start();        // Livestock IIMS animal sync (when enabled)
  log('Integration exchange folder: ' + config.EXCHANGE_DIR);
});

function shutdown() {
  log('Shutting down');
  app.locals.ctx.integration.stop();
  app.locals.ctx.iims.stop();
  server.close(() => { database.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
