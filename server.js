#!/usr/bin/env node
// RattleChat backend (Rattlegram-compatible): CoreAudio I/O via sox, COFDM via bin/rg
// (the official aicodix/rattlegram C++ core). No npm dependencies.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');

const PORT = Number(process.env.PORT || 8765);
const HOST = process.env.HOST || '127.0.0.1';
const RATE = 48000;
const ROOT = __dirname;
const RG = path.join(ROOT, 'bin', 'rg');
const PUBLIC = path.join(ROOT, 'public');
const LOG_DIR = path.join(ROOT, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'messages.jsonl');
const SOX = process.env.SOX || findBin('sox');

function findBin(name) {
  for (const d of ['/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH || '').split(':')]) {
    const p = path.join(d, name);
    if (d && fs.existsSync(p)) return p;
  }
  return name;
}

// ---------- events (Server-Sent Events) ----------
const clients = new Set();
function broadcast(ev) {
  const line = `data: ${JSON.stringify(ev)}\n\n`;
  for (const res of clients) res.write(line);
}
function logLine(level, text) {
  const ev = { type: 'log', level, text, ts: Date.now() };
  if (level !== 'debug') console.log(`[${level}] ${text}`);
  broadcast(ev);
}
function record(entry) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFile(LOG_FILE, JSON.stringify(entry) + '\n', () => {});
}

// ---------- devices ----------
function listDevices() {
  return new Promise((resolve, reject) => {
    execFile('/usr/sbin/system_profiler', ['-json', 'SPAudioDataType'], { maxBuffer: 8 << 20 }, (err, out) => {
      if (err) return reject(err);
      try {
        const items = JSON.parse(out).SPAudioDataType?.[0]?._items || [];
        const inputs = [], outputs = [];
        for (const d of items) {
          const base = { name: d._name, rate: d.coreaudio_device_srate, transport: (d.coreaudio_device_transport || '').replace('coreaudio_device_type_', '') };
          if (d.coreaudio_device_input) inputs.push({ ...base, channels: d.coreaudio_device_input, default: d.coreaudio_default_audio_input_device === 'spaudio_yes' });
          if (d.coreaudio_device_output) outputs.push({ ...base, channels: d.coreaudio_device_output, default: d.coreaudio_default_audio_output_device === 'spaudio_yes' });
        }
        resolve({ inputs, outputs });
      } catch (e) { reject(e); }
    });
  });
}

// ---------- RX: sox (device) -> rg decode ----------
const rx = { device: null, sox: null, dec: null, running: false, restartTimer: null, wanted: false, startedAt: 0 };
let txActiveUntil = 0;

function stopRx() {
  rx.wanted = false;
  clearTimeout(rx.restartTimer);
  killRx();
  broadcast({ type: 'rx_state', running: false, device: rx.device });
}
function killRx() {
  for (const p of [rx.sox, rx.dec]) if (p && p.exitCode === null) p.kill('SIGTERM');
  rx.sox = rx.dec = null;
  rx.running = false;
}

function startRx(device) {
  clearTimeout(rx.restartTimer);
  killRx();
  rx.device = device;
  rx.wanted = true;
  rx.startedAt = Date.now();
  const soxArgs = ['-q', '-V1', '-t', 'coreaudio', device, '-t', 'raw', '-r', String(RATE), '-e', 'signed-integer', '-b', '16', '-c', '1', '-'];
  const sox = spawn(SOX, soxArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
  const dec = spawn(RG, ['decode', '--rate', String(RATE), '--spectrum'], { stdio: ['pipe', 'pipe', 'pipe'] });
  rx.sox = sox; rx.dec = dec; rx.running = true;
  sox.stdout.pipe(dec.stdin);
  dec.stdin.on('error', () => {});
  sox.stderr.on('data', d => logLine('warn', `sox (input): ${d.toString().trim()}`));
  dec.stderr.on('data', d => logLine('warn', `decoder: ${d.toString().trim()}`));
  sox.on('error', e => logLine('error', `cannot start sox: ${e.message}`));

  let buf = '';
  dec.stdout.on('data', chunk => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      handleDecoderEvent(ev);
    }
  });

  const onExit = (who) => (code, sig) => {
    if (rx.sox !== sox) return; // superseded
    killRx();
    broadcast({ type: 'rx_state', running: false, device });
    if (!rx.wanted) return;
    const quick = Date.now() - rx.startedAt < 3000;
    logLine('warn', `RX ${who} exited (${sig || code}); restarting in ${quick ? 5 : 1}s`);
    rx.restartTimer = setTimeout(() => rx.wanted && startRx(device), quick ? 5000 : 1000);
  };
  sox.on('exit', onExit('sox'));
  dec.on('exit', onExit('decoder'));
  logLine('info', `RX listening on "${device}"`);
  broadcast({ type: 'rx_state', running: true, device });
}

