'use strict';
const $ = id => document.getElementById(id);
const store = {
  get: (k, d) => { try { const v = localStorage.getItem('rg.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => localStorage.setItem('rg.' + k, JSON.stringify(v)),
};
const enc = new TextEncoder();
const SPEC_HZ = 4000;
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

async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

function txParams(text) {
  return { call: $('callIn').value, carrier: +$('carrierSel').value, noise: +$('noiseSel').value, fancy: $('fancyChk').checked, output: $('outputSel').value, text };
}

async function transmit(textOverride) {
  if (txing) return;
  if (!$('callIn').value) { $('callIn').focus(); return status('Enter your callsign first', true); }
  const text = typeof textOverride === 'string' ? textOverride : $('msgIn').value;
  try {
    await api('/api/tx', txParams(text));
    if (typeof textOverride !== 'string') { $('msgIn').value = ''; updateCounter(); }
  } catch (e) { status('TX failed: ' + e.message, true); }
}
$('txBtn').addEventListener('click', () => transmit());

$('loopBtn').addEventListener('click', async () => {
  $('testResult').textContent = 'testing…';
  try {
    const r = await api('/api/loopback', { call: $('callIn').value || 'TEST', carrier: +$('carrierSel').value, noise: +$('noiseSel').value, fancy: $('fancyChk').checked, text: '' + ($('msgIn').value || '') });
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
async function loadDevices() {
  let d;
  try { d = await api('/api/devices'); } catch (e) { return status('Device scan failed: ' + e.message, true); }
  fill($('inputSel'), d.inputs, store.get('input'));
  fill($('outputSel'), d.outputs, store.get('output'));
}
function fill(sel, list, saved) {
  const prev = sel.value || saved;
  sel.innerHTML = '';
  for (const dev of list) sel.add(new Option(`${dev.name}${dev.default ? ' (default)' : ''} · ${dev.channels}ch ${dev.rate / 1000}k`, dev.name));
  const pick = list.find(x => x.name === prev) || list.find(x => x.default) || list[0];
  if (pick) sel.value = pick.name;
}
$('inputSel').addEventListener('change', () => { store.set('input', $('inputSel').value); if (rxRunning) api('/api/rx', { device: $('inputSel').value }); });
$('outputSel').addEventListener('change', () => store.set('output', $('outputSel').value));
$('refreshBtn').addEventListener('click', loadDevices);
$('listenBtn').addEventListener('click', async () => {
  const want = !rxRunning;
  store.set('listen', want);
  try { await api('/api/rx', { device: want ? $('inputSel').value : null }); } catch (e) { status(e.message, true); }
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

// ---------- server events ----------
function setTx(on) {
  txing = on;
  $('txPill').className = 'sig ' + (on ? 'tx-on' : 'tx-idle');
  $('txPill').textContent = on ? 'Transmitting' : 'TX idle';
  $('txBtn').classList.toggle('txing', on);
  $('txBtn').textContent = on ? 'Transmitting…' : 'Transmit';
  $('otaBtn').disabled = on;
  updateCounter();
}
let restoredListen = false;
// Server link. The event stream carries a heartbeat every 5 s. A stream error alone
// doesn't mean the server is down (the browser drops idle/background streams and after
// sleep may abandon them for good), so "offline" is shown only when the server also
// fails a direct request; a dead or silent stream is replaced.
let es = null, lastSeen = 0, connState = '';
function setConn(state) { // 'live' | 'down' | 'wait'
  if (state === connState) return;
  connState = state;
  $('connPill').className = 'sig ' + (state === 'live' ? 'on' : state === 'down' ? 'err' : 'off');
  $('connPill').textContent = state === 'live' ? 'Server' : state === 'down' ? 'Server offline' : 'Connecting…';
}
function alive() { lastSeen = Date.now(); setConn('live'); }
let checking = false;
async function checkServer(force) {
  const stale = Date.now() - lastSeen > 12000;
  if (checking || (!force && !stale)) return;
  checking = true;
  let ok = false;
  try { ok = (await fetch('/api/status', { cache: 'no-store' })).ok; } catch {}
  checking = false;
  if (!ok) return setConn('down');
  setConn('live');
  if (stale || !es || es.readyState === EventSource.CLOSED) connect();
}
setInterval(() => checkServer(false), 4000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkServer(true); });
window.addEventListener('pageshow', () => checkServer(true));

function connect() {
  if (es) es.close();
  const src = es = new EventSource('/api/events');
  lastSeen = Date.now(); // grace period while it opens
  src.onopen = alive;
  src.onerror = () => {
    if (src !== es) return;
    if (src.readyState === EventSource.CLOSED) setTimeout(() => src === es && connect(), 2000);
    setTimeout(() => src === es && src.readyState !== EventSource.OPEN && checkServer(true), 1500);
  };
  src.onmessage = m => {
    if (src !== es) return;
    alive();
    const ev = JSON.parse(m.data);
    switch (ev.type) {
      case 'level': return onLevel(ev);
      case 'rx_state':
        rxRunning = ev.running;
        if (ev.running && ev.device && [...$('inputSel').options].some(o => o.value === ev.device)) $('inputSel').value = ev.device;
        $('rxPill').className = 'sig ' + (ev.running ? 'on' : 'off');
        $('rxPill').textContent = ev.running ? `RX ${ev.device}` : 'RX off';
        $('listenBtn').textContent = ev.running ? 'Stop listening' : 'Start listening';
        $('listenBtn').classList.toggle('on', ev.running);
        if (!ev.running) { $('meterBar').style.width = '0'; $('meterText').textContent = '— dBFS'; }
        if (!restoredListen) { restoredListen = true; if (!ev.running && store.get('listen', false)) setTimeout(() => $('inputSel').value && $('listenBtn').click(), 300); }
        return;
      case 'tx_start':
        setTx(true);
        addEntry({ type: 'tx', ts: ev.ts, call: ev.call, text: ev.text || '(ping)', carrier: ev.carrier, seconds: ev.seconds });
        return status(`Transmitting on ${ev.device}…`);
      case 'tx_end':
        setTx(false);
        if (ev.error) status('TX error: ' + ev.error, true);
        return;
      case 'sync': return status(`Sync: ${ev.call} · mode ${ev.mode} · ${Math.round(ev.cfo)} Hz`);
      case 'preamble_fail': return status('Preamble detected but not decodable', true);
      case 'nope': return status(`${ev.call}: unsupported mode ${ev.mode}`, true);
      case 'decode_fail': return addEntry({ type: 'fail', ts: ev.ts, call: ev.call, text: 'Decoding failed' });
      case 'ping': return addEntry({ type: 'ping', ts: ev.ts, call: ev.call, cfo: ev.cfo, echo: ev.during_tx });
      case 'message':
        status(`Received from ${ev.call}`);
        return addEntry({ type: 'message', ts: ev.ts, call: ev.call, text: ev.text, mode: ev.mode, cfo: ev.cfo, snr: ev.snr, flips: ev.flips, echo: ev.during_tx });
      case 'log': if (ev.level !== 'debug') status(ev.text, ev.level !== 'info'); return;
    }
  };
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

loadDevices().then(connect);
