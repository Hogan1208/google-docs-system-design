/*
 * Plain-text Operational Transformation (ot.js style), shared by the server, the editor page, bots, loadgen and tests.
 *
 * An operation is an array of components that walks the WHOLE base document from left to right:
 *   {r: n}  retain n chars      {i: "s"}  insert s      {d: n}  delete n chars
 * e.g. on "hello world":  [{r:6},{i:"big "},{r:5}]  →  "hello big world"
 * baseLength(op) must equal the length of the text it is applied to (catches mis-ordered ops immediately).
 *
 * UMD: works as a classic <script> (window.OT) and as require('./ot').
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OT = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const isR = (c) => c.r !== undefined;
  const isI = (c) => c.i !== undefined;
  const isD = (c) => c.d !== undefined;

  /** Builder that merges adjacent components and keeps inserts before deletes (canonical form). */
  function builder() {
    const ops = [];
    return {
      ops,
      retain(n) {
        if (n <= 0) return this;
        const last = ops[ops.length - 1];
        if (last && isR(last)) last.r += n;
        else ops.push({ r: n });
        return this;
      },
      insert(s) {
        if (!s) return this;
        const last = ops[ops.length - 1];
        if (last && isI(last)) last.i += s;
        else if (last && isD(last)) {
          // canonical form: "delete X, insert Y" is stored as "insert Y, delete X" (same effect)
          const prev = ops[ops.length - 2];
          if (prev && isI(prev)) prev.i += s;
          else ops.splice(ops.length - 1, 0, { i: s });
        } else ops.push({ i: s });
        return this;
      },
      delete(n) {
        if (n <= 0) return this;
        const last = ops[ops.length - 1];
        if (last && isD(last)) last.d += n;
        else ops.push({ d: n });
        return this;
      },
    };
  }

  function normalize(op) {
    const b = builder();
    for (const c of op || []) {
      if (isR(c)) b.retain(c.r);
      else if (isI(c)) b.insert(c.i);
      else if (isD(c)) b.delete(c.d);
      else throw new Error('bad component ' + JSON.stringify(c));
    }
    return b.ops;
  }

  function baseLength(op) {
    let n = 0;
    for (const c of op) {
      if (isR(c)) n += c.r;
      else if (isD(c)) n += c.d;
    }
    return n;
  }
  function targetLength(op) {
    let n = 0;
    for (const c of op) {
      if (isR(c)) n += c.r;
      else if (isI(c)) n += c.i.length;
    }
    return n;
  }
  function isNoop(op) {
    return op.every((c) => isR(c));
  }

  /** Throws on malformed input (the server calls this on every op that arrives over the wire). */
  function validate(op) {
    if (!Array.isArray(op)) throw new Error('op must be an array');
    if (op.length > 10000) throw new Error('op too large');
    for (const c of op) {
      if (!c || typeof c !== 'object') throw new Error('bad component');
      if (Object.keys(c).length !== 1) throw new Error('component must have exactly one of r/i/d');
      if (isR(c)) {
        if (!(Number.isInteger(c.r) && c.r > 0)) throw new Error('retain must be a positive integer');
      } else if (isD(c)) {
        if (!(Number.isInteger(c.d) && c.d > 0)) throw new Error('delete must be a positive integer');
      } else if (isI(c)) {
        if (!(typeof c.i === 'string' && c.i.length > 0)) throw new Error('insert must be a non-empty string');
      } else throw new Error('unknown component');
    }
    return true;
  }

  function apply(text, op) {
    if (baseLength(op) !== text.length) throw new Error(`op base length ${baseLength(op)} ≠ text length ${text.length}`);
    const out = [];
    let pos = 0;
    for (const c of op) {
      if (isR(c)) {
        out.push(text.slice(pos, pos + c.r));
        pos += c.r;
      } else if (isI(c)) out.push(c.i);
      else pos += c.d;
    }
    return out.join('');
  }

  const clen = (c) => (isR(c) ? c.r : isD(c) ? c.d : c.i.length);

  /** Iterator that can consume a component partially. */
  function cursor(op) {
    let idx = 0;
    let off = 0;
    return {
      peek: () => op[idx],
      rem: () => (op[idx] ? clen(op[idx]) - off : Infinity),
      take(n) {
        const c = op[idx];
        const k = Math.min(n, clen(c) - off);
        const part = isR(c) ? { r: k } : isD(c) ? { d: k } : { i: c.i.slice(off, off + k) };
        off += k;
        if (off >= clen(c)) {
          idx++;
          off = 0;
        }
        return part;
      },
      done: () => idx >= op.length,
    };
  }

  /** compose(a, b): one op with the same effect as applying a then b. Requires targetLength(a) === baseLength(b). */
  function compose(a, b) {
    if (targetLength(a) !== baseLength(b)) throw new Error('compose: length mismatch');
    const out = builder();
    const A = cursor(a);
    const B = cursor(b);
    while (!A.done() || !B.done()) {
      const ca = A.peek();
      const cb = B.peek();
      if (ca && isD(ca)) {
        out.delete(A.take(Infinity).d);
        continue;
      }
      if (cb && isI(cb)) {
        out.insert(B.take(Infinity).i);
        continue;
      }
      if (!ca || !cb) throw new Error('compose: ops do not line up');
      const n = Math.min(A.rem(), B.rem());
      const pa = A.take(n);
      const pb = B.take(n);
      if (isR(pa) && isR(pb)) out.retain(n);
      else if (isR(pa) && isD(pb)) out.delete(n);
      else if (isI(pa) && isR(pb)) out.insert(pa.i);
      // insert then delete of the same chars → nothing
    }
    return out.ops;
  }

  /**
   * transform(a, b) → [a', b'] with apply(apply(S, a), b') === apply(apply(S, b), a')   (TP1).
   * a and b were both made against the same base text. Inserts at the same position: a goes first.
   * Convention everywhere in this project: a = the CLIENT op, b = the SERVER op (already has a revision),
   * so the server and every client call transform(clientOp, serverOp) and agree on the tie-break.
   */
  function transform(a, b) {
    if (baseLength(a) !== baseLength(b)) throw new Error('transform: base length mismatch');
    const A1 = builder();
    const B1 = builder();
    const A = cursor(a);
    const B = cursor(b);
    while (!A.done() || !B.done()) {
      const ca = A.peek();
      const cb = B.peek();
      if (ca && isI(ca)) {
        const s = A.take(Infinity).i;
        A1.insert(s);
        B1.retain(s.length);
        continue;
      }
      if (cb && isI(cb)) {
        const s = B.take(Infinity).i;
        A1.retain(s.length);
        B1.insert(s);
        continue;
      }
      if (!ca || !cb) throw new Error('transform: ops do not line up');
      const n = Math.min(A.rem(), B.rem());
      const pa = A.take(n);
      const pb = B.take(n);
      if (isR(pa) && isR(pb)) {
        A1.retain(n);
        B1.retain(n);
      } else if (isD(pa) && isR(pb)) A1.delete(n);
      else if (isR(pa) && isD(pb)) B1.delete(n);
      // both deleted the same chars → nothing left to do for either side
    }
    return [A1.ops, B1.ops];
  }

  /** Where does a caret at `pos` end up after `op`? own=true: an insert exactly at the caret pushes it right. */
  function transformCursor(pos, op, own) {
    let idx = 0;
    let out = pos;
    for (const c of op) {
      if (idx > pos) break;
      if (isR(c)) idx += c.r;
      else if (isI(c)) {
        if (idx < pos || (idx === pos && own)) out += c.i.length;
      } else {
        out -= Math.min(c.d, Math.max(0, pos - idx));
        idx += c.d;
      }
    }
    return Math.max(0, out);
  }

  /** Inverse op (used for undo); needs the text the op was applied to. */
  function invert(op, text) {
    const b = builder();
    let pos = 0;
    for (const c of op) {
      if (isR(c)) {
        b.retain(c.r);
        pos += c.r;
      } else if (isI(c)) b.delete(c.i.length);
      else {
        b.insert(text.slice(pos, pos + c.d));
        pos += c.d;
      }
    }
    return b.ops;
  }

  /** "Replace [from, to) of a doc of length len with str" as an op. */
  function replaceOp(len, from, to, str) {
    return builder()
      .retain(from)
      .insert(str || '')
      .delete(to - from)
      .retain(len - to).ops;
  }

  /** Minimal single-region diff old → new as an op (what the editor does on every input event). */
  function diff(oldText, newText, caretHint) {
    let p = 0;
    const max = Math.min(oldText.length, newText.length);
    while (p < max && oldText.charCodeAt(p) === newText.charCodeAt(p)) p++;
    // when typing a repeated char ("aa" → "aaa") prefer the edit to sit at the caret
    if (caretHint !== undefined && newText.length > oldText.length) p = Math.min(p, Math.max(0, caretHint - (newText.length - oldText.length)));
    let s = 0;
    while (s < max - p && oldText.charCodeAt(oldText.length - 1 - s) === newText.charCodeAt(newText.length - 1 - s)) s++;
    return replaceOp(oldText.length, p, oldText.length - s, newText.slice(p, newText.length - s));
  }

  /** FNV-1a 32-bit checksum as 8 hex chars — used by the invariant checker on the server and in clients. */
  function checksum(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  /** Short human-readable rendering, e.g.  r5 +"abc" -2 r10 */
  function show(op) {
    if (!op) return '—';
    return op
      .map((c) => (isR(c) ? 'r' + c.r : isI(c) ? '+' + JSON.stringify(c.i.length > 24 ? c.i.slice(0, 22) + '…' : c.i) : '-' + c.d))
      .join(' ');
  }

  return { normalize, validate, apply, compose, transform, transformCursor, invert, replaceOp, diff, baseLength, targetLength, isNoop, checksum, show };
});
