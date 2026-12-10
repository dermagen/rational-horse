// worker.js -- runs app.wasm (skomp -t wcpl) in a Web Worker, as if it were
// a process with stdin, stdout and a working directory.
//
// stdin   blocks on a SharedArrayBuffer until the page posts the next event:
//           Int32 [0] state (0 = empty, 1 = an event is waiting)
//           Int32 [1] length of the event in bytes
//           bytes from offset 8: the event, UTF-8, newline-terminated
// stdout  each complete line goes to the page as {line}
// stderr  each complete line goes to the page as {stderr}
// files   an in-memory directory, preopened as "."; a file written and
//         closed goes to the page as {file, b64}, which stores it
//
// Only the 14 WASI preview1 calls the module imports are implemented.

const E = { SUCCESS: 0, BADF: 8, INVAL: 28, ISDIR: 31, NOENT: 44, NOTDIR: 54, SPIPE: 70 };
const FILETYPE = { CHAR: 2, DIR: 3, FILE: 4 };
const RIGHT_FD_WRITE = 1n << 6n;
const O_CREAT = 1, O_DIRECTORY = 2, O_EXCL = 4, O_TRUNC = 8, FDFLAG_APPEND = 1;
const DIR_FD = 3, DIR_NAME = '.';

const enc = new TextEncoder(), dec = new TextDecoder();
let memory, ctrl, shared;                 // set on the first message
const files = new Map();                  // name -> Uint8Array
const fds = new Map();                    // fd -> open file
let nextFd = 4;
let stdin = new Uint8Array(0), stdinPos = 0;
const pending = { 1: [], 2: [] };         // partial output lines

const dv = () => new DataView(memory.buffer);
const u8 = () => new Uint8Array(memory.buffer);

class Exit { constructor(code) { this.code = code; } }

function iovecs(iov, n) {
  const d = dv(), list = [];
  for (let i = 0; i < n; i++)
    list.push([d.getUint32(iov + 8 * i, true), d.getUint32(iov + 8 * i + 4, true)]);
  return list;
}

function emit(fd, bytes) {
  const buf = pending[fd];
  for (const b of bytes) {
    if (b === 10) {
      const text = dec.decode(new Uint8Array(buf));
      buf.length = 0;
      postMessage(fd === 1 ? { line: text } : { stderr: text });
    } else buf.push(b);
  }
}

function waitForStdin() {
  while (Atomics.load(ctrl, 0) === 0) Atomics.wait(ctrl, 0, 0);
  stdin = shared.slice(0, Atomics.load(ctrl, 1));
  stdinPos = 0;
  Atomics.store(ctrl, 0, 0);
}

function normalize(path) {
  return path.replace(/^(\.\/)+/, '').replace(/^\/+/, '');
}

