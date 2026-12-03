# RattleChat design (design-v1)

> **This file is the single source of truth for RattleChat's look. Any future design change must update this file in the same commit.**

Theme name: **Arctic**, black + carbon fiber. Tagged `design-v1`; the browser version, with the additions listed at the end, is tagged `browser-v1`.
Implemented in `web/style.css` (CSS variables in `:root`) and, for the canvases, `web/app.js` (browser version). The legacy Node version in `legacy/public/` has the same design apart from the browser additions below.

## Colors

Everything below is a solid fill. The carbon fiber pattern is the only texture, and there are no translucent tints on UI surfaces.

### Surfaces

| Element | Value | Notes |
|---|---|---|
| Page background | `#000000` | jet black, flat (`--page`) |
| Panels: Band, Compose, Messages, Controls drawer | carbon fiber (CSS below) | 1px `#34424B` border (`--border`), 12px corner radius |
| Top bar | `#000000` | full width, with a 2px `#4CC9F0` line underneath (`--bar`) |
| Entry boxes: message box, dropdowns, callsign field, message list | `#000000` fill, 1px `#34424B` border | text `#E8EEF2` (message box: see Compose text); 8px radius, message list 10px (`--field`) |
| Message entries | `#000000` | sit inside the black message list, 3px colored left bar |
| Buttons (non-primary) | `#1D2429` fill, 1px `#34424B` border, `#E8EEF2` text | hover: `#4CC9F0` border and text (`--panel`) |
| Disabled buttons | `#1D2429` fill, dashed `#34424B` border, `#9FB0BC` text | |
| Level meter well | `#11171B` | `--input` |
| Readout chips (status line, test result) | `#12181C` | `--well` |
| Spectrum + waterfall background | `#0E0F12` | equals colormap value 0 (`--wf-bg`) |

### Carbon fiber (panels only, pure CSS, no image files)

```css
background-color: #131313;
background-image:
  linear-gradient(27deg, #151515 5px, transparent 5px),
  linear-gradient(207deg, #151515 5px, transparent 5px),
  linear-gradient(27deg, #222 5px, transparent 5px),
  linear-gradient(207deg, #222 5px, transparent 5px),
  linear-gradient(90deg, #1b1b1b 10px, transparent 10px),
  linear-gradient(#1d1d1d 25%, #1a1a1a 25%, #1a1a1a 50%, transparent 50%, transparent 75%, #242424 75%, #242424);
background-size: 20px 10px, 20px 10px, 20px 10px, 20px 10px, 20px 20px, 20px 20px;
background-position: 0 5px, 10px 0, 0 10px, 10px 5px, 0 0, 0 0;
```

### Text and accents

| Role | Value | Used for |
|---|---|---|
| Wordmark | `#B44DFF` neon purple | "RattleChat" in the top bar (`--wordmark`) |
| Text | `#E8EEF2` | body text, headings, entry-box text, message bodies (`--text`) |
| Muted text | `#9FB0BC` | labels, tagline "COFDM text over audio", axis, meter readout, byte counter, log metadata, idle lamp words (`--muted`) |
| Primary | `#4CC9F0` | Transmit button fill (text `#04141B`), focus rings, spectrum trace, the line under the top bar, drawer subheadings, status-line text, engine lamp (server lamp in legacy), loopback/info log bar, button hover (`--primary`) |
| Receive | `#5EEAD4` | RX lamp and word, received-message bar and callsign, ping bar (dashed), signal-band edge lines and carrier line on the spectrum, Start listening button (teal outline and text; solid teal fill with `#04141B` text while listening), level meter bar, OK test results (`--receive`) |
| Transmit | `#FF9A7A` | TX lamp and word (lamp blinks to idle grey), sent-message bar and callsign, Transmit button while transmitting (fill, `#04141B` text), 3px outline around the Band panel while transmitting, errors and warnings, failed-decode entries, over-170-bytes counter (fill, `#04141B` text), "Engine failed" ("Server offline" in legacy) (`--transmit`) |
| Compose text | `#5EEAD4` | text typed in the message box (`--compose`) |
| Compose placeholder | `#3A9488` | dimmer solid teal (`--compose-dim`) |
| Idle lamp | `#6B7178` | lamp dots when off or idle (`--idle`) |
| Dark-on-bright text | `#04141B` | text on primary, receive and transmit fills (`--on-primary`) |

Status indicators in the top bar are a solid lamp dot plus a word, not badges. Echo frames (heard during your own TX) get a dotted left bar.

### Contrast (WCAG, checked at design-v1)

All text passes AA (4.5:1). For text on carbon fiber, the worst case is the lightest weave tone `#242424`: text 13.3, muted 7.0, primary 8.1. On black: wordmark 5.4, compose teal 14.2, placeholder 5.8, transmit 10.2, text 17.9. Dark text on fills: Transmit 9.7, Transmitting 9.1, Listening 12.7. The `#34424B` borders are 1.5–2:1; they're decorative, not used to carry meaning.

## Waterfall (fixed: do not change)

- Colormap, signal strength 0→1, per-channel linear interpolation between stops (`color()` in `app.js`):

| Stop | Color |
|---|---|
| 0.00 | `#0E0F12` dark grey (no signal) |
| 0.35 | `#2A2B31` |
| 0.55 | `#6D3FD1` purple |
| 0.78 | `#B05CF0` light purple |
| 1.00 | `#FF4FA3` pink |

- The canvas is 800×200 px internally, scaled by CSS; each spectrum update scrolls it down 2 px rows. It's pre-filled with colormap 0 so unfilled rows match.
- The spectrum strip above it covers 0–4 kHz in 200 bands, with a `#4CC9F0` trace. The signal band (carrier ±800 Hz) is marked by solid `#5EEAD4` edge bars (3 px) and a 1 px carrier line, never a shaded fill.

