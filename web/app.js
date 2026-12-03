'use strict';
// RattleChat (browser): UI + Web Audio I/O. The modem (official Rattlegram C++ core,
// compiled to WebAssembly) runs in modem-worker.js; microphone audio reaches it in 20 ms
// chunks from audio-worklet.js. No server: everything runs on this device.
const $ = id => document.getElementById(id);
const store = {
  get: (k, d) => { try { const v = localStorage.getItem('rg.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => localStorage.setItem('rg.' + k, JSON.stringify(v)),
};
const enc = new TextEncoder();
const SPEC_HZ = 4000;
const RATES = [8000, 16000, 32000, 44100, 48000];
const IS_ANDROID = /Android/i.test(navigator.userAgent);
let txing = false;
let rxRunning = false;

// ---------- settings ----------
for (let f = 1000; f <= 3000; f += 50) $('carrierSel').add(new Option(`${f} Hz`, f));
$('callIn').value = store.get('call', '');
$('carrierSel').value = store.get('carrier', 1500);
$('noiseSel').value = store.get('noise', 6);
$('fancyChk').checked = store.get('fancy', false);
$('msgIn').value = store.get('draft', '');
$('callIn').addEventListener('input', () => {
  const v = $('callIn').value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9);
  if (v !== $('callIn').value) $('callIn').value = v;
  store.set('call', v);
});
$('carrierSel').addEventListener('change', () => { store.set('carrier', +$('carrierSel').value); drawBandMarker(); });
$('noiseSel').addEventListener('change', () => store.set('noise', +$('noiseSel').value));
$('fancyChk').addEventListener('change', () => store.set('fancy', $('fancyChk').checked));

// ---------- modem engine (Web Worker + WebAssembly) ----------
const worker = new Worker('modem-worker.js', { type: 'module' });
const pending = new Map();
let reqId = 0;
function engineCall(cmd, data = {}, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++reqId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ cmd, id, ...data }, transfer);
  });
}
worker.onmessage = e => {
  const d = e.data;
  if (d.type === 'engine') return setEngine(d.ok ? 'live' : 'down', d.error);
  if (d.type === 'rx') return onRxEvent(d.ev);
  if (d.type === 'reply') {
    const p = pending.get(d.id);
    if (!p) return;
    pending.delete(d.id);
    d.ok ? p.resolve(d) : p.reject(new Error(d.error));
  }
};
worker.onerror = e => { setEngine('down', e.message || 'worker failed to start'); };
// the lamp that used to say "Server": the modem engine (WebAssembly) is loaded and running
function setEngine(state, why) { // 'live' | 'down' | 'wait'
  $('connPill').className = 'sig ' + (state === 'live' ? 'on' : state === 'down' ? 'err' : 'off');
  $('connPill').textContent = state === 'live' ? 'Engine' : state === 'down' ? 'Engine failed' : 'Loading…';
  if (state === 'down') status('Modem engine failed to load' + (why ? ': ' + why : ''), true);
}

// ---------- composer ----------
function updateCounter() {
  const n = enc.encode($('msgIn').value).length;
  const mode = n === 0 ? 'ping' : n <= 85 ? 'mode 16' : n <= 128 ? 'mode 15' : 'mode 14';
  $('counter').textContent = `${n} / 170 bytes · ${mode}`;
  $('counter').classList.toggle('over', n > 170);
  $('txBtn').disabled = txing || n > 170;
  store.set('draft', $('msgIn').value);
}
$('msgIn').addEventListener('input', updateCounter);
$('msgIn').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); transmit(); } });
updateCounter();

function sanitizeCall(c) { return String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9); }
function txOpts(text) {
  return { call: sanitizeCall($('callIn').value), carrier: +$('carrierSel').value, noise: +$('noiseSel').value, fancy: $('fancyChk').checked, text };
}

// ---------- TX: encode in the worker, play through Web Audio ----------
// Output device: AudioContext.setSinkId (Chrome/Edge 110+), else an <audio> element's
// setSinkId (Firefox), else the system default output (Safari, Chrome on Android).
const SINK = typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype ? 'context'
  : 'setSinkId' in HTMLMediaElement.prototype ? 'element' : 'none';
