# RFD Tools Web Configurator

Browser-based replacement for the desktop RFD900 configurator. Talks to the
modem over USB serial via the [Web Serial API], so no install required.

## Live site

Hosted from this repo with GitHub Pages — push to `main` and enable Pages from
Settings → Pages → Deploy from branch → `main`/`/ (root)`. The site is just
static files (`index.html`, `styles.css`, `js/`) so there's no build step.

[Web Serial API]: https://developer.mozilla.org/docs/Web/API/Web_Serial_API

## Browser support

Web Serial works in **Chrome, Edge, Opera** and other Chromium-based browsers,
desktop only. Firefox/Safari aren't supported. The page must be served over
HTTPS (GitHub Pages provides this) or `http://localhost`.

## Features ported from the desktop tool

- Connect/disconnect over a Web Serial port at any standard baud rate.
- Auto-detect AT command mode (handles `+++` escape from transparent mode and
  the bootloader-X reset path).
- Load local + remote settings via `ATI5?` / `ATI10` / `ATI5` (and the `RT…`
  equivalents) and parse names, ranges, options exactly like
  `TSession.ParseATI5QueryResponseLine` does.
- Encryption key fields backed by `AT&E?` / `RT&E?` and written via
  `AT&E=` / `RT&E=`.
- Save changed settings (`ATSn=value` / `RTSn=value`) with `AT&W` + `ATZ`
  commit, plus the GPIO mirroring side-effects (`ATPI=1` / `ATPO=1`) the
  desktop tool issues for `GPO1_1R_COUT`, `GPI1_1R_CIN`, `GPO1_3SBUSIN`,
  `GPO1_3SBUSOUT`.
- Reset to defaults (`AT&F` + `AT&W` + `ATZ`, both ends).
- Terminal tab — passthrough TTY with `+++` and `ATO` shortcuts.
- RSSI tab — kicks `AT&T=RSSI`, parses `RSSI: a/b L/R noise: c/d` lines, and
  graphs the four series.
- Export/import the current local + remote setting set as JSON.

## Not yet ported

- **Firmware programming.** The desktop tool drives the SiK / RFD900x
  bootloader binary protocol (`Uploader`, `XModem`, `IHex`). Doing this from
  WebSerial is feasible but is a separate, large piece of work — let me know
  if it's needed.
- **TCP backend.** The desktop tool can connect over TCP; this page only
  speaks USB serial.

## Usage

1. Open the site in Chrome/Edge.
2. Plug in the RFD900 modem.
3. Pick the baud rate (default 57600) and click **Connect** — the browser will
   prompt you to grant access to the COM port.
4. Click **Load Settings**. The local panel populates first; if a remote
   modem is reachable its panel populates too.
5. Edit values (changed fields glow yellow). Click **Save Settings** to
   commit. The modem reboots into transparent mode after the save.
6. Use **Terminal** for raw AT prompts and **RSSI** for live link metrics.

## File layout

```
index.html        UI shell
styles.css        styling
js/serial.js      WebSerial wrapper (buffered byte-stream API)
js/atclient.js    AT-command session, +++ escape, ATI10 paged read
js/parser.js      ATI5 / ATI10 line parser + setting dictionary builder
js/board.js       Board / frequency name lookup
js/main.js        UI wiring, connect/load/save flows, terminal, RSSI
```
