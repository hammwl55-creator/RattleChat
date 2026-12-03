// End-to-end test of the browser version in real (headless) Chrome, with Chrome's fake
// microphone playing a WAV made by the native encoder. No real audio devices are used and
// all sound output is muted.   node tests/browser.mjs [port=8801] [screenshot-dir]
// From a subfolder, as on GitHub Pages (after tools/build-site.sh):
//   node tests/browser.mjs 8811 --root _site --base /rattlechat/ --app app/
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, checkPort } from './cdp.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.argv[2] || 8801);
const opt = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const SHOTS = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : undefined;
const SERVE = [...(opt('--root') ? ['--root', opt('--root')] : []), ...(opt('--base') ? ['--base', opt('--base')] : [])];
const BASE = ('/' + (opt('--base') || '/') + '/').replace(/\/+/g, '/');
checkPort(PORT);
const URL_ = `http://localhost:${PORT}${BASE}${opt('--app') || ''}`;
let pass = 0, fail = 0;
const ok = (c, what, extra = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${what}${extra ? '  ' + extra : ''}`); };

// our own static server; make sure it really is ours that answers
const srv = spawn(process.execPath, [path.join(ROOT, 'tools/serve.mjs'), String(PORT), ...SERVE], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((res, rej) => { srv.stdout.once('data', res); srv.once('exit', c => rej(new Error('server exited ' + c))); });
const owner = execFileSync('lsof', ['-tiTCP:' + PORT, '-sTCP:LISTEN']).toString().trim();
for (const sig of ['SIGINT', 'SIGTERM', 'SIGALRM', 'exit']) process.on(sig, () => { srv.kill(); if (sig !== 'exit') process.exit(1); });
if (owner !== String(srv.pid)) { srv.kill(); throw new Error(`port ${PORT} is held by PID ${owner}, not our server`); }

// fake microphone: 2 s silence, a frame from the native encoder, 3 s silence (Chrome loops it)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rattlechat-wav-'));
const MSG = 'FAKE MIC de N6PPP: Ünïcødé ✓';
const frame = execFileSync(path.join(ROOT, 'legacy/bin/rg'), ['encode', '--rate', '48000', '--call', 'N6PPP', '--carrier', '1500', '--noise', '3', '--out', '-'], { input: MSG, stdio: ['pipe', 'pipe', 'ignore'] });
const pcm = frame.subarray(44), pad = Buffer.alloc(48000 * 2 * 2), tail = Buffer.alloc(48000 * 2 * 3);
const data = Buffer.concat([pad, pcm, tail]);
const hdr = Buffer.alloc(44);
hdr.write('RIFF', 0); hdr.writeUInt32LE(36 + data.length, 4); hdr.write('WAVEfmt ', 8); hdr.writeUInt32LE(16, 16); hdr.writeUInt16LE(1, 20); hdr.writeUInt16LE(1, 22);
hdr.writeUInt32LE(48000, 24); hdr.writeUInt32LE(96000, 28); hdr.writeUInt16LE(2, 32); hdr.writeUInt16LE(16, 34); hdr.write('data', 36); hdr.writeUInt32LE(data.length, 40);
const wav = path.join(tmp, 'mic.wav');
fs.writeFileSync(wav, Buffer.concat([hdr, data]));

const b = await launch({ flags: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`, '--mute-audio', '--autoplay-policy=no-user-gesture-required',
  '--disable-features=AudioServiceOutOfProcess'] }); // lets the fake mic read the WAV; test-only