let txCtx = null, txOut = null, txEl = null, txActiveUntil = 0;
async function txContext() {
  if (!txCtx || txCtx.state === 'closed') {
    txCtx = newContext('playback');
    txOut = txCtx.destination;
    if (SINK === 'element') {
      const dest = txCtx.createMediaStreamDestination();
      txOut = dest;
      txEl = new Audio();
      txEl.srcObject = dest.stream;
    }
  }
  const id = $('outputSel').value === 'default' ? '' : $('outputSel').value || '';
  try {
    if (SINK === 'context' && txCtx.sinkId !== id) await txCtx.setSinkId(id);
    if (SINK === 'element' && txEl.sinkId !== id) await txEl.setSinkId(id);
  } catch (e) { status(`Can’t use that output (${e.message}); playing through the default output`, true); }
  if (SINK === 'element') await txEl.play();
  if (txCtx.state !== 'running') await txCtx.resume();
  if (!RATES.includes(txCtx.sampleRate)) throw new Error(`output runs at ${txCtx.sampleRate} Hz, which the modem can't use`);
  return txCtx;
}
function newContext(latencyHint) {
  try { return new AudioContext({ sampleRate: 48000, latencyHint }); } catch { return new AudioContext({ latencyHint }); }
}
function outputName() {
  const o = $('outputSel').selectedOptions[0];
  return o ? o.textContent : 'default output';
}

async function transmit(textOverride) {
  if (txing) return;
  if (!$('callIn').value) { $('callIn').focus(); return status('Enter your callsign first', true); }
  const text = typeof textOverride === 'string' ? textOverride : $('msgIn').value;
  if (enc.encode(text).length > 170) return status('TX failed: Message is longer than 170 bytes (UTF-8).', true);
  setTx(true);
  try {
    const ctx = await txContext();
    const o = txOpts(text);
    const { pcm } = await engineCall('encode', { opts: { ...o, rate: ctx.sampleRate } });
    const buf = ctx.createBuffer(1, pcm.length, ctx.sampleRate), f = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(txOut);
    const seconds = pcm.length / ctx.sampleRate;
    txActiveUntil = Date.now() + seconds * 1000 + 1500;
    addEntry({ type: 'tx', ts: Date.now(), call: o.call, text: o.text || '(ping)', carrier: o.carrier, seconds });
    status(`Transmitting on ${outputName()}…`);
    if (typeof textOverride !== 'string') { $('msgIn').value = ''; updateCounter(); }
    await new Promise(resolve => { src.onended = resolve; src.start(); });
    setTx(false);
  } catch (e) {
    setTx(false);
    status('TX failed: ' + e.message, true);
  }
}
$('txBtn').addEventListener('click', () => transmit());

$('loopBtn').addEventListener('click', async () => {
  $('testResult').textContent = 'testing…';
  try {
    const call = sanitizeCall($('callIn').value) || 'TEST';
    const text = $('msgIn').value || `LOOPBACK ${new Date().toISOString().slice(11, 19)}Z de ${call}`;
    if (enc.encode(text).length > 170) throw new Error('Message is longer than 170 bytes (UTF-8).');
    const { result: r } = await engineCall('loopback', { opts: { ...txOpts(text), call } });
    $('testResult').innerHTML = '';
    for (const t of r.results) {
      const s = document.createElement('span');
      s.style.color = t.ok ? 'var(--ok)' : 'var(--bad)';
      s.textContent = `${t.ok ? '✓' : '✗'} ${t.rate / 1000}k${t.ok ? ` mode ${t.mode}, ${t.flips} flips` : ''}  `;
      $('testResult').append(s);
    }
    addEntry({ type: 'info', ts: Date.now(), call: 'LOOPBACK', text: r.ok ? `Encode→decode OK: “${r.results[0].got}”` : `FAILED: ${JSON.stringify(r.results)}` });
  } catch (e) { $('testResult').textContent = '✗ ' + e.message; }
});
$('otaBtn').addEventListener('click', () => {
  if (!rxRunning) status('Tip: start listening first so you can hear the test come back', true);
  transmit(`OTA TEST ${new Date().toISOString().slice(11, 19)}Z`);
});