function handleDecoderEvent(ev) {
  const ts = Date.now();
  ev.ts = ts;
  if (ev.type === 'level') return broadcast(ev);
  if (ev.type === 'ready') return;
  // mark frames heard while we were transmitting (acoustic / monitor echo of our own TX)
  ev.during_tx = ts < txActiveUntil;
  if (ev.type === 'message' || ev.type === 'ping') {
    record({ dir: 'rx', ...ev, iso: new Date(ts).toISOString() });
  }
  broadcast(ev);
}

// ---------- TX: rg encode -> sox (device) ----------
let txBusy = false;

function sanitizeCall(c) {
  return String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9);
}

function encodeToBuffer({ call, text, carrier, noise, fancy, rate = RATE }) {
  return new Promise((resolve, reject) => {
    const args = ['encode', '--rate', String(rate), '--call', call, '--carrier', String(carrier), '--noise', String(noise), '--out', '-'];
    if (fancy) args.push('--fancy');
    const p = spawn(RG, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    p.stdout.on('data', d => out.push(d));
    p.stderr.on('data', d => err.push(d));
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(Buffer.concat(err).toString().trim() || `encode exit ${code}`)));
    p.stdin.end(Buffer.from(text, 'utf8'));
  });
}

function playWav(wav, device) {
  return new Promise((resolve, reject) => {
    const p = spawn(SOX, ['-q', '-V1', '-t', 'wav', '-', '-t', 'coreaudio', device], { stdio: ['pipe', 'ignore', 'pipe'] });
    const err = [];
    p.stderr.on('data', d => err.push(d));
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve() : reject(new Error(Buffer.concat(err).toString().trim() || `sox exit ${code}`)));
    p.stdin.on('error', () => {});
    p.stdin.end(wav);
  });
}

function validateTx(body) {
  const call = sanitizeCall(body.call);
  if (!call) throw new Error('Callsign must contain letters or digits (A–Z, 0–9, max 9).');
  const text = String(body.text ?? '');
  if (Buffer.byteLength(text, 'utf8') > 170) throw new Error('Message is longer than 170 bytes (UTF-8).');
  if (text.includes('\0')) throw new Error('Message contains a NUL character.');
  const carrier = Math.round(Number(body.carrier ?? 1500));
  if (!(carrier >= 1000 && carrier <= 3000)) throw new Error('Carrier must be 1000–3000 Hz.');
  const noise = Math.round(Number(body.noise ?? 6));
  if (![0, 1, 3, 6, 11, 22].includes(noise)) throw new Error('Noise symbols must be 0, 1, 3, 6, 11 or 22.');
  return { call, text, carrier, noise, fancy: !!body.fancy };
}

