// Music Generator workflow over MCP: limits, generate, wait, export.
// Pure Node (no Electron), so it can be tested outside Resolve.
'use strict';

const fs = require('fs');
const path = require('path');

const RESERVE_SECONDS = 3;
const MAX_VERSIONS = 10; // app limit per job with random seeds, independent of the model

// First object in a nested structure that has min_duration and max_duration.
function findCapabilities(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6) return null;
  if ('min_duration' in value && 'max_duration' in value) return value;
  for (const v of Object.values(value)) {
    const found = findCapabilities(v, depth + 1);
    if (found) return found;
  }
  return null;
}

async function generateSchema(client) {
  await client.init();
  const list = await client.rpc('tools/list', {});
  const tool = (list.tools || []).find((t) => t.name === 'generate_music');
  return tool?.inputSchema?.properties ?? {};
}

function sameSelection(a, b) {
  return !!a && !!b && a.provider === b.provider && a.synthesis === b.synthesis &&
    (a.language ?? '') === (b.language ?? '');
}

// Readiness, active model profile and its limits.
async function inspect(client) {
  const ctx = await client.callTool('get_context', { sections: ['status'] });
  const status = ctx.status || ctx;
  const models = await client.callTool('list_models', { view: 'installed' });
  const selection = models.selection;
  const profiles = models.profiles || [];
  const profile = profiles.find((p) => sameSelection(p.selection, selection));
  let caps = null;
  if (selection) {
    const policy = await client.callTool('get_context', { sections: ['policy'], selection });
    caps = findCapabilities(policy);
  }
  return {
    ready: status.ready !== false,
    busy: !!status.busy,
    version: status.version || null,
    selection,
    vision: models.vision_model ?? null,
    profileName: profile ? profile.name : null,
    profileAvailable: profile ? profile.available !== false : !Array.isArray(models.profiles),
    limits: {
      prompt: caps?.prompt === true,
      needsReference: caps?.reference_audio === true,
      bars: Boolean(caps?.bars?.length),
      bpm: caps?.bpm === true,
      advanced: caps?.advanced === true,
      minDuration: caps ? caps.min_duration : 10,
      maxDuration: caps ? caps.max_duration : 600,
      maxVariants: caps ? caps.max_variants : 2,
      instrumental: caps ? caps.instrumental !== false : true,
      outputKind: caps && caps.output_kind ? caps.output_kind : 'audio',
    },
  };
}

// Seconds from Resolve → requested duration: round up, add reserve, keep inside model limits.
function computeDuration(seconds, limits) {
  const wanted = Math.ceil(Math.max(0, seconds || 0)) + RESERVE_SECONDS;
  const min = limits.minDuration || 1;
  const max = limits.maxDuration || wanted;
  const duration = Math.min(max, Math.max(min, wanted));
  let note = null;
  if (wanted > max) note = `Modell erlaubt höchstens ${max} s, gekürzt von ${wanted} s`;
  else if (wanted < min) note = `Modell braucht mindestens ${min} s`;
  return { duration, wanted, note };
}

