// Minimal Chrome DevTools Protocol driver for RattleChat's browser tests (Node 22+, no deps).
// Always uses a throwaway Chrome profile, so your own Chrome profile, permissions and settings are untouched.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function checkPort(port) {
  if (Number(port) === 8765) throw new Error('refusing to test against port 8765 (the legacy RattleChat server runs there)');
}

export async function launch({ flags = [], debugPort = 9345 } = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'rattlechat-test-'));
  const chrome = spawn(CHROME, ['--headless=new', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`, ...flags, 'about:blank'], { stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 80 && !targets; i++) { try { targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json(); } catch { await sleep(250); } }
  if (!targets) throw new Error('Chrome did not start');
  const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map(), errors = [], consoleLines = [], listeners = [];
  ws.onmessage = m => {
    const j = JSON.parse(m.data);
    if (j.id && pending.has(j.id)) { pending.get(j.id)(j); pending.delete(j.id); }
    if (j.method === 'Runtime.exceptionThrown') errors.push(j.params.exceptionDetails.exception?.description || j.params.exceptionDetails.text);
    if (j.method === 'Runtime.consoleAPICalled') {
      const line = j.params.args.map(a => a.value ?? a.description ?? '').join(' ');
      consoleLines.push(`${j.params.type}: ${line}`);
      if (j.params.type === 'error') errors.push(line);
    }
    for (const l of listeners) l(j);
  };
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const js = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'evaluate failed');
    return r.result?.result?.value;
  };
  const waitFor = async (expr, ms = 15000, every = 200) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = await js(expr).catch(() => undefined); if (v) return v; await sleep(every); }
    return undefined;
  };
  const shot = async file => { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(s.result.data, 'base64')); };
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  return {
    send, js, waitFor, shot, errors, consoleLines, on: f => listeners.push(f),
    async close() { try { ws.close(); } catch {} chrome.kill(); await sleep(300); fs.rmSync(profile, { recursive: true, force: true }); },
  };
}
