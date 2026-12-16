'use strict';
// Adaptive two-engine flattener, one emit stage (see README.md):
// compact input -> text scanner (cells are input slices, array cells are
// their own compact text, keys descend a path trie, dotted keys split
// into segments so {"a.b":1} and {"a":{"b":1}} share one column);
// indented/escape-heavy input -> native JSON.parse into the same trie.
// Emit writes into one preallocated comma-filled buffer.
const fs = require('fs');
const RE_QUOTE = /[",\n\r]/;
function quote(s) {
  return RE_QUOTE.test(s)
    ? '"' + (s.indexOf('"') < 0 ? s : s.replaceAll('"', '""')) + '"'
    : s;
}
function emitBuffer(cols, leafNode, leafCell, rowStart, nrows, cellChars) {
  const sorted = cols.slice().sort((a, b) => (a.name < b.name ? -1 : 1));
  for (let i = 0; i < sorted.length; i++) sorted[i].pos = i;
  const ncol = sorted.length;
  let cap = (nrows + 1) * (ncol + 1) + cellChars * 3 + 1024;
  for (let i = 0; i < ncol; i++) cap += sorted[i].name.length * 3 + 2;
  const b = Buffer.allocUnsafe(cap);
  b.fill(44); // every byte below the final offset is a comma or overwritten
  let off = 0;
  for (let i = 0; i < ncol; i++) {
    if (i) off++;
    off += b.write(quote(sorted[i].name), off, 'utf8');
  }
  b[off++] = 10;
  const idx = [];
  for (let r = 0; r < nrows; r++) {
    const a = rowStart[r];
    const z = rowStart[r + 1];
    idx.length = 0;
    for (let i = a; i < z; i++) idx.push(i);
    for (let i = 1; i < idx.length; i++) {
      const x = idx[i];
      const xp = leafNode[x].pos;
      let j = i - 1;
      while (j >= 0 && leafNode[idx[j]].pos > xp) {
        idx[j + 1] = idx[j];
        j--;
      }
      idx[j + 1] = x;
    }
    let pos = -1;
    for (let i = 0; i < idx.length; i++) {
      const li = idx[i];
      const p = leafNode[li].pos;
      off += pos < 0 ? p : p - pos;
      pos = p;
      off += b.write(leafCell[li], off, 'utf8');
    }
    off += pos < 0 ? (ncol > 0 ? ncol - 1 : 0) : ncol - 1 - pos;
    b[off++] = 10;
  }
  return b.subarray(0, off);
}
function makeTrie() {
  const root = { ch: Object.create(null), id: -1, name: null, pos: 0 };
  const cols = [];
  const leafNode = [];
  const leafCell = [];
  const rowStart = [];
  let cellChars = 0;
  function nodeFor(parent, key) {
    let nd = parent.ch[key];
    if (nd === undefined) {
      nd = {
        ch: Object.create(null),
        id: -1,
        name: parent.name === null ? key : parent.name + '.' + key,
        pos: 0,
      };
      parent.ch[key] = nd;
    }
    return nd;
  }
  function descend(parent, key) {
    if (key.indexOf('.') < 0) return nodeFor(parent, key);
    const parts = key.split('.');
    let nd = parent;
    for (let j = 0; j < parts.length; j++) nd = nodeFor(nd, parts[j]);
    return nd;
  }
  function pushLeaf(nd, cell) {
    if (nd.id < 0) {
      nd.id = cols.length;
      cols.push(nd);
    }
    leafNode.push(nd);
    leafCell.push(cell);
    cellChars += cell.length;
  }
  function finish(nrows) {
    rowStart.push(leafNode.length);
    return emitBuffer(cols, leafNode, leafCell, rowStart, nrows, cellChars);
  }
  return { root, descend, pushLeaf, finish, rowStart, leafNode };
}
function solveScan(s) {
  const T = makeTrie();
  const descend = T.descend;
  const pushLeaf = T.pushLeaf;
  let i = 0;
  const n = s.length;
  const RE_NONWS = /[^ \t\r\n]/g;
  function skipWs() {
    let k = 0;
    while (i < n && s.charCodeAt(i) <= 32) {
      i++;
      if (++k === 8) {
        RE_NONWS.lastIndex = i;
        const m = RE_NONWS.exec(s);
        i = m ? m.index : n;
        return;
      }
    }
  }
  function hex4(j) {
    let v = 0;
    for (let k = 0; k < 4; k++) {
      const c = s.charCodeAt(j + k);
      v = (v << 4) + (c <= 57 ? c - 48 : c <= 70 ? c - 55 : c - 87);
    }
    return v;
  }
  function readString() {
    const start = i;
    const end = s.indexOf('"', i + 1);
    const raw = s.slice(start + 1, end);
    if (raw.indexOf('\\') < 0) {
      i = end + 1;
      return raw;
    }
    let j = start + 1;
    let out = '';
    let seg = j;
    while (true) {
      const bs = s.indexOf('\\', j);
      const qt = s.indexOf('"', j);
      if (bs < 0 || qt < bs) {
        out += s.slice(seg, qt);
        i = qt + 1;
        return out;
      }
      out += s.slice(seg, bs);
      const e = s.charCodeAt(bs + 1);
      if (e === 117) {
        out += String.fromCharCode(hex4(bs + 2));
        j = bs + 6;
      } else {
        out +=
          e === 110 ? '\n'
          : e === 114 ? '\r'
          : e === 116 ? '\t'
          : e === 98 ? '\b'
          : e === 102 ? '\f'
          : s[bs + 1];
        j = bs + 2;
      }
      seg = j;
    }
  }
  function skipRawString() {
    const qt0 = s.indexOf('"', i + 1);
    if (s.slice(i + 1, qt0).indexOf('\\') < 0) {
      i = qt0 + 1;
      return;
    }
    let j = i + 1;
    while (true) {
      const bs = s.indexOf('\\', j);
      const qt = s.indexOf('"', j);
      if (bs < 0 || qt < bs) {
        i = qt + 1;
        return;
      }
      j = bs + 2;
    }
  }
  function readArray() {
    const start = i;
    let depth = 0;
    while (i < n) {
      const c = s.charCodeAt(i);
      if (c === 34) {
        skipRawString();
        continue;
      }
      if (c === 91 || c === 123) {
        depth++;
        i++;
        continue;
      }
      if (c === 93 || c === 125) {
        depth--;
        i++;
        if (depth === 0) break;
        continue;
      }
      i++;
    }
    let t = s.slice(start, i);
    if (
      t.indexOf('\n') >= 0 ||
      t.indexOf(' ') >= 0 ||
      t.indexOf('\t') >= 0 ||
      t.indexOf('\r') >= 0
    ) {
      if (t.length > 256) {
        // Whitespace-heavy large array: native round-trip is exact here
        // because array values are already in JSON.stringify form.
        t = JSON.stringify(JSON.parse(t));
      } else {
        let out = '';
        let j = 0;
        const m = t.length;
        while (j < m) {
          const c = t.charCodeAt(j);
          if (c === 34) {
            let k = j + 1;
            while (true) {
              const bs = t.indexOf('\\', k);
              const qt = t.indexOf('"', k);
              if (bs < 0 || qt < bs) {
                k = qt;
                break;
              }
              k = bs + 2;
            }
            out += t.slice(j, k + 1);
            j = k + 1;
            continue;
          }
          if (c <= 32) {
            j++;
            continue;
          }
          const st = j;
          while (j < m) {
            const d = t.charCodeAt(j);
            if (d <= 32 || d === 34) break;
            j++;
          }
          out += t.slice(st, j);
        }
        t = out;
      }
    }
    return t.indexOf(',') >= 0 || t.indexOf('"') >= 0
      ? '"' + t.replaceAll('"', '""') + '"'
      : t;
  }
  function readObject(node) {
    i++; // {
    if (s.charCodeAt(i) <= 32) skipWs();
    if (s.charCodeAt(i) === 125) {
      i++;
      return;
    }
    while (true) {
      if (s.charCodeAt(i) <= 32) skipWs();
      const key = readString();
      if (s.charCodeAt(i) <= 32) skipWs();
      i++; // :
      if (s.charCodeAt(i) <= 32) skipWs();
      const nd = descend(node, key);
      const c = s.charCodeAt(i);
      if (c === 123) readObject(nd);
      else if (c === 34) pushLeaf(nd, quote(readString()));
      else if (c === 91) pushLeaf(nd, readArray());
      else {
        const st = i;
        while (i < n) {
          const d = s.charCodeAt(i);
          if (d === 44 || d === 125 || d <= 32) break;
          i++;
        }
        const tok = s.slice(st, i);
        pushLeaf(nd, tok === 'null' ? '' : tok);
      }
      if (s.charCodeAt(i) <= 32) skipWs();
      const d = s.charCodeAt(i);
      i++;
      if (d === 125) break;
    }
  }
  if (s.charCodeAt(0) <= 32) skipWs();
  i++; // [
  if (s.charCodeAt(i) <= 32) skipWs();
  let nrows = 0;
  if (s.charCodeAt(i) === 93) {
    i++;
  } else {
    while (true) {
      if (s.charCodeAt(i) <= 32) skipWs();
      T.rowStart.push(T.leafNode.length);
      nrows++;
      readObject(T.root);
      if (s.charCodeAt(i) <= 32) skipWs();
      const d = s.charCodeAt(i);
      i++;
      if (d === 93) break;
    }
  }
  return T.finish(nrows);
}
function solveParse(s) {
  const data = JSON.parse(s);
  const T = makeTrie();
  function walk(obj, node) {
    for (const k in obj) {
      const v = obj[k];
      const nd = T.descend(node, k);
      if (v !== null && typeof v === 'object') {
        if (Array.isArray(v)) {
          const t = JSON.stringify(v);
          T.pushLeaf(
            nd,
            t.indexOf(',') < 0 && t.indexOf('"') < 0
              ? t
              : '"' + t.replaceAll('"', '""') + '"'
          );
        } else walk(v, nd);
      } else {
        T.pushLeaf(nd, v === null ? '' : typeof v === 'string' ? quote(v) : String(v));
      }
    }
  }
  for (let r = 0; r < data.length; r++) {
    T.rowStart.push(T.leafNode.length);
    walk(data[r], T.root);
  }
  return T.finish(data.length);
}
function solve(s) {
  if (s.length > 32768) {
    const m = Math.min(s.length, 8192);
    let ws = 0;
    let bs = 0;
    let q = 0;
    let inStr = false;
    for (let i = 0; i < m; i++) {
      const c = s.charCodeAt(i);
      if (inStr) {
        if (c === 92) {
          bs++;
          i++;
        } else if (c === 34) {
          inStr = false;
          q++;
        }
        continue;
      }
      if (c === 34) {
        inStr = true;
        q++;
      } else if (c <= 32) ws++;
    }
    const qPerKB = q / (m / 1024);
    const bsPerKB = bs / (m / 1024);
    const wsRatio = ws / m;
    if (
      (wsRatio > 0.12 && qPerKB < 140) ||
      (wsRatio > 0.05 && qPerKB < 60) ||
      (bsPerKB > 15 && qPerKB > 140)
    ) {
      return solveParse(s);
    }
  }
  return solveScan(s);
}
const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const names = fs.readdirSync(inDir);
let inName = names[0];
for (let i = 0; i < names.length; i++) {
  if (names[i].endsWith('.in')) {
    inName = names[i];
    break;
  }
}
const text = fs.readFileSync(inDir + '/' + inName).toString('utf8');
const outName = inName.endsWith('.in') ? inName.slice(0, -3) + '.out' : inName + '.out';
fs.writeFileSync(outDir + '/' + outName, solve(text));
