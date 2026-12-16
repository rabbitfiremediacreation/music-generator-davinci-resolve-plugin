// Prüft die gespeicherte Verbindung ohne Resolve. Gibt nie den Schlüssel aus.
//   node tools/mcp-check.js                  → Verbindung, Modell, Grenzen
//   node tools/mcp-check.js --generate DIR   → erzeugt einen kurzen Test-Song und exportiert nach DIR
'use strict';
const path = require('path');
const P = path.join(__dirname, '..', 'plugin', 'com.rabbitfire.musicgenerator', 'lib');
const store = require(path.join(P, 'store'));
const { McpClient } = require(path.join(P, 'mcp'));
const wf = require(path.join(P, 'workflow'));

(async () => {
  const conn = store.loadConnection();
  if (!conn) throw new Error('Keine gespeicherte Verbindung (in der Leiste einfügen).');
  const c = new McpClient(conn.url, conn.authorization);
  const s = await wf.inspect(c);
  console.log(JSON.stringify({ endpoint: store.publicConnection(conn).endpoint, ...s, selection: undefined }, null, 2));
  const i = process.argv.indexOf('--generate');
  if (i > 0) {
    const out = process.argv[i + 1];
    const { duration } = wf.computeDuration(7, s.limits);
    const r = await wf.run(c, {
      prompt: 'Kurzer Test: ruhiges Klavier', style: 'ambient', instrumental: true,
      variants: 1, duration, title: 'Resolve-Leiste Test', outputDir: out, selection: s.selection,
    }, (ev) => console.log(ev.phase, ev.text || ev.status || ev.path || ''));
    console.log(JSON.stringify(r.results, null, 2));
  }
})().catch((e) => { console.error('Fehler:', e.message); process.exit(1); });
