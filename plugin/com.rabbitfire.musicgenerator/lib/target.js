// Where the music goes: the project's own folder on disk, in its music folder.
// Resolve projects live in a database, so the project folder is derived from the media:
//   1. the deepest folder that contains all media (e.g. /Volumes/Disk/Project),
//   2. otherwise a folder named like the project above the media,
//   3. otherwise the most common top folder of the media.
// Inside it an existing music folder (MUSIK, Musik, Music, 05_MUSIK …) is used, else "MUSIK" is created.
// findMusicFolder only looks one level into subfolders, so camera folders are never mistaken for it.
'use strict';

const fs = require('fs');
const path = require('path');

const MUSIC_RE = /^(\d+[\s._-]*)?(musik|music|musique)$/i;
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Minimal depth for a folder to count as a project folder.
function deepEnough(dir) {
  const parts = dir.split('/').filter(Boolean);
  if (parts[0] === 'Volumes') return parts.length >= 3;      // /Volumes/Disk/Project
  if (parts[0] === 'Users') return parts.length >= 4;        // /Users/me/Movies/Project
  return parts.length >= 2;
}

function commonDir(paths) {
  if (!paths.length) return null;
  let parts = path.dirname(paths[0]).split('/');
  for (const p of paths.slice(1)) {
    const q = path.dirname(p).split('/');
    let i = 0;
    while (i < parts.length && i < q.length && parts[i] === q[i]) i++;
    parts = parts.slice(0, i);
  }
  const dir = parts.join('/');
  return dir || null;
}

function mostCommon(items) {
  const counts = new Map();
  for (const it of items) counts.set(it, (counts.get(it) || 0) + 1);
  let best = null;
  for (const [k, n] of counts) if (!best || n > best[1]) best = [k, n];
  return best && best[0];
}

function projectFolder(projectName, mediaPaths) {
  const paths = mediaPaths.filter((p) => fs.existsSync(path.dirname(p)));
  if (!paths.length) return null;

  const common = commonDir(paths);
  if (common && deepEnough(common)) return common;

  const wanted = norm(projectName);
  if (wanted) {
    const named = [];
    for (const p of paths) {
      let dir = path.dirname(p);
      while (dir && dir !== '/' && deepEnough(dir)) {
        if (norm(path.basename(dir)) === wanted) { named.push(dir); break; }
        dir = path.dirname(dir);
      }
    }
    if (named.length) return mostCommon(named);
  }

  const tops = paths.map((p) => {
    const parts = p.split('/').filter(Boolean);
    const n = parts[0] === 'Volumes' ? 3 : parts[0] === 'Users' ? 4 : 2;
    return `/${parts.slice(0, n).join('/')}`;
  }).filter((d) => d.split('/').length > 2);
  return mostCommon(tops);
}

function findMusicFolder(root) {
  const list = (dir) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.'));
    } catch { return []; }
  };
  const top = list(root);
  const hit = top.find((d) => MUSIC_RE.test(d.name));
  if (hit) return path.join(root, hit.name);
  for (const d of top) {
    const sub = list(path.join(root, d.name)).find((s) => MUSIC_RE.test(s.name));
    if (sub) return path.join(root, d.name, sub.name);
  }
  return null;
}

// { dir, exists, projectRoot } – dir is null when no project folder could be derived.
// The media often sit deeper than the project folder (e.g. …/Project/Footage/CAM 01), so the
// ancestors are checked from the top: the first one with a music folder wins, then the highest
// one named like the project, then the derived folder itself.
function resolveTarget(projectName, mediaPaths) {
  const base = projectFolder(projectName, mediaPaths);
  if (!base) return { dir: null, exists: false, projectRoot: null };
  const chain = [];
  for (let d = base; d && d !== '/' && deepEnough(d); d = path.dirname(d)) chain.unshift(d);
  for (const d of chain) {
    const music = findMusicFolder(d);
    if (music) return { dir: music, exists: true, projectRoot: d };
  }
  const wanted = norm(projectName);
  const root = chain.find((d) => wanted && norm(path.basename(d)) === wanted) || base;
  return { dir: path.join(root, 'MUSIK'), exists: false, projectRoot: root };
}

module.exports = { resolveTarget, projectFolder, findMusicFolder, commonDir };