async function transmit(body) {
  if (txBusy) throw new Error('Already transmitting.');
  const opts = validateTx(body);
  const device = String(body.output || '');
  if (!device) throw new Error('Choose an output device.');
  txBusy = true;
  try {
    const wav = await encodeToBuffer(opts);
    const seconds = (wav.length - 44) / 2 / RATE;
    txActiveUntil = Date.now() + seconds * 1000 + 1500;
    const ev = { type: 'tx_start', call: opts.call, text: opts.text, carrier: opts.carrier, seconds, device, ts: Date.now() };
    broadcast(ev);
    record({ dir: 'tx', ...ev, iso: new Date().toISOString() });
    await playWav(wav, device);
    broadcast({ type: 'tx_end', ts: Date.now() });
    return { ok: true, seconds };
  } catch (e) {
    broadcast({ type: 'tx_end', ts: Date.now(), error: e.message });
    throw e;
  } finally {
    txBusy = false;
  }
}

// internal encode -> decode check, no audio devices involved
async function loopbackCheck(body) {
  const opts = validateTx({ ...body, text: body.text || `LOOPBACK ${new Date().toISOString().slice(11, 19)}Z de ${sanitizeCall(body.call) || 'TEST'}` });
  const results = [];
  for (const rate of [48000, 8000]) {
    const wav = await encodeToBuffer({ ...opts, rate });
    const tmp = path.join(os.tmpdir(), `rg-loop-${process.pid}-${rate}.wav`);
    fs.writeFileSync(tmp, wav);
    const out = await new Promise((resolve, reject) =>
      execFile(RG, ['decode-wav', tmp], (err, stdout, stderr) => err ? reject(new Error(stderr || err.message)) : resolve(stdout)));
    fs.unlink(tmp, () => {});
    const evs = out.split('\n').filter(Boolean).map(l => JSON.parse(l));
    const msg = evs.find(e => e.type === 'message' || e.type === 'ping');
    const ok = !!msg && msg.call === opts.call && (msg.type === 'ping' ? opts.text === '' : msg.text === opts.text);
    results.push({ rate, ok, sent: opts.text, got: msg ? msg.text ?? '(ping)' : null, call: msg?.call, mode: msg?.mode, snr: msg?.snr, flips: msg?.flips, carrier: msg?.cfo });
  }
  return { ok: results.every(r => r.ok), results };
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', d => { s += d; if (s.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  // only the local UI may drive the radio
  if (req.method === 'POST') {
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return json(res, 403, { error: 'forbidden origin' });
  }
  try {
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      res.write(`data: ${JSON.stringify({ type: 'rx_state', running: rx.running, device: rx.device })}\n\n`);
      clients.add(res);
      // heartbeat the UI can see (comments are invisible to EventSource), so it can tell a live link from a dead one
      const ka = setInterval(() => res.write(`data: {"type":"hb"}\n\n`), 5000);
      req.on('close', () => { clearInterval(ka); clients.delete(res); });
      return;
    }
    if (url.pathname === '/api/devices' && req.method === 'GET') return json(res, 200, await listDevices());
    if (url.pathname === '/api/status' && req.method === 'GET') return json(res, 200, { rx: { running: rx.running, device: rx.device }, txBusy, rate: RATE });
    if (url.pathname === '/api/history' && req.method === 'GET') {
      let lines = [];
      try { lines = fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n').slice(-200).filter(Boolean).map(l => JSON.parse(l)); } catch {}
      return json(res, 200, lines);
    }
    if (url.pathname === '/api/rx' && req.method === 'POST') {
      const b = await readBody(req);
      if (b.device) startRx(String(b.device)); else stopRx();
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/tx' && req.method === 'POST') return json(res, 200, await transmit(await readBody(req)));
    if (url.pathname === '/api/loopback' && req.method === 'POST') return json(res, 200, await loopbackCheck(await readBody(req)));

    // static files
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.join(PUBLIC, path.normalize(rel));
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    json(res, 400, { error: e.message });
  }
});

if (!fs.existsSync(RG)) {
  console.error(`Missing ${RG}. Run ./start.sh (it builds the decoder) or: make -C native`);
  process.exit(1);
}
server.listen(PORT, HOST, () => console.log(`RattleChat: http://localhost:${PORT}  (sox: ${SOX})`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopRx(); process.exit(0); });