// ---------- devices ----------
// Browsers only reveal device names after microphone permission has been granted.
async function loadDevices(ask) {
  if (!navigator.mediaDevices?.enumerateDevices) return status('This browser has no audio input support (needs HTTPS or localhost).', true);
  let list = await navigator.mediaDevices.enumerateDevices();
  if (ask && !list.some(d => d.kind === 'audioinput' && d.label)) {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach(t => t.stop());
      list = await navigator.mediaDevices.enumerateDevices();
    } catch (e) { status('Microphone access was refused: ' + e.message, true); }
  }
  const named = list.some(d => d.kind === 'audioinput' && d.label);
  const inputs = list.filter(d => d.kind === 'audioinput');
  fill($('inputSel'), inputs.length ? inputs : [{ deviceId: '', label: '' }], store.get('input'), named ? 'Microphone' : 'Default microphone');
  const outputs = SINK === 'none' ? [] : list.filter(d => d.kind === 'audiooutput');
  fill($('outputSel'), outputs.length ? outputs : [{ deviceId: '', label: '' }], store.get('output'), 'System default output');
  $('outputSel').disabled = !outputs.length;
  const note = !named ? 'Click ↻ Devices or Start listening to allow the microphone and see device names.'
    : outputs.length ? ''
    : IS_ANDROID ? 'Android picks the output itself (speaker, USB or Bluetooth).'
    : 'This browser can’t choose an output; it plays through the system default.';
  $('outputNote').textContent = note;
  $('outputNote').hidden = !note;
}
function fill(sel, list, saved, fallback) {
  const prev = sel.value || saved;
  sel.innerHTML = '';
  list.forEach((dev, i) => sel.add(new Option(dev.label || (list.length > 1 ? `${fallback} ${i + 1}` : fallback), dev.deviceId)));
  const pick = list.find(x => x.deviceId === prev) || list.find(x => x.deviceId === 'default') || list[0];
  if (pick) sel.value = pick.deviceId;
}
$('inputSel').addEventListener('change', () => { store.set('input', $('inputSel').value); if (rxRunning) startRx(); });
$('outputSel').addEventListener('change', () => store.set('output', $('outputSel').value));
$('refreshBtn').addEventListener('click', () => loadDevices(true));
navigator.mediaDevices?.addEventListener?.('devicechange', () => loadDevices(false));
$('listenBtn').addEventListener('click', () => {
  const want = !rxRunning;
  store.set('listen', want);
  want ? startRx() : stopRx();
});

