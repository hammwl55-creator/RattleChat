// RattleChat modem: thin JS wrapper around wasm/rattlechat.wasm (native/wasm.cc).
// Used by modem-worker.js in the browser and by tests/*.mjs in Node.
import RattleChatCore from './wasm/rattlechat.js';

export const RATES = [8000, 16000, 32000, 44100, 48000];
const utf8 = new TextEncoder();

export async function loadModem(opts = {}) {
  const M = await RattleChatCore(opts);
  const c = name => M['_' + name];
  const cstr = s => { const b = utf8.encode(s + '\0'); const p = c('malloc')(b.length); M.HEAPU8.set(b, p); return p; };
  const lines = p => { const s = M.UTF8ToString(p); return s ? s.split('\n').filter(Boolean).map(l => JSON.parse(l)) : []; };

  // Encode one frame. Returns Int16Array of PCM at `rate`; throws on bad input.
  function encode({ rate = 48000, call, text = '', carrier = 1500, noise = 6, fancy = false }) {
    const msg = utf8.encode(text);
    const pm = c('malloc')(Math.max(1, msg.length)); M.HEAPU8.set(msg, pm);
    const pc = cstr(String(call || ''));
    const n = c('rc_encode')(rate, pc, carrier, noise, fancy ? 1 : 0, pm, msg.length);
    c('free')(pm); c('free')(pc);
    if (n < 0) throw new Error(M.UTF8ToString(c('rc_tx_error')()));
    const p = c('rc_tx_pcm')() >> 1;
    const out = M.HEAP16.slice(p, p + n);
    c('rc_tx_free')();
    return out;
  }

  // A decoder fed 20 ms chunks; feed() returns the events (same JSON as `rg decode`).
  function createRx(rate, { spectrum = true, levels = true } = {}) {
    const rx = c('rc_rx_new')(rate, spectrum ? 1 : 0, levels ? 1 : 0);
    if (!rx) throw new Error(`unsupported sample rate ${rate}`);
    const chunk = c('rc_rx_chunk')(rx);
    const buf = c('malloc')(chunk * 2);
    return {
      rate, chunk,
      feed(int16) { // length must be `chunk`
        M.HEAP16.set(int16, buf >> 1);
        return lines(c('rc_rx_feed')(rx, buf, int16.length));
      },
      free() { c('free')(buf); c('rc_rx_free')(rx); },
    };
  }

  // Decode a whole recording the way `rg decode-wav` does (levels off, 1 s of silence to flush).
  function decodeAll(pcm, rate) {
    const rx = createRx(rate, { spectrum: false, levels: false });
    const evs = [], chunk = new Int16Array(rx.chunk);
    for (let i = 0; i < pcm.length; i += rx.chunk) {
      chunk.fill(0); chunk.set(pcm.subarray(i, i + rx.chunk));
      evs.push(...rx.feed(chunk));
    }
    chunk.fill(0);
    for (let i = 0; i < 50; i++) evs.push(...rx.feed(chunk));
    rx.free();
    return evs;
  }

  return { encode, createRx, decodeAll };
}
