// RattleChat modem worker: runs the WebAssembly Rattlegram core off the UI thread.
// Receives 20 ms PCM chunks straight from the audio worklet over a MessagePort and posts
// decoder events (the same JSON as the native `rg decode`) back to the page.
import { loadModem } from './modem-core.js';

let modem = null, rx = null, rxPort = null;
const ready = loadModem().then(m => { modem = m; postMessage({ type: 'engine', ok: true }); },
  e => postMessage({ type: 'engine', ok: false, error: String(e && e.message || e) }));

function stopRx() {
  if (rxPort) { rxPort.onmessage = null; rxPort.close(); rxPort = null; }
  if (rx) { rx.free(); rx = null; }
}

function loopback(o) {
  const results = [];
  for (const rate of [48000, 8000]) {
    const pcm = modem.encode({ ...o, rate });
    const evs = modem.decodeAll(pcm, rate);
    const msg = evs.find(e => e.type === 'message' || e.type === 'ping');
    const call = String(o.call).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 9);
    const ok = !!msg && msg.call === call && (msg.type === 'ping' ? o.text === '' : msg.text === o.text);
    results.push({ rate, ok, sent: o.text, got: msg ? msg.text ?? '(ping)' : null, call: msg?.call, mode: msg?.mode, snr: msg?.snr, flips: msg?.flips, carrier: msg?.cfo });
  }
  return { ok: results.every(r => r.ok), results };
}

onmessage = async e => {
  const { cmd, id } = e.data;
  try {
    await ready;
    if (!modem) throw new Error('modem engine failed to load');
    if (cmd === 'rx-start') {
      stopRx();
      rx = modem.createRx(e.data.rate, { spectrum: true, levels: true });
      rxPort = e.data.port;
      rxPort.onmessage = m => {
        if (!rx) return;
        const chunk = m.data;
        if (chunk.length !== rx.chunk) return;
        for (const ev of rx.feed(chunk)) postMessage({ type: 'rx', ev });
      };
      return postMessage({ type: 'reply', id, ok: true, chunk: rx.chunk });
    }
    if (cmd === 'rx-stop') { stopRx(); return postMessage({ type: 'reply', id, ok: true }); }
    if (cmd === 'encode') {
      const pcm = modem.encode(e.data.opts);
      return postMessage({ type: 'reply', id, ok: true, pcm }, [pcm.buffer]);
    }
    if (cmd === 'loopback') return postMessage({ type: 'reply', id, ok: true, result: loopback(e.data.opts) });
    throw new Error('unknown command ' + cmd);
  } catch (err) {
    postMessage({ type: 'reply', id, ok: false, error: String(err && err.message || err) });
  }
};
