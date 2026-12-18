// Music Generator – Workflow Integration for DaVinci Resolve Studio.
// Main process: owns the MCP connection (token stays here) and the Resolve API.
'use strict';

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const store = require('./lib/store');
const { McpClient } = require('./lib/mcp');
const workflow = require('./lib/workflow');
const rv = require('./lib/resolve');
const scene = require('./lib/scene');
const scoring = require('./lib/scene-score');
const { resolveTarget } = require('./lib/target');

let lastScene = null;
let mainWindow = null;
let client = null;
let running = null; // { ids, stop }

function getClient() {
  const conn = store.loadConnection();
  if (!conn) throw new Error('Noch keine Verbindung. Bitte MCP-Konfiguration einfügen.');
  if (!client || client.url !== conn.url || client.authorization !== conn.authorization) {
    client = new McpClient(conn.url, conn.authorization);
  }
  return client;
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function fallbackDir(projectName) {
  return path.join(os.homedir(), 'Movies', 'Music Generator', workflow.safeName(projectName || 'Ohne Projekt'));
}

// Target folder for this project: manual choice (per project) wins, else the project's music folder.
async function target() {
  const { projectName, paths } = await rv.projectMedia();
  const manual = (store.loadSettings().outputDirs || {})[projectName];
  if (manual) return { projectName, dir: manual, mode: 'manual', exists: fs.existsSync(manual) };
  const t = resolveTarget(projectName, paths);
  if (t.dir) return { projectName, dir: t.dir, mode: 'auto', exists: t.exists, projectRoot: t.projectRoot };
  const dir = fallbackDir(projectName);
  return { projectName, dir, mode: 'fallback', exists: fs.existsSync(dir) };
}

// Errors cross the IPC boundary as plain messages, never with request details.
function wrap(fn) {
  return async (_event, ...args) => {
    try { return { ok: true, value: await fn(...args) }; } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  };
}

function register() {
  ipcMain.handle('conn:status', wrap(async () => store.publicConnection()));
  ipcMain.handle('conn:save', wrap(async (raw) => { client = null; lastScene = null; return store.saveConnection(raw); }));
  ipcMain.handle('conn:clear', wrap(async () => { client = null; lastScene = null; store.clearConnection(); return { configured: false }; }));
  ipcMain.handle('conn:inspect', wrap(async () => {
    const c = getClient();
    const state = await workflow.inspect(c);
    return { ...state, sceneUnavailable: scoring.unavailable(c, state) };
  }));

  ipcMain.handle('settings:load', wrap(async () => store.loadSettings()));
  ipcMain.handle('settings:save', wrap(async (patch) => store.saveSettings(patch || {})));

  ipcMain.handle('resolve:info', wrap(async () => {
    const info = await rv.timelineInfo();
    return { ...info, target: await target() };
  }));

  ipcMain.handle('target:set', wrap(async (dir) => {
    const { projectName } = await rv.projectMedia();
    const dirs = { ...(store.loadSettings().outputDirs || {}) };
    if (dir) dirs[projectName] = dir; else delete dirs[projectName];
    store.saveSettings({ outputDirs: dirs });
    return target();
  }));

  ipcMain.handle('dialog:folder', wrap(async (start) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Zielordner für die Musik',
      defaultPath: start || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : res.filePaths[0];
  }));

  ipcMain.handle('scene:suggest', wrap(async (count) => {
    if (running) throw new Error('Es läuft bereits ein Auftrag');
    const c = getClient();
    const job = { ids: [], stop: false };
    running = job;
    lastScene = null;
    try {
      const { timeline } = await rv.current();
      const result = await scoring.suggest(c, timeline, count, () => job.stop);
      if (job.stop) throw new Error('Bildanalyse abgebrochen.');
      lastScene = { ...result, client: c };
      const { ideas, duration, framesUsed, note } = result;
      return { ideas, duration, framesUsed, note };
    } finally {
      running = null;
    }
  }));

  ipcMain.handle('generate:start', wrap(async (req) => {
    if (running) throw new Error('Es läuft bereits ein Auftrag');
    const c = getClient();
    const info = await rv.timelineInfo();
    const state = await workflow.inspect(c);
    if (!state.ready) throw new Error('Music Generator ist noch nicht bereit');
    if (!state.profileAvailable) throw new Error('Das aktive Modell ist nicht verfügbar');
    if (state.limits.outputKind && state.limits.outputKind !== 'audio') {
      throw new Error('Das aktive Modell erzeugt kein Audio (z. B. MIDI)');
    }
    const seconds = Number.isFinite(req.seconds) ? req.seconds : info.seconds;
    let { duration, note } = workflow.computeDuration(seconds, state.limits);
    const binding = lastScene;
    let cue;
    if (req.sceneIndex != null) {
      if (!Number.isInteger(req.sceneIndex) || !binding || binding.client !== c) {
        throw new Error('Bitte die Szene erneut analysieren.');
      }
      if (!workflow.sameSelection(state.selection, binding.selection)) {
        throw new Error('Musikmodell geändert. Bitte neu analysieren oder als freien Text weiterverwenden.');
      }
      cue = binding.ideas[req.sceneIndex];
      const { timeline } = await rv.current();
      const current = await scene.plan(timeline, state.limits);
      if (!cue || current.key !== binding.key) {
        throw new Error('Timeline oder Auswahl geändert. Bitte die Szene erneut analysieren.');
      }
      duration = current.duration;
      note = current.note;
    }
    const variants = Math.max(1, Math.min(workflow.MAX_VERSIONS, Math.floor(Number(req.variants)) || 1));
    const outputDir = (await target()).dir;
    const prompt = String(req.prompt || '').trim();
    if (!prompt) throw new Error('Bitte einen Prompt eingeben');
    const title = workflow.safeName(`${info.timelineName || info.projectName || 'Resolve'} – ${prompt.slice(0, 40)}`);

    running = { ids: [], stop: false };
    send('generate:event', { phase: 'start', duration, note, variants, outputDir, profile: state.profileName });

    (async () => {
      try {
        const result = await workflow.run(c, {
          prompt, style: String(req.style || '').trim(), instrumental: !!req.instrumental,
          variants, duration, title, outputDir, selection: state.selection,
          limits: state.limits, bpm: cue?.bpm, timesignature: cue?.timesignature,
        }, (ev) => {
          if (ev.ids) running.ids = ev.ids;
          send('generate:event', ev);
        }, () => running && running.stop);

        if (cue) {
          const { timeline } = await rv.current();
          if ((await scene.plan(timeline, state.limits)).key !== binding.key) {
            throw new Error('Timeline oder Auswahl geändert. Dateien gespeichert, Import ausgelassen.');
          }
        }
        send('generate:event', { phase: 'import', text: 'Import in den Media Pool …' });
        const items = await rv.importFiles(result.results.map((r) => r.path));
        let placed = null;
        if (req.placeOnTimeline && items.length && !result.stopped) {
          send('generate:event', { phase: 'place', text: 'Lege in die Timeline …' });
          placed = await rv.placeAtPlayhead(items, duration);
        }
        send('generate:event', {
          phase: 'done', results: result.results, placed,
          failed: result.failed, stopped: result.stopped, problem: result.problem,
        });
      } catch (err) {
        send('generate:event', { phase: 'error', text: (err && err.message) || String(err) });
      } finally {
        running = null;
      }
    })();
    return { duration, variants, outputDir };
  }));

  ipcMain.handle('generate:cancel', wrap(async () => {
    if (!running) return false;
    running.stop = true;
    await workflow.cancel(getClient(), running.ids);
    return true;
  }));

  // Finished songs from the Music Generator library, newest first.
  ipcMain.handle('library:list', wrap(async () => {
    const res = await getClient().callTool('list_songs', { limit: 50 });
    const songs = res.songs || res.items || [];
    return songs.filter((s) => s.status === 'done' && s.path && !s.audio_missing)
      .slice(0, 25)
      .map((s) => ({ id: s.id, title: `${s.title || 'Ohne Titel'}${s.letter ? ` ${s.letter}` : ''}`, created: s.created_at || s.created || null }));
  }));

  // Copies existing library songs into the project's music folder and imports them.
  ipcMain.handle('library:fetch', wrap(async (ids, placeOnTimeline) => {
    if (running) throw new Error('Es läuft bereits ein Auftrag');
    const c = getClient();
    const outputDir = (await target()).dir;
    const results = [];
    let longest = 0;
    for (const id of ids || []) {
      const got = await c.callTool('get_song', { id });
      const song = got.song || got;
      if (song.status !== 'done' || !song.path) throw new Error(`Song ${id} ist nicht fertig`);
      const meta = song.result_meta || {};
      longest = Math.max(longest, Number(meta.duration || song.duration) || 0);
      const delivered = workflow.deliver(song, outputDir, workflow.safeName(song.title || 'Music'));
      results.push({ id, title: song.title, ...delivered });
      send('generate:event', { phase: 'exported', index: results.length - 1, path: delivered.path });
    }
    send('generate:event', { phase: 'import', text: 'Import in den Media Pool …' });
    const items = await rv.importFiles(results.map((r) => r.path));
    let placed = null;
    if (placeOnTimeline && items.length) placed = await rv.placeAtPlayhead(items, longest || 60);
    send('generate:event', { phase: 'done', results, placed });
    return results.length;
  }));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 420,
    height: 760,
    minWidth: 360,
    useContentSize: true,
    fullscreenable: false, // stays a small window, also above a full-screen Resolve
    title: 'Music Generator',
    backgroundColor: '#141619',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.setMenu(null);
  // Without a Dock icon the panel must not get lost behind Resolve.
  mainWindow.setAlwaysOnTop(true, 'floating');
  mainWindow.on('close', () => app.quit());
  mainWindow.loadFile('index.html');
}

// Resolve starts every panel with its own bundled "Electron" app, whose name cannot be changed.
// As an accessory app the panel shows neither that name in the menu bar nor its icon in the Dock.
if (process.platform === 'darwin') app.setActivationPolicy('accessory');

app.whenReady().then(() => {
  register();
  createWindow();
});

app.on('will-quit', () => { rv.cleanup(); });
app.on('window-all-closed', () => app.quit());
