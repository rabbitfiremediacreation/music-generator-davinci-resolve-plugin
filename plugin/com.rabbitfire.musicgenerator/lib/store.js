// Local storage for the connection (secret) and panel settings (not secret).
// Files live outside the plugin and outside any git repo:
//   ~/Library/Application Support/MusicGeneratorResolve/connection.json  (mode 0600)
//   ~/Library/Application Support/MusicGeneratorResolve/settings.json
// The token is never sent to the panel page, never logged.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = process.env.MGR_STORE_DIR
  || path.join(os.homedir(), 'Library', 'Application Support', 'MusicGeneratorResolve');
const CONNECTION = path.join(DIR, 'connection.json');
const SETTINGS = path.join(DIR, 'settings.json');

function ensureDir() {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function writeJson(file, value, mode) {
  ensureDir();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

// Accepts the copied client config from Music Generator (Einstellungen → MCP) in several shapes:
//   {"mcpServers":{"music-generator":{"url":..., "headers":{"Authorization":"Bearer ..."}}}}
//   {"url":..., "headers":{...}}  or  {"url":..., "token":...}
// and, as a last resort, plain text containing the URL and a "Bearer <token>".
function parseConnection(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error('Leere Eingabe');
  let url = null;
  let auth = null;

  let obj = null;
  try { obj = JSON.parse(text); } catch { /* maybe a fragment */ }
  if (!obj) {
    try { obj = JSON.parse(`{${text}}`); } catch { /* fall through */ }
  }
  if (obj && typeof obj === 'object') {
    const candidates = [];
    if (obj.mcpServers && typeof obj.mcpServers === 'object') {
      const servers = Object.entries(obj.mcpServers);
      const preferred = servers.find(([k]) => /music/i.test(k)) || servers[0];
      if (preferred) candidates.push(preferred[1]);
    }
    candidates.push(obj);
    for (const c of candidates) {
      if (!c || typeof c !== 'object') continue;
      if (!url && typeof c.url === 'string') url = c.url;
      const headers = c.headers || {};
      const h = Object.entries(headers).find(([k]) => k.toLowerCase() === 'authorization');
      if (!auth && h) auth = String(h[1]);
      if (!auth && typeof c.token === 'string') auth = `Bearer ${c.token}`;
    }
  }
  if (!url) {
    const m = text.match(/https?:\/\/[^\s"']+\/mcp\b/);
    if (m) url = m[0];
  }
  if (!auth) {
    const m = text.match(/Bearer\s+([A-Za-z0-9\-._~+/=]{16,})/);
    if (m) auth = `Bearer ${m[1]}`;
  }
  if (!url) throw new Error('Keine MCP-Adresse (…/mcp) gefunden');
  if (!auth) throw new Error('Kein Zugangsschlüssel (Authorization: Bearer …) gefunden');
  if (!/^Bearer\s+\S+$/.test(auth)) throw new Error('Zugangsschlüssel hat ein unerwartetes Format');
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('MCP-Adresse ist ungültig'); }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('MCP-Adresse muss http oder https sein');
  return { url: parsed.toString(), authorization: auth.trim() };
}

function saveConnection(raw) {
  const conn = parseConnection(raw);
  writeJson(CONNECTION, conn, 0o600);
  return publicConnection(conn);
}

function loadConnection() {
  const c = readJson(CONNECTION);
  if (!c || !c.url || !c.authorization) return null;
  return c;
}

function clearConnection() {
  try { fs.unlinkSync(CONNECTION); } catch { /* already gone */ }
}

// What the page may see: whether a connection exists and where it points. Never the token.
function publicConnection(c = loadConnection()) {
  if (!c) return { configured: false };
  const u = new URL(c.url);
  return { configured: true, endpoint: `${u.protocol}//${u.host}${u.pathname}` };
}

function loadSettings() {
  return readJson(SETTINGS) || {};
}

function saveSettings(patch) {
  const allowed = ['outputDirs', 'prompt', 'style', 'instrumental', 'variants', 'placeOnTimeline'];
  const next = { ...loadSettings() };
  for (const k of allowed) if (k in patch) next[k] = patch[k];
  writeJson(SETTINGS, next, 0o644);
  return next;
}

module.exports = {
  parseConnection, saveConnection, loadConnection, clearConnection, publicConnection,
  loadSettings, saveSettings, STORE_DIR: DIR,
};
