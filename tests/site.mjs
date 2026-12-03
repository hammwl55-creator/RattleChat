// Tests the GitHub Pages site (install guide + app) in headless Chrome, served both at the
// root of localhost and from a subfolder the way GitHub Pages serves a repo (/REPO/).
//   node tests/site.mjs [port=8811] [screenshot-dir]
// Builds _site/ first (tools/build-site.sh). Never uses 8765 or 8801.
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, checkPort } from './cdp.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.argv[2] || 8811);
const SHOTS = process.argv[3];
checkPort(PORT);
if (PORT === 8801) throw new Error('use a port other than 8801 (start-web.sh uses it)');
let pass = 0, fail = 0;
const ok = (c, what, extra = '') => { c ? pass++ : fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${what}${extra ? '  ' + extra : ''}`); };

execFileSync('sh', [path.join(ROOT, 'tools/build-site.sh')], { stdio: 'inherit' });

async function serve(base) {
  const srv = spawn(process.execPath, [path.join(ROOT, 'tools/serve.mjs'), String(PORT), '--root', '_site', '--base', base], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((res, rej) => { srv.stdout.once('data', res); srv.once('exit', c => rej(new Error('server exited ' + c))); });
  const owner = execFileSync('lsof', ['-tiTCP:' + PORT, '-sTCP:LISTEN']).toString().trim();
  if (owner !== String(srv.pid)) { srv.kill(); throw new Error(`port ${PORT} is held by PID ${owner}, not our server`); }
  return srv;
}

let srv;
for (const sig of ['SIGINT', 'SIGTERM', 'exit']) process.on(sig, () => { srv?.kill(); if (sig !== 'exit') process.exit(1); });

for (const base of ['/', '/rattlechat/']) {
  console.log(`--- site at http://localhost:${PORT}${base}`);
  srv = await serve(base);
  const SITE = `http://localhost:${PORT}${base}`;
  const b = await launch({ debugPort: 9347, flags: ['--mute-audio'] });
  try {
    const external = [], missing = [];
    b.on(j => {
      if (j.method === 'Network.requestWillBeSent' && !j.params.request.url.startsWith(SITE) && !j.params.request.url.startsWith('data:')) external.push(j.params.request.url);
      if (j.method === 'Network.responseReceived' && j.params.response.status >= 400) missing.push(`${j.params.response.status} ${j.params.response.url}`);
    });
    await b.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await b.send('Page.navigate', { url: SITE });
    ok(await b.waitFor(`document.readyState === 'complete' && document.title.includes('RattleChat')`), 'guide page loads');
    await b.waitFor(`document.fonts.ready.then(() => true)`);
    ok(await b.js(`getComputedStyle(document.querySelector('.wordmark')).color`) === 'rgb(180, 77, 255)', 'wordmark neon purple #B44DFF');
    ok(await b.js(`getComputedStyle(document.body).backgroundColor`) === 'rgb(0, 0, 0)', 'black page');
    ok(await b.js(`[...document.querySelectorAll('.panel')].every(p => getComputedStyle(p).backgroundImage.includes('linear-gradient') && getComputedStyle(p).backgroundColor === 'rgb(19, 19, 19)')`), 'carbon fiber panels');
    ok(await b.js(`document.fonts.check('700 28px Saira') && document.fonts.check('400 15px Inter') && [...document.fonts].some(f => f.family.includes('Saira') && f.status === 'loaded')`), 'Saira + Inter loaded from local files');
    ok(await b.js(`getComputedStyle(document.querySelector('h2')).fontFamily.startsWith('Saira')`), 'headings in Saira');
    // content
    const ids = await b.js(`['mac','windows','linux','android','ios','radio','tested','help','credits'].filter(id => !document.getElementById(id))`);
    ok(ids.length === 0, 'all sections present', ids.join(','));
    ok(await b.js(`[...document.querySelectorAll('#ios .steps li')].some(l => /Share/.test(l.textContent) && /Add to Home Screen/.test(l.textContent))`), 'iPad/iPhone: Share → Add to Home Screen');
    ok(await b.js(`/Add to Dock/.test(document.getElementById('mac').textContent) && /Install app/.test(document.getElementById('android').textContent)`), 'Safari Add to Dock + Android Install app');
    const untested = await b.js(`[...document.querySelectorAll('#tested tbody tr')].filter(r => r.textContent.includes('Expected to work, not yet tested')).map(r => r.cells[0].textContent)`);
    ok(JSON.stringify(untested) === JSON.stringify(['Microsoft Edge', 'Windows', 'Linux', 'Firefox', 'Safari', 'iPhone']), 'untested rows labeled', untested.join(', '));
    ok(await b.js(`[...document.querySelectorAll('#tested tbody tr')].filter(r => r.querySelector('.badge.ok')).length`) === 4, 'four tested rows, as in the README');
    ok(await b.js(`/0BSD/.test(document.getElementById('credits').textContent) && /not affiliated/.test(document.getElementById('credits').textContent)`), 'credit + 0BSD + not affiliated');
    // every in-page anchor exists, every relative link answers 200
    const badAnchors = await b.js(`[...document.querySelectorAll('a[href^="#"]')].map(a => a.getAttribute('href')).filter(h => !document.querySelector(h))`);
    ok(badAnchors.length === 0, 'in-page links resolve', badAnchors.join(' '));
    const links = await b.js(`Promise.all([...new Set([...document.querySelectorAll('a[href], link[href]')].map(a => a.href).filter(h => h.startsWith(location.origin)).map(h => h.split('#')[0]))].map(h => fetch(h).then(r => r.status + ' ' + h)))`);
    ok(links.every(l => l.startsWith('200')), `local links answer 200 (${links.length})`, links.filter(l => !l.startsWith('200')).join(' '));
    // phone width: nothing runs off the screen
    await b.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await sleep(300);
    const over = await b.js(`document.documentElement.scrollWidth - innerWidth`);
    ok(over <= 0, 'fits a phone screen (390px)', `overflow ${over}px`);
    if (SHOTS) {
      await b.shot(path.join(SHOTS, `guide-phone${base === '/' ? '' : '-sub'}.png`));
      await b.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
      await sleep(300); await b.shot(path.join(SHOTS, `guide-desktop${base === '/' ? '' : '-sub'}.png`));
    }
    await b.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

    // the "Open RattleChat" button opens the app, in the app/ subfolder
    await b.js(`document.querySelector('.intro .btn.primary').click()`);
    ok(await b.waitFor(`location.href === '${SITE}app/' && document.getElementById('connPill')?.textContent === 'Engine'`), 'Open RattleChat → app loads its modem engine', await b.js('location.href'));
    // a new user (fresh profile) starts with an empty callsign, not anyone's real call
    const call0 = await b.js(`({ v: document.getElementById('callIn').value, ph: document.getElementById('callIn').placeholder, saved: localStorage.getItem('rg.call') })`);
    ok(call0.v === '' && call0.ph === 'N0CALL' && call0.saved === null, 'new user: empty callsign field', JSON.stringify(call0));
    await b.js(`document.getElementById('loopBtn').click()`);
    const loop = await b.waitFor(`(t => t.includes('8k') ? t : '')(document.getElementById('testResult').textContent)`);
    ok(loop && (loop.match(/✓/g) || []).length === 2, 'loopback in the app', loop);
    const scope = await b.waitFor(`Promise.race([navigator.serviceWorker.ready.then(r => r.active && r.scope), new Promise(r => setTimeout(() => r(''), 1000))])`);
    ok(scope === `${SITE}app/`, 'service worker scope = app folder', scope);
    const inst = await b.send('Page.getInstallabilityErrors');
    ok(inst.result && inst.result.installabilityErrors.length === 0, 'app installable from here', JSON.stringify(inst.result?.installabilityErrors));
    const man = await b.send('Page.getAppManifest');
    ok(man.result?.url === `${SITE}app/manifest.webmanifest`, 'manifest found in the app folder', man.result?.url);
    await b.waitFor(`caches.keys().then(k => k.some(n => n.startsWith('rattlechat-')))`);

    // offline, server gone: the app still opens
    srv.kill(); await sleep(300);
    await b.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await b.send('Page.reload', { ignoreCache: false });
    ok(await b.waitFor(`document.getElementById('connPill').textContent === 'Engine'`, 15000), 'app works offline from this address');
    ok(external.length === 0, 'nothing loaded from the internet', external.join(' '));
    ok(missing.length === 0, 'no missing files', missing.join(' '));
    ok(b.errors.length === 0, 'no page errors', b.errors.join(' | '));
  } finally {
    await b.close();
    srv.kill();
  }
}
console.log(`site: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