// ---------- RX: microphone -> worklet (20 ms chunks) -> modem worker ----------
let rxCtx = null, rxStream = null, rxNode = null, rxGen = 0;
async function startRx() {
  const gen = ++rxGen;
  await teardownRx();
  try {
    const id = $('inputSel').value;
    rxStream = await navigator.mediaDevices.getUserMedia({ audio: {
      deviceId: id && id !== 'default' ? { exact: id } : undefined,
      // the modem needs the raw signal: no echo cancelling, noise suppression or auto gain
      echoCancellation: false, noiseSuppression: false, autoGainControl: false, voiceIsolation: false,
      channelCount: { ideal: 1 }, sampleRate: { ideal: 48000 },
    } });
    if (gen !== rxGen) return rxStream.getTracks().forEach(t => t.stop());
    loadDevices(false); // names are visible now
    let src;
    rxCtx = newContext('interactive');
    try { src = await wireInput(rxCtx); }
    catch (e) { // Firefox can't connect a microphone to a context at a different rate: use the device's rate
      await rxCtx.close();
      rxCtx = new AudioContext();
      src = await wireInput(rxCtx);
    }
    if (!RATES.includes(rxCtx.sampleRate)) throw new Error(`input runs at ${rxCtx.sampleRate} Hz, which the modem can't use`);
    if ('setSinkId' in rxCtx) rxCtx.setSinkId({ type: 'none' }).catch(() => {}); // RX plays nothing
    rxNode = new AudioWorkletNode(rxCtx, 'rattlechat-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    const ch = new MessageChannel();
    rxNode.port.postMessage({ port: ch.port1 }, [ch.port1]);
    await engineCall('rx-start', { rate: rxCtx.sampleRate, port: ch.port2 }, [ch.port2]);
    if (gen !== rxGen) return;
    const mute = rxCtx.createGain(); mute.gain.value = 0;
    src.connect(rxNode); rxNode.connect(mute).connect(rxCtx.destination);
    const track = rxStream.getAudioTracks()[0];
    track.addEventListener('ended', () => { if (gen === rxGen) { stopRx(); status('Input device went away; listening stopped', true); } });
    rxCtx.onstatechange = () => { if (gen === rxGen && rxCtx && rxCtx.state !== 'running' && rxCtx.state !== 'closed') needGesture(); };
    if (rxCtx.state !== 'running') { try { await rxCtx.resume(); } catch {} }
    if (rxCtx.state !== 'running') needGesture();
    const label = track.label || $('inputSel').selectedOptions[0]?.textContent || 'microphone';
    setRx(true, label);
    status(`RX listening on “${label}” at ${rxCtx.sampleRate / 1000} kHz`);
  } catch (e) {
    if (gen !== rxGen) return;
    await teardownRx();
    setRx(false);
    store.set('listen', false);
    status('Cannot listen: ' + (e.name === 'NotAllowedError' ? 'microphone access was refused' : e.message), true);
  }
}
async function wireInput(ctx) {
  await ctx.audioWorklet.addModule('audio-worklet.js');
  return ctx.createMediaStreamSource(rxStream);
}
async function teardownRx() {
  if (rxStream) rxStream.getTracks().forEach(t => t.stop());
  if (rxCtx && rxCtx.state !== 'closed') await rxCtx.close().catch(() => {});
  rxStream = rxCtx = rxNode = null;
  await engineCall('rx-stop').catch(() => {});
}
async function stopRx() {
  ++rxGen;
  await teardownRx();
  setRx(false);
}
// An audio context may start (or get) suspended until the user touches the page:
// after a reload with "listening" restored, or when Android pauses a background tab.
let gestureArmed = false;
function needGesture() {
  if (gestureArmed) return;
  gestureArmed = true;
  status('Click or tap anywhere to resume listening', true);
  const go = async () => {
    gestureArmed = false;
    for (const t of ['pointerdown', 'keydown']) removeEventListener(t, go, true);
    if (rxCtx && rxCtx.state !== 'running') { try { await rxCtx.resume(); } catch {} if (rxCtx?.state === 'running') status('Listening resumed'); }
  };
  for (const t of ['pointerdown', 'keydown']) addEventListener(t, go, true);
}
function setRx(running, label) {
  rxRunning = running;
  $('rxPill').className = 'sig ' + (running ? 'on' : 'off');
  $('rxPill').textContent = running ? `RX ${label}` : 'RX off';
  $('listenBtn').textContent = running ? 'Stop listening' : 'Start listening';
  $('listenBtn').classList.toggle('on', running);
  if (!running) { $('meterBar').style.width = '0'; $('meterText').textContent = '— dBFS'; }
  updateWake();
}

// ---------- keep the screen awake while listening (Screen Wake Lock API) ----------
let wakeLock = null;
const WAKE_OK = 'wakeLock' in navigator;
$('wakeChk').checked = WAKE_OK && store.get('wake', false);
if (!WAKE_OK) { $('wakeChk').disabled = true; $('wakeChk').parentElement.title = 'This browser has no Screen Wake Lock support'; }
$('wakeChk').addEventListener('change', () => { store.set('wake', $('wakeChk').checked); updateWake(); });
async function updateWake() {
  const want = WAKE_OK && $('wakeChk').checked && rxRunning && document.visibilityState === 'visible';
  if (want && !wakeLock) {
    try {
      const lock = wakeLock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
    } catch (e) { wakeLock = null; status('Could not keep the screen awake: ' + e.message, true); }
  } else if (!want && wakeLock) {
    const lock = wakeLock; wakeLock = null; lock.release().catch(() => {});
  }
}
document.addEventListener('visibilitychange', () => {
  updateWake(); // the browser drops the lock when the page is hidden; take it again on return
  if (!document.hidden && rxRunning && rxCtx && rxCtx.state !== 'running') rxCtx.resume().catch(() => needGesture());
});

// ---------- level meter + spectrum/waterfall ----------
const css = getComputedStyle(document.documentElement);
const THEME = {
  trace: css.getPropertyValue('--primary').trim(),
  band: css.getPropertyValue('--receive').trim(), // solid band-edge bars and carrier line
};
const spec = $('spec'), sctx = spec.getContext('2d');
const wf = $('wf'), wctx = wf.getContext('2d');
// start the waterfall at its own colormap floor so unfilled rows match drawn ones
wctx.fillStyle = `rgb(${color(0).join(',')})`; wctx.fillRect(0, 0, wf.width, wf.height);
let peakHold = -120, peakTime = 0;
function dbToPct(db) { return Math.max(0, Math.min(100, (db + 60) / 60 * 100)); }
function onLevel(ev) {
  $('meterBar').style.width = dbToPct(ev.rms) + '%';
  const now = performance.now();
  if (ev.peak > peakHold || now - peakTime > 1500) { peakHold = ev.peak; peakTime = now; }
  $('meterPeak').style.left = `calc(${dbToPct(peakHold)}% - 2px)`;
  $('meterText').textContent = `${ev.rms.toFixed(0)} dBFS rms · pk ${ev.peak.toFixed(0)}`;
  if (ev.spec) drawSpectrum(ev.spec);
}
function color(v) { // v 0..1 -> dark grey..purple..pink (Arctic)
  const stops = [[0, 14, 15, 18], [.35, 42, 43, 49], [.55, 109, 63, 209], [.78, 176, 92, 240], [1, 255, 79, 163]];
  for (let i = 1; i < stops.length; i++) if (v <= stops[i][0]) {
    const [a, b] = [stops[i - 1], stops[i]], t = (v - a[0]) / (b[0] - a[0]);
    return [0, 1, 2].map(k => Math.round(a[k + 1] + (b[k + 1] - a[k + 1]) * t));
  }
  return [255, 79, 163];
}
function drawSpectrum(bins) {
  const W = spec.width, H = spec.height, n = bins.length, bw = W / n;
  const norm = db => Math.max(0, Math.min(1, (db + 100) / 80));
  sctx.clearRect(0, 0, W, H);
  drawBand(sctx, H);
  sctx.beginPath();
  bins.forEach((db, i) => { const y = H - norm(db) * H; i ? sctx.lineTo(i * bw + bw / 2, y) : sctx.moveTo(0, y); });
  sctx.strokeStyle = THEME.trace; sctx.lineWidth = 1.5; sctx.stroke();
  // waterfall: scroll down one row
  wctx.drawImage(wf, 0, 0, wf.width, wf.height - 2, 0, 2, wf.width, wf.height - 2);
  const row = wctx.createImageData(W, 2);
  for (let x = 0; x < W; x++) {
    const [r, g, b] = color(norm(bins[Math.min(n - 1, Math.floor(x / bw))]));
    for (let y = 0; y < 2; y++) { const o = (y * W + x) * 4; row.data[o] = r; row.data[o + 1] = g; row.data[o + 2] = b; row.data[o + 3] = 255; }
  }
  wctx.putImageData(row, 0, 0);
}
function drawBand(ctx, H) {
  const c = +$('carrierSel').value, W = spec.width;
  const x0 = (c - 800) / SPEC_HZ * W, x1 = (c + 800) / SPEC_HZ * W;
  ctx.fillStyle = THEME.band;
  ctx.fillRect(x0 - 3, 0, 3, H);            // lower band edge
  ctx.fillRect(x1, 0, 3, H);                // upper band edge
  ctx.fillRect(c / SPEC_HZ * W - 0.5, 0, 1, H); // carrier
}
function drawBandMarker() { sctx.clearRect(0, 0, spec.width, spec.height); drawBand(sctx, spec.height); }
drawBandMarker();

// ---------- message log ----------
let entries = store.get('log', []);
function fmtTime(ts) { const d = new Date(ts); return d.toLocaleTimeString([], { hour12: false }) + ' ' + d.toISOString().slice(11, 16) + 'Z'; }
function render(e) {
  const div = document.createElement('div');
  div.className = 'entry ' + (e.type === 'tx' ? 'tx' : e.type) + (e.echo ? ' echo' : '');
  const meta = document.createElement('div'); meta.className = 'meta';
  const call = document.createElement('span'); call.className = 'call'; call.textContent = e.call || '?';
  const parts = [fmtTime(e.ts)];
  if (e.type === 'tx') parts.push(`sent · ${e.carrier} Hz · ${e.seconds?.toFixed(1)} s`);
  if (e.type === 'message') parts.push(`mode ${e.mode}`, `carrier ${Math.round(e.cfo)} Hz`, e.snr !== undefined ? `Es/N0 ${e.snr} dB` : '', `${e.flips} bit flips`);
  if (e.type === 'ping') parts.push('ping', `carrier ${Math.round(e.cfo)} Hz`);
  if (e.echo) parts.push('heard during own TX');
  meta.append(call, ...parts.filter(Boolean).map(t => Object.assign(document.createElement('span'), { textContent: t })));
  div.append(meta);
  if (e.text) { const b = document.createElement('div'); b.className = 'body'; b.textContent = e.text; div.append(b); }
  return div;
}
function addEntry(e, save = true) {
  $('log').prepend(render(e));
  if (save) { entries.push(e); entries = entries.slice(-300); store.set('log', entries); }
}
entries.forEach(e => addEntry(e, false));
$('clearBtn').addEventListener('click', () => { entries = []; store.set('log', []); $('log').innerHTML = ''; });

let statusTimer;
function status(text, warn) {
  $('statusLine').textContent = text;
  $('statusLine').style.color = warn ? 'var(--warn)' : 'var(--accent)';
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => $('statusLine').textContent = '', 8000);
}

