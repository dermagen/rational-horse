# Guinhnm, the rational horse

One Scheme program, `app.scm`, that is both the logic and the UI of a small
app, compiled by [skomp](https://github.com/false-schemers/skomp) twice:

- **Browser:** `docs/app.wasm` (WASI) runs in a Web Worker. Its blocking stdin
  read waits on a SharedArrayBuffer until the page posts the next event. There
  is no server-side code: `docs/` is a static site, published with GitHub Pages.
- **Desktop:** `app` (`app.exe` on Windows), a native program. A ~200-line C
  host (`host.c`, built as `scheme-demo`) opens the UI through
  [WebUI](https://github.com/webui-dev/webui) and relays events over the app's
  stdin/stdout.

```
 browser:  docs/index.html   <--SharedArrayBuffer / postMessage-->  worker.js + app.wasm
 desktop:  docs/desktop.html <--WebUI-->  scheme-demo  <--pipes-->  app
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
| `host.c` | Desktop host: WebUI window and the pipes to `app` |
| `build.bat`, `serve.ps1` | Windows: build; local server for `docs/` |
| `Makefile.mac` | macOS: build, and a `serve` target for `docs/` |
| `Makefile.linux` | Linux: build, and a `serve` target for `docs/` |

Every build expects skomp built beside this repository, at `../skomp`
(override with `SKOMP`), and WebUI in `vendor/webui`, which git ignores
(override with `WEBUI`). The desktop app opens in an installed Chrome, Edge or
Firefox. In every case, the app alone can be tried with
`echo (inc) | ./app` (`app.exe` on Windows).

## Windows

Needs Visual Studio with the C++ tools (MSVC); `build.bat` sets up its
environment itself. Fetch and build WebUI once:

```
git clone --depth 1 https://github.com/webui-dev/webui vendor\webui
cd vendor\webui && nmake release
```

Then:

```
build.bat                                            app.exe, docs\app.wasm, scheme-demo.exe
scheme-demo.exe                                      the desktop app (--server prints a URL instead)
powershell -ExecutionPolicy Bypass -File serve.ps1   the browser version on http://localhost:8080/
```

Without WebUI, `build.bat` still builds `app.exe` and `docs\app.wasm`.

`scheme-demo.exe` is a GUI program: no console window opens with it, and it
quits a few seconds after its app window is closed (WebUI waits briefly in
case the page is only reloading). Errors appear in a message box. Started
from a terminal with `--server`, it prints the URL there, but the terminal
doesn't wait for it, so stop it with `Stop-Process -Name scheme-demo`.

## macOS

Needs the Xcode command line tools.

```
make -f Makefile.mac          # app, docs/app.wasm, scheme-demo
./scheme-demo                 # the desktop app (--server prints a URL instead)
make -f Makefile.mac serve    # the browser version on http://localhost:8080/
```

The first build clones WebUI into `vendor/webui` and builds it. The host links
it statically with the Cocoa and WebKit frameworks. `serve` uses `python3`.

## Linux

Needs a C compiler, `make` and `git`.

```
make -f Makefile.linux          # app, docs/app.wasm, scheme-demo
./scheme-demo                   # the desktop app (--server prints a URL instead)
make -f Makefile.linux serve    # the browser version on http://localhost:8080/
```

The first build clones WebUI into `vendor/webui` and builds it. The host links
only `pthread` and `dl`: WebUI loads GTK at run time, and only for its
optional webview window. `serve` uses `python3`.

## GitHub Pages

In the repository settings, publish the `main` branch, `/docs` folder. GitHub
Pages can't send the COOP/COEP headers SharedArrayBuffer needs, so the first
visit registers `docs/sw.js`, which adds them, and reloads once.
`docs/app.wasm` is committed, so rebuild it and commit it after changing
`app.scm`.
