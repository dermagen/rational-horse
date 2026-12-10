# rational-horse

One Scheme program, `app.scm`, that is both the logic and the UI of a small
app, compiled by [skomp](https://github.com/false-schemers/skomp) twice:

- **Browser:** `docs/app.wasm` (WASI) runs in a Web Worker. Its blocking stdin
  read waits on a SharedArrayBuffer until the page posts the next event. There
  is no server-side code: `docs/` is a static site, published with GitHub Pages.
- **Desktop:** `app.exe`, a native program. A ~200-line C host (`host.c`,
  built as `scheme-demo.exe`) opens the UI through [WebUI](https://github.com/webui-dev/webui)
  and relays events over the app's stdin/stdout.

```
 browser:  docs/index.html   <--SharedArrayBuffer / postMessage-->  worker.js + app.wasm
 desktop:  docs/desktop.html <--WebUI-->  scheme-demo.exe  <--pipes-->  app.exe
```

## The protocol

One S-expression per line, strictly request/response. The page sends an
event such as `(inc)` or `(add "milk")`, and the app answers with the whole
view as one line of SXML. `docs/sxml.js` renders it to DOM and turns clicks
and form submits back into events; both pages share it and `docs/app.css`, and
only the transport differs.

## Files

| File | What it is |
|---|---|
| `app.scm` | The app: state, event handling, the view |
| `docs/index.html` | Browser page: starts the worker, passes events |
| `docs/worker.js` | Runs `app.wasm` with the 14 WASI calls it imports; files are kept in memory and saved to `localStorage` |
| `docs/sw.js` | Service worker that adds the COOP/COEP headers on hosts that can't send them (GitHub Pages) |
| `docs/desktop.html` | Desktop page, opened by the host through WebUI |
| `docs/sxml.js`, `docs/app.css` | Renderer and styles shared by both pages |
| `docs/app.wasm` | Build output, committed so GitHub Pages can serve it |
| `host.c` | Desktop host: WebUI window and the pipes to `app.exe` |
| `build.bat` | Windows: builds `app.exe`, `docs/app.wasm` and `scheme-demo.exe` |
| `Makefile.mac` | macOS: builds `app`, `docs/app.wasm` and `scheme-demo`; `serve` target for `docs/` |
| `serve.ps1` | Local static server for `docs/`, with the COOP/COEP headers |

## Build

Needs Windows with MSVC, and skomp at `..\skomp\skomp.exe` (or set `SKOMP`).
For the desktop host, WebUI built as a static library in `vendor\webui`
(ignored by git), or set `WEBUI` to another tree:

```
git clone --depth 1 https://github.com/webui-dev/webui vendor\webui
cd vendor\webui && nmake release
```

Then run `build.bat`. Without WebUI it still builds `app.exe` and
`docs\app.wasm`.

### macOS

Needs the Xcode command line tools and skomp built at `../skomp/skomp`
(or pass `SKOMP=...`):

```
make -f Makefile.mac          # app, docs/app.wasm, scheme-demo
./scheme-demo                 # or: make -f Makefile.mac serve, for the browser version
```

It clones WebUI into `vendor/webui` and builds it on first use (or pass
`WEBUI=...`). The host links it statically with the Cocoa and WebKit
frameworks.

## Run

- Browser, locally: `powershell -ExecutionPolicy Bypass -File serve.ps1`, then
  open <http://localhost:8080/>.
- Browser, published: enable GitHub Pages for the `main` branch, `/docs`
  folder. The first visit registers `sw.js` and reloads once.
- Desktop: `scheme-demo.exe` opens an app window in an installed
  Chrome/Edge/Firefox; `scheme-demo.exe --server` prints a URL instead.
- The app alone: `echo (inc) | app.exe`
