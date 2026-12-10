// sxml.js -- the transport-independent half of the UI.
//
// The Scheme backend answers every event with the whole view as one line of
// SXML.  This file reads that S-expression, renders it to DOM, and turns
// clicks and form submits back into events.  How an event reaches the
// backend is the caller's business: SxmlUI.mount(root, call) takes
// call(eventString) -> Promise<replyString>.
//
// Attributes the renderer understands:
//   (on-click "(event ...)")  a click sends this event verbatim
//   (on-submit "name")        a submit sends (name "field1" "field2" ...)
(function () {
  // ---- reading the S-expressions the backend writes ---------------------
  function readSexp(src) {
    let i = 0;
    const ws = () => { while (i < src.length && /\s/.test(src[i])) i++; };
    function datum() {
      ws();
      const c = src[i];
      if (c === '(') {
        i++; const list = [];
        for (;;) { ws(); if (src[i] === ')') { i++; return list; } list.push(datum()); }
      }
      if (c === '"') {
        i++; let s = '';
        for (;;) {
          let ch = src[i++];
          if (ch === '"') return s;
          if (ch === '\\') {
            ch = src[i++];
            if (ch === 'n') s += '\n'; else if (ch === 't') s += '\t';
            else if (ch === 'r') s += '\r'; else if (ch === 'a') s += '\x07';
            else if (ch === 'x') {               // \xHHHH;
              const end = src.indexOf(';', i);
              s += String.fromCodePoint(parseInt(src.slice(i, end), 16)); i = end + 1;
            } else s += ch;
          } else s += ch;
        }
      }
      const m = /^[^\s()"]+/.exec(src.slice(i));
      i += m[0].length;
      const t = m[0];
      if (t === '#t' || t === '#true') return true;
      if (t === '#f' || t === '#false') return false;
      if (/^[-+]?\d+(\.\d+)?$/.test(t)) return Number(t);
      return { sym: t };
    }
    return datum();
  }

  // ---- writing events back as S-expressions -----------------------------
  const quote = s => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

  // ---- SXML -> DOM ------------------------------------------------------
  function build(node) {
    if (typeof node === 'string') return document.createTextNode(node);
    if (typeof node === 'number') return document.createTextNode(String(node));
    const el = document.createElement(node[0].sym);
    let rest = node.slice(1);
    if (rest.length && Array.isArray(rest[0]) && rest[0][0] && rest[0][0].sym === '@') {
      for (const [k, v] of rest[0].slice(1)) {
        const name = k.sym === 'on-click' ? 'data-click'
                   : k.sym === 'on-submit' ? 'data-submit' : k.sym;
        el.setAttribute(name, v === true ? '' : String(v ?? ''));
      }
      rest = rest.slice(1);
    }
    for (const child of rest) el.appendChild(build(child));
    return el;
  }

  function mount(root, call) {
    let chain = Promise.resolve();          // one event at a time, in order

    async function deliver(event) {
      const focusedName = document.activeElement && document.activeElement.name;
      const tree = readSexp(await call(event));
      if (tree[0] && tree[0].sym === 'error') { root.textContent = tree[1]; return; }
      root.replaceChildren(build(tree));
      const again = focusedName && root.querySelector(`[name="${focusedName}"]`);
      (again || root.querySelector('[autofocus]'))?.focus();
    }
    // A failed call must not stall the queue: the caller gets the error,
    // and the next event still goes through.
    function send(event) {
      const p = chain.then(() => deliver(event));
      chain = p.catch(e => console.warn('event failed:', event, e));
      return p;
    }

    root.addEventListener('click', e => {
      const t = e.target.closest('[data-click]');
      if (t) send(t.dataset.click);
    });
    root.addEventListener('submit', e => {
      const f = e.target.closest('[data-submit]');
      if (!f) return;
      e.preventDefault();
      const args = [...f.elements].filter(x => x.name).map(x => quote(x.value));
      send(`(${f.dataset.submit} ${args.join(' ')})`);
    });
    return { send };
  }

  window.SxmlUI = { readSexp, mount };
})();