const wasi = {
  args_sizes_get(argc, size) {
    dv().setUint32(argc, 1, true); dv().setUint32(size, 4, true); return E.SUCCESS;
  },
  args_get(argv, buf) {
    dv().setUint32(argv, buf, true); u8().set(enc.encode('app\0'), buf); return E.SUCCESS;
  },
  environ_sizes_get(count, size) {
    dv().setUint32(count, 0, true); dv().setUint32(size, 0, true); return E.SUCCESS;
  },
  environ_get() { return E.SUCCESS; },

  clock_time_get(id, precision, out) {
    const ns = id === 0 ? BigInt(Date.now()) * 1000000n             // realtime
                        : BigInt(Math.round(performance.now() * 1e6)); // monotonic
    dv().setBigUint64(out, ns, true);
    return E.SUCCESS;
  },
  proc_exit(code) { throw new Exit(code); },

  fd_prestat_get(fd, out) {
    if (fd !== DIR_FD) return E.BADF;
    dv().setUint8(out, 0);                             // a directory
    dv().setUint32(out + 4, enc.encode(DIR_NAME).length, true);
    return E.SUCCESS;
  },
  fd_prestat_dir_name(fd, path, len) {
    if (fd !== DIR_FD) return E.BADF;
    u8().set(enc.encode(DIR_NAME).subarray(0, len), path);
    return E.SUCCESS;
  },
  fd_fdstat_get(fd, out) {
    let type;
    if (fd <= 2) type = FILETYPE.CHAR;
    else if (fd === DIR_FD) type = FILETYPE.DIR;
    else if (fds.has(fd)) type = FILETYPE.FILE;
    else return E.BADF;
    const d = dv();
    d.setUint8(out, type);
    d.setUint16(out + 2, 0, true);
    d.setBigUint64(out + 8, 0xffffffffffffffffn, true);
    d.setBigUint64(out + 16, 0xffffffffffffffffn, true);
    return E.SUCCESS;
  },

  path_open(dirfd, dirflags, path, pathLen, oflags, rightsBase, rightsInh, fdflags, out) {
    if (dirfd !== DIR_FD) return E.BADF;
    const name = normalize(dec.decode(u8().slice(path, path + pathLen)));
    if (name === '' || name === '.') return (oflags & O_DIRECTORY) ? E.NOTDIR : E.ISDIR;
    if (oflags & O_DIRECTORY) return E.NOTDIR;
    const exists = files.has(name);
    if (!exists && !(oflags & O_CREAT)) return E.NOENT;
    if (exists && (oflags & O_EXCL)) return 20; // EEXIST
    let data = exists && !(oflags & O_TRUNC) ? files.get(name).slice() : new Uint8Array(0);
    const writable = (BigInt(rightsBase) & RIGHT_FD_WRITE) !== 0n;
    const dirty = !exists || (oflags & O_TRUNC) !== 0;
    const f = { name, data, len: data.length, pos: 0, writable, dirty,
                append: (fdflags & FDFLAG_APPEND) !== 0 };
    if (f.append) f.pos = f.len;
    const fd = nextFd++;
    fds.set(fd, f);
    dv().setUint32(out, fd, true);
    return E.SUCCESS;
  },

  fd_read(fd, iov, n, nread) {
    let total = 0;
    if (fd === 0) {
      if (stdinPos >= stdin.length) waitForStdin();
      for (const [p, l] of iovecs(iov, n)) {
        const k = Math.min(l, stdin.length - stdinPos);
        u8().set(stdin.subarray(stdinPos, stdinPos + k), p);
        stdinPos += k; total += k;
        if (k < l) break;
      }
    } else {
      const f = fds.get(fd);
      if (!f) return E.BADF;
      for (const [p, l] of iovecs(iov, n)) {
        const k = Math.max(0, Math.min(l, f.len - f.pos));
        u8().set(f.data.subarray(f.pos, f.pos + k), p);
        f.pos += k; total += k;
        if (k < l) break;
      }
    }
    dv().setUint32(nread, total, true);
    return E.SUCCESS;
  },

  fd_write(fd, iov, n, nwritten) {
    let total = 0;
    const f = fds.get(fd);
    if (fd !== 1 && fd !== 2 && !f) return E.BADF;
    for (const [p, l] of iovecs(iov, n)) {
      const bytes = u8().slice(p, p + l);
      if (f) {
        if (f.append) f.pos = f.len;
        if (f.pos + l > f.data.length) {
          const grown = new Uint8Array(Math.max(f.pos + l, f.data.length * 2, 256));
          grown.set(f.data.subarray(0, f.len));
          f.data = grown;
        }
        f.data.set(bytes, f.pos);
        f.pos += l; f.len = Math.max(f.len, f.pos); f.dirty = true;
      } else emit(fd, bytes);
      total += l;
    }
    dv().setUint32(nwritten, total, true);
    return E.SUCCESS;
  },

  fd_seek(fd, offset, whence, out) {
    const f = fds.get(fd);
    if (!f) return fd <= 2 ? E.SPIPE : E.BADF;   // stdin is a pipe: no read-ahead
    const base = whence === 0 ? 0 : whence === 1 ? f.pos : f.len;
    const pos = base + Number(offset);
    if (pos < 0) return E.INVAL;
    f.pos = pos;
    dv().setBigUint64(out, BigInt(pos), true);
    return E.SUCCESS;
  },

  fd_close(fd) {
    const f = fds.get(fd);
    if (!f) return fd <= DIR_FD ? E.SUCCESS : E.BADF;
    fds.delete(fd);
    if (f.dirty) {
      const data = f.data.slice(0, f.len);
      files.set(f.name, data);
      let bin = '';
      for (let i = 0; i < data.length; i += 0x8000)
        bin += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000));
      postMessage({ file: f.name, b64: btoa(bin) });
    }
    return E.SUCCESS;
  },
};

onmessage = async ({ data: msg }) => {
  ctrl = new Int32Array(msg.sab, 0, 2);
  shared = new Uint8Array(msg.sab, 8);
  for (const [name, b64] of Object.entries(msg.files || {}))
    files.set(name, Uint8Array.from(atob(b64), c => c.charCodeAt(0)));

  let code = 0;
  try {
    const { instance } = await WebAssembly.instantiateStreaming(
      fetch(msg.wasm), { wasi_snapshot_preview1: wasi });
    memory = instance.exports.memory;
    instance.exports._start();
  } catch (e) {
    if (e instanceof Exit) code = e.code;
    else { postMessage({ stderr: String(e) }); code = -1; }
  }
  for (const fd of [1, 2]) if (pending[fd].length) emit(fd, [10]);
  postMessage({ exit: code });
};