try {
  await b.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const external = [];
  b.on(j => { if (j.method === 'Network.requestWillBeSent' && !j.params.request.url.startsWith(URL_) && !j.params.request.url.startsWith('data:')) external.push(j.params.request.url); });
  await b.send('Page.navigate', { url: URL_ });
  ok(await b.waitFor(`document.getElementById('connPill').textContent === 'Engine'`), 'modem engine (WASM worker) loads');
  ok(await b.js(`getComputedStyle(document.querySelector('.wordmark')).color`) === 'rgb(180, 77, 255)', 'locked theme applied (wordmark #B44DFF)');

  // loopback inside the engine
  await b.js(`(() => { const c = document.getElementById('callIn'); c.value = 'n6ppp'; c.dispatchEvent(new Event('input')); })()`);
  await b.js(`document.getElementById('loopBtn').click()`);
  const loop = await b.waitFor(`(t => t.includes('8k') ? t : '')(document.getElementById('testResult').textContent)`);
  ok(loop && (loop.match(/✓/g) || []).length === 2, 'loopback test 48k + 8k', loop);

  // listen on the fake microphone; the native-encoded frame must decode
  await b.js(`document.getElementById('listenBtn').click()`);
  ok(await b.waitFor(`document.getElementById('rxPill').classList.contains('on')`), 'listening starts', await b.js(`document.getElementById('rxPill').textContent`));
  ok(await b.waitFor(`/dBFS rms/.test(document.getElementById('meterText').textContent)`), 'level meter + spectrum running', await b.js(`document.getElementById('meterText').textContent`));
  const got = await b.waitFor(`(e => e ? e.innerText : '')(document.querySelector('#log .entry.message'))`, 20000);
  ok(got && got.includes(MSG) && got.includes('N6PPP') && /mode 16/.test(got), 'fake mic frame decoded', JSON.stringify(got));
  const wfPainted = await b.js(`(() => { const c = document.getElementById('wf').getContext('2d').getImageData(0, 0, 800, 200).data; let hot = 0; for (let i = 0; i < c.length; i += 4) if (c[i] > 60 || c[i + 2] > 60) hot++; return hot; })()`);
  ok(wfPainted > 500, 'waterfall shows the signal', `${wfPainted} lit pixels`);
  if (SHOTS) await b.shot(path.join(SHOTS, 'web-listening.png'));

  // transmit a ping (audio muted)
  await b.js(`document.getElementById('msgIn').value = ''; document.getElementById('msgIn').dispatchEvent(new Event('input')); document.getElementById('txBtn').click()`);
  ok(await b.waitFor(`document.getElementById('txPill').classList.contains('tx-on')`, 5000, 50), 'TX lamp on while transmitting');
  ok(await b.waitFor(`!document.getElementById('txPill').classList.contains('tx-on')`, 15000), 'TX finishes');
  ok(await b.js(`!!document.querySelector('#log .entry.tx')`), 'sent frame logged');

  // wake lock option + settings persistence
  await b.js(`(() => { const w = document.getElementById('wakeChk'); w.click(); })()`);
  await sleep(500);
  ok(await b.js(`localStorage.getItem('rg.wake')`) === 'true' && await b.js(`localStorage.getItem('rg.call')`) === '"N6PPP"', 'wake lock + callsign saved',
    `status: ${await b.js(`document.getElementById('statusLine').textContent`)}`);

  // installable PWA, service worker, then offline with the server gone
  const man = await b.send('Page.getAppManifest');
  ok(man.result && !man.result.errors?.length && /RattleChat/.test(man.result.data || ''), 'manifest parses', JSON.stringify(man.result?.errors || []));
  const inst = await b.send('Page.getInstallabilityErrors');
  ok(inst.result && inst.result.installabilityErrors.length === 0, 'installable', JSON.stringify(inst.result?.installabilityErrors));
  ok(await b.waitFor(`Promise.race([navigator.serviceWorker.ready.then(r => !!r.active), new Promise(r => setTimeout(() => r(false), 1000))])`), 'service worker active');
  const scope = await b.js(`navigator.serviceWorker.ready.then(r => r.scope)`);
  ok(scope === URL_, 'service worker scope is the app folder', scope);
  await b.waitFor(`caches.keys().then(k => k.some(n => n.startsWith('rattlechat-')))`);
  await b.js(`document.getElementById('listenBtn').click()`); // stop listening before reload
  srv.kill(); await sleep(300);
  await b.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await b.send('Page.reload', { ignoreCache: false });
  ok(await b.waitFor(`document.getElementById('connPill').textContent === 'Engine'`, 15000), 'works offline (server stopped, network off)');
  await b.js(`document.getElementById('loopBtn').click()`);
  const loop2 = await b.waitFor(`(t => t.includes('8k') ? t : '')(document.getElementById('testResult').textContent)`);
  ok(loop2 && (loop2.match(/✓/g) || []).length === 2, 'loopback offline', loop2);
  ok(external.length === 0, 'no requests outside the app', external.join(' '));
  ok(b.errors.length === 0, 'no page errors', b.errors.join(' | '));
} finally {
  await b.close();
  srv.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`browser (${URL_}): ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
