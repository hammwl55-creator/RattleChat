# RattleChat

*COFDM text over audio.*

RattleChat sends and receives [Rattlegram](https://github.com/aicodix/rattlegram)-compatible
COFDM text messages (up to 170 bytes, about 1 s on air) with any audio input and output: a mic
and speaker, a USB radio interface, or a virtual cable.

It now runs **entirely in the browser**: the official Rattlegram modem code is compiled to
WebAssembly, and audio goes through the browser's own microphone and speaker APIs. No Node,
sox, Homebrew or installer is needed to use it, and it installs as an app that works offline.

| Folder | What |
|---|---|
| `web/` | **the browser app** (static files, ready to serve, WASM included) |
| `legacy/` | the original macOS version (Node + sox), kept working until the browser app replaces it |
| `native/` | the shared C++ modem wrapper, built two ways: `legacy/bin/rg` (macOS CLI) and `web/wasm/` (WebAssembly) |
| `tests/` | equivalence, browser and over-the-air tests |
| `tools/` | `serve.mjs` (local web server), `build-web.sh` (rebuild the WASM) |

**Credits.** The modem code (encoder/decoder DSP) comes from
[aicodix/rattlegram](https://github.com/aicodix/rattlegram) by Ahmet Inan, under the 0BSD license.
RattleChat is compatible with Rattlegram but is not affiliated with or endorsed by the Rattlegram project.

**License.** RattleChat's own code is under the MIT license (see [`LICENSE`](LICENSE)), © 2026 TheBeardedHamm.
The Rattlegram modem code keeps its 0BSD license and the bundled fonts keep the SIL Open Font License.

## Installing the browser version

Browsers only allow the microphone, offline mode and *Install app* on a page served over
**HTTPS** or from **`localhost`**. Opening `index.html` straight from disk won't work. So the
`web/` folder must be served once, by a hosting site or a local server. After it's installed
as an app it opens and runs offline.

**Supported:** Chrome or Edge on Windows, Linux and macOS, and Chrome on Android.

### Mac

1. In Terminal, in this folder: `./start-web.sh`. This needs Node, which is already installed
   on this Mac. Without Node: `cd web && python3 -m http.server 8801`.
2. Chrome opens **http://localhost:8801**. Click **Start listening** and allow the microphone.
3. To install it as an app, use the install icon at the right end of Chrome's address bar
   (or ⋮ → *Cast, save and share* → *Install page as app…*). RattleChat then has its own
   window, Dock icon and Launchpad entry, and works offline.

### Windows

1. Copy the RattleChat folder (or just its `web` folder) to the PC.
2. Open a terminal in the `web` folder and run `python -m http.server 8801` (Python from
   python.org or the Microsoft Store). With Node installed, `node tools/serve.mjs` in the
   RattleChat folder does the same.
3. Open **http://localhost:8801** in Chrome or Edge, allow the microphone, then use
   *Install* in the address bar (Edge: ⋯ → *Apps* → *Install this site as an app*).

### Linux

Same as Windows: `cd web && python3 -m http.server 8801`, then open http://localhost:8801 in
Chrome or Chromium and install it from the address bar. On PipeWire/PulseAudio, pick the
radio interface in RattleChat's device lists, or in `pavucontrol` for the browser.

### Android (Chrome)

The phone needs to load the page once over HTTPS, or from `localhost` through a USB cable:

- **USB from a computer** (no hosting): enable USB debugging on the phone, plug it in, run
  `adb reverse tcp:8801 tcp:8801` on the computer while `./start-web.sh` (or any server on
  8801) runs, then open **http://localhost:8801** in Chrome on the phone and choose ⋮ →
  *Add to Home screen* → *Install*. Afterwards it runs offline without the cable.
- **HTTPS hosting** (for example GitHub Pages, see below): open the address in Chrome, then ⋮ → *Install app*.

On Android, turn on **Controls → Keep screen awake while listening**, because Android may stop
the microphone when the screen turns off. See the platform notes below.

### Platform notes

| | Works | Limits |
|---|---|---|
| Chrome / Edge on Windows, Linux, macOS | everything, including output device choice and app install | none known |
| Chrome on Android | receive, transmit, tests, app install, offline, keep-screen-awake | **No output device choice**: Android routes the sound itself (speaker, USB or Bluetooth). **Receiving stops when the screen is off or RattleChat is in the background**, so use *Keep screen awake while listening* and keep it in front. Bluetooth headsets switch to low-quality call audio. Some phones still process the mic despite RattleChat turning that off. |
| Firefox (desktop) | receive, transmit, tests should work (untested) | Can't be installed as an app. Output device choice only on recent versions. If the mic runs at a rate the modem can't use, RattleChat falls back to the device's own rate. |
| Safari (macOS, iPhone, iPad) | receive, transmit, tests and install expected to work (untested) | No output device choice: it plays through the system output. On macOS, *File → Add to Dock* installs it; on iPhone and iPad, *Share → Add to Home Screen*. iOS stops the microphone when RattleChat is in the background. |

### Tested with

Verified by hand (2026-12-02, tag `browser-v1`):

| Setup | Verified |
|---|---|
| Mac, Chrome, installed as an app | receive, send, install |
| Pixel 8 Pro, Chrome | receive, send, install, offline, keep screen awake |
| Rattlegram Android app (Pixel 8 Pro) ↔ RattleChat on the Mac | both directions, over the air |
| Rattlegram on an iPad Pro ↔ RattleChat on the Mac | both directions, over the air |

Expected to work, but **not yet tested**: Edge, Windows, Linux, Firefox, Safari, iPhone.

The automated tests (`tests/`, see *How it's built*) also pass on the Mac.

Device names appear only after microphone permission has been granted. Click **↻ Devices**
or **Start listening** once.

## Using it

- **Input / Output**: pick devices. RX starts with *Start listening* and is remembered.
  RX is continuous, and frames decode automatically (sync → message) with no record button.
  The browser's echo cancelling, noise suppression and auto gain are switched off, because
  the modem needs the raw signal.
- **Keep screen awake while listening**: holds a screen wake lock while RX runs (Screen Wake
  Lock API). Off by default. It's mainly for phones.
- **Carrier**: 1000–3000 Hz in 50 Hz steps (default 1500, as on the phone). The signal
  occupies carrier ± 800 Hz, marked by the band-edge lines on the spectrum. Keep within an SSB
  passband: 1500 is the usual choice.
- **Leader noise (VOX)**: noise symbols sent before the frame so VOX or AGC can settle
  (Rattlegram's "noise" setting; default 1 s).
- **Fancy header**: draws your callsign in the receiver's waterfall.
- **Message**: ≤85 bytes → mode 16, ≤128 → mode 15, ≤170 → mode 14. An empty message sends a ping.
- **Log columns**: mode, detected carrier, the decoder's Es/N0 estimate, and bit flips corrected
  by the polar code. Even a perfect digital loopback reads about 10–11 dB at 48 kHz; that's
  the encoder's PAPR clipping, not your path. Frames heard while you were transmitting get a
  dotted edge and are marked *heard during own TX*.
- **Loopback test**: encode → decode inside the modem engine at 48 k and 8 k, with no audio devices.
- **Over-the-air test**: transmits a short test frame to the selected output. With a virtual
  cable as both output and input, or a speaker next to the mic, it should come back into the log.
- **Engine lamp** (top bar): the WebAssembly modem is loaded. *Engine failed* means the
  browser couldn't start it.

History (last 300 entries) and settings are kept in the browser (`localStorage`), per browser and per address.

## On a radio

Output → radio interface's playback device and input → its capture device. TX audio is
played at a fixed −6 dBFS peak; set drive with the interface or radio's input gain
(no ALC action, as for FT8). RattleChat doesn't key PTT: use VOX, with the leader-noise
setting giving VOX time to key up, or key it yourself.

## How it's built

- `native/rc_core.hh`: the RattleChat modem wrapper (encode, 20 ms-chunk decoder, level meter,
  200-band spectrum) around the unmodified Rattlegram `encoder.hh` / `decoder.hh`, plus a
  build-time patch (`native/build/decoder_snr.hh`) that only adds the Es/N0 accumulator.
- `native/rg.cc` → `legacy/bin/rg` (macOS CLI); `native/wasm.cc` → `web/wasm/rattlechat.{js,wasm}`.
  The two builds share the same source. `tests/equiv.mjs` checks they agree: encoded audio within
  1 LSB, identical decoded frames.
- In the browser: `audio-worklet.js` turns the microphone into 16-bit 20 ms chunks and hands them
  straight to `modem-worker.js`, a Web Worker running the WASM modem. The page (`app.js`) only
  draws and plays. TX is encoded in the worker and played with Web Audio on the chosen output
  (`AudioContext.setSinkId`). Both run at 48 kHz, and the browser resamples to and from the device.
- `sw.js` caches every file for offline use. `tools/build-web.sh` rebuilds the WASM and bumps
  the cache version, so installed apps update on their next launch.

The modem only *builds* with Emscripten (`brew install emscripten`). Users never need it,
because `web/wasm/` is committed.

```
tools/build-web.sh            # rebuild web/wasm + service-worker version
node tests/equiv.mjs          # WASM vs native CLI
node tests/browser.mjs        # headless Chrome, fake mic: loopback, RX decode, TX, PWA, offline
node tests/ota.mjs 8801 "BlackHole 16ch"   # real devices, through a virtual cable
node tests/site.mjs            # the GitHub Pages site (guide + app), at / and from a subfolder
```

The tests run their own server (default port 8801, never 8765) and a throwaway Chrome profile.

## Web site (GitHub Pages)

`site/` is a landing page and step-by-step install guide for non-developers (every platform, radio
use, tested-with, troubleshooting). `tools/build-site.sh` assembles it with an exact copy of `web/` into
`_site/` (not committed): the guide at `/`, the app at `/app/`. Every path is relative, so it works at
`https://USER.github.io/REPO/` as well as on localhost. `.github/workflows/pages.yml` builds and
publishes it on each push to `main`, once Pages is turned on (Settings → Pages → Source: *GitHub Actions*).

```
tools/build-site.sh && node tools/serve.mjs 8811 --root _site --base /rattlechat/
                              # preview as GitHub Pages would serve it: http://localhost:8811/rattlechat/
node tests/site.mjs           # guide + app, at / and at /rattlechat/ (port 8811)
node tests/browser.mjs 8811 --root _site --base /rattlechat/ --app app/   # full app test from the subfolder
```

## Legacy macOS version (Node + sox)

Still here, unchanged in behaviour, until the browser version has replaced it:

```
brew install sox
legacy/start.sh        # or ./start.sh — builds legacy/bin/rg, serves http://localhost:8765
```

Command line:

```
echo "hello" | legacy/bin/rg encode --call N0CALL --carrier 1500 --noise 6 --out hello.wav
legacy/bin/rg decode-wav hello.wav
sox -q -t coreaudio "BlackHole 2ch" -t raw -r 48000 -e signed -b 16 -c 1 - | legacy/bin/rg decode --spectrum
```

## Which aicodix code is used, and why

`aicodix/modem` is a different OFDM *data* modem and is **not** on-air compatible with
Rattlegram, so RattleChat uses the official Rattlegram app's C++ core (same author):
modes 14/15/16, pings, base-37 callsigns, the 1600 Hz-wide signal and the carrier setting all
match the Android app. Exact upstream commits are pinned in `vendor.lock`.

Fonts (Saira, Inter, JetBrains Mono; SIL Open Font License, see `web/fonts/*-OFL.txt`) are
bundled, so nothing loads from the internet.
