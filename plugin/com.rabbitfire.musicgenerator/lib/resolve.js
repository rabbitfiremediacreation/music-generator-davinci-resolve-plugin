// Resolve side: timeline info (In/Out, length, playhead), Media Pool import, optional placement.
'use strict';

const path = require('path');

const PLUGIN_ID = 'com.rabbitfire.musicgenerator';
const BIN_NAME = 'Music Generator';

let WI = null;
let resolveObj = null;

function loadModule() {
  if (WI) return WI;
  try {
    WI = require(path.join(__dirname, '..', 'WorkflowIntegration.node'));
  } catch (err) {
    WI = null;
  }
  return WI;
}

async function getResolve() {
  if (resolveObj) return resolveObj;
  const mod = loadModule();
  if (!mod) throw new Error('Resolve-Schnittstelle fehlt (WorkflowIntegration.node). Läuft die Leiste in Resolve?');
  const ok = await mod.Initialize(PLUGIN_ID);
  if (!ok) throw new Error('Verbindung zu Resolve fehlgeschlagen');
  resolveObj = await mod.GetResolve();
  if (!resolveObj) throw new Error('Resolve-Objekt nicht verfügbar');
  return resolveObj;
}

async function cleanup() {
  if (WI && resolveObj) {
    try { WI.CleanUp(); } catch { /* ignore */ }
  }
  resolveObj = null;
}

async function current() {
  const resolve = await getResolve();
  const pm = await resolve.GetProjectManager();
  const project = pm && await pm.GetCurrentProject();
  if (!project) throw new Error('Kein Projekt geöffnet');
  const timeline = await project.GetCurrentTimeline();
  return { resolve, project, timeline };
}

