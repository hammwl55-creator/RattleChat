# RattleChat

*COFDM text over audio.*

RattleChat is a local macOS web app that sends and receives [Rattlegram](https://github.com/aicodix/rattlegram)-compatible
COFDM text messages (up to 170 bytes, about 1 s on air) on Apple Silicon macOS, using any
CoreAudio input/output: a mic and speaker, a USB radio interface, or BlackHole.

```
./start.sh            # builds if needed, serves http://localhost:8765 and opens it
```

**Credits.** The modem code (encoder/decoder DSP) comes from
[aicodix/rattlegram](https://github.com/aicodix/rattlegram) by Ahmet Inan, under the 0BSD license.
RattleChat is compatible with Rattlegram but is not affiliated with or endorsed by the Rattlegram project.

## Which aicodix code is used, and why

| Repo | What it is | Used for |
|---|---|---|
| `vendor/rattlegram` (`app/src/main/cpp`) | the C++ DSP core of the Rattlegram Android app | **the transceiver**: every TX and RX frame |
| `vendor/modem` (+ `vendor/code`, `vendor/dsp`) | aicodix's general OFDM *data* modem (QAM/PSK, 2400 Hz) | built and loopback-tested only |

`aicodix/modem` is **not** on-air compatible with Rattlegram: it uses different
frames, modulation and bandwidth, so a phone running Rattlegram can't decode it.
RattleChat therefore wraps the official Rattlegram encoder/decoder (same author)
in a small CLI, `bin/rg`. That keeps it bit-compatible with the Android app: modes 14/15/16,
pings, base-37 callsigns, the 1600 Hz-wide signal and the carrier setting.

`native/Makefile` generates `native/build/decoder_snr.hh`: upstream `decoder.hh`
plus a public Es/N0 accumulator for the SNR column. The build fails loudly if upstream
changes the three lines that patch hooks into. Nothing else is modified.

## Requirements (Homebrew)

```
brew install sox        # CoreAudio capture/playback (required)
brew install --cask blackhole-2ch   # optional: virtual cable for loopback / other apps
```

Also: Xcode Command Line Tools (`clang++`, `make`, `git`) and Node.js ≥ 18.
There are no npm packages and no Python. Fonts (Saira, Inter, JetBrains Mono; SIL Open Font
License, see `public/fonts/*-OFL.txt`) are bundled in `public/fonts/`, so the UI works offline.

**Microphone permission:** recording runs `sox` as a child of your terminal. If the
level meter stays at about −96 dBFS on a real input, allow your terminal app under
System Settings → Privacy & Security → Microphone, then restart it.

## Using it

- **Input / Output**: pick devices; RX starts with *Start listening* and is remembered.
  RX is continuous. Frames decode automatically (sync → message) with no record button.
- **Carrier**: 1000–3000 Hz in 50 Hz steps (default 1500, as on the phone). The signal
  occupies carrier ± 800 Hz (marked by the band-edge lines on the spectrum). Keep within an SSB passband: 1500
  is the usual choice.
- **Leader noise (VOX)**: noise symbols sent before the frame so VOX or AGC can settle
  (Rattlegram's "noise" setting; default 1 s).
- **Fancy header**: draws your callsign in the receiver's waterfall.
- **Message**: ≤85 bytes → mode 16, ≤128 → mode 15, ≤170 → mode 14. An empty message sends a ping.
- **Log columns**: mode, detected carrier, decoder Es/N0 estimate, and bit flips corrected by
  the polar code. Even a perfect digital loopback reads about 10–11 dB at 48 kHz; that's
  the encoder's PAPR clipping, not your path. Frames heard while you were transmitting get a
  dotted edge and are marked *heard during own TX*.
- **Loopback test**: encode → decode inside `bin/rg` at 48 k and 8 k, with no audio devices.
- **Over-the-air test**: transmits a short test frame to the selected output. With
  output = input = *BlackHole 2ch* it should come straight back into the log.

History is kept in the browser (`localStorage`) and appended to `logs/messages.jsonl`.

## On a radio

Output → radio interface's playback device and input → its capture device. TX audio is
played at a fixed −6 dBFS peak; set drive with the interface or radio's input gain
(no ALC action, as for FT8). RattleChat doesn't key PTT: use VOX, with the leader-noise
setting giving VOX time to key up, or key it yourself.

## Command line

```
echo "hello" | bin/rg encode --call N0CALL --carrier 1500 --noise 6 --out hello.wav
bin/rg decode-wav hello.wav
sox -q -t coreaudio "BlackHole 2ch" -t raw -r 48000 -e signed -b 16 -c 1 - | bin/rg decode --spectrum
```

`decode` prints one JSON object per line (`sync`, `message`, `ping`, `decode_fail`,
`preamble_fail`, `nope`, `level`).

## Layout

```
start.sh         build + launch
server.js        HTTP + SSE server, sox processes, TX/RX control (port 8765, localhost only)
public/          UI (index.html, app.js, style.css, fonts/)
native/rg.cc     CLI around the Rattlegram encoder/decoder
bin/rg           built binary
vendor/          upstream clones (rattlegram, modem, code, dsp)
logs/            messages.jsonl
```
