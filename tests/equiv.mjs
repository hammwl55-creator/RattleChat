// Equivalence test: the WASM build (web/wasm) must match the native CLI (legacy/bin/rg).
// Both are built with -ffast-math by different compilers, so floats may round differently:
// encoded PCM may differ by at most 1 LSB on a few samples, level/spectrum readouts by at
// most 0.1 dB / 1 dB; decoded frames (call, mode, text, flips) must be identical.
//   node tests/equiv.mjs
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { loadModem } from '../web/modem-core.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RG = path.join(ROOT, 'legacy/bin/rg');
const m = await loadModem();
let pass = 0, fail = 0;
const ok = (cond, what) => { cond ? pass++ : (fail++, console.log('FAIL', what)); };

function rgEncode({ rate, call, text, carrier, noise, fancy }) {
  const args = ['encode', '--rate', rate, '--call', call, '--carrier', carrier, '--noise', noise, '--out', '-'];
  if (fancy) args.push('--fancy');
  const wav = execFileSync(RG, args.map(String), { input: Buffer.from(text, 'utf8'), stdio: ['pipe', 'pipe', 'ignore'] });
  return new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length));
}
const rgDecodeStream = (pcm, rate) => execFileSync(RG, ['decode', '--rate', String(rate), '--spectrum'], { input: Buffer.from(pcm.buffer), maxBuffer: 1 << 28 })
  .toString().split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(e => e.type !== 'ready');

// same event, allowing float rounding in readouts only
function close(e, f) {
  if (e.type !== f.type) return false;
  if (e.type === 'level') return Math.abs(e.rms - f.rms) <= 0.1 && Math.abs(e.peak - f.peak) <= 0.1 &&
    (e.spec || []).length === (f.spec || []).length && (e.spec || []).every((v, j) => Math.abs(v - f.spec[j]) <= 1);
  const strip = x => JSON.stringify({ ...x, snr: undefined, cfo: undefined });
  return strip(e) === strip(f) && Math.abs((e.snr ?? 0) - (f.snr ?? 0)) <= 0.2 && Math.abs((e.cfo ?? 0) - (f.cfo ?? 0)) <= 0.2;
}

const texts = ['', 'CQ CQ de N6PPP', 'Ünïcødé ✓ — 73 🙂', 'x'.repeat(85), 'y'.repeat(86), 'z'.repeat(128), 'w'.repeat(129), 'é'.repeat(85)];
for (const rate of [48000, 44100, 32000, 16000, 8000]) {
  for (const [i, text] of texts.entries()) {
    const o = { rate, call: 'n6ppp', text, carrier: [1000, 1500, 2050, 3000][i % 4], noise: [0, 1, 3, 6, 11, 22][i % 6], fancy: i % 3 === 1 };
    const a = rgEncode(o), b = m.encode(o);
    let maxd = 0, nd = 0;
    for (let k = 0; k < a.length; k++) { const d = Math.abs(a[k] - b[k]); if (d) { nd++; maxd = Math.max(maxd, d); } }
    ok(a.length === b.length && maxd <= 1 && nd <= a.length * 0.005, `encode ${rate} #${i}: len ${a.length}/${b.length}, ${nd} samples differ, max ${maxd}`);
    // decode the native PCM with both, with spectrum on, streamed in 20 ms chunks
    const pad = new Int16Array(a.length + rate); pad.set(a);
    const usable = pad.subarray(0, Math.floor(pad.length / (rate / 50)) * (rate / 50));
    const ev1 = rgDecodeStream(usable, rate);
    const rx = m.createRx(rate), ev2 = [];
    for (let k = 0; k < usable.length; k += rx.chunk) ev2.push(...rx.feed(usable.subarray(k, k + rx.chunk)));
    rx.free();
    ok(ev1.length === ev2.length && ev1.every((e, k) => close(e, ev2[k])), `stream events ${rate} #${i} (${ev1.length} vs ${ev2.length})`);
    const msg = ev2.find(e => e.type === 'message' || e.type === 'ping');
    ok(msg && msg.call === 'N6PPP' && (text ? msg.text === text : msg.type === 'ping'), `round trip ${rate} #${i}: ${JSON.stringify(msg)}`);
  }
}
// bad input is rejected the same way
for (const [o, re] of [[{ call: '---' }, /call sign/], [{ call: 'A', carrier: 900 }, /carrier/], [{ call: 'A', rate: 22050 }, /rate/], [{ call: 'A', text: 'x'.repeat(171) }, /170/]])
  try { m.encode(o); ok(false, 'should throw ' + re); } catch (e) { ok(re.test(e.message), e.message); }

console.log(`equiv: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