function safeName(text) {
  return String(text || 'Music').replace(/[\/\\:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 60) || 'Music';
}

function freePath(dir, base, ext) {
  let p = path.join(dir, `${base}${ext}`);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base} ${i}${ext}`);
  return p;
}

// Only this one song is affected, the others can still be fetched.
function songError(text) {
  const e = new Error(text);
  e.code = 'SONG';
  return e;
}

async function waitForSong(client, id, onProgress, shouldStop) {
  for (;;) {
    if (shouldStop()) throw new Error('Abgebrochen');
    const song = await client.callTool('get_song', { id, wait_seconds: 30 }, 45000);
    const s = song.song || song;
    if (s.status === 'done') {
      if (s.audio_missing || !s.path) throw songError('Song fertig, aber ohne Audiodatei');
      return s;
    }
    if (s.status === 'error' || s.status === 'cancelled') {
      const reason = s.message || s.error;
      throw songError(`Song ${s.status === 'error' ? 'fehlgeschlagen' : 'abgebrochen'}${reason ? `: ${reason}` : ''}`);
    }
    onProgress({ id, status: s.status, progress: song.progress ?? s.progress ?? null });
  }
}

const ACCESS_HELP = 'Resolve darf die Songs nicht aus dem Container der Music-Generator-App lesen. '
  + 'Abhilfe: in Music Generator unter Einstellungen den Bibliotheksort in einen normalen Ordner verlegen '
  + '(z. B. ~/Music/Music Generator) oder DaVinci Resolve in den Systemeinstellungen Festplattenvollzugriff geben.';

// The sandboxed app cannot write into project folders, so the finished file is copied here.
// With export format "wav" the library file is the generated WAV itself.
function deliver(song, outputDir, baseName) {
  fs.mkdirSync(outputDir, { recursive: true });
  const ext = (path.extname(song.path) || '.wav').toLowerCase();
  const destination = freePath(outputDir, baseName, ext);
  try {
    fs.copyFileSync(song.path, destination, fs.constants.COPYFILE_EXCL);
  } catch (err) {
    if (err.code === 'EPERM' || err.code === 'EACCES') {
      const e = new Error(ACCESS_HELP);
      e.code = 'ACCESS';
      throw e;
    }
    throw err;
  }
  return { path: destination, format: ext.slice(1) };
}

// Full run. onEvent({phase, text, ...}) feeds the panel.
async function run(client, request, onEvent, shouldStop = () => false) {
  const schema = await generateSchema(client);
  const args = {};
  const put = (k, v) => { if (k in schema && v !== undefined && v !== null && v !== '') args[k] = v; };
  put('prompt', request.prompt);
  if ('style' in schema) put('style', request.style);
  else if (request.style) args.prompt = `${request.prompt}\nStil: ${request.style}`;
  put('title', request.title);
  put('instrumental', !!request.instrumental);
  put('duration', request.duration);
  if (request.limits?.bpm) put('bpm', request.bpm);
  if (request.limits?.advanced) put('timesignature', request.timesignature);
  put('variants', request.variants);
  put('model_selection', request.selection);

  onEvent({ phase: 'queue', text: 'Auftrag an Music Generator …' });
  const queued = await client.callTool('generate_music', args);
  const ids = queued.ids || (queued.id ? [queued.id] : []);
  if (!ids.length) throw new Error('Music Generator hat keine Song-ID geliefert');
  onEvent({ phase: 'queued', ids, text: `${ids.length} Song(s) in der Warteschlange` });

  // Every finished song is copied right away, so one failed or cancelled version never costs the others.
  const digits = String(ids.length).length;
  const title = safeName(request.title || 'Music').slice(0, 56).trim();
  const results = [];
  const failed = [];
  let stopped = false;
  let problem = null;
  for (let i = 0; i < ids.length; i++) {
    const number = String(i + 1).padStart(digits, '0');
    try {
      const song = await waitForSong(client, ids[i], (p) => onEvent({
        phase: 'progress', index: i, total: ids.length, ...p,
      }), shouldStop);
      const delivered = deliver(song, request.outputDir, ids.length > 1 ? `${title} v${number}` : title);
      results.push({ id: ids[i], title: song.title, ...delivered });
      onEvent({ phase: 'exported', index: i, path: delivered.path });
    } catch (err) {
      if (shouldStop()) { stopped = true; break; }
      if (err.code !== 'SONG') { problem = err; break; } // connection or file access: the rest would fail too
      failed.push({ number: i + 1, text: err.message });
    }
  }
  if (!results.length) throw problem || new Error(stopped ? 'Abgebrochen' : failed[0].text);
  return { ids, results, failed, stopped, problem: problem && problem.message };
}

async function cancel(client, ids) {
  for (const id of ids || []) {
    try { await client.callTool('cancel_job', { target: 'song', id }); } catch { /* finished already */ }
  }
}

module.exports = { inspect, sameSelection, computeDuration, run, cancel, deliver, findCapabilities, safeName, RESERVE_SECONDS, MAX_VERSIONS };
