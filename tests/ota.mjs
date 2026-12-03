// Over-the-air test with REAL audio devices: transmit out of one device and decode what
// comes back in on another, through the browser's own audio path (setSinkId + getUserMedia).
// Default: BlackHole 16ch → BlackHole 16ch (a virtual cable, nothing audible).
//   node tests/ota.mjs [port=8801] [device-substring="BlackHole 16ch"]
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, checkPort } from './cdp.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.argv[2] || 8801);
const DEV = process.argv[3] || 'BlackHole 16ch';
checkPort(PORT);
const srv = spawn(process.execPath, [path.join(ROOT, 'tools/serve.mjs'), String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
for (const sig of ['SIGINT', 'SIGTERM', 'SIGALRM', 'exit']) process.on(sig, () => { srv.kill(); if (sig !== 'exit') process.exit(1); });
await new Promise((res, rej) => { srv.stdout.once('data', res); srv.once('exit', c => rej(new Error('server exited ' + c))); });
const owner = execFileSync('lsof', ['-tiTCP:' + PORT, '-sTCP:LISTEN']).toString().trim();
if (owner !== String(srv.pid)) throw new Error(`port ${PORT} is held by PID ${owner}, not our server`);

const b = await launch({ flags: ['--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'], debugPort: 9346 });
let code = 1;
try {
  await b.send('Page.navigate', { url: `http://localhost:${PORT}/` });
  await b.waitFor(`document.getElementById('connPill').textContent === 'Engine'`);
  await b.js(`document.getElementById('refreshBtn').click()`);
  await sleep(1500);
  const pick = await b.js(`(() => {
    const want = ${JSON.stringify(DEV)}, r = {};
    for (const id of ['inputSel', 'outputSel']) {
      const s = document.getElementById(id), o = [...s.options].find(o => o.textContent.includes(want));
      r[id] = [...s.options].map(o => o.textContent);
      if (o) { s.value = o.value; s.dispatchEvent(new Event('change')); r[id + 'Picked'] = o.textContent; }
    }
    const c = document.getElementById('callIn'); c.value = 'N6PPP'; c.dispatchEvent(new Event('input'));
    return r; })()`);
  console.log('inputs:', pick.inputSel.join(' | '));
  console.log('outputs:', pick.outputSel.join(' | '));
  if (!pick.inputSelPicked || !pick.outputSelPicked) throw new Error(`no "${DEV}" in the device lists`);
  await b.js(`document.getElementById('listenBtn').click()`);
  await b.waitFor(`document.getElementById('rxPill').classList.contains('on')`);
  console.log('listening:', await b.js(`document.getElementById('rxPill').textContent + ' · ' + document.getElementById('statusLine').textContent`));
  await sleep(500);
  await b.js(`document.getElementById('otaBtn').click()`);
  const got = await b.waitFor(`(e => e ? e.innerText : '')(document.querySelector('#log .entry.message'))`, 20000);
  console.log('decoded:', JSON.stringify(got));
  const okay = !!got && /OTA TEST \d\d:\d\d:\d\dZ/.test(got) && got.includes('N6PPP');
  console.log(okay ? 'ok   over-the-air via ' + DEV : 'FAIL over-the-air via ' + DEV, b.errors.length ? 'errors: ' + b.errors.join(' | ') : '');
  code = okay && !b.errors.length ? 0 : 1;
  await b.js(`document.getElementById('listenBtn').click()`);
} finally {
  await b.close();
  srv.kill();
}
process.exit(code);
