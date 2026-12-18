'use strict';

const $ = (id) => document.getElementById(id);
const api = window.mg;

let info = null;      // Resolve timeline info
let state = null;     // Music Generator state (limits, model)
let settings = {};
let selectedIdea = null;
let analyzing = false;
let busy = false;
let generating = false;

function mmss(sec) {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function setStatus(text, kind = '') {
  $('status').textContent = text;
  $('status').className = `msg ${kind}`;
  $('job').hidden = !text;
}

function setBar(fraction) {
  $('barFill').style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;
}

// The app queues up to ten versions per job as long as no fixed seed is sent.
const MAX_VERSIONS = 10;
const getVariants = () => Number($('variants').value);
function setVariants(n) { $('variants').value = String(Math.min(MAX_VERSIONS, Math.max(1, n || 1))); }

function showGenerateLabel() {
  $('variantsKnob').textContent = getVariants();
  const f = (getVariants() - 1) / (MAX_VERSIONS - 1);
  $('variantsKnob').style.left = `calc(${f} * (100% - 42px))`;
  $('variantsFill').style.width = `calc(${f} * (100% - 42px) + 32px)`;
  $('generate').textContent = generating ? 'Generiert …' : `${getVariants() > 1 ? `${getVariants()}× ` : ''}Generieren`;
}

function badge(text, kind) {
  $('connBadge').textContent = text;
  $('connBadge').className = `badge ${kind || ''}`;
}

function showSetup(canCancel) {
  $('setup').hidden = false;
  $('main').hidden = true;
  $('connCancel').hidden = !canCancel;
  $('connInput').value = '';
  $('setupMsg').textContent = '';
  $('connInput').focus();
}

function showMain() {
  $('setup').hidden = true;
  $('main').hidden = false;
}

// Mirrors lib/workflow.computeDuration for the preview line.
function previewDuration() {
  if (selectedIdea) {
    $('duration').textContent = `${mmss(selectedIdea.duration)} Musik · Bildauswahl`;
    $('durationNote').textContent = selectedIdea.note || '';
    return;
  }
  if (!info || !info.timelineName) {
    $('duration').textContent = 'keine Timeline';
    $('durationNote').textContent = '';
    return;
  }
  const limits = (state && state.limits) || { minDuration: 10, maxDuration: 600 };
  const wanted = Math.ceil(info.seconds) + 3;
  const d = Math.min(limits.maxDuration, Math.max(limits.minDuration, wanted));
  const src = info.source === 'inout' ? 'In/Out' : 'Timeline';
  $('duration').textContent = `${mmss(d)} Musik · ${src} ${mmss(info.seconds)} + 3 s`;
  let note = '';
  if (wanted > limits.maxDuration) note = `Modell erlaubt höchstens ${mmss(limits.maxDuration)}, wird gekürzt.`;
  else if (wanted < limits.minDuration) note = `Modell braucht mindestens ${mmss(limits.minDuration)}.`;
  $('durationNote').textContent = note;
}

function sceneProblem() {
  if (!state) return 'Für Musikvorschläge die lokale Verbindung prüfen.';
  if (state.sceneUnavailable) return state.sceneUnavailable;
  if (!info?.timelineName) return 'Für Musikvorschläge eine Timeline öffnen.';
  if (!info.canExportFrame) return 'Die Bildanalyse benötigt Resolve mit Timeline.ExportFrame.';
  return null;
}

function resetScene() {
  selectedIdea = null;
  $('sceneIdeas').replaceChildren();
  $('manualScene').hidden = true;
  const problem = sceneProblem();
  $('sceneInfo').textContent = problem || 'Lokal aus Video-In/Out, sonst ein Bild am Playhead.';
  $('suggestScene').disabled = $('sceneCount').disabled = busy || !!problem;
  previewDuration();
}

async function refresh() {
  $('suggestScene').disabled = $('sceneCount').disabled = true;
  const r = await api.resolveInfo();
  if (r.ok) {
    info = r.value;
    $('tlName').textContent = info.timelineName || '(keine Timeline)';
    showTarget(info.target);
  } else {
    info = null;
    $('tlName').textContent = r.error;
  }

  badge('verbinde …');
  const s = await api.connInspect();
  if (s.ok) {
    state = s.value;
    $('model').textContent = state.profileName || 'Standard';
    showGenerateLabel();
    $('instrumental').disabled = !state.limits.instrumental;
    if (!state.ready) badge('nicht bereit', 'err');
    else if (state.busy) badge('verbunden, beschäftigt', 'ok');
    else badge('verbunden', 'ok');
  } else {
    state = null;
    $('model').textContent = '–';
    badge('keine Verbindung', 'err');
    setStatus(s.error, 'err');
  }
  if (selectedIdea) setStatus('Auswahl aktualisiert. Der Text bleibt erhalten, die Szenenbindung wurde gelöst.');
  resetScene();
}

function showTarget(t) {
  if (!t) return;
  $('outDir').value = t.dir;
  $('outDir').title = t.dir;
  const note = {
    auto: t.exists ? 'Musikordner im Projekt gefunden.' : 'Musikordner „MUSIK“ wird im Projektordner angelegt.',
    manual: 'Von Hand gewählt (nur für dieses Projekt).',
    fallback: 'Projektordner nicht erkannt, Ersatzordner.',
  }[t.mode] || '';
  $('outNote').textContent = note;
  $('outNote').className = `msg ${t.mode === 'fallback' ? 'warn' : ''}`;
  $('resetDir').hidden = t.mode !== 'manual';
}

function saveForm() {
  const patch = {
    prompt: $('prompt').value,
    style: $('style').value,
    instrumental: $('instrumental').checked,
    variants: getVariants(),
    placeOnTimeline: $('place').checked,
  };
  api.settingsSave(patch);
}

// Generation and scene analysis can be stopped. Library imports run to completion.
function setBusy(on, canCancel = true) {
  busy = on;
  $('generate').disabled = on;
  $('suggestScene').disabled = $('sceneCount').disabled = on || !!sceneProblem();
  $('manualScene').disabled = on;
  for (const b of $('sceneIdeas').children) b.disabled = on;
  generating = on && canCancel && !analyzing;
  document.body.classList.toggle('generating', generating);
  showGenerateLabel();
  $('jobBar').hidden = !on;
  $('cancel').hidden = !canCancel;
  $('refresh').disabled = on;
  $('settingsBtn').disabled = on;
  $('chooseDir').disabled = on;
  $('libFetch').disabled = on || !$('libList').querySelector('input:checked');
}

// [4, 5, 6, 9] → "A4–A6, A9"
function trackList(tracks) {
  const runs = [];
  for (const t of [...tracks].sort((a, b) => a - b)) {
    const last = runs[runs.length - 1];
    if (last && t === last[1] + 1) last[1] = t; else runs.push([t, t]);
  }
  return runs.map(([a, b]) => (a === b ? `A${a}` : `A${a}–A${b}`)).join(', ');
}

function progressFraction(p) {
  if (p == null) return null;
  if (typeof p === 'number') return p > 1 ? p / 100 : p;
  if (typeof p === 'object') {
    if (typeof p.overall_percent === 'number') return p.overall_percent / 100;
    for (const k of ['fraction', 'progress', 'ratio']) if (typeof p[k] === 'number') return p[k] > 1 ? p[k] / 100 : p[k];
    if (typeof p.percent === 'number') return p.percent / 100;
    if (typeof p.current === 'number' && typeof p.total === 'number' && p.total > 0) return p.current / p.total;
  }
  return null;
}

function doneText(ev) {
  const n = ev.results ? ev.results.length : 0;
  let text = ev.placed
    ? `Fertig. Im Bin „Music Generator“ und auf ${trackList(ev.placed.tracks)}.`
    : 'Fertig. Im Bin „Music Generator“.';
  if (ev.stopped) text = `Abgebrochen. ${n} fertige${n === 1 ? 'r Song liegt' : ' Songs liegen'} im Bin „Music Generator“.`;
  for (const f of ev.failed || []) text += ` Version ${f.number}: ${f.text}.`;
  if (ev.problem) text += ` Danach gab es ein Problem: ${ev.problem}`;
  return text;
}

let total = 1;
api.onEvent((ev) => {
  switch (ev.phase) {
    case 'start':
      total = ev.variants;
      $('results').innerHTML = '';
      setBar(0.02);
      setStatus(`Starte: ${mmss(ev.duration)}, ${ev.variants} Version${ev.variants === 1 ? '' : 'en'}${ev.note ? ` – ${ev.note}` : ''}`);
      break;
    case 'queue': case 'queued': case 'import': case 'place':
      setStatus(ev.text);
      break;
    case 'progress': {
      const f = progressFraction(ev.progress);
      const base = ev.index / ev.total;
      setBar(base + (f == null ? 0.05 : f) / ev.total);
      const label = ev.status === 'queued' || ev.status === 'pending' ? 'wartet' : 'rechnet';
      setStatus(`Song ${ev.index + 1}/${ev.total} ${label}${f == null ? '' : ` ${Math.round(f * 100)} %`} …`);
      break;
    }
    case 'exported': {
      setBar((ev.index + 1) / total);
      const li = document.createElement('li');
      li.textContent = ev.path.split('/').pop();
      li.title = ev.path;
      $('results').appendChild(li);
      break;
    }
    case 'done':
      setBar(1);
      setStatus(doneText(ev), ev.stopped || ev.problem || (ev.failed && ev.failed.length) ? 'warn' : 'ok');
      setBusy(false);
      break;
    case 'error':
      setBar(0);
      setStatus(ev.text, 'err');
      setBusy(false);
      break;
    default:
  }
});

async function init() {
  const s = await api.settingsLoad();
  settings = (s.ok && s.value) || {};
  $('prompt').value = settings.prompt || '';
  $('style').value = settings.style || '';
  $('instrumental').checked = settings.instrumental !== false;
  setVariants(Number(settings.variants) || 1);
  showGenerateLabel();
  $('place').checked = !!settings.placeOnTimeline;

  const c = await api.connStatus();
  if (c.ok && c.value.configured) {
    showMain();
    refresh();
  } else {
    badge('nicht eingerichtet');
    showSetup(false);
  }
}

$('connSave').addEventListener('click', async () => {
  const raw = $('connInput').value;
  $('connInput').value = '';
  const r = await api.connSave(raw);
  if (!r.ok) {
    $('setupMsg').textContent = r.error;
    $('setupMsg').className = 'msg err';
    return;
  }
  showMain();
  refresh();
});
$('connCancel').addEventListener('click', showMain);
$('settingsBtn').addEventListener('click', () => { if (!busy) showSetup(true); });
$('refresh').addEventListener('click', refresh);

$('chooseDir').addEventListener('click', async () => {
  const r = await api.chooseFolder($('outDir').value);
  if (r.ok && r.value) {
    const t = await api.setTarget(r.value);
    if (t.ok) showTarget(t.value);
  }
});
$('resetDir').addEventListener('click', async () => {
  const t = await api.setTarget('');
  if (t.ok) showTarget(t.value);
});

['prompt', 'style', 'instrumental', 'variants', 'place'].forEach((id) => $(id).addEventListener('change', saveForm));

$('variants').addEventListener('input', showGenerateLabel);

// Choosing an idea is explicit so a draft survives analysis and errors.
function showIdeas({ ideas, duration, note, framesUsed }) {
  const panel = $('sceneIdeas');
  for (const [index, idea] of ideas.entries()) {
    const button = document.createElement('button');
    const meter = idea.timesignature === '6' ? '6/8' : `${idea.timesignature}/4`;
    button.textContent = `${index === 0 ? 'A' : 'B'} · ${idea.style} · ${idea.bpm} BPM · ${meter}`;
    const excerpt = document.createElement('span');
    excerpt.textContent = idea.prompt;
    button.title = idea.prompt;
    button.append(excerpt);
    button.setAttribute('aria-pressed', 'false');
    button.onclick = () => {
      selectedIdea = { index, duration, note };
      $('manualScene').hidden = false;
      for (const choice of panel.children) choice.setAttribute('aria-pressed', String(choice === button));
      $('prompt').value = idea.prompt;
      $('style').value = idea.style;
      $('instrumental').checked = true;
      previewDuration();
      setStatus('Vorschlag übernommen. Du kannst den Text vor dem Generieren bearbeiten.', 'ok');
    };
    panel.append(button);
  }
  const images = framesUsed === 1 ? '1 Bild' : `${framesUsed} Bilder`;
  $('sceneInfo').textContent = `${images} · ${duration} s Musik · Vorschlag wählen`;
}

$('sceneCount').addEventListener('change', resetScene);

$('manualScene').addEventListener('click', () => {
  selectedIdea = null;
  $('manualScene').hidden = true;
  for (const choice of $('sceneIdeas').children) choice.setAttribute('aria-pressed', 'false');
  previewDuration();
  setStatus('Der Text bleibt erhalten. Dauer und Tempo folgen wieder dem normalen Ablauf.');
});

$('suggestScene').addEventListener('click', async () => {
  if (busy) return;
  resetScene();
  analyzing = true;
  setBusy(true);
  setBar(0);
  $('sceneInfo').textContent = 'Music Generator analysiert die Szene lokal …';
  setStatus('Analysiere die Szene in Music Generator …');
  try {
    const r = await api.suggestScene(Number($('sceneCount').value));
    if (!r.ok) {
      $('sceneInfo').textContent = r.error;
      return setStatus(r.error, 'err');
    }
    showIdeas(r.value);
    setStatus('Zwei Musikideen stehen zur Auswahl.', 'ok');
  } finally {
    analyzing = false;
    setBusy(false);
  }
});

$('generate').addEventListener('click', async () => {
  if (busy) return;
  saveForm();
  setBusy(true);
  setStatus('Lese Timeline …');
  const r = await api.generate({
    sceneIndex: selectedIdea?.index,
    prompt: $('prompt').value,
    style: $('style').value,
    instrumental: $('instrumental').checked,
    variants: getVariants(),
    placeOnTimeline: $('place').checked,
  });
  if (!r.ok) {
    setStatus(r.error, 'err');
    setBusy(false);
  }
});

$('cancel').addEventListener('click', async () => {
  setStatus('Breche ab …');
  await api.cancel();
});

function when(v) {
  if (!v) return '';
  const d = new Date(typeof v === 'number' && v < 1e12 ? v * 1000 : v);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

async function loadLibrary() {
  const box = $('libList');
  box.textContent = 'Lade …';
  const r = await api.libraryList();
  box.textContent = '';
  if (!r.ok) { box.textContent = r.error; return; }
  if (!r.value.length) { box.textContent = 'Keine fertigen Songs.'; return; }
  for (const s of r.value) {
    const l = document.createElement('label');
    l.className = 'check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = s.id;
    cb.addEventListener('change', () => {
      $('libFetch').disabled = !box.querySelector('input:checked');
    });
    const t = document.createElement('span');
    t.className = 'name';
    t.textContent = s.title;
    t.title = s.title;
    const id = document.createElement('span');
    id.className = 'id';
    id.textContent = when(s.created);
    const cover = document.createElement('span');
    cover.className = 'cover';
    const text = document.createElement('span');
    text.className = 'text';
    text.append(t, id);
    l.append(cb, cover, text);
    box.appendChild(l);
  }
  $('libFetch').disabled = true;
}

$('libBox').addEventListener('toggle', () => { if ($('libBox').open) loadLibrary(); });
$('libReload').addEventListener('click', loadLibrary);
$('libFetch').addEventListener('click', async () => {
  if (busy) return;
  const ids = [...$('libList').querySelectorAll('input:checked')].map((c) => c.value);
  if (!ids.length) return;
  setBusy(true, false);
  setBar(0);
  $('libFetch').disabled = true;
  $('results').innerHTML = '';
  total = ids.length;
  setStatus('Hole Songs …');
  const r = await api.libraryFetch(ids, $('place').checked);
  if (!r.ok) { setStatus(r.error, 'err'); setBusy(false); }
});

init();