function parseFps(value) {
  const n = parseFloat(String(value || '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : 25;
}

// Timecode "HH:MM:SS:FF" (";" for drop frame) → absolute frame number.
function timecodeToFrame(tc, fps) {
  const m = String(tc || '').match(/^(\d+):(\d+):(\d+)[:;.](\d+)$/);
  if (!m) return null;
  const [h, mi, s, f] = m.slice(1).map(Number);
  const nominal = Math.round(fps);
  let frames = ((h * 3600) + (mi * 60) + s) * nominal + f;
  if (/;/.test(tc) && (nominal === 30 || nominal === 60)) {
    const drop = nominal === 30 ? 2 : 4;
    const totalMinutes = h * 60 + mi;
    frames -= drop * (totalMinutes - Math.floor(totalMinutes / 10));
  }
  return frames;
}

// Everything the panel needs to propose a duration.
async function timelineInfo() {
  const { project, timeline } = await current();
  const projectName = await project.GetName();
  if (!timeline) return { projectName, timelineName: null };
  const timelineName = await timeline.GetName();
  const fps = parseFps(await timeline.GetSetting('timelineFrameRate'));
  const start = await timeline.GetStartFrame();
  const end = await timeline.GetEndFrame();
  const playhead = timecodeToFrame(await timeline.GetCurrentTimecode(), fps);

  let inOut = null;
  try {
    const marks = await timeline.GetMarkInOut();
    const r = (marks && (marks.audio || marks.video)) || null;
    // Resolve reports only the marks that are set: a lone Out counts from the timeline start,
    // a lone In runs to the timeline end.
    if (r && (Number.isFinite(r.in) || Number.isFinite(r.out))) {
      const markIn = Number.isFinite(r.in) ? r.in : 0;
      const markOut = Number.isFinite(r.out) ? r.out : (end - start - 1);
      if (markOut > markIn) inOut = { in: markIn, out: markOut };
    }
  } catch { /* older API */ }

  let seconds;
  let source;
  if (inOut) {
    seconds = (inOut.out - inOut.in + 1) / fps;
    source = 'inout';
  } else {
    seconds = (end - start) / fps;
    source = 'timeline';
  }
  const canExportFrame = typeof timeline.ExportFrame === 'function' && typeof timeline.GetUniqueId === 'function';
  return { projectName, timelineName, fps, start, end, playhead, inOut, seconds, source, canExportFrame };
}

// File paths of all clips in the project's Media Pool.
async function mediaPaths(project) {
  const mediaPool = await project.GetMediaPool();
  const out = [];
  const walk = async (folder, depth) => {
    if (!folder || depth > 12) return;
    for (const clip of (await folder.GetClipList()) || []) {
      const p = await clip.GetClipProperty('File Path');
      if (p && p.startsWith('/')) out.push(p);
    }
    for (const sub of (await folder.GetSubFolderList()) || []) await walk(sub, depth + 1);
  };
  await walk(await mediaPool.GetRootFolder(), 0);
  return out;
}

async function projectMedia() {
  const { project } = await current();
  return { projectName: await project.GetName(), paths: await mediaPaths(project) };
}

async function findOrCreateBin(mediaPool) {
  const root = await mediaPool.GetRootFolder();
  const subs = (await root.GetSubFolderList()) || [];
  for (const f of subs) {
    if (await f.GetName() === BIN_NAME) return f;
  }
  const created = await mediaPool.AddSubFolder(root, BIN_NAME);
  if (!created) throw new Error(`Bin „${BIN_NAME}“ konnte nicht angelegt werden`);
  return created;
}

// Imports files into the "Music Generator" bin; the previously selected bin is restored.
async function importFiles(paths) {
  const { project } = await current();
  const mediaPool = await project.GetMediaPool();
  const previous = await mediaPool.GetCurrentFolder();
  const bin = await findOrCreateBin(mediaPool);
  await mediaPool.SetCurrentFolder(bin);
  let items;
  try {
    items = await mediaPool.ImportMedia(paths);
  } finally {
    if (previous) await mediaPool.SetCurrentFolder(previous);
  }
  if (!items || items.length === 0) throw new Error('Import in den Media Pool fehlgeschlagen');
  // Keep the order of the files (v01, v02, …), so the versions end up in order on the tracks.
  const rank = new Map();
  for (const item of items) rank.set(item, paths.indexOf(await item.GetClipProperty('File Path')));
  return [...items].sort((a, b) => rank.get(a) - rank.get(b));
}

// Places each audio clip at the playhead, every clip on its own audio track that is empty there.
// Adds new stereo audio tracks when needed. Nothing else in the timeline is touched.
async function placeAtPlayhead(items, seconds) {
  const { project, timeline } = await current();
  if (!timeline) throw new Error('Keine Timeline geöffnet');
  const mediaPool = await project.GetMediaPool();
  const fps = parseFps(await timeline.GetSetting('timelineFrameRate'));
  const playhead = timecodeToFrame(await timeline.GetCurrentTimecode(), fps);
  if (playhead === null) throw new Error('Playhead-Position nicht lesbar');
  const from = playhead;
  const to = playhead + Math.ceil(seconds * fps);

  const used = new Set();
  const freeTrack = async () => {
    const count = await timeline.GetTrackCount('audio');
    for (let i = 1; i <= count; i++) {
      if (used.has(i)) continue;
      const clips = (await timeline.GetItemListInTrack('audio', i)) || [];
      let free = true;
      for (const it of clips) {
        if ((await it.GetStart()) < to && (await it.GetEnd()) > from) { free = false; break; }
      }
      if (free) return i;
    }
    if (!(await timeline.AddTrack('audio', 'stereo'))) throw new Error('Neue Audiospur konnte nicht angelegt werden');
    return timeline.GetTrackCount('audio');
  };

  const tracks = [];
  for (const item of items) {
    const track = await freeTrack();
    used.add(track);
    const placed = await mediaPool.AppendToTimeline([
      { mediaPoolItem: item, trackIndex: track, recordFrame: playhead, mediaType: 2 },
    ]);
    if (!placed || placed.length === 0) throw new Error('Clip konnte nicht in die Timeline gelegt werden');
    tracks.push(track);
  }
  return { tracks, playhead };
}

module.exports = { current, timelineInfo, projectMedia, importFiles, placeAtPlayhead, cleanup, timecodeToFrame };