// ---------- decoder events ----------
function onRxEvent(ev) {
  if (ev.type === 'level') return onLevel(ev);
  ev.ts = Date.now();
  ev.during_tx = ev.ts < txActiveUntil; // heard while we were transmitting (our own echo)
  switch (ev.type) {
    case 'sync': return status(`Sync: ${ev.call} · mode ${ev.mode} · ${Math.round(ev.cfo)} Hz`);
    case 'preamble_fail': return status('Preamble detected but not decodable', true);
    case 'nope': return status(`${ev.call}: unsupported mode ${ev.mode}`, true);
    case 'decode_fail': return addEntry({ type: 'fail', ts: ev.ts, call: ev.call, text: 'Decoding failed' });
    case 'ping': return addEntry({ type: 'ping', ts: ev.ts, call: ev.call, cfo: ev.cfo, echo: ev.during_tx });
    case 'message':
      status(`Received from ${ev.call}`);
      return addEntry({ type: 'message', ts: ev.ts, call: ev.call, text: ev.text, mode: ev.mode, cfo: ev.cfo, snr: ev.snr, flips: ev.flips, echo: ev.during_tx });
    case 'error': return status('Decoder error: ' + ev.error, true);
  }
}

// ---------- TX lamp ----------
function setTx(on) {
  txing = on;
  $('txPill').className = 'sig ' + (on ? 'tx-on' : 'tx-idle');
  $('txPill').textContent = on ? 'Transmitting' : 'TX idle';
  $('txBtn').classList.toggle('txing', on);
  $('txBtn').textContent = on ? 'Transmitting…' : 'Transmit';
  $('otaBtn').disabled = on;
  updateCounter();
}
// ---------- controls drawer ----------
function setDrawer(open) {
  $('app').classList.toggle('drawer-closed', !open);
  $('drawerBtn').setAttribute('aria-expanded', String(open));
  store.set('drawer', open);
}
$('drawerBtn').addEventListener('click', () => setDrawer($('app').classList.contains('drawer-closed')));
$('drawerClose').addEventListener('click', () => setDrawer(false));
document.addEventListener('keydown', e => { if (e.key === 'Escape' && matchMedia('(max-width: 960px)').matches) setDrawer(false); });
setDrawer(store.get('drawer', matchMedia('(min-width: 961px)').matches));


// ---------- installable app + offline (service worker) ----------
if ('serviceWorker' in navigator && isSecureContext) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('service worker:', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) status('RattleChat was updated; reload to use the new version'); });
}

setEngine('wait');
loadDevices(false).then(() => {
  if (store.get('listen', false)) startRx(); // resume listening like the native version did
});
