// Resolve video marks and ExportFrame both use offsets relative to the timeline start.
'use strict';

const { computeDuration } = require('./workflow');
const { timecodeToFrame } = require('./resolve');

function readFps(value) {
  const fps = parseFloat(String(value).replace(',', '.'));
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('Unbekannte Bildrate.');
  return fps;
}

function checkRange(range) {
  if (range.in < 0 || range.out < range.in) throw new Error('Ungültiger Videobereich.');
  return range;
}

// A lone video mark or audio-only marks do not identify a complete video scene.
async function selection(timeline) {
  const video = (await timeline.GetMarkInOut())?.video;
  if (Number.isInteger(video?.in) && Number.isInteger(video?.out)) return checkRange(video);
  const fps = readFps(await timeline.GetSetting('timelineFrameRate'));
  const current = timecodeToFrame(await timeline.GetCurrentTimecode(), fps);
  const offset = current - await timeline.GetStartFrame();
  if (current == null || !Number.isInteger(offset) || offset < 0 || current >= await timeline.GetEndFrame()) {
    throw new Error('Ungültige Abspielposition.');
  }
  return { in: offset, out: offset };
}

// Bind a suggestion to a timeline, its time base and the selected video interval.
async function plan(timeline, limits) {
  if (!timeline) throw new Error('Keine Timeline geöffnet.');
  if (typeof timeline.ExportFrame !== 'function') throw new Error('Diese Resolve-Version unterstützt ExportFrame nicht.');
  const id = await timeline.GetUniqueId();
  if (!id) throw new Error('Die Timeline konnte nicht identifiziert werden.');
  const range = await selection(timeline);
  const start = await timeline.GetStartFrame();
  if (range.out >= await timeline.GetEndFrame() - start) throw new Error('Die Auswahl liegt außerhalb der Timeline.');
  const fps = readFps(await timeline.GetSetting('timelineFrameRate'));
  const length = range.out - range.in + 1;
  const { duration, note } = length === 1
    ? { duration: Math.max(limits.minDuration, Math.min(20, limits.maxDuration)), note: null }
    : computeDuration(length / fps, limits);
  const key = JSON.stringify([id, start, range.in, range.out, fps, duration]);
  return { range, duration, key, note };
}

async function exportStill(timeline, offset, shouldStop) {
  for (const maxDimension of [512, 384, 256]) {
    if (shouldStop()) throw new Error('Bildanalyse abgebrochen.');
    const frame = await timeline.ExportFrame(offset, {
      outputType: 'encodedString', encodedImageFormat: 'jpg', maxDimension,
    });
    if (!frame?.success || typeof frame.data !== 'string' || !frame.data) {
      throw new Error('Export eines Standbilds fehlgeschlagen.');
    }
    if (frame.data.length <= 131072) return frame.data;
  }
  throw new Error('Bild zu groß für die Analyse.');
}

// Sample the middle of each interval. Collapse adjacent duplicates, preserving A–B–A cuts.
async function capture(timeline, count, range, shouldStop = () => false) {
  if (typeof timeline?.ExportFrame !== 'function') throw new Error('Diese Resolve-Version unterstützt ExportFrame nicht.');
  if (!Number.isInteger(count) || count < 1 || count > 5) throw new Error('Bitte 1–5 Bilder wählen.');
  const video = range ?? await selection(timeline);
  const length = video.out - video.in + 1;
  const samples = Math.min(count, length);
  const frames = [];
  for (let i = 0; i < samples; i++) {
    const offset = video.in + Math.floor((i + 0.5) * length / samples);
    const jpeg = await exportStill(timeline, offset, shouldStop);
    if (frames.at(-1) !== jpeg) frames.push(jpeg);
  }
  return frames;
}

module.exports = { capture, plan };