## Fonts

Bundled locally in `web/fonts/` (and `legacy/public/fonts/`) (variable-weight woff2, Latin and Latin Extended, SIL Open Font License, see `*-OFL.txt`); nothing loads from Google at runtime.

| Font | Used for |
|---|---|
| **Saira** | wordmark (700, 28px), panel headings (700, 19px), drawer subheadings (600, 15px) |
| **Inter** | body text, labels, buttons (600), message bodies |
| **JetBrains Mono** | readouts: callsign field, byte counter, log metadata and callsigns, spectrum axis, kHz label, meter readout, test result |

Headings are sentence case; there are no letter-spaced uppercase section headers.

## Layout

- **Top bar** across the full width: wordmark and tagline on the left, then the RX / TX / Engine lamps (Server in legacy), then the **Controls** button.
- **Band** hero across the top (spectrum strip plus large waterfall, level meter in its caption row).
- Below it, **Compose** on the left (1fr) and **Messages** on the right (1.5fr; the scrolling log fills the remaining height).
- The **Controls** drawer is on the right (340px), beside Band, Compose and Messages, with sections Audio, Station and Checks. The Controls button or ✕ toggles it, and its open/closed state is remembered. When closed, the two columns take the full width.
- At 960px wide or less, everything stacks in one column and the drawer slides over the page.
- At 600px wide or less (phones), see *Phones* below.
- Spacing: 22px page padding, 16px row gap, 18px column gap, 16px panel padding.

## Browser version additions (browser-v1)

These are the only visible differences from design-v1; everything above applies unchanged.
The spectrum, waterfall and meter code is byte-identical to design-v1's.

- **Engine lamp** replaces the Server lamp, in the same place and style: idle grey `#6B7178` with *Loading…* while the WebAssembly modem starts; primary `#4CC9F0` lamp with the word *Engine* once it's running; transmit `#FF9A7A` lamp and *Engine failed* if it can't start.
- **Keep screen awake while listening**: a checkbox in Controls → Audio, under the output dropdown, styled like *Fancy header* (`label.check`: `#E8EEF2` text, 16px checkbox with `#4CC9F0` accent). Disabled (greyed by the browser) where the Screen Wake Lock API is missing.
- **Output note**: when the browser can't choose an output device (Android, Safari) or device names aren't visible yet, a line of muted text (`#9FB0BC`, 13px, `.muted`) sits under the output dropdown. It's 4px tighter above and 12px below, and the dropdown is shown disabled with *System default output*.
- **Phones (≤600px)**: same one-column stack, with four fixes so nothing runs off the screen. The grid column may shrink (`minmax(0, 1fr)`). The top-bar lamps wrap onto extra lines and long device names end in an ellipsis. The level meter takes its own full-width row under the Band heading, with its dBFS readout just below it on the left.
- **App icon** (`web/icons/`): a rounded carbon-fiber square (the panel weave) with a `#B44DFF` speech-bubble outline on a black fill, five `#5EEAD4` OFDM subcarrier bars inside, and a `#4CC9F0` baseline (the top-bar line). The maskable variant is full-bleed carbon fiber with the mark scaled into the safe zone. Browser theme color and splash background `#000000`.

## Install guide page (`site/`, GitHub Pages)

The landing page and install guide that GitHub Pages serves at `/REPO/`, with the app at `/REPO/app/`.
Implemented in `site/index.html` and `site/guide.css`. It uses the colors, fonts and carbon fiber above, and
loads the fonts and icons from the app folder (`app/fonts/`, `app/icons/`), so nothing is duplicated or loaded remotely.

- **Top bar**: as in the app (black, 2px `#4CC9F0` line, `#B44DFF` Saira wordmark, muted tagline), with an
  **Open RattleChat** link on the right styled as the primary button. The tagline and that button hide at ≤600px.
- **Body**: a single centered column, 920px max, of carbon-fiber panels: intro, install picker, one panel per
  platform (Mac, Windows, Linux, Android, iPad and iPhone), using it with a radio, tested with, troubleshooting,
  credits. 22px page padding (16/12px at ≤600px), 16px gap, panels 16px × 20px padding, 12px radius.
- **Text**: Inter 15px / 1.6 (the app uses 14px; the guide is for reading). Headings: `h1`/`h2` Saira 700 19px
  (panel heading), `h3` Saira 600 15px `#4CC9F0` (drawer subheading). Sentence case throughout.
- **Buttons**: links styled exactly as the app's buttons: primary (`#4CC9F0` fill, `#04141B` text, black fill with
  primary text on hover) for Open RattleChat, normal (`#1D2429`) for the platform picker.
- **Steps**: numbered lists with `#4CC9F0` 600-weight numbers. Names of things to click are Inter 600 in `#E8EEF2`.
  "What to expect" lines are muted 13px text after a `#5EEAD4` arrow.
- **Status badges**: *Tested* in `#5EEAD4` text with a 1px `#5EEAD4` border on black (like OK results).
  *Expected to work, not yet tested* in muted `#9FB0BC` with a dashed `#34424B` border on black (like a disabled
  button). Both are 12px Inter 600 with a 6px radius.
- **Tested-with table**: inside a black entry box (1px `#34424B`, 10px radius, as the message list). Header row in
  muted 13px with a 2px `#34424B` rule; 1px `#34424B` lines between rows.
- **Links**: `#4CC9F0`, underlined; `#E8EEF2` on hover. Focus ring: 2px `#4CC9F0`.
