// Image analysis is opt-in. The renderer only receives music fields, never stills.
'use strict';

const { inspect } = require('./workflow');
const { capture, plan } = require('./scene');

const tool = 'suggest_music_from_images';
const setup = 'In Music Generator unter Einstellungen → Modelle → Text & Bild „Musik aus Bildern“ aktivieren. Dann hier aktualisieren.';

function isLocal(client) {
  const url = new URL(client.url);
  return ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) &&
    ['http:', 'https:'].includes(url.protocol);
}

function unavailable(client, state) {
  if (!isLocal(client)) return 'Die Bildanalyse erfordert eine lokale MCP-Verbindung.';
  if (!state.vision?.runtime_available) return 'Diese Version von Music Generator unterstützt keine Bildanalyse.';
  if (!state.vision.enabled || !state.vision.verified) return setup;
  const { limits } = state;
  const effects = state.selection?.synthesis?.startsWith('stable-audio-3-small-sfx');
  if (!state.ready || !state.profileAvailable || !limits.instrumental || !limits.prompt ||
      limits.outputKind !== 'audio' || effects || limits.needsReference || limits.bars) {
    return 'Für die Bildanalyse ein verfügbares Instrumentalmodell mit Texteingabe auswählen.';
  }
  return null;
}

function readIdeas(result) {
  const ideas = result?.suggestions;
  if (!Array.isArray(ideas) || ideas.length !== 2) throw new Error('Zwei Musikvorschläge erwartet.');
  return ideas.map(({ prompt, style, bpm, timesignature }) => {
    if (typeof prompt !== 'string' || !prompt.trim() || typeof style !== 'string' || !style.trim() ||
        !Number.isInteger(bpm) || bpm < 51 || bpm > 180 || !['2', '3', '4', '6'].includes(timesignature)) {
      throw new Error('Ungültiger Musikvorschlag.');
    }
    return { prompt, style, bpm, timesignature };
  });
}

// Wait for exactly this operation. The server has its own three-minute time limit.
async function waitForIdeas(client, id, shouldStop) {
  if (!id) throw new Error('Music Generator hat keine Auftrags-ID geliefert.');
  const deadline = Date.now() + 195000;
  while (!shouldStop() && Date.now() < deadline) {
    const { operations } = await client.callTool('get_operations', { operation_id: id });
    const operation = operations?.[0];
    if (operation?.operation_id !== id) throw new Error('Bildanalyse nicht mehr verfügbar.');
    if (shouldStop()) break;
    if (operation.status === 'completed') return readIdeas(operation.result);
    if (operation.status === 'cancelled' || operation.status === 'cancelling') throw new Error('Bildanalyse abgebrochen.');
    if (operation.error === 'vision_timeout') throw new Error('Die Analyse dauert zu lange. Bitte weniger Bilder wählen.');
    if (operation.error === 'vision_disabled' || operation.error === 'vision_not_verified') throw new Error(setup);
    if (operation.status !== 'running') throw new Error('Die Bildanalyse ist fehlgeschlagen. Bitte die Bilder und das Modell überprüfen.');
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  await client.callTool('cancel_job', { target: 'operation', id });
  throw new Error(shouldStop() ? 'Bildanalyse abgebrochen.' : 'Zeitüberschreitung bei der Bildanalyse.');
}

async function suggest(client, timeline, count, shouldStop = () => false) {
  if (!isLocal(client)) throw new Error('Die Bildanalyse erfordert eine lokale MCP-Verbindung.');
  await client.init();
  const { tools } = await client.rpc('tools/list', {});
  if (!tools.some(t => t.name === tool)) throw new Error('Bildanalyse in Music Generator nicht verfügbar.');
  const state = await inspect(client);
  const reason = unavailable(client, state);
  if (reason) throw new Error(reason);
  if (state.busy) throw new Error('Music Generator ist beschäftigt. Bitte später erneut versuchen.');
  const { range, duration, key, note } = await plan(timeline, state.limits);
  const frames = await capture(timeline, count, range, shouldStop);
  if (shouldStop()) throw new Error('Bildanalyse abgebrochen.');
  const { operation_id } = await client.callTool(tool, { frames, duration });
  const ideas = await waitForIdeas(client, operation_id, shouldStop);
  return { key, duration, note, ideas, framesUsed: frames.length, selection: state.selection };
}

module.exports = { suggest, unavailable };
