import path from 'path';
import fs from 'fs';

// Project root: the folder holding erp/, mes/, cps/ and server/. Found by walking up,
// so it is the same whether code runs from source or from server/dist.
function findRoot(): string {
  let d = __dirname;
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(d, 'server', 'livestock.sql')) && fs.existsSync(path.join(d, 'package.json'))) return d;
    d = path.dirname(d);
  }
  throw new Error('Cannot locate the project root (server/livestock.sql)');
}

export interface Config {
  root: string;
  /** The configuration file that was read, if any. */
  file: string | null;
  host: string;
  /** Port of the Server API (users, sign-in, settings, audit, backup, portal). Same as api.server.port. */
  port: number;
  dataDir: string;
  backupDir: string;
  db: { driver: 'sqlite' | 'mysql'; mysql: { host: string; port: number; user: string; password: string; database: string } };
  security: { sessionMinutes: number; maxFailedLogins: number; lockMinutes: number; pbkdf2Iterations: number };
  forwarderIntervalMs: number;
  /** The four independent web applications (UI): each has its own web server and port. */
  web: Record<WebApp, { port: number }>;
  /** The four independent API servers: port each listens on, and the URL the others use to reach it. */
  api: Record<WebApp, { port: number; url: string }>;
  /** Shared secret for calls between the API servers (internal endpoints). */
  internalKey: string | null;
}
export type WebApp = 'server' | 'erp' | 'mes' | 'cps';
export const WEB_APPS: WebApp[] = ['server', 'erp', 'mes', 'cps'];

/** Shape of server/iims.config.json (every key optional). Written by `npm run setup:mysql`. */
export interface ConfigFile {
  host?: string; port?: number; dataDir?: string; backupDir?: string; sessionMinutes?: number;
  db?: { driver?: 'sqlite' | 'mysql'; mysql?: Partial<Config['db']['mysql']> };
  web?: Partial<Record<WebApp, { port?: number }>>;
  api?: Partial<Record<WebApp, { port?: number; url?: string }>>;
  internalKey?: string;
}

const root = findRoot();
const env = process.env;
/** Settings come from, in rising priority: defaults, server/iims.config.json (or IIMS_CONFIG), environment variables. */
export const CONFIG_FILE = path.resolve(env.IIMS_CONFIG || path.join(root, 'server', 'iims.config.json'));

function readFile(): ConfigFile | null {
  if (!fs.existsSync(CONFIG_FILE)) return null;
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8').replace(/^﻿/, '')) as ConfigFile; } catch (e) {
    throw new Error(`Cannot read ${CONFIG_FILE}: ${(e as Error).message}`);
  }
}
const f = readFile() || {};
const fm = (f.db && f.db.mysql) || {};
const rel = (p: string) => path.resolve(root, p);
const dataDir = env.IIMS_DATA_DIR ? path.resolve(env.IIMS_DATA_DIR) : f.dataDir ? rel(f.dataDir) : path.join(root, 'server', 'data');
const fa = (a: WebApp) => (f.api && f.api[a]) || {};
const port = Number(env.IIMS_PORT || env.IIMS_API_SERVER_PORT || f.port || fa('server').port || 8080);
const WEB_DEFAULT: Record<WebApp, number> = { server: 8081, erp: 8082, mes: 8083, cps: 8084 };
const API_DEFAULT: Record<WebApp, number> = { server: port, erp: 8085, mes: 8086, cps: 8087 };
const webPort = (a: WebApp) => Number(env[`IIMS_WEB_${a.toUpperCase()}_PORT`] || (f.web && f.web[a] && f.web[a]!.port) || WEB_DEFAULT[a]);
const apiPort = (a: WebApp) => (a === 'server' ? port : Number(env[`IIMS_API_${a.toUpperCase()}_PORT`] || fa(a).port || API_DEFAULT[a]));
const apiOf = (a: WebApp) => ({ port: apiPort(a), url: (env[`IIMS_API_${a.toUpperCase()}_URL`] || fa(a).url || `http://127.0.0.1:${apiPort(a)}`).replace(/\/+$/, '') });
const driver = (env.IIMS_DB || (f.db && f.db.driver) || 'sqlite') === 'mysql' ? 'mysql' : 'sqlite';

const config: Config = {
  root,
  file: fs.existsSync(CONFIG_FILE) ? CONFIG_FILE : null,
  host: env.IIMS_HOST || f.host || '0.0.0.0', // LAN; set 127.0.0.1 for a standalone computer
  port,
  dataDir,
  backupDir: env.IIMS_BACKUP_DIR ? path.resolve(env.IIMS_BACKUP_DIR) : f.backupDir ? rel(f.backupDir) : path.join(dataDir, 'backups'),
  db: {
    driver,
    mysql: {
      host: env.IIMS_MYSQL_HOST || fm.host || '127.0.0.1',
      port: Number(env.IIMS_MYSQL_PORT || fm.port || 3306),
      user: env.IIMS_MYSQL_USER || fm.user || 'iims',
      password: env.IIMS_MYSQL_PASSWORD !== undefined ? env.IIMS_MYSQL_PASSWORD : fm.password || '',
      database: env.IIMS_MYSQL_DATABASE || fm.database || 'livestock'
    }
  },
  security: {
    sessionMinutes: Number(env.IIMS_SESSION_MINUTES || f.sessionMinutes || 60),
    maxFailedLogins: 5,
    lockMinutes: 15,
    pbkdf2Iterations: 120000
  },
  forwarderIntervalMs: 5000,
  web: { server: { port: webPort('server') }, erp: { port: webPort('erp') }, mes: { port: webPort('mes') }, cps: { port: webPort('cps') } },
  api: { server: apiOf('server'), erp: apiOf('erp'), mes: apiOf('mes'), cps: apiOf('cps') },
  internalKey: env.IIMS_INTERNAL_KEY || f.internalKey || null
};

export default config;
