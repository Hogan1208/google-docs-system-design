/* Module 09 — Operational Transformation: transform functions, TP1/TP2, Jupiter client-server OT, rich text, undo */
(function () {
  const { c, sim } = CA;

  /* ------------------------------------------------------------------------------------------
   * OT engine (real, tested by e2e/ot-crdt-tests.js).
   * An op is a list of components that walks the WHOLE base document:
   *   {r:n, a?:attrs}  retain n chars (optionally setting attributes; null value = remove attr)
   *   {i:'text', a?}   insert text (with attributes)
   *   {d:n}            delete n chars
   * A document is an array of {ch, a} (a = attribute object, {} for plain text).
   * ------------------------------------------------------------------------------------------ */
  const OT = (function () {
    const clen = (x) => (x.r != null ? x.r : x.i != null ? x.i.length : x.d);
    const typ = (x) => (x.r != null ? 'r' : x.i != null ? 'i' : 'd');
    const noAttrs = (a) => !a || Object.keys(a).length === 0;
    const sameAttrs = (a, b) => JSON.stringify(sortKeys(a || {})) === JSON.stringify(sortKeys(b || {}));
    function sortKeys(o) { const r = {}; Object.keys(o).sort().forEach((k) => { r[k] = o[k]; }); return r; }

    function push(op, x) {
      if (!x || clen(x) === 0) return op;
      const t = typ(x);
      const y = t === 'r' ? { r: x.r } : t === 'i' ? { i: x.i } : { d: x.d };
      if (t !== 'd' && !noAttrs(x.a)) y.a = Object.assign({}, x.a);
      const last = op[op.length - 1];
      // canonical form: an insert directly after a delete is moved in front of it
      if (t === 'i' && last && typ(last) === 'd') {
        const prev = op[op.length - 2];
        if (prev && typ(prev) === 'i' && sameAttrs(prev.a, y.a)) prev.i += y.i;
        else op.splice(op.length - 1, 0, y);
        return op;
      }
      if (last && typ(last) === t && (t === 'd' || sameAttrs(last.a, y.a))) {
        if (t === 'r') last.r += y.r; else if (t === 'i') last.i += y.i; else last.d += y.d;
        return op;
      }
      op.push(y);
      return op;
    }
    function norm(op) { const out = []; op.forEach((x) => push(out, x)); return out; }
    // drop trailing plain retains (useful for display only)
    function baseLen(op) { return op.reduce((s, x) => s + (x.i != null ? 0 : clen(x)), 0); }
    function targetLen(op) { return op.reduce((s, x) => s + (x.d != null ? 0 : clen(x)), 0); }

    function iter(op) {
      let i = 0, off = 0;
      return {
        has: () => i < op.length,
        type: () => (i < op.length ? typ(op[i]) : null),
        len: () => (i < op.length ? clen(op[i]) - off : Infinity),
        next(n) {
          const x = op[i]; const L = clen(x) - off; const k = n == null ? L : Math.min(n, L);
          let out;
          if (x.r != null) out = { r: k, a: x.a };
          else if (x.i != null) out = { i: x.i.slice(off, off + k), a: x.a };
          else out = { d: k };
          off += k; if (off === clen(x)) { i++; off = 0; }
          return out;
        },
      };
    }

    function applyAttrs(base, change) {
      const r = Object.assign({}, base || {});
      Object.keys(change || {}).forEach((k) => { if (change[k] == null) delete r[k]; else r[k] = change[k]; });
      return r;
    }

    function apply(doc, op) {
      if (baseLen(op) !== doc.length) throw new Error('op base length ' + baseLen(op) + ' != doc length ' + doc.length);
      const out = []; let p = 0;
      op.forEach((x) => {
        if (x.r != null) { for (let k = 0; k < x.r; k++) { const ch = doc[p++]; out.push(x.a ? { ch: ch.ch, a: applyAttrs(ch.a, x.a) } : ch); } }
        else if (x.i != null) { for (const ch of x.i) out.push({ ch, a: applyAttrs({}, x.a) }); }
        else p += x.d;
      });
      return out;
    }

    function transformAttrs(A, B, aWins) {
      if (noAttrs(A) || noAttrs(B)) return [A, B];
      if (aWins) { const b = Object.assign({}, B); Object.keys(A).forEach((k) => delete b[k]); return [A, b]; }
      const a = Object.assign({}, A); Object.keys(B).forEach((k) => delete a[k]); return [a, B];
    }

    // transform(a, b, aWins) -> [a', b'] with apply(apply(d, a), b') == apply(apply(d, b), a')   (TP1)
    // aWins decides ties: concurrent inserts at the same index (a's text goes first) and same-key attributes.
    function transform(a, b, aWins) {
      if (aWins == null) aWins = true;
      if (baseLen(a) !== baseLen(b)) throw new Error('transform: ops on different base lengths');
      const A = iter(a), B = iter(b), a2 = [], b2 = [];
      while (A.has() || B.has()) {
        const ta = A.type(), tb = B.type();
        if (ta === 'i' && (aWins || tb !== 'i')) { const x = A.next(); push(a2, x); push(b2, { r: x.i.length }); continue; }
        if (tb === 'i') { const x = B.next(); push(a2, { r: x.i.length }); push(b2, x); continue; }
        if (!A.has() || !B.has()) throw new Error('transform: length mismatch');
        const n = Math.min(A.len(), B.len());
        const xa = A.next(n), xb = B.next(n);
        if (xa.d != null && xb.d != null) continue;            // both deleted the same chars
        if (xa.d != null) { push(a2, { d: n }); continue; }     // b retained, a deletes
        if (xb.d != null) { push(b2, { d: n }); continue; }     // a retained, b deletes
        const [pa, pb] = transformAttrs(xa.a, xb.a, aWins);
        push(a2, { r: n, a: pa }); push(b2, { r: n, a: pb });
      }
      return [a2, b2];
    }

    // compose(a, b): one op with the effect of a then b (used for the AwaitingWithBuffer buffer)
    function compose(a, b) {
      if (targetLen(a) !== baseLen(b)) throw new Error('compose: length mismatch');
      const A = iter(a), B = iter(b), out = [];
      while (A.has() || B.has()) {
        if (B.type() === 'i') { push(out, B.next()); continue; }
        if (A.type() === 'd') { push(out, A.next()); continue; }
        if (!A.has() || !B.has()) throw new Error('compose: length mismatch');
        const n = Math.min(A.len(), B.len());
        const xa = A.next(n), xb = B.next(n);
        if (xb.r != null) {
          if (xa.r != null) push(out, { r: n, a: noAttrs(xa.a) && noAttrs(xb.a) ? undefined : Object.assign({}, xa.a, xb.a) });
          else { const at = applyAttrs(xa.a, xb.a); push(out, { i: xa.i, a: at }); }
        } else if (xa.r != null) push(out, { d: n }); // retain then delete = delete; insert then delete = nothing
      }
      return out;
    }

    // invert(op, docBefore): the op that undoes `op` (needs the deleted text / old attributes)
    function invert(op, doc) {
      const out = []; let p = 0;
      op.forEach((x) => {
        if (x.r != null) {
          if (noAttrs(x.a)) push(out, { r: x.r });
          else for (let k = 0; k < x.r; k++) {
            const old = doc[p + k].a || {}; const back = {};
            Object.keys(x.a).forEach((key) => { back[key] = old[key] == null ? null : old[key]; });
            push(out, { r: 1, a: back });
          }
          p += x.r;
        } else if (x.i != null) push(out, { d: x.i.length });
        else { for (let k = 0; k < x.d; k++) push(out, { i: doc[p + k].ch, a: noAttrs(doc[p + k].a) ? undefined : doc[p + k].a }); p += x.d; }
      });
      return out;
    }

    function fromText(s) { return Array.from(s).map((ch) => ({ ch, a: {} })); }
    function text(doc) { return doc.map((x) => x.ch).join(''); }
    function diff(oldS, newS) {
      let p = 0; const m = Math.min(oldS.length, newS.length);
      while (p < m && oldS[p] === newS[p]) p++;
      let s = 0;
      while (s < m - p && oldS[oldS.length - 1 - s] === newS[newS.length - 1 - s]) s++;
      return norm([{ r: p }, { i: newS.slice(p, newS.length - s) }, { d: oldS.length - p - s }, { r: s }]);
    }
    const ins = (n, pos, str, a) => norm([{ r: pos }, { i: str, a }, { r: n - pos }]);
    const del = (n, pos, k) => norm([{ r: pos }, { d: k }, { r: n - pos - k }]);
    const fmt = (n, pos, k, a) => norm([{ r: pos }, { r: k, a }, { r: n - pos - k }]);

    // where does a caret / index end up after op?  (insert exactly at the caret pushes it right unless stickLeft)
    function mapIndex(op, idx, stickLeft) {
      let p = 0, shift = 0;
      for (const x of op) {
        if (p > idx || (p === idx && (x.i == null || stickLeft))) break;
        if (x.r != null) p += x.r;
        else if (x.i != null) shift += x.i.length;
        else { const k = Math.min(x.d, idx - p); shift -= k; p += x.d; }
      }
      return Math.max(0, idx + shift);
    }

    function attrStr(a) { return Object.keys(a).map((k) => (a[k] == null ? '−' + k : k === 'bold' || k === 'italic' ? k : k + ':' + a[k])).join(','); }
    // human description in base-doc indices, e.g. "ins 'ab'@3 · del 2@7"
    function describe(op) {
      const parts = []; let p = 0;
      op.forEach((x) => {
        if (x.r != null) { if (!noAttrs(x.a)) parts.push('fmt[' + attrStr(x.a) + '] ' + p + '..' + (p + x.r)); p += x.r; }
        else if (x.i != null) parts.push("ins '" + x.i.replace(/\n/g, '⏎') + "'@" + p);
        else { parts.push('del ' + x.d + '@' + p); p += x.d; }
      });
      return parts.length ? parts.join(' · ') : 'no-op';
    }
    // primitive position-based edits (used by the "naive, no transform" mode)
    function primitives(op) {
      const out = []; let p = 0;
      op.forEach((x) => {
        if (x.r != null) p += x.r;
        else if (x.i != null) { out.push({ t: 'i', pos: p, s: x.i }); p += x.i.length; }
        else out.push({ t: 'd', pos: p, n: x.d });
      });
      return out;
    }
    function applyNaive(str, prims) {
      prims.forEach((e) => {
        const pos = Math.min(e.pos, str.length);
        if (e.t === 'i') str = str.slice(0, pos) + e.s + str.slice(pos);
        else str = str.slice(0, pos) + str.slice(Math.min(str.length, pos + e.n));
      });
      return str;
    }
    const isNoop = (op) => op.every((x) => x.r != null && noAttrs(x.a));
    return { apply, transform, compose, invert, diff, fromText, text, ins, del, fmt, mapIndex, describe, primitives, applyNaive,
      baseLen, targetLen, norm, isNoop, applyAttrs };
  })();

  /* Jupiter (client-server OT): one server = total order (revisions); client state machine. */
  function JupiterServer(text) {
    this.doc = OT.fromText(text || '');
    this.log = []; // [{rev, op, from, seq}]
  }
  // client sent `op` based on server revision `baseRev`; returns {op, rev, steps}
  JupiterServer.prototype.receive = function (from, baseRev, op, seq) {
    const dup = this.log.find((e) => e.from === from && e.seq === seq && seq != null);
    if (dup) return { op: dup.op, rev: dup.rev, steps: [], dup: true };   // idempotent retry (client_id, client_seq)
    const steps = []; let o = op;
    for (let k = baseRev; k < this.log.length; k++) {
      const e = this.log[k];
      const before = o;
      o = OT.transform(o, e.op, true)[0];
      steps.push({ against: e, before, after: o });
    }
    this.doc = OT.apply(this.doc, o);
    const entry = { rev: this.log.length + 1, op: o, from, seq };
    this.log.push(entry);
    return { op: o, rev: entry.rev, steps };
  };

  function JupiterClient(id, text) {
    this.id = id; this.doc = OT.fromText(text || ''); this.rev = 0; this.seq = 0;
    this.state = 'Synchronized'; this.outstanding = null; this.buffer = null;
  }
  // returns {send: {op, baseRev, seq}} if a message must be sent now
  JupiterClient.prototype.applyLocal = function (op) {
    this.doc = OT.apply(this.doc, op);
    if (this.state === 'Synchronized') { this.outstanding = op; this.state = 'AwaitingConfirm'; return { send: { op, baseRev: this.rev, seq: ++this.seq } }; }
    if (this.state === 'AwaitingConfirm') { this.buffer = op; this.state = 'AwaitingWithBuffer'; return {}; }
    this.buffer = OT.compose(this.buffer, op); return {};
  };
  JupiterClient.prototype.serverAck = function () {
    this.rev++;
    if (this.state === 'AwaitingConfirm') { this.outstanding = null; this.state = 'Synchronized'; return {}; }
    if (this.state === 'AwaitingWithBuffer') {
      const op = this.buffer; this.outstanding = op; this.buffer = null; this.state = 'AwaitingConfirm';
      return { send: { op, baseRev: this.rev, seq: ++this.seq } };
    }
    throw new Error('ack while Synchronized');
  };
  // remote op from server; returns {applied, steps}
  JupiterClient.prototype.applyServer = function (op) {
    this.rev++;
    const steps = []; let applied = op;
    if (this.state === 'AwaitingConfirm') {
      const [o2, s2] = OT.transform(this.outstanding, op, true);
      steps.push({ what: 'outstanding', before: this.outstanding, after: o2, remoteBefore: op, remoteAfter: s2 });
      this.outstanding = o2; applied = s2;
    } else if (this.state === 'AwaitingWithBuffer') {
      const [o2, s1] = OT.transform(this.outstanding, op, true);
      const [b2, s2] = OT.transform(this.buffer, s1, true);
      steps.push({ what: 'outstanding', before: this.outstanding, after: o2, remoteBefore: op, remoteAfter: s1 });
      steps.push({ what: 'buffer', before: this.buffer, after: b2, remoteBefore: s1, remoteAfter: s2 });
      this.outstanding = o2; this.buffer = b2; applied = s2;
    }
    this.doc = OT.apply(this.doc, applied);
    return { applied, steps };
  };

  const CODE = {
    jsTransform: `// transform(a, b, aWins) -> [a', b']   such that  apply(apply(d,a), b') === apply(apply(d,b), a')   (TP1)
// ops walk the whole doc: {r:n} retain, {i:'txt'} insert, {d:n} delete, retains may carry attrs {r:n, a:{bold:true}}
function transform(a, b, aWins = true) {
  const A = iter(a), B = iter(b), a2 = [], b2 = [];
  while (A.has() || B.has()) {
    if (A.type() === 'i' && (aWins || B.type() !== 'i')) {   // a inserts here: b must skip over it
      const x = A.next(); push(a2, x); push(b2, { r: x.i.length }); continue;
    }
    if (B.type() === 'i') {                                    // b inserts here: a must skip over it
      const x = B.next(); push(a2, { r: x.i.length }); push(b2, x); continue;
    }
    const n = Math.min(A.len(), B.len());                      // both consume base chars: walk in lock-step
    const xa = A.next(n), xb = B.next(n);
    if (xa.d != null && xb.d != null) continue;                // both deleted the same chars -> nothing left to do
    if (xa.d != null) { push(a2, { d: n }); continue; }        // only a deletes
    if (xb.d != null) { push(b2, { d: n }); continue; }        // only b deletes
    const [pa, pb] = transformAttrs(xa.a, xb.a, aWins);        // both retain: resolve same-key formatting
    push(a2, { r: n, a: pa }); push(b2, { r: n, a: pb });
  }
  return [a2, b2];
}`,
    jsClient: `// Jupiter client (the 3-state machine Google Docs / ot.js / ShareDB clients run)
class Client {
  constructor(doc, rev) { this.doc = doc; this.rev = rev; this.state = 'Synchronized'; this.outstanding = null; this.buffer = null; }

  applyLocal(op) {                       // user typed: apply immediately (0 ms local echo)
    this.doc = apply(this.doc, op);
    switch (this.state) {
      case 'Synchronized':      this.send(op, this.rev); this.outstanding = op; this.state = 'AwaitingConfirm'; break;
      case 'AwaitingConfirm':   this.buffer = op; this.state = 'AwaitingWithBuffer'; break;
      case 'AwaitingWithBuffer': this.buffer = compose(this.buffer, op); break;   // never more than 1 op in flight
    }
  }
  onAck() {                              // server committed our outstanding op at rev+1
    this.rev++;
    if (this.state === 'AwaitingConfirm') { this.outstanding = null; this.state = 'Synchronized'; }
    else { this.send(this.buffer, this.rev); this.outstanding = this.buffer; this.buffer = null; this.state = 'AwaitingConfirm'; }
  }
  onRemote(op) {                         // someone else's op, already in server order
    this.rev++;
    if (this.state !== 'Synchronized') {
      [this.outstanding, op] = transform(this.outstanding, op);          // same orientation as the server!
      if (this.buffer) [this.buffer, op] = transform(this.buffer, op);
    }
    this.doc = apply(this.doc, op);
  }
}`,
    goServer: `// Doc session (collab) server: ONE goroutine per open doc = a single sequencer, no locks on the hot path.
type DocSession struct {
    docID   string
    epoch   int64          // owner epoch = fencing token from the owner lease
    headRev int64
    doc     *Doc
    recent  []LoggedOp     // ring buffer of the last ~10K ops (for transforming late clients)
    in      chan Submit
}

func (s *DocSession) loop(ctx context.Context) {
    for {
        select {
        case sub := <-s.in:
            if sub.BaseRev < s.headRev-int64(len(s.recent)) {          // client too far behind
                sub.Reply <- Result{Err: ErrResync}; continue             // -> client reloads snapshot + tail
            }
            if prev, ok := s.dedupe(sub.ClientID, sub.ClientSeq); ok {   // retry of an op we already committed
                sub.Reply <- Result{Rev: prev}; continue
            }
            op := sub.Op
            for _, past := range s.recent[sub.BaseRev-s.firstRev():] {   // ops the client had not seen
                op, _ = ot.Transform(op, past.Op, true)                  // client op wins ties (same as client code)
            }
            if err := op.CheckBaseLen(s.doc.Len()); err != nil {          // poison-op guard
                sub.Reply <- Result{Err: err}; continue
            }
            rev := s.headRev + 1
            if err := s.store.Append(ctx, s.docID, rev, s.epoch, sub, op); err != nil {  // durable + fenced
                s.stepDown(err); return                                    // lost ownership -> stop serving
            }
            s.doc.Apply(op); s.headRev = rev; s.remember(rev, op, sub)
            sub.Reply <- Result{Rev: rev}                                  // ACK only after the durable write
            s.broadcast(rev, op, sub.ClientID)                             // everyone else gets the transformed op
        case <-ctx.Done():
            return
        }
    }
}`,
    sqlCommit: `-- S1/S2 commit of one transformed op (Postgres), fenced by the owner epoch (DESIGN.md schema)
BEGIN;
UPDATE documents
   SET head_rev = $rev, updated_at = now()
 WHERE id = $doc_id AND head_rev = $rev - 1 AND owner_epoch = $my_epoch;   -- 0 rows => someone else owns the doc now
INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op)
VALUES ($doc_id, $rev, $author, $client_id, $client_seq,
        '[{"r":6},{"i":"brave "},{"r":5}]');                                  -- the TRANSFORMED op, not the submitted one
COMMIT;                                                                       -- only now: ack + broadcast rev
-- retry of the same (client_id, client_seq) hits UNIQUE (doc_id, client_id, client_seq) -> return the stored rev

-- S3+: Bigtable row  "{doc_id}#00000000000000000042"  family o: author, client_id, client_seq, op, ts
-- fencing via CheckAndMutateRow on "{doc_id}#head": predicate head_rev == 41 AND owner_epoch == 7`,
    javaPrim: `// The 20-line whiteboard version: single-character / single-range ops (what interviewers expect first)
record Ins(int pos, String s, int site) {}
record Del(int pos, int len) {}

static Object transform(Object a, Object b) {           // returns a' (a rebased over b)
  if (a instanceof Ins x && b instanceof Ins y) {
    boolean shift = y.pos() < x.pos() || (y.pos() == x.pos() && y.site() < x.site());  // tie-break by site id
    return shift ? new Ins(x.pos() + y.s().length(), x.s(), x.site()) : x;
  }
  if (a instanceof Ins x && b instanceof Del y) {
    if (x.pos() <= y.pos()) return x;
    return new Ins(Math.max(y.pos(), x.pos() - y.len()), x.s(), x.site());           // collapse into the hole
  }
  if (a instanceof Del x && b instanceof Ins y) {
    if (y.pos() >= x.pos() + x.len()) return x;
    if (y.pos() <= x.pos()) return new Del(x.pos() + y.s().length(), x.len());
    return List.of(new Del(x.pos(), y.pos() - x.pos()),                             // insert landed INSIDE the range:
                   new Del(x.pos() + y.s().length(), x.len() - (y.pos() - x.pos())));  // split the delete in two
  }
  Del x = (Del) a, y = (Del) b;                          // delete vs delete: remove only what is still there
  int start = x.pos(), end = x.pos() + x.len(), ys = y.pos(), ye = y.pos() + y.len();
  int overlap = Math.max(0, Math.min(end, ye) - Math.max(start, ys));
  int newStart = start <= ys ? start : Math.max(ys, start - y.len());
  return new Del(newStart, x.len() - overlap);
}`,
    pyFuzz: `# Property test for TP1 with Hypothesis: thousands of random concurrent op pairs must converge.
from hypothesis import given, strategies as st
from ot import apply, transform, random_op_for   # your implementation

@given(st.text(alphabet="abcde", max_size=12), st.data())
def test_tp1(doc, data):
    a = data.draw(random_op_for(len(doc)))
    b = data.draw(random_op_for(len(doc)))
    a2, b2 = transform(a, b, a_wins=True)
    assert apply(apply(doc, a), b2) == apply(apply(doc, b), a2)

# Run it in CI on every change to the transform function, AND replay production op logs:
# for each doc, rebuild from snapshot + ops and compare the checksum stored every N revisions.`,
    jsUndo: `// Selective undo in OT: invert MY op, then transform the inverse over everything that happened after it.
function undoMine(history, myClientId) {
  const k = findLastIndex(history, (h) => h.author === myClientId && !h.undone && h.kind !== 'undo');
  if (k < 0) return null;
  let inv = invert(history[k].op, history[k].docBefore);   // insert <-> delete, old attrs back
  for (let j = k + 1; j < history.length; j++) {
    inv = transform(inv, history[j].op, true)[0];           // rebase the inverse over later (remote) ops
  }
  history[k].undone = true;
  return inv;                                              // submitted as a NEW op -> it gets a new revision
}`,
  };

  CA.register({
    id: 'operational-transformation',
    section: 'core',
    order: 90,
    title: 'Operational Transformation (OT) from scratch',
    level: 'Expert',
    minutes: 50,
    labs: 5,
    tags: ['ot', 'jupiter', 'transform', 'tp1', 'tp2', 'convergence', 'rich-text', 'undo', 'collaboration'],
    summary: 'Build the algorithm under Google Docs: transform functions, TP1/TP2, the Jupiter client state machine, server rebase, rich-text attributes and undo — with live simulated clients you can type into.',
    _engine: { OT, JupiterServer, JupiterClient },
    render(root, ctx) {
      root.innerHTML = `
<style>
  .m-operational-transformation .ot-row { display:flex; flex-wrap:wrap; gap:8px 14px; align-items:center; margin:6px 0; }
  .m-operational-transformation .ot-row label { display:flex; gap:6px; align-items:center; font-size:13px; }
  .m-operational-transformation .ot-clients { display:grid; gap:12px; margin-top:10px; }
  .m-operational-transformation .ot-card { background:var(--panel2); border:1px solid var(--border); border-radius:10px; padding:10px 12px; min-width:0; }
  .m-operational-transformation .ot-card h4 { margin:0 0 6px; display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:14px; }
  .m-operational-transformation .ot-card textarea { width:100%; height:62px; resize:vertical; background:#0b1222; color:var(--text); border:1px solid var(--border);
      border-radius:8px; padding:6px 8px; font:14px/1.45 var(--mono); }
  .m-operational-transformation .ot-meta { font-size:12px; color:var(--muted); font-family:var(--mono); margin-top:4px; word-break:break-word; }
  .m-operational-transformation .ot-sm { width:100%; height:76px; display:block; margin-top:4px; }
  .m-operational-transformation .ot-sm rect { fill:#0f1a30; stroke:#33476e; }
  .m-operational-transformation .ot-sm .on rect { fill:#1e3a5f; stroke:var(--accent); stroke-width:2; }
  .m-operational-transformation .ot-sm text { fill:#cbd5e1; font:10px var(--mono); text-anchor:middle; }
  .m-operational-transformation .ot-sm .on text { fill:#fff; font-weight:700; }
  .m-operational-transformation .ot-sm > path { stroke:#64748b; fill:none; }
  .m-operational-transformation .ot-net { margin:10px 0; display:grid; gap:6px; }
  .m-operational-transformation .ot-lane { display:grid; grid-template-columns:70px 1fr 64px; gap:8px; align-items:center; font-size:12px; }
  .m-operational-transformation .ot-track { position:relative; height:26px; background:#0b1222; border:1px dashed #2b3b5c; border-radius:6px; overflow:hidden; }
  .m-operational-transformation .ot-chip { position:absolute; top:3px; height:19px; padding:0 7px; border-radius:10px; font:11px/19px var(--mono); white-space:nowrap;
      transform:translateX(-50%); border:1px solid transparent; cursor:default; max-width:260px; overflow:hidden; text-overflow:ellipsis; }
  .m-operational-transformation .ot-chip.up { background:#1d3557; border-color:#3b82f6; color:#dbeafe; }
  .m-operational-transformation .ot-chip.ack { background:#14361f; border-color:#22c55e; color:#dcfce7; }
  .m-operational-transformation .ot-chip.down { background:#3b2a12; border-color:#f59e0b; color:#fef3c7; }
  .m-operational-transformation .ot-chip.head { cursor:pointer; box-shadow:0 0 0 2px #f97316; }
  .m-operational-transformation .ot-server { display:grid; grid-template-columns: 1fr 1fr; gap:12px; }
  @media (max-width: 1000px) { .m-operational-transformation .ot-server { grid-template-columns:1fr; } }
  .m-operational-transformation .ot-doc { font:14px/1.5 var(--mono); background:#0b1222; border:1px solid var(--border); border-radius:8px; padding:6px 8px; min-height:30px; white-space:pre-wrap; word-break:break-word; }
  .m-operational-transformation .ot-log { max-height:210px; overflow:auto; font:12px/1.5 var(--mono); }
  .m-operational-transformation .ot-log div { padding:2px 0; border-bottom:1px solid #1b2640; }
  .m-operational-transformation .ot-log .chg { color:#fb923c; font-weight:700; }
  .m-operational-transformation .ot-log .same { color:#94a3b8; }
  .m-operational-transformation table.ot-revs { width:100%; border-collapse:collapse; font:12px var(--mono); }
  .m-operational-transformation table.ot-revs td, .m-operational-transformation table.ot-revs th { border-bottom:1px solid #1b2640; padding:2px 6px; text-align:left; }
  .m-operational-transformation table.ot-revs th { color:var(--muted); font-weight:600; }
  .m-operational-transformation .ot-badge { display:inline-block; padding:2px 10px; border-radius:12px; font-size:12px; font-weight:700; }
  .m-operational-transformation .ot-badge.ok { background:#14361f; color:#86efac; border:1px solid #22c55e; }
  .m-operational-transformation .ot-badge.bad { background:#3b1418; color:#fca5a5; border:1px solid #ef4444; }
  .m-operational-transformation .ot-badge.wait { background:#2a2a12; color:#fde68a; border:1px solid #eab308; }
  .m-operational-transformation .ot-cA { color:#60a5fa; } .m-operational-transformation .ot-cB { color:#f472b6; } .m-operational-transformation .ot-cC { color:#34d399; }
  .m-operational-transformation .ot-diamond { display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px; align-items:center; text-align:center; margin-top:10px; }
  .m-operational-transformation .ot-node { background:#0b1222; border:1px solid var(--border); border-radius:8px; padding:6px 8px; font:13px/1.45 var(--mono); }
  .m-operational-transformation .ot-node .lbl { display:block; font:11px var(--mono); color:var(--muted); }
  .m-operational-transformation .ot-edge { font:12px var(--mono); color:#fbbf24; }
  .m-operational-transformation .ot-edge.a { color:#60a5fa; } .m-operational-transformation .ot-edge.b { color:#f472b6; }
  .m-operational-transformation .ot-opbox { display:flex; flex-wrap:wrap; gap:6px 10px; align-items:center; font-size:13px; }
  .m-operational-transformation .ot-opbox label { display:flex; gap:4px; align-items:center; }
  .m-operational-transformation input[type=number] { width:64px; }
  .m-operational-transformation input[type=text].ot-in { width:150px; background:#0b1222; color:var(--text); border:1px solid var(--border); border-radius:6px; padding:3px 6px; font-family:var(--mono); }
  .m-operational-transformation .ot-rich { font:15px/1.6 Georgia, 'Times New Roman', serif; background:#0b1222; border:1px solid var(--border); border-radius:8px; padding:6px 10px; min-height:32px; }
  .m-operational-transformation .ot-hist { font:12px/1.55 var(--mono); max-height:200px; overflow:auto; }
  .m-operational-transformation .ot-hist .undone { text-decoration:line-through; opacity:.55; }
  .m-operational-transformation .ot-legend { font-size:12px; color:var(--muted); }
  .m-operational-transformation .ot-bar { height:8px; border-radius:4px; background:#1b2640; overflow:hidden; margin-top:6px; }
  .m-operational-transformation .ot-bar > i { display:block; height:100%; width:0; background:var(--accent); }
  .m-operational-transformation canvas.ot-chart { height:200px; }
</style>

<h2>1. The problem OT solves, in one picture</h2>
<p>At <b>S0</b> the client PUTs the whole document: two people editing means <b>last writer wins</b> and one person's work vanishes.
From <b>S1</b> on, every keystroke becomes a tiny <b>op</b> applied locally first (0 ms echo) and sent to the server. The catch: ops are
made against the doc <i>as the author saw it</i>. By the time they arrive, the doc has moved.</p>
${c.diagram(`doc = "Hello world"            (both users see rev 0)

  Alice types "big " at index 6           Bob types "brave " at index 6
  Alice: "Hello big world"                Bob:   "Hello brave world"
          \\                                     /
           \\-- ins("big ",6) -->  SERVER  <-- ins("brave ",6) --/
                                    |
   naive: Bob applies ins("big ",6)    -> "Hello big brave world"
          Alice applies ins("brave ",6) -> "Hello brave big world"     <-- DIVERGED, forever

   OT:    the second op is TRANSFORMED against the first before it is applied:
          ins("brave ",6)  x  ins("big ",6)  ->  ins("brave ",10)  (or 6, by a deterministic tie-break)
          everybody ends on the SAME string.`, 'Concurrent ops are relative to different document states — transform re-bases them')}
${c.stats([
  { label: 'Op msgs/s at S2 (peak)', value: '30 K', tone: 'warn' },
  { label: 'Concurrent ops to transform per op (p99 doc, 5 editors, 100 ms RTT)', value: '≈ 0.6' },
  { label: 'Cost of one transform (small ops)', value: '1–5 µs', tone: 'good' },
  { label: 'Ops to rebase after 10 min offline (5 busy editors)', value: '≈ 4.5 K', tone: 'warn' },
])}
<p class="small muted">Derivation: concurrent ops ≈ (editors − 1) × 1.5 op msgs/s × RTT = 4 × 1.5 × 0.1 s ≈ 0.6. Offline: 5 × 1.5/s × 600 s = 4,500. Transform is cheap; the <i>number</i> of
ops you must transform against is what bites — see scenario 1.</p>

<h2>2. The op model: retain / insert / delete</h2>
<p>Google Docs, ot.js, ShareDB and Quill all model an op as a <b>walk over the whole document</b>. That makes ops composable, invertible and checkable (base length must match).</p>
${c.table(['Component', 'Meaning', 'Example on "Hello world" (11 chars)'], [
  ['<code>{r:n}</code>', 'retain (skip) n chars', '<code>[{r:6},{i:"big "},{r:5}]</code> → "Hello big world"'],
  ['<code>{i:"txt"}</code>', 'insert text at the cursor', ''],
  ['<code>{d:n}</code>', 'delete n chars', '<code>[{r:5},{d:6}]</code> → "Hello"'],
  ['<code>{r:n, a:{bold:true}}</code>', 'retain and set attributes (null removes)', '<code>[{r:6},{r:5,a:{bold:true}}]</code> → Hello <b>world</b>'],
])}
${c.callout('key', 'Three operations you get for free with this model', `<ul>
<li><b>apply(doc, op)</b> — and it can <i>reject</i> an op whose base length ≠ doc length (a poison-op guard).</li>
<li><b>compose(a, b)</b> — merge consecutive ops into one (client buffer, snapshot compaction, history grouping).</li>
<li><b>invert(op, docBefore)</b> — undo (insert ↔ delete, old attributes back). Section 8.</li></ul>`)}

<h2>3. The transform function</h2>
<p>Everything hinges on one function: <code>transform(a, b) → [a′, b′]</code> where <b>a′ is a re-based to run after b</b> and vice-versa. Rules for single edits:</p>
${c.table(['a \\ b', 'b = insert at q (len m)', 'b = delete [q, q+m)'], [
  ['<b>a = insert at p</b>', 'p &lt; q: keep · p &gt; q: p+m · <b>p = q: tie-break</b> (site id / server order)', 'p ≤ q: keep · p ≥ q+m: p−m · inside: collapse to q'],
  ['<b>a = delete [p, p+k)</b>', 'q ≥ p+k: keep · q ≤ p: shift by m · <b>inside: split into two deletes</b>', '<b>overlap: delete only what is left</b> (never delete twice)'],
  ['<b>a = format range</b>', 'shift / grow around the insert (inserted text is NOT formatted)', 'shrink by the deleted part'],
  ['<b>a = format vs format</b>', '—', 'different keys: both apply · <b>same key: priority side wins</b>'],
])}
${c.tabs([
  { label: 'JS (production shape)', html: c.code(CODE.jsTransform, { lang: 'js', title: 'transform over retain/insert/delete components — the engine used by every lab on this page' }) },
  { label: 'Java (whiteboard)', html: c.code(CODE.javaPrim, { lang: 'java', title: 'Single-edit transform rules, the version to write first in an interview' }) },
  { label: 'Python (property test)', html: c.code(CODE.pyFuzz, { lang: 'python', title: 'Never ship a transform function without a fuzzer' }) },
])}
${c.lab('Transform playground', 'Pick two concurrent ops on the same base document. The diamond shows both paths: A then B′, and B then A′. Try the presets — especially the tie and the overlapping deletes — and flip who wins ties.', `
  <div class="ot-row">
    <label>Base doc <input type="text" class="ot-in" id="ot-pg-doc" value="Hello world" style="width:200px"></label>
    <label>Ties go to <select id="ot-pg-prio"><option value="a">A (lower site id)</option><option value="b">B</option></select></label>
  </div>
  <div class="ot-row">
    <button class="btn btn-sm" id="ot-pg-p1">insert / insert tie</button>
    <button class="btn btn-sm" id="ot-pg-p2">insert / delete</button>
    <button class="btn btn-sm" id="ot-pg-p3">delete / delete overlap</button>
    <button class="btn btn-sm" id="ot-pg-p4">insert inside a delete</button>
    <button class="btn btn-sm" id="ot-pg-p5">format / insert</button>
    <button class="btn btn-sm" id="ot-pg-p6">format / format same key</button>
  </div>
  <div class="grid-2">
    <div class="ot-card"><h4><span class="ot-cA">Op A (Alice)</span></h4><div class="ot-opbox">
      <select id="ot-pg-at"><option value="ins">insert</option><option value="del">delete</option><option value="fmt">format</option></select>
      <label>at <input type="number" id="ot-pg-ap" min="0" value="6"></label>
      <label>len <input type="number" id="ot-pg-al" min="1" value="3"></label>
      <span><input type="text" class="ot-in" id="ot-pg-ax" value="big " style="width:90px"> <select id="ot-pg-aa"><option value="bold">bold</option><option value="italic">italic</option><option value="red">color red</option><option value="blue">color blue</option></select></span>
    </div></div>
    <div class="ot-card"><h4><span class="ot-cB">Op B (Bob)</span></h4><div class="ot-opbox">
      <select id="ot-pg-bt"><option value="ins">insert</option><option value="del">delete</option><option value="fmt">format</option></select>
      <label>at <input type="number" id="ot-pg-bp" min="0" value="6"></label>
      <label>len <input type="number" id="ot-pg-bl" min="1" value="3"></label>
      <span><input type="text" class="ot-in" id="ot-pg-bx" value="brave " style="width:90px"> <select id="ot-pg-ba"><option value="bold">bold</option><option value="italic">italic</option><option value="red">color red</option><option value="blue">color blue</option></select></span>
    </div></div>
  </div>
  <div id="ot-pg-out"></div>`)}

<h2>4. TP1, TP2 — and why Google Docs needs a central server</h2>
${c.table(['Property', 'Statement', 'Needed when', 'Our transform'], [
  ['<b>TP1</b> (convergence of 2)', 'apply(apply(d,a), b′) = apply(apply(d,b), a′)', 'any OT system', '✅ holds — fuzz it below'],
  ['<b>TP2</b> (path independence of 3)', 'transforming c over (a then b′) = over (b then a′)', 'peer-to-peer OT (no single order)', '❌ violated — and almost every practical transform is'],
])}
<p>TP2 is notoriously hard: most published P2P OT algorithms (dOPT, adOPTed, SOCT2…) were later shown to violate it. <b>Jupiter (1995) and Google Wave/Docs sidestep it</b>:
the server is the only place ops are ordered, and each client only ever transforms along <i>one</i> path (its own pending ops vs the server's order). Then <b>TP1 is sufficient</b>.</p>
${c.diagram(`P2P OT (needs TP2)                         Client-server OT (Jupiter, TP1 is enough)

   A ---- a ----> B                              A ----\\           /---- B
   |  \\          / |                                    v         v
   |   c?       ?  |  3 sites, many orders        SERVER: rev 1 = a, rev 2 = b', rev 3 = c''
   C <---- b ---- +                                       |  total order, one path
   every site may see a,b,c in a different order          v
   -> c must transform the same along every path     every client transforms only its
                                                     pending ops vs that ONE order`, 'Why the central sequencer is a feature, not a bottleneck')}
${c.lab('Convergence fuzzer (TP1 / TP2 / whole-system)', 'Runs thousands of random concurrent ops through the real engine. TP1 must never fail. TP2 (three sites, site-id tie-break, no server) will find counter-examples — that is the point. The system fuzz runs random clients + random message timing through Jupiter and checks every replica ends identical.', `
  <div class="ot-row">
    <label>Cases <select id="ot-fz-n"><option value="2000">2,000</option><option value="10000" selected>10,000</option><option value="40000">40,000</option></select></label>
    <label><input type="checkbox" id="ot-fz-fmt" checked> include formatting ops</label>
    <label>Seed <input type="number" id="ot-fz-seed" value="7"></label>
    <button class="btn btn-primary btn-sm" id="ot-fz-tp1">Run TP1</button>
    <button class="btn btn-sm" id="ot-fz-tp2">Run TP2 (P2P, 3 sites)</button>
    <button class="btn btn-sm" id="ot-fz-sys">Run Jupiter system fuzz</button>
  </div>
  <div class="ot-bar"><i id="ot-fz-bar"></i></div>
  ${c.stats([
    { label: 'TP1 checked / failed', value: '—', id: 'ot-fz-s1' },
    { label: 'TP2 checked / violations', value: '—', id: 'ot-fz-s2' },
    { label: 'Jupiter runs converged', value: '—', id: 'ot-fz-s3' },
    { label: 'Throughput', value: '—', id: 'ot-fz-s4' },
  ])}
  <canvas class="ot-chart" id="ot-fz-chart"></canvas>
  <div class="log" id="ot-fz-log"></div>`)}

<h2>5. Jupiter: client–server OT, step by step</h2>
<p>Each client is a 3-state machine with <b>at most one op in flight</b>. Everything typed while waiting is <b>composed</b> into a single buffer op. The server just transforms the incoming op over the revisions the client had not seen, appends it, acks the author and broadcasts to everyone else.</p>
${c.steps([
  { title: 'Synchronized → AwaitingConfirm', html: 'User types: apply locally (0 ms), send <code>{op, baseRev, client_id, client_seq}</code>, remember it as <b>outstanding</b>.' },
  { title: 'AwaitingConfirm → AwaitingWithBuffer', html: 'More typing before the ack: apply locally, <b>compose</b> into <b>buffer</b>. Nothing is sent (bounded in-flight = simple server).' },
  { title: 'Remote op arrives (any state)', html: 'Transform it against outstanding (and buffer), apply the transformed remote op, keep the transformed pending ops. <code>rev++</code>.' },
  { title: 'Server receives op based on rev r', html: 'Transform against log[r+1 … head] (only the ops the client missed), durable append as head+1 (fenced by owner epoch), ack author, broadcast.' },
  { title: 'Ack arrives', html: 'AwaitingConfirm → Synchronized, or AwaitingWithBuffer → send buffer, → AwaitingConfirm.' },
])}
${c.tabs([
  { label: 'Client (JS)', html: c.code(CODE.jsClient, { lang: 'js', title: 'Jupiter client state machine' }) },
  { label: 'Doc session server (Go)', html: c.code(CODE.goServer, { lang: 'go', title: 'Single-threaded per-doc sequencer: transform → durable fenced append → ack → broadcast' }) },
  { label: 'Commit (SQL / Bigtable)', html: c.code(CODE.sqlCommit, { lang: 'sql', title: 'What the commit looks like in the database (S1/S2 and S3+)' }) },
])}
${c.lab('Jupiter simulator: clients + server with real latency', 'Type in any client box. Each client has its own latency. Switch to step mode and deliver messages one by one to watch the state machines, every transform (orange = indices changed) and the server revision log (= doc_operations rows). Then flip to naive mode and run the same race to see divergence.', `
  <div class="ot-row">
    <label>Clients <select id="ot-j-n"><option value="2">2</option><option value="3">3</option></select></label>
    <label>Mode <select id="ot-j-mode"><option value="ot">Jupiter OT</option><option value="naive">Naive (no transform)</option></select></label>
    <label>Delivery <select id="ot-j-step"><option value="auto">Automatic (by latency)</option><option value="step">Step-by-step</option></select></label>
    <button class="btn btn-primary btn-sm" id="ot-j-next">Deliver next ▶</button>
    <button class="btn btn-sm" id="ot-j-all">Deliver all</button>
    <button class="btn btn-ghost btn-sm" id="ot-j-reset">Reset</button>
  </div>
  <div class="ot-row">
    <span class="small muted">Scripts:</span>
    <button class="btn btn-sm" id="ot-j-race">Same-spot race</button>
    <button class="btn btn-sm" id="ot-j-insdel">Insert vs delete</button>
    <button class="btn btn-sm" id="ot-j-burst">Burst typing (buffer)</button>
    <span id="ot-j-conv" class="ot-badge ok">converged</span>
  </div>
  <div class="ot-clients" id="ot-j-clients"></div>
  <div class="ot-net" id="ot-j-net"></div>
  <div class="ot-server">
    <div class="ot-card"><h4><span>🖥️ Server (doc session) — <span class="mono" id="ot-j-srev">rev 0</span></span></h4>
      <div class="ot-doc" id="ot-j-sdoc"></div>
      <div class="small muted" style="margin-top:6px">doc_operations (server revision log)</div>
      <div class="ot-log"><table class="ot-revs"><thead><tr><th>rev</th><th>client_id</th><th>seq</th><th>op (as committed)</th></tr></thead><tbody id="ot-j-revs"></tbody></table></div>
    </div>
    <div class="ot-card"><h4><span>🔁 Transform log</span><span class="ot-legend">before → after</span></h4>
      <div class="ot-log" id="ot-j-tlog" style="max-height:290px"></div>
    </div>
  </div>`)}

<h2>6. The server side at scale (S1 → S5)</h2>
<p>The OT engine is tiny; the system around it is the staff-level part. <b>One doc = one sequencer</b> at a time — see <a href="#/collab-server-scaling">collab server scaling</a> for owner leases and epochs, and <a href="#/storage-oplog-snapshots">op log &amp; snapshots</a> for storage.</p>
${c.table(['Stage', 'Where the OT engine runs', 'Numbers', 'What you must get right'], [
  ['S1', '1 box, in-memory engine per open doc', '1 K op msgs/s, 500 editors', 'ack only after the Postgres commit; snapshot every 500 ops'],
  ['S2', '8 collab servers, doc → owner by consistent hash + lease', '30 K/s ≈ 3.75 K/s per server', 'fence every append with <code>owner_epoch</code>; client resync on owner change'],
  ['S3', 'same; op log in Bigtable <code>{doc_id}#{rev}</code>', '400 K/s', 'CheckAndMutate head row; keep last ~10 K ops in RAM for rebasing'],
  ['S4', 'doc session servers behind edge gateways', '4 M/s; hot docs fan-out tier', 'per-doc batching (compose ops per 20–50 ms), cap rebase depth, shed load'],
  ['S5', 'session server in the doc\'s home region', '15 M/s globally', 'remote editors pay RTT to home region; local echo hides it'],
])}
${c.callout('tip', 'Server-side tricks that matter in production', `<ul>
<li><b>Compose before transform</b>: a client that reconnects with 300 buffered ops sends ONE composed op → one pass over the missed ops, not 300.</li>
<li><b>Bounded rebase window</b>: keep the last N ops in memory; a client older than that gets <code>RESYNC</code> (reload snapshot + tail, then re-apply its own pending op transformed server-side or as a 3-way text diff).</li>
<li><b>Checksums</b>: every K revisions the server broadcasts <code>hash(doc@rev)</code>; a mismatching client reloads. Cheap insurance against transform bugs.</li>
<li><b>Transform where the data is</b>: the server transforms each incoming op over k missed ops (k ≈ 0.6 on average); clients transform only their 1–2 pending ops. CPU per op is microseconds — the cost is in the durable write (~2–10 ms), so batch the writes (group commit per doc).</li></ul>`)}

<h2>7. Rich text: attributes are just more components</h2>
<p>Bold/italic/color are retains with attributes. Two rules decide everything: <b>concurrently inserted text is not covered by a concurrent format</b> (the format range splits around it), and for the <b>same key</b> on the same chars the side with priority wins — with Jupiter that is the op the server orders later (it is transformed with priority), i.e. "last to reach the server wins", the same on every replica.</p>
${c.table(['Concurrent pair', 'Result (both replicas)', 'Why'], [
  ['A bolds "quick brown", B types "very " inside it', 'Bold splits; "very " is plain', 'format range transformed around the insert'],
  ['A colors red, B colors blue, overlapping', 'Overlap = color of the op the server ordered later', 'same key → priority side wins; others keep their own range'],
  ['A bolds, B italicizes same words', 'bold + italic', 'different keys compose'],
  ['A bolds a word, B deletes it', 'word gone; format becomes a no-op', 'format range shrinks by deleted chars'],
])}
${c.lab('Rich-text attribute ops', 'Each user edits their own copy (applied locally). Pick who reaches the server first, then Sync: the second op is transformed against the first and both screens must render identically.', `
  <div class="ot-row">
    <button class="btn btn-sm" id="ot-rt-p1">Preset: bold vs insert inside</button>
    <button class="btn btn-sm" id="ot-rt-p2">Preset: red vs blue overlap</button>
    <button class="btn btn-sm" id="ot-rt-p3">Preset: bold vs delete</button>
    <label>First to reach server <select id="ot-rt-first"><option value="A">Alice</option><option value="B">Bob</option></select></label>
    <button class="btn btn-primary btn-sm" id="ot-rt-sync">Sync via server</button>
    <button class="btn btn-ghost btn-sm" id="ot-rt-reset">Reset</button>
  </div>
  <div class="grid-2">
    ${['A', 'B'].map((u) => `<div class="ot-card"><h4><span class="ot-c${u}">${u === 'A' ? 'Alice' : 'Bob'}</span><span class="small muted" id="ot-rt-${u}-st">local</span></h4>
      <div class="ot-row">
        <select id="ot-rt-${u}-act"><option value="bold">Bold</option><option value="italic">Italic</option><option value="red">Color red</option><option value="blue">Color blue</option><option value="unbold">Remove bold</option><option value="ins">Insert text</option><option value="del">Delete</option></select>
        <label>from <input type="number" id="ot-rt-${u}-f" min="0" value="4"></label>
        <label>to <input type="number" id="ot-rt-${u}-t" min="0" value="15"></label>
        <input type="text" class="ot-in" id="ot-rt-${u}-x" value="very " style="width:80px">
        <button class="btn btn-sm" id="ot-rt-${u}-go">Apply locally</button>
      </div>
      <div class="ot-rich" id="ot-rt-${u}-doc"></div>
      <div class="ot-meta" id="ot-rt-${u}-ops"></div></div>`).join('')}
  </div>
  <div id="ot-rt-out"></div>`)}

<h2>8. Undo in a multi-user document</h2>
<p>"Undo" must undo <b>my</b> last change, not Bob's, and must not resurrect a stale snapshot. In OT: <b>invert my op, transform the inverse over every op that happened after it, submit it as a new op</b> (new revision — history is append-only). Details on grouping and redo in <a href="#/version-history-undo">version history &amp; undo</a>.</p>
${c.code(CODE.jsUndo, { lang: 'js', title: 'Selective (per-user) undo' })}
${c.lab('Undo: OT-selective vs naive snapshot restore', 'Alice and Bob edit the same doc (instant sync). Consecutive typing by one person within 1.5 s groups into one undo unit. Use the demo, then compare Alice\'s OT undo with the naive "restore the doc as it was" undo.', `
  <div class="ot-row">
    <button class="btn btn-sm" id="ot-un-demo">Demo: Alice types, then Bob, then Alice undoes</button>
    <button class="btn btn-primary btn-sm" id="ot-un-ua">Alice: undo (OT)</button>
    <button class="btn btn-sm" id="ot-un-ub">Bob: undo (OT)</button>
    <button class="btn btn-danger btn-sm" id="ot-un-naive">Alice: naive undo (restore snapshot)</button>
    <button class="btn btn-ghost btn-sm" id="ot-un-reset">Reset</button>
  </div>
  <div class="grid-2">
    <div class="ot-card"><h4><span class="ot-cA">Alice</span></h4><textarea id="ot-un-a" spellcheck="false"></textarea></div>
    <div class="ot-card"><h4><span class="ot-cB">Bob</span></h4><textarea id="ot-un-b" spellcheck="false"></textarea></div>
  </div>
  <div class="grid-2" style="margin-top:10px">
    <div class="ot-card"><h4>History (append-only)</h4><div class="ot-hist" id="ot-un-hist"></div></div>
    <div class="ot-card"><h4>How the last undo was computed</h4><div class="ot-hist" id="ot-un-why"><span class="muted">No undo yet.</span></div></div>
  </div>`)}

<h2>9. Why Google Docs chose central-server OT</h2>
${c.table(['Concern', 'Central-server OT (Docs, Wave)', 'P2P OT', 'CRDT (see next module)'], [
  ['Correctness proof burden', 'TP1 only — small, fuzzable', 'TP1 + TP2 — historically buggy', 'commutativity by construction'],
  ['Per-char metadata', 'none (indices)', 'state vectors', 'ids + tombstones (GC is hard)'],
  ['Server can validate/reject ops (ACL, schema, size)', '✅ every op passes the sequencer', '❌', 'possible with a server, but merge happens anywhere'],
  ['Total order = revisions for history/undo/comments', '✅ free', '❌', 'version vectors / causal graph'],
  ['Offline / P2P', '⚠️ long rebases on reconnect', '✅', '✅ native'],
  ['Server cost', 'stateful sequencer per open doc', 'none', 'optional relay/storage'],
])}
${c.callout('info', 'The staff-level one-liner', 'Google already needs a server per doc for auth, durability, history, comments and search indexing. Once that server exists, using it as the sequencer turns the hardest part of OT (TP2) into a non-problem and keeps the document model compact. That is why Docs is OT and why most new local-first apps are CRDTs — different starting constraints. Compare in <a href="#/crdts">CRDTs</a>.')}

<h2>10. Deep-dive interview: "Two people type in the same place"</h2>
${c.dialogue([
  { who: 'i', text: 'Two users type at the same position at the same moment. Walk me through exactly what happens.' },
  { who: 'bad', text: 'We lock the paragraph while someone types, or the server uses timestamps and the latest write wins.' },
  { who: 'note', text: 'Locking kills the "sub-second co-editing" requirement; LWW on text loses keystrokes. Neither is collaboration.' },
  { who: 'good', text: 'Both apply their op locally — zero latency. Both send {op, baseRev=41, client_id, client_seq}. The collab server owning the doc is a single sequencer: the first op becomes rev 42 as-is. The second still says baseRev 41, so the server transforms it over rev 42 — ins@6 vs ins@6 is a tie, broken deterministically — appends it durably as rev 43, acks its author and broadcasts it. The first author receives rev 43 and applies it; the second receives rev 42 while its op is outstanding, so its client transforms both with the same function and orientation. Everyone converges at rev 43.' },
  { who: 'i', text: 'Why does the tie-break need to be "deterministic"? Both sides just pick one.' },
  { who: 'c', text: 'Because the server and the client compute the same transform independently. If the server says "incoming op wins ties" but the client code says "server op wins", the two replicas order the inserts differently: silent divergence. One shared transform library, same argument order — <code>transform(clientOp, serverOp)</code> on both sides — and a checksum broadcast every N revisions so a bug becomes a resync, not corruption.' },
  { who: 'i', text: 'Why not let clients send many ops in flight? It would cut latency.' },
  { who: 'c', text: 'One in-flight op per client means the server only needs <code>baseRev</code> to know what the op is relative to, and the client only transforms against a single pending + buffer. Latency is already hidden by local echo. Throughput is fine: while waiting, everything is composed into one buffer, so a fast typist sends at most one message per RTT — which is also natural batching.' },
  { who: 'i', text: 'A client was offline for an hour on a busy doc. 40,000 revisions happened.' },
  { who: 'c', text: 'Its buffer composes to one op, so the server transforms one op over 40K ops — fine CPU-wise (tens of ms) if those ops are in memory, but I keep only ~10K in RAM. Beyond the window I reply RESYNC: client fetches snapshot + tail, and its pending op is rebased by replaying the missed ops from the op log in a batch job, or as a last resort a 3-way text merge with a "we merged your offline edits" banner. And I rate-limit how many such rebases a session server does in parallel. <a href="#/offline-editing-sync">Offline editing</a> goes deeper.' },
  { who: 'i', text: 'Where exactly do you ack — before or after the write?' },
  { who: 'c', text: 'After the durable, fenced append: <code>UPDATE documents … WHERE head_rev=$rev-1 AND owner_epoch=$epoch</code> then insert the op row (or CheckAndMutate on the Bigtable head row). If the epoch check fails I am no longer owner — I must not ack or broadcast, I drop the doc and tell clients to reconnect. An acked op is never lost; an unacked op is retried with the same client_seq and deduped by the UNIQUE key.' },
  { who: 'i', text: 'Last one: why not just use a CRDT and skip all this?' },
  { who: 'c', text: 'For Docs specifically we already need the server for ACL checks on every op, durability, revision numbers for history and comment anchors, and search indexing. With that server, OT needs only TP1 and no per-character ids or tombstones, so a 1 M-char doc stays a compact string + runs. CRDTs win when offline-first or P2P is the primary requirement. I would call it a constraint-driven choice, not a religion.' },
], 'Mock interview — OT core')}

<h2>11. Failure scenarios</h2>
${c.scenario({
  title: 'Reconnect storm: thousands of stale clients rebase at once',
  severity: 'high',
  context: 'A gateway deploy drops 400 K sockets in one cell. Clients reconnect within seconds, each with pending ops based on revisions up to 90 s old. A hot doc (300 editors in an all-hands) has advanced ~40 K revisions.',
  symptoms: ['Doc session server CPU 100%, op ack p99 from 80 ms to 9 s', 'Clients stuck in AwaitingConfirm, "Trying to connect…" banner', 'GC pauses from holding long op windows in memory'],
  rootCause: 'Each reconnecting client\'s op is transformed over every missed op; the hot doc does 300 × 40 K transforms on one single-threaded sequencer, while also serving live traffic.',
  impact: 'The busiest docs freeze exactly when people are watching them; retries amplify load (thundering herd).',
  solutions: [
    { name: 'Compose + bounded rebase window', how: 'Clients send one composed op; server keeps N=10 K recent ops; older → RESYNC (snapshot + tail, rebase off the hot path).', pros: ['O(missed ops) once per client', 'bounded memory'], cons: ['RESYNC path must be well tested'], when: 'Always.' },
    { name: 'Jittered reconnect + admission control', how: 'Exponential backoff with full jitter; per-doc reconnect token bucket; prioritise editors over viewers.', pros: ['Flattens the spike'], cons: ['Some users wait a few seconds longer'], when: 'Any mass-disconnect (deploys, gateway failover).' },
    { name: 'Pre-compose the server window', how: 'Compose missed ops into chunks (e.g. per 1 K revisions) so one transform covers many revisions.', pros: ['~1000× fewer transform calls'], cons: ['chunks must be invalidated on compaction'], when: 'Hot docs with long tails.' },
  ],
  takeaway: 'Transform is cheap; transforming against a long history is not. Bound the history, compose aggressively, and smooth the herd.',
})}
${c.scenario({
  title: 'Silent divergence from a tie-break mismatch',
  severity: 'critical',
  context: 'A mobile client team re-implemented transform in Kotlin. For inserts at the same index they let the server op win; the server (and web client) let the incoming client op win.',
  symptoms: ['Rare reports: "my text appears in a different order on my phone"', 'Doc checksum mismatches cluster on Android', 'Only when two people type at the exact same index within one RTT'],
  rootCause: 'TP1 holds only if both sides of the diamond use the SAME transform with the SAME priority. Two implementations with opposite tie-breaks converge on different strings.',
  impact: 'Replica divergence — the worst bug class in collaborative editing; edits after the divergence apply at wrong indices and can corrupt further.',
  solutions: [
    { name: 'One transform implementation everywhere', how: 'Share the core via WASM/Kotlin-multiplatform/J2CL, or generate from one spec; conformance test vectors in CI.', pros: ['eliminates the class of bug'], cons: ['build complexity'], when: 'Any multi-platform OT product.' },
    { name: 'Checksums + automatic resync', how: 'Server sends hash(doc@rev) every 100 revs; client compares, on mismatch reloads snapshot and re-applies pending ops; log + alert.', code: { lang: 'js', title: 'client check', code: "onChecksum(rev, h) { if (rev === this.rev && hash(this.doc) !== h) this.resync('checksum-mismatch'); }" }, pros: ['turns corruption into a blip', 'measurable'], cons: ['hashing cost on big docs (hash incrementally)'], when: 'Always — defence in depth.' },
  ],
  takeaway: 'Convergence is a property of the pair (server transform, client transform). Treat the transform function as a protocol, version it and fuzz it.',
})}
${c.scenario({
  title: 'Lost ack → duplicate insert',
  severity: 'medium',
  context: 'The server committed rev 812 and the ack was lost in a socket reset. The client reconnects and re-sends the same outstanding op.',
  symptoms: ['"hellohello" duplicated text after flaky Wi-Fi', 'doc_operations has two rows with identical op bodies from one client'],
  rootCause: 'The retry was treated as a new op and transformed/applied a second time.',
  impact: 'User-visible duplication; erodes trust ("the editor garbles my text").',
  solutions: [
    { name: 'Idempotency key (client_id, client_seq)', how: 'UNIQUE (doc_id, client_id, client_seq). On retry the server returns the stored rev and the client treats it as an ack, then replays revisions it missed.', pros: ['exactly-once effect on top of at-least-once delivery'], cons: ['dedupe table/index per doc'], when: 'Always.' },
  ],
  takeaway: 'At-least-once delivery + idempotent apply = exactly-once effect. The key is per client session, not per user.',
})}
${c.scenario({
  title: 'Poison op crashes the doc session loop',
  severity: 'high',
  context: 'A buggy browser extension mutates the editor DOM; the client generates an op whose base length is 3 chars longer than the doc at baseRev.',
  symptoms: ['Doc session server panics on apply; supervisor restarts it; the client resends the same op; crash loop', 'Every collaborator on that doc disconnected'],
  rootCause: 'No validation between transform and apply; a single client can take down a doc for everyone.',
  impact: 'Doc unavailable (all editors), noisy restarts on the host.',
  solutions: [
    { name: 'Validate + quarantine', how: 'Check base length, op size limits and attribute schema before transform; reject with INVALID_OP; after K rejections force the client to RESYNC.', pros: ['blast radius = one client'], cons: ['a slightly more complex error path'], when: 'Always.' },
    { name: 'Crash isolation per doc', how: 'Recover panics per doc goroutine/actor; never per process.', pros: ['other docs unaffected'], cons: ['must ensure state is reloaded clean'], when: 'Multi-doc session servers (S4+).' },
  ],
  takeaway: 'The sequencer is a shared single point per doc — treat every incoming op as untrusted input.',
})}

<h2>12. Hard follow-up questions</h2>
${c.details('1. Prove (informally) that Jupiter converges with only TP1.', `<p>The server log is a total order. Each client has state = server prefix + its own pending ops (outstanding, buffer). When remote op s arrives, the client is at the diamond corner (prefix · pending) and the server at (prefix · s); transform(pending, s) yields (pending′, s′) with prefix·pending·s′ = prefix·s·pending′ by TP1 — one 2-way diamond at a time. Induction on received messages: every client state equals server prefix composed with transformed pending ops; when pending is empty the states are equal.</p>`)}
${c.details('2. Why does the server not need to know client state vectors?', `<p>One op in flight + FIFO channels: the client\'s <code>baseRev</code> fully identifies what it has seen (everything up to baseRev, plus its own outstanding op which the server hasn\'t committed yet). No vector clocks, unlike P2P OT.</p>`)}
${c.details('3. Cursor positions of other users — are they ops?', `<p>No — presence is ephemeral, not in the op log. But a remote cursor is an index, so each client maps it through every op it applies (<code>mapIndex(op, idx)</code>, inserts at the cursor push it right except for the author). Presence messages carry the rev they refer to; a client transforms a stale cursor forward. See <a href="#/realtime-sync-presence">realtime sync &amp; presence</a>.</p>`)}
${c.details('4. Comments are anchored to a range. How do anchors survive edits?', `<p>Store <code>{start_rev, start, end}</code>; to render at head, map start/end through every op since start_rev (same mapIndex). Persist re-anchored ranges periodically so you never map over millions of ops. If the whole range is deleted the comment becomes "orphaned" (shown in the sidebar with the quoted text).</p>`)}
${c.details('5. Tables, lists, images — does OT still work?', `<p>Yes, but the transform matrix grows with the op types (split cell, merge rows, move block…). Google Docs keeps a linear model with structural markers (paragraph/table boundaries as special characters with attributes), so most structural edits reduce to insert/delete/format over a sequence. Tree OT exists but the transform count grows quadratically with op types — keep the model linear where you can.</p>`)}
${c.details('6. How big can the server transform window be before you shard the doc?', `<p>You don't shard a doc — it is the unit of ordering. A doc session handles ~100 editors × 3 ops/s = 300 ops/s peak; transform + apply ≈ 10 µs each → 3 ms CPU/s. The limit is fan-out to viewers (10 K+) — solved with a broadcast tier, not by splitting the sequencer.</p>`)}
${c.details('7. Could you run the OT sequencer in the database instead (e.g. a Spanner transaction per op)?', `<p>You could serialize appends with a transaction on the head row, but you would still need the recent op window to transform, and every op would pay a commit plus contention on one row (~5–15 ms each, serialized). In-memory sequencer + batched durable append (group commit) gets the same ordering with 10–50× more throughput per doc.</p>`)}
${c.details('8. What changes for undo when the inverse conflicts (Bob already deleted the text Alice inserted)?', `<p>Transform shrinks the inverse delete to zero — the undo becomes a no-op for that part, which is the intuitive result. Undoing a delete whose neighbourhood Bob rewrote re-inserts the text at the transformed position — possibly in a sentence that no longer makes sense; products accept this. Undo of formatting restores the old attribute only where no later op changed the same key (transform with priority to later ops).</p>`)}

<h2>13. Quiz</h2>
${c.quiz([
  { q: 'Alice inserts "X" at 5 and Bob deletes chars [2,4) concurrently. After transform, where does Alice\'s insert land on Bob\'s replica?', options: ['5', '3', '2', '7'], answer: 1, explain: 'The delete removed 2 chars before index 5, so the insert moves left by 2 → 3.' },
  { q: 'Which property does central-server (Jupiter) OT need?', options: ['TP1 only', 'TP2 only', 'TP1 and TP2', 'Neither — it uses timestamps'], answer: 0, explain: 'A single total order means each client transforms along one path; TP2 is only needed when ops can be transformed along different paths (P2P).' },
  { q: 'A client in AwaitingConfirm types 3 more characters. What does it send?', options: ['3 more messages immediately', 'Nothing yet — they are composed into the buffer and sent after the ack', 'It drops them', 'It resends the outstanding op'], answer: 1, explain: 'At most one op in flight; the buffer is composed and sent when the ack arrives.' },
  { q: 'Two concurrent deletes overlap: A deletes [2,8), B deletes [5,10). What does A′ delete after B is applied?', options: ['[2,8)', '[2,5) — 3 chars', '[2,10)', 'nothing'], answer: 1, explain: 'Chars 5–7 are already gone; A′ deletes only the part still present: indices 2,3,4.' },
  { q: 'When should the collab server ack an op to its author?', options: ['On receipt', 'After transform', 'After the durable, epoch-fenced append', 'After all collaborators applied it'], answer: 2, explain: 'Ack means "never lost". Fencing guarantees a deposed owner cannot ack.' },
  { q: 'Bob inserts text inside a range Alice concurrently bolds. With the transform on this page, is Bob\'s text bold?', options: ['Yes on all replicas', 'No on all replicas', 'Depends on the replica', 'Only for Alice'], answer: 1, explain: 'The format is transformed around the insertion (split). Either policy is fine as long as it is the same everywhere.' },
  { q: 'Why is "restore the snapshot before my change" a bad undo in a shared doc?', options: ['It is slow', 'It wipes concurrent edits by others made after my change', 'It breaks the op log', 'It is not idempotent'], answer: 1, explain: 'Selective undo inverts only your op and transforms it over later ops.' },
  { q: 'What turns a retried op into exactly-once?', options: ['TCP', 'Server-side dedupe on (client_id, client_seq)', 'Lamport clocks', 'Larger timeouts'], answer: 1, explain: 'The UNIQUE key makes the append idempotent; the server returns the original rev.' },
])}

<h2>14. Key takeaways</h2>
${c.takeaways([
  'An op is relative to the doc state its author saw; <b>transform</b> re-bases it over concurrent ops so every replica converges.',
  'Central-server (Jupiter) OT needs only <b>TP1</b>; the server\'s revision order removes the TP2 problem that sank most P2P OT algorithms.',
  'Clients are a 3-state machine: <b>Synchronized → AwaitingConfirm → AwaitingWithBuffer</b>; one op in flight, everything else composed.',
  'Server per doc: <b>validate → transform over missed revs → durable fenced append → ack → broadcast</b>. Ack after durability; dedupe by (client_id, client_seq).',
  'Same transform, same orientation, same tie-break on every platform — plus checksums. Divergence is silent otherwise.',
  'Rich text = attributes on retains; same-key conflicts resolved by priority; undo = invert + transform over later ops, submitted as a new op.',
  'OT is cheap per op; the danger is rebasing long histories (offline, reconnect storms) — bound the window, compose, resync.',
])}
`;
      const $ = (s) => root.querySelector(s);
      const esc = c.esc;
      const NAMES = ['A', 'B', 'C'];
      const ATTR = { bold: { bold: true }, italic: { italic: true }, red: { color: 'red' }, blue: { color: 'blue' }, unbold: { bold: null } };
      const COLORS = { red: '#f87171', blue: '#60a5fa' };
      const key = (doc) => JSON.stringify(doc.map((x) => [x.ch, Object.keys(x.a).sort().map((k) => k + '=' + x.a[k])]));
      function renderRich(doc) {
        if (!doc.length) return '<span class="muted">(empty)</span>';
        let out = '', i = 0;
        while (i < doc.length) {
          let j = i; const k0 = JSON.stringify(doc[i].a);
          while (j < doc.length && JSON.stringify(doc[j].a) === k0) j++;
          const a = doc[i].a; const st = [];
          if (a.bold) st.push('font-weight:800'); if (a.italic) st.push('font-style:italic');
          if (a.color) st.push('color:' + (COLORS[a.color] || a.color));
          if (a.color || a.bold) st.push('text-decoration:underline dotted #475569');
          out += '<span style="' + st.join(';') + '">' + esc(doc.slice(i, j).map((x) => x.ch).join('')) + '</span>';
          i = j;
        }
        return out;
      }
      const showDoc = (s) => (s.length ? esc(s) : '<span class="muted">(empty)</span>');

      /* ---------------- Lab: transform playground ---------------- */
      function pgBuild(side, n) {
        const t = $('#ot-pg-' + side + 't').value;
        let p = Math.max(0, +$('#ot-pg-' + side + 'p').value || 0);
        let L = Math.max(1, +$('#ot-pg-' + side + 'l').value || 1);
        if (t === 'ins') { p = Math.min(p, n); return OT.ins(n, p, $('#ot-pg-' + side + 'x').value || 'x'); }
        if (n === 0) return [];
        p = Math.min(p, n - 1); L = Math.min(L, n - p);
        if (t === 'del') return OT.del(n, p, L);
        return OT.fmt(n, p, L, ATTR[$('#ot-pg-' + side + 'a').value]);
      }
      function ruleText(a, b) {
        const ty = (op) => (op.some((x) => x.i != null) ? 'ins' : op.some((x) => x.d != null) ? 'del' : 'fmt');
        const pair = ty(a) + '/' + ty(b);
        return {
          'ins/ins': 'insert vs insert: the later index shifts right by the other insert\'s length; equal index → the tie-break decides who goes first.',
          'ins/del': 'insert vs delete: deletes before the insert pull it left; an insert inside the deleted range collapses to the start of the hole.',
          'del/ins': 'delete vs insert: an insert inside the range splits the delete in two so the new text survives.',
          'del/del': 'delete vs delete: each side deletes only what the other has not already deleted (overlap removed once).',
          'fmt/ins': 'format vs insert: the range shifts/grows around the insert; the inserted text itself is not formatted.',
          'ins/fmt': 'insert vs format: the insert is unaffected; the format range is split around it.',
          'fmt/fmt': 'format vs format: different keys both apply; the same key on overlapping chars → the priority side wins.',
          'fmt/del': 'format vs delete: the format range shrinks by the deleted characters.',
          'del/fmt': 'delete vs format: delete is unaffected; formatting deleted chars is dropped.',
        }[pair] || '';
      }
      function pgRun() {
        const d = OT.fromText($('#ot-pg-doc').value);
        const n = d.length;
        const a = pgBuild('a', n).length ? pgBuild('a', n) : [{ r: n }], b = pgBuild('b', n).length ? pgBuild('b', n) : [{ r: n }];
        const aWins = $('#ot-pg-prio').value === 'a';
        let out;
        try {
          const [a2, b2] = OT.transform(a, b, aWins);
          const dA = OT.apply(d, a), dB = OT.apply(d, b), r1 = OT.apply(dA, b2), r2 = OT.apply(dB, a2);
          const ok = key(r1) === key(r2);
          const edge = (cls, lbl, op0, op1) => {
            const changed = op1 && OT.describe(op0) !== OT.describe(op1);
            return `<div class="ot-edge ${cls}">${lbl}: <b>${esc(OT.describe(op1 || op0))}</b>${changed ? `<br><span class="small" style="color:#fb923c">was ${esc(OT.describe(op0))} — indices re-based</span>` : op1 ? '<br><span class="small muted">unchanged</span>' : ''}</div>`;
          };
          out = `<div class="ot-diamond">
            <div></div><div class="ot-node"><span class="lbl">base d</span>${renderRich(d)}</div><div></div>
            ${edge('a', '↙ A', a)}<div></div>${edge('b', 'B ↘', b)}
            <div class="ot-node"><span class="lbl">d · A (Alice's screen)</span>${renderRich(dA)}</div><div class="small muted">transform(A, B)<br>ties → ${aWins ? 'A' : 'B'}</div><div class="ot-node"><span class="lbl">d · B (Bob's screen)</span>${renderRich(dB)}</div>
            ${edge('b', "↘ B′", b, b2)}<div></div>${edge('a', "A′ ↙", a, a2)}
            <div class="ot-node"><span class="lbl">d · A · B′</span>${renderRich(r1)}</div>
            <div><span class="ot-badge ${ok ? 'ok' : 'bad'}">${ok ? 'TP1 ✓ converged' : 'DIVERGED'}</span></div>
            <div class="ot-node"><span class="lbl">d · B · A′</span>${renderRich(r2)}</div>
          </div><p class="small" style="margin-top:8px">📐 ${esc(ruleText(a, b))}</p>`;
        } catch (e) { out = `<p class="bad">${esc(e.message)}</p>`; }
        $('#ot-pg-out').innerHTML = out;
      }
      function pgPreset(doc, A, B) {
        $('#ot-pg-doc').value = doc;
        [['a', A], ['b', B]].forEach(([s, o]) => {
          $('#ot-pg-' + s + 't').value = o.t; $('#ot-pg-' + s + 'p').value = o.p;
          if (o.l != null) $('#ot-pg-' + s + 'l').value = o.l; if (o.x != null) $('#ot-pg-' + s + 'x').value = o.x; if (o.a) $('#ot-pg-' + s + 'a').value = o.a;
        });
        pgRun();
      }
      root.querySelectorAll('[id^="ot-pg-"]').forEach((el) => { if (el.tagName !== 'BUTTON') { el.addEventListener('input', pgRun); el.addEventListener('change', pgRun); } });
      $('#ot-pg-p1').onclick = () => pgPreset('Hello world', { t: 'ins', p: 6, x: 'big ' }, { t: 'ins', p: 6, x: 'brave ' });
      $('#ot-pg-p2').onclick = () => pgPreset('Hello world', { t: 'ins', p: 6, x: 'dear ' }, { t: 'del', p: 0, l: 6 });
      $('#ot-pg-p3').onclick = () => pgPreset('abcdefghij', { t: 'del', p: 2, l: 6 }, { t: 'del', p: 5, l: 5 });
      $('#ot-pg-p4').onclick = () => pgPreset('Hello wonderful world', { t: 'del', p: 6, l: 10 }, { t: 'ins', p: 10, x: 'BIG' });
      $('#ot-pg-p5').onclick = () => pgPreset('The quick brown fox', { t: 'fmt', p: 4, l: 11, a: 'bold' }, { t: 'ins', p: 10, x: 'very ' });
      $('#ot-pg-p6').onclick = () => pgPreset('The quick brown fox', { t: 'fmt', p: 4, l: 11, a: 'red' }, { t: 'fmt', p: 10, l: 9, a: 'blue' });
      pgRun();

      /* ---------------- Lab: fuzzer ---------------- */
      const FZ = { tp1: null, tp2: null, sys: null, busy: false };
      function randOpGen(rand, withFmt) {
        const ALPH = 'abcdefgh'; const ri = (k) => Math.floor(rand() * k);
        const rstr = (k) => Array.from({ length: k }, () => ALPH[ri(ALPH.length)]).join('');
        const FA = [{ bold: true }, { bold: null }, { italic: true }, { color: 'red' }, { color: 'blue' }];
        return {
          ri, rstr,
          op(n) {
            const op = []; let left = n;
            const parts = 1 + ri(3);
            for (let k = 0; k < parts; k++) {
              const r = ri(left + 1); op.push({ r }); left -= r;
              const t = ri(withFmt ? 3 : 2);
              if (t === 0) op.push({ i: rstr(1 + ri(3)), a: withFmt && rand() < 0.3 ? { bold: true } : undefined });
              else if (t === 1 && left > 0) { const dd = 1 + ri(Math.min(3, left)); op.push({ d: dd }); left -= dd; }
              else if (t === 2 && left > 0) { const f = 1 + ri(Math.min(4, left)); op.push({ r: f, a: FA[ri(FA.length)] }); left -= f; }
            }
            op.push({ r: left });
            return OT.norm(op);
          },
        };
      }
      const fzLog = sim.logger($('#ot-fz-log'));
      function fzChart() {
        const v = (x, k) => (x ? x[k] : 0);
        sim.barChart($('#ot-fz-chart'), {
          labels: ['TP1 ok', 'TP1 fail', 'TP2 ok', 'TP2 violations', 'Jupiter converged', 'Jupiter diverged'],
          values: [v(FZ.tp1, 'ok'), v(FZ.tp1, 'bad'), v(FZ.tp2, 'ok'), v(FZ.tp2, 'bad'), v(FZ.sys, 'ok'), v(FZ.sys, 'bad')],
          colors: [sim.colors.hit, sim.colors.miss, sim.colors.hit, sim.colors.warn, sim.colors.hit, sim.colors.miss],
          fmt: (x) => sim.fmt(x),
        });
      }
      function setStat(id, v) { const el = root.querySelector('#' + id + ' .stat-value') || root.querySelector('#' + id); if (el) el.textContent = v; }
      function fzRun(kind) {
        if (FZ.busy) return;
        FZ.busy = true;
        const N = +$('#ot-fz-n').value, withFmt = $('#ot-fz-fmt').checked;
        const rand = sim.rng(+$('#ot-fz-seed').value || 1);
        const G = randOpGen(rand, withFmt);
        const total = kind === 'sys' ? Math.max(20, Math.round(N / 100)) : N;
        const res = { ok: 0, bad: 0 }; let done = 0; const t0 = performance.now(); let shown = false;
        fzLog.log(`▶ ${kind === 'tp1' ? 'TP1' : kind === 'tp2' ? 'TP2 (3 sites, P2P)' : 'Jupiter system'} fuzz: ${sim.fmt(total)} ${kind === 'sys' ? 'runs' : 'cases'}${withFmt ? ' incl. formatting' : ''}`, 'info');
        const one = () => {
          if (kind === 'tp1') {
            const d = OT.fromText(G.rstr(G.ri(12)));
            if (withFmt) d.forEach((x) => { if (rand() < 0.3) x.a = { bold: true }; });
            const a = G.op(d.length), b = G.op(d.length); const aw = rand() < 0.5;
            const [a2, b2] = OT.transform(a, b, aw);
            if (key(OT.apply(OT.apply(d, a), b2)) === key(OT.apply(OT.apply(d, b), a2))) res.ok++; else { res.bad++; if (!shown) { shown = true; fzLog.log('TP1 counter-example: ' + esc(JSON.stringify({ d: OT.text(d), a, b })), 'err'); } }
          } else if (kind === 'tp2') {
            const d = OT.fromText(G.rstr(G.ri(6)));
            const a = G.op(d.length), b = G.op(d.length), cc = G.op(d.length);
            const T = (x, sx, y, sy) => OT.transform(x, y, sx < sy)[0];
            const b1 = T(b, 1, a, 0), a1 = T(a, 0, b, 1);
            const c1 = T(T(cc, 2, a, 0), 2, b1, 1), c2 = T(T(cc, 2, b, 1), 2, a1, 0);
            const r1 = OT.apply(OT.apply(OT.apply(d, a), b1), c1), r2 = OT.apply(OT.apply(OT.apply(d, b), a1), c2);
            if (key(r1) === key(r2)) res.ok++;
            else {
              res.bad++;
              if (!shown && !withFmt) {
                shown = true;
                fzLog.log(`TP2 counter-example on "${esc(OT.text(d))}": site0 a=<b>${esc(OT.describe(a))}</b>, site1 b=<b>${esc(OT.describe(b))}</b>, site2 c=<b>${esc(OT.describe(cc))}</b>`, 'warn');
                fzLog.log(`&nbsp;&nbsp;path a→b′→c″ = "${esc(OT.text(r1))}"  vs  path b→a′→c″ = "${esc(OT.text(r2))}" — same ops, different order, different text`, 'warn');
              } else if (!shown) { shown = true; fzLog.log('TP2 violation found (enable plain-text only for a readable example)', 'warn'); }
            }
          } else {
            const k = 2 + G.ri(3); const S = new JupiterServer('hello');
            const C = Array.from({ length: k }, (_, i) => new JupiterClient(i, 'hello'));
            const up = C.map(() => []), down = C.map(() => []);
            const pump = (cl, r) => { if (r.send) up[cl.id].push(r.send); };
            let steps = 0;
            while ((steps < 120 || up.some((q) => q.length) || down.some((q) => q.length)) && steps < 4000) {
              steps++;
              const ch = G.ri(3);
              if (ch === 0 && steps < 120) { const cl = C[G.ri(k)]; const op = G.op(cl.doc.length); if (!OT.isNoop(op)) pump(cl, cl.applyLocal(op)); }
              else if (ch === 1) { const i = G.ri(k); if (up[i].length) { const m = up[i].shift(); const r = S.receive(i, m.baseRev, m.op, m.seq); C.forEach((_, j) => down[j].push(j === i ? { ack: 1 } : { op: r.op })); } }
              else { const i = G.ri(k); if (down[i].length) { const m = down[i].shift(); if (m.ack) pump(C[i], C[i].serverAck()); else C[i].applyServer(m.op); } }
            }
            if (C.every((cl) => key(cl.doc) === key(S.doc))) res.ok++; else res.bad++;
          }
        };
        const chunk = () => {
          if (ctx.dead) return;
          const end = Math.min(total, done + (kind === 'sys' ? 5 : 400));
          for (; done < end; done++) one();
          $('#ot-fz-bar').style.width = (100 * done / total).toFixed(1) + '%';
          const ms = performance.now() - t0;
          if (kind === 'tp1') setStat('ot-fz-s1', sim.fmt(done) + ' / ' + res.bad);
          if (kind === 'tp2') setStat('ot-fz-s2', sim.fmt(done) + ' / ' + res.bad);
          if (kind === 'sys') setStat('ot-fz-s3', res.ok + ' / ' + done);
          setStat('ot-fz-s4', sim.fmt(Math.round(done / Math.max(ms, 1) * 1000)) + (kind === 'sys' ? ' runs/s' : ' cases/s'));
          FZ[kind] = res; fzChart();
          if (done < total) ctx.timeout(chunk, 0);
          else {
            FZ.busy = false;
            if (kind === 'tp1') fzLog.log(`TP1: ${sim.fmt(res.ok)} passed, ${res.bad} failed ${res.bad ? '' : '✓ (every concurrent pair converged)'}`, res.bad ? 'err' : 'ok');
            if (kind === 'tp2') fzLog.log(`TP2: ${sim.fmt(res.bad)} of ${sim.fmt(total)} triples (${sim.pct(res.bad / total)}) diverge without a central order → this is why Docs uses a server sequencer.`, 'warn');
            if (kind === 'sys') fzLog.log(`Jupiter: ${res.ok}/${total} random multi-client runs converged (random typing, random delivery interleavings, formatting).`, res.bad ? 'err' : 'ok');
          }
        };
        chunk();
      }
      $('#ot-fz-tp1').onclick = () => fzRun('tp1');
      $('#ot-fz-tp2').onclick = () => fzRun('tp2');
      $('#ot-fz-sys').onclick = () => fzRun('sys');
      fzChart();

      /* ---------------- Lab: Jupiter simulator ---------------- */
      const LAT0 = [500, 1200, 800];
      let J = null;
      function smSvg(i) {
        const st = ['Synchronized', 'AwaitingConfirm', 'AwaitingWithBuffer'];
        const xs = [4, 134, 264];
        return `<svg class="ot-sm" id="ot-j-sm-${i}" viewBox="0 0 392 66" preserveAspectRatio="xMidYMid meet">
          <defs><marker id="ot-arr-${i}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#64748b"/></marker></defs>
          ${st.map((s, k) => `<g data-st="${s}"><rect x="${xs[k]}" y="4" width="124" height="24" rx="6"/><text x="${xs[k] + 62}" y="20">${s}</text></g>`).join('')}
          <path d="M128,16 L134,16" marker-end="url(#ot-arr-${i})"/><path d="M258,16 L264,16" marker-end="url(#ot-arr-${i})"/>
          <path d="M326,28 C326,50 196,50 196,30" marker-end="url(#ot-arr-${i})"/><path d="M196,28 C196,54 66,54 66,30" marker-end="url(#ot-arr-${i})"/>
          <text x="262" y="60" style="font-size:9.5px;fill:#94a3b8">ack: send buffer</text><text x="131" y="63" style="font-size:9.5px;fill:#94a3b8">ack</text>
        </svg>`;
      }
      function jReset(base) {
        const n = +$('#ot-j-n').value;
        const lats = J ? J.clients.map((x) => x.lat) : LAT0.slice();
        base = base != null ? base : 'Hello world';
        J = { n, base, mode: $('#ot-j-mode').value, t: 0, server: new JupiterServer(base), sText: base, sRevs: [], msgs: [], tlog: [], seqId: 0, last: {},
          clients: Array.from({ length: n }, (_, i) => ({ cl: new JupiterClient(i, base), text: base, lat: lats[i] != null ? lats[i] : LAT0[i], nseq: 0 })) };
        $('#ot-j-clients').style.gridTemplateColumns = `repeat(${n}, minmax(0, 1fr))`;
        $('#ot-j-clients').innerHTML = J.clients.map((x, i) => `<div class="ot-card">
          <h4><span class="ot-c${NAMES[i]}">💻 Client ${NAMES[i]}</span><span class="small muted mono">client_id tab-${NAMES[i].toLowerCase()}</span></h4>
          <div class="ot-row"><label class="small">latency <input type="range" id="ot-j-lat-${i}" min="0" max="3000" step="50" value="${x.lat}"> <span class="control-val" id="ot-j-latv-${i}">${x.lat} ms</span></label></div>
          <textarea id="ot-j-ta-${i}" spellcheck="false">${esc(base)}</textarea>
          ${smSvg(i)}
          <div class="ot-meta" id="ot-j-meta-${i}"></div></div>`).join('');
        $('#ot-j-net').innerHTML = J.clients.map((x, i) => `
          <div class="ot-lane"><span class="ot-c${NAMES[i]}">${NAMES[i]} → server</span><div class="ot-track" id="ot-j-up-${i}"></div><span class="dim">ops</span></div>
          <div class="ot-lane"><span class="ot-c${NAMES[i]}">server → ${NAMES[i]}</span><div class="ot-track" id="ot-j-dn-${i}"></div><span class="dim">acks / ops</span></div>`).join('');
        J.clients.forEach((x, i) => {
          const ta = $('#ot-j-ta-' + i);
          ta.addEventListener('input', () => jLocal(i));
          $('#ot-j-lat-' + i).addEventListener('input', (e) => { x.lat = +e.target.value; $('#ot-j-latv-' + i).textContent = x.lat + ' ms'; });
        });
        jRender(true);
      }
      function jSend(ci, dir, m) {
        const k = ci + dir; const lat = J.clients[ci].lat;
        m.id = ++J.seqId; m.ci = ci; m.dir = dir; m.sentAt = J.t;
        m.arriveAt = Math.max(J.t + lat, (J.last[k] || 0) + 1); J.last[k] = m.arriveAt;
        J.msgs.push(m);
      }
      const primDesc = (prims) => prims.map((e) => (e.t === 'i' ? "ins '" + e.s + "'@" + e.pos : 'del ' + e.n + '@' + e.pos)).join(' · ') || 'no-op';
      function jLocal(i) {
        const x = J.clients[i]; const ta = $('#ot-j-ta-' + i); const nv = ta.value;
        if (J.mode === 'naive') {
          if (nv === x.text) return;
          const prims = OT.primitives(OT.diff(x.text, nv)); x.text = nv; x.nseq++;
          jSend(i, 'up', { kind: 'op', prims, seq: x.nseq, label: primDesc(prims) });
        } else {
          const old = OT.text(x.cl.doc); if (nv === old) return;
          const op = OT.diff(old, nv); const r = x.cl.applyLocal(op);
          if (r.send) jSend(i, 'up', { kind: 'op', op: r.send.op, baseRev: r.send.baseRev, seq: r.send.seq, label: OT.describe(r.send.op) + ' (base r' + r.send.baseRev + ')' });
        }
        jRender();
      }
      function setTa(i, txt, op) {
        const ta = $('#ot-j-ta-' + i); if (!ta) return;
        const s = ta.selectionStart, e = ta.selectionEnd; const focused = document.activeElement === ta;
        ta.value = txt;
        if (focused && op) { ta.selectionStart = OT.mapIndex(op, s); ta.selectionEnd = OT.mapIndex(op, e); }
      }
      function tl(html) { J.tlog.unshift(html); if (J.tlog.length > 60) J.tlog.pop(); }
      function deliver(m) {
        J.msgs.splice(J.msgs.indexOf(m), 1);
        J.t = Math.max(J.t, m.arriveAt);
        const nm = NAMES[m.ci];
        if (m.dir === 'up') {
          if (J.mode === 'naive') {
            J.sText = OT.applyNaive(J.sText, m.prims);
            J.sRevs.push({ rev: J.sRevs.length + 1, from: nm, seq: m.seq, desc: primDesc(m.prims) + '  (NOT transformed)' });
            tl(`<span class="bad">srv</span>: applied ${nm}'s <b>${esc(primDesc(m.prims))}</b> as-is (no transform)`);
            J.clients.forEach((_, j) => jSend(j, 'down', j === m.ci ? { kind: 'ack', label: 'ack' } : { kind: 'remote', prims: m.prims, label: nm + ': ' + primDesc(m.prims) }));
          } else {
            const res = J.server.receive(m.ci, m.baseRev, m.op, m.seq);
            if (!res.steps.length) tl(`srv: ${nm}'s <b>${esc(OT.describe(m.op))}</b> base r${m.baseRev} = head → no transform needed → <b>r${res.rev}</b>`);
            res.steps.forEach((s) => {
              const ch = OT.describe(s.before) !== OT.describe(s.after);
              tl(`srv: ${nm}'s op ⨯ r${s.against.rev} (${NAMES[s.against.from]}: ${esc(OT.describe(s.against.op))}): <span class="${ch ? 'chg' : 'same'}">${esc(OT.describe(s.before))} → ${esc(OT.describe(s.after))}</span>`);
            });
            if (res.steps.length) tl(`srv: commit ${nm}'s op as <b>r${res.rev}</b>`);
            J.sRevs.push({ rev: res.rev, from: nm, seq: m.seq, desc: JSON.stringify(res.op) });
            J.clients.forEach((_, j) => jSend(j, 'down', j === m.ci ? { kind: 'ack', rev: res.rev, label: 'ack r' + res.rev } : { kind: 'remote', op: res.op, rev: res.rev, label: 'r' + res.rev + ' ' + OT.describe(res.op) }));
          }
        } else {
          const x = J.clients[m.ci];
          if (J.mode === 'naive') {
            if (m.kind === 'remote') { x.text = OT.applyNaive(x.text, m.prims); setTa(m.ci, x.text); tl(`${nm}: applied remote <b>${esc(primDesc(m.prims))}</b> at the ORIGINAL index`); }
          } else if (m.kind === 'ack') {
            const r = x.cl.serverAck();
            tl(`${nm}: ack r${m.rev} → ${x.cl.state}${r.send ? ' (sends buffer)' : ''}`);
            if (r.send) jSend(m.ci, 'up', { kind: 'op', op: r.send.op, baseRev: r.send.baseRev, seq: r.send.seq, label: OT.describe(r.send.op) + ' (base r' + r.send.baseRev + ')' });
          } else {
            const res = x.cl.applyServer(m.op);
            if (!res.steps.length) tl(`${nm}: r${m.rev} applied directly (Synchronized)`);
            res.steps.forEach((s) => {
              const ch = OT.describe(s.before) !== OT.describe(s.after) || OT.describe(s.remoteBefore) !== OT.describe(s.remoteAfter);
              tl(`${nm}: ${s.what} ${esc(OT.describe(s.before))} ⨯ r${m.rev} ${esc(OT.describe(s.remoteBefore))}: <span class="${ch ? 'chg' : 'same'}">${s.what} → ${esc(OT.describe(s.after))}; remote applied as ${esc(OT.describe(s.remoteAfter))}</span>`);
            });
            setTa(m.ci, OT.text(x.cl.doc), res.applied);
          }
        }
      }
      function heads() {
        const hs = {};
        J.msgs.slice().sort((a, b) => a.arriveAt - b.arriveAt || a.id - b.id).forEach((m) => { const k = m.ci + m.dir; if (!hs[k]) hs[k] = m; });
        return Object.values(hs);
      }
      function nextMsg() { return J.msgs.slice().sort((a, b) => a.arriveAt - b.arriveAt || a.id - b.id)[0]; }
      function jRender(full) {
        const ot = J.mode === 'ot';
        J.clients.forEach((x, i) => {
          const cl = x.cl;
          root.querySelectorAll('#ot-j-sm-' + i + ' g').forEach((g) => g.classList.toggle('on', ot && g.dataset.st === cl.state));
          $('#ot-j-sm-' + i).style.opacity = ot ? 1 : 0.3;
          $('#ot-j-meta-' + i).innerHTML = ot
            ? `rev ${cl.rev} · outstanding: ${cl.outstanding ? esc(OT.describe(cl.outstanding)) : '—'} · buffer: ${cl.buffer ? esc(OT.describe(cl.buffer)) : '—'}`
            : `naive: local text only, no revisions, no transform`;
          if (full) setTa(i, ot ? OT.text(cl.doc) : x.text);
        });
        const hs = heads();
        J.clients.forEach((x, i) => {
          ['up', 'dn'].forEach((d) => {
            const dir = d === 'up' ? 'up' : 'down';
            const ms = J.msgs.filter((m) => m.ci === i && m.dir === dir).sort((a, b) => a.arriveAt - b.arriveAt);
            const step = $('#ot-j-step').value === 'step';
            $('#ot-j-' + d + '-' + i).innerHTML = ms.map((m, k) => {
              let p = step ? Math.max(8, 88 - k * 24) : Math.min(0.98, Math.max(0.02, (J.t - m.sentAt) / Math.max(1, m.arriveAt - m.sentAt))) * 84 + 8;
              if (dir === 'down') p = 100 - p;
              const cls = m.kind === 'op' ? 'up' : m.kind === 'ack' ? 'ack' : 'down';
              const head = hs.includes(m) ? ' head' : '';
              return `<span class="ot-chip ${cls}${head}" data-mid="${m.id}" style="left:${p}%" title="${esc(m.label)}">${esc(m.label)}</span>`;
            }).join('');
          });
        });
        $('#ot-j-srev').textContent = ot ? 'rev ' + J.server.log.length : 'naive, ' + J.sRevs.length + ' ops';
        $('#ot-j-sdoc').innerHTML = showDoc(ot ? OT.text(J.server.doc) : J.sText);
        $('#ot-j-revs').innerHTML = J.sRevs.slice(-14).reverse().map((r) => `<tr><td>${r.rev}</td><td class="ot-c${r.from}">tab-${r.from.toLowerCase()}</td><td>${r.seq}</td><td>${esc(r.desc)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">no ops yet — type in a client</td></tr>';
        $('#ot-j-tlog').innerHTML = J.tlog.map((h) => `<div>${h}</div>`).join('') || '<div class="muted">Transforms appear here as messages are delivered.</div>';
        const texts = ot ? J.clients.map((x) => OT.text(x.cl.doc)).concat([OT.text(J.server.doc)]) : J.clients.map((x) => x.text).concat([J.sText]);
        const busy = J.msgs.length > 0 || (ot && J.clients.some((x) => x.cl.state !== 'Synchronized'));
        const b = $('#ot-j-conv');
        if (busy) { b.className = 'ot-badge wait'; b.textContent = `${J.msgs.length} message(s) in flight…`; }
        else if (texts.every((t) => t === texts[0])) { b.className = 'ot-badge ok'; b.textContent = '✓ all replicas converged'; }
        else { b.className = 'ot-badge bad'; b.textContent = '✗ DIVERGED: ' + texts.map((t, k) => (k < J.n ? NAMES[k] : 'srv') + '="' + t + '"').join('  '); }
      }
      $('#ot-j-net').addEventListener('click', (e) => {
        const chip = e.target.closest('.ot-chip.head'); if (!chip) return;
        const m = J.msgs.find((x) => x.id === +chip.dataset.mid); if (m) { deliver(m); jRender(); }
      });
      $('#ot-j-next').onclick = () => { const m = nextMsg(); if (m) { deliver(m); jRender(); } };
      $('#ot-j-all').onclick = () => { let g = 0; let m; while ((m = nextMsg()) && g++ < 500) deliver(m); jRender(); };
      $('#ot-j-reset').onclick = () => jReset();
      $('#ot-j-n').onchange = () => { J = null; jReset(); };
      $('#ot-j-mode').onchange = () => jReset(J.base);
      $('#ot-j-step').onchange = () => jRender();
      function typeAt(i, pos, s) { const ta = $('#ot-j-ta-' + i); ta.value = ta.value.slice(0, pos) + s + ta.value.slice(pos); jLocal(i); }
      function delAt(i, pos, n) { const ta = $('#ot-j-ta-' + i); ta.value = ta.value.slice(0, pos) + ta.value.slice(pos + n); jLocal(i); }
      $('#ot-j-race').onclick = () => { jReset('Hello world'); typeAt(0, 6, 'big '); typeAt(1, 6, 'brave '); if (J.n > 2) typeAt(2, 11, '!'); jRender(); };
      $('#ot-j-insdel').onclick = () => { jReset('Hello wonderful world'); delAt(0, 6, 10); typeAt(1, 16, 'big '); jRender(); };
      $('#ot-j-burst').onclick = () => {
        jReset('Hello world');
        const s = ' again'; let k = 0;
        const tick = () => { if (ctx.dead || !J) return; typeAt(0, $('#ot-j-ta-0').value.length, s[k]); k++; if (k < s.length) ctx.timeout(tick, 140); };
        tick(); ctx.timeout(() => { if (J) typeAt(1, 0, '>> '); }, 300);
      };
      ctx.interval(() => {
        if (!J || $('#ot-j-step').value === 'step') return;
        if (!J.msgs.length) return;
        J.t += 50;
        let m; let g = 0;
        while ((m = nextMsg()) && m.arriveAt <= J.t && g++ < 50) deliver(m);
        jRender();
      }, 50);
      jReset();

      /* ---------------- Lab: rich text ---------------- */
      const RT_BASE = 'The quick brown fox jumps over the lazy dog';
      let RT;
      function rtReset(base) {
        const d = base || OT.fromText(RT_BASE);
        RT = { base: d, A: { doc: d, op: null }, B: { doc: d, op: null } };
        $('#ot-rt-out').innerHTML = '';
        rtRender();
      }
      function rtRender() {
        ['A', 'B'].forEach((u) => {
          $('#ot-rt-' + u + '-doc').innerHTML = renderRich(RT[u].doc);
          $('#ot-rt-' + u + '-ops').textContent = RT[u].op ? 'pending (vs base): ' + OT.describe(RT[u].op) : 'no local ops';
          $('#ot-rt-' + u + '-st').textContent = RT[u].op ? 'has unsynced edits' : 'in sync';
        });
      }
      function rtApply(u, act, f, t, txt) {
        const doc = RT[u].doc, n = doc.length;
        f = Math.max(0, Math.min(f, n)); t = Math.max(f, Math.min(t, n));
        let op;
        if (act === 'ins') op = OT.ins(n, f, txt || 'x');
        else if (t === f) return;
        else if (act === 'del') op = OT.del(n, f, t - f);
        else op = OT.fmt(n, f, t - f, ATTR[act]);
        RT[u].doc = OT.apply(doc, op);
        RT[u].op = RT[u].op ? OT.compose(RT[u].op, op) : op;
        rtRender();
      }
      ['A', 'B'].forEach((u) => {
        $('#ot-rt-' + u + '-go').onclick = () => rtApply(u, $('#ot-rt-' + u + '-act').value, +$('#ot-rt-' + u + '-f').value, +$('#ot-rt-' + u + '-t').value, $('#ot-rt-' + u + '-x').value);
      });
      function rtSet(u, act, f, t, x) { $('#ot-rt-' + u + '-act').value = act; $('#ot-rt-' + u + '-f').value = f; $('#ot-rt-' + u + '-t').value = t; if (x != null) $('#ot-rt-' + u + '-x').value = x; rtApply(u, act, f, t, x); }
      $('#ot-rt-p1').onclick = () => { rtReset(); rtSet('A', 'bold', 4, 19); rtSet('B', 'ins', 10, 10, 'very '); };
      $('#ot-rt-p2').onclick = () => { rtReset(); rtSet('A', 'red', 4, 19); rtSet('B', 'blue', 10, 25); };
      $('#ot-rt-p3').onclick = () => { rtReset(); rtSet('A', 'bold', 10, 19); rtSet('B', 'del', 4, 16); };
      $('#ot-rt-reset').onclick = () => rtReset();
      $('#ot-rt-sync').onclick = () => {
        const n = RT.base.length; const first = $('#ot-rt-first').value, second = first === 'A' ? 'B' : 'A';
        const nm = { A: 'Alice', B: 'Bob' };
        const X = RT[first].op || [{ r: n }], Y = RT[second].op || [{ r: n }];
        const [Y2, X2] = OT.transform(Y, X, true);   // the later op is the "incoming client op": it wins ties
        const r1 = OT.apply(OT.apply(RT.base, X), Y2), r2 = OT.apply(OT.apply(RT.base, Y), X2);
        const ok = key(r1) === key(r2);
        $('#ot-rt-out').innerHTML = `<div class="ot-card" style="margin-top:10px">
          <div class="mono small">rev 1 = ${nm[first]}: ${esc(OT.describe(X))}</div>
          <div class="mono small">rev 2 = ${nm[second]}: ${esc(OT.describe(Y))} <span style="color:#fb923c">→ transformed: ${esc(OT.describe(Y2))}</span></div>
          <div class="mono small">${nm[first]} receives rev 2 as: ${esc(OT.describe(Y2))} · ${nm[second]} rebases rev 1 to: ${esc(OT.describe(X2))}</div>
          <div class="grid-2" style="margin-top:6px"><div><span class="small muted">${nm[first]} after sync</span><div class="ot-rich">${renderRich(r1)}</div></div>
          <div><span class="small muted">${nm[second]} after sync</span><div class="ot-rich">${renderRich(r2)}</div></div></div>
          <p style="margin:6px 0 0"><span class="ot-badge ${ok ? 'ok' : 'bad'}">${ok ? '✓ identical formatting on both screens' : '✗ diverged'}</span>
          <span class="small muted"> Same-key overlap → ${nm[second]}'s value (ordered later by the server).</span></p></div>`;
        RT.base = r1; RT.A = { doc: r1, op: null }; RT.B = { doc: r1, op: null }; rtRender();
      };
      rtReset();

      /* ---------------- Lab: undo ---------------- */
      const UN_BASE = 'Plan: ship v1.';
      let U;
      function unReset() {
        U = { doc: OT.fromText(UN_BASE), hist: [] };
        $('#ot-un-a').value = UN_BASE; $('#ot-un-b').value = UN_BASE;
        $('#ot-un-why').innerHTML = '<span class="muted">No undo yet.</span>';
        unRender();
      }
      const WHO = { a: 'Alice', b: 'Bob' };
      function unRender() {
        $('#ot-un-hist').innerHTML = U.hist.map((h, k) => `<div class="${h.undone ? 'undone' : ''}"><span class="ot-c${h.author === 'a' ? 'A' : 'B'}">#${k + 1} ${WHO[h.author]}</span> ${h.kind !== 'edit' ? `<b>[${h.kind}]</b> ` : ''}${esc(OT.describe(h.op))}</div>`).join('') || '<span class="muted">Type in either box.</span>';
      }
      function unSetBoth(skip) { const t = OT.text(U.doc); ['a', 'b'].forEach((w) => { if (w !== skip) $('#ot-un-' + w).value = t; }); }
      function unLocal(who) {
        const nv = $('#ot-un-' + who).value; const old = OT.text(U.doc); if (nv === old) return;
        const op = OT.diff(old, nv); const now = Date.now(); const last = U.hist[U.hist.length - 1];
        if (last && last.author === who && last.kind === 'edit' && !last.undone && now - last.t < 1500) { last.op = OT.compose(last.op, op); last.t = now; }
        else U.hist.push({ author: who, op, docBefore: U.doc, t: now, undone: false, kind: 'edit' });
        U.doc = OT.apply(U.doc, op);
        unSetBoth(who); unRender();
      }
      function unUndo(who, naive) {
        let k = -1;
        for (let j = U.hist.length - 1; j >= 0; j--) { const h = U.hist[j]; if (h.author === who && h.kind === 'edit' && !h.undone) { k = j; break; } }
        if (k < 0) { $('#ot-un-why').innerHTML = `<span class="warn">${WHO[who]} has nothing to undo.</span>`; return; }
        const h = U.hist[k]; let lines = [];
        let op;
        if (naive) {
          const target = OT.text(h.docBefore), cur = OT.text(U.doc);
          op = OT.diff(cur, target);
          const others = U.hist.slice(k + 1).filter((x) => x.author !== who).length;
          lines.push(`Naive: restore the doc as it was before #${k + 1}: "${esc(target)}"`);
          lines.push(`<span class="bad">✗ ${others} later edit(s) by others after #${k + 1} were wiped out.</span>`);
        } else {
          let inv = OT.invert(h.op, h.docBefore);
          lines.push(`inverse of #${k + 1} (${esc(OT.describe(h.op))}) = <b>${esc(OT.describe(inv))}</b>`);
          for (let j = k + 1; j < U.hist.length; j++) {
            const before = inv; inv = OT.transform(inv, U.hist[j].op, true)[0];
            const ch = OT.describe(before) !== OT.describe(inv);
            lines.push(`⨯ #${j + 1} ${WHO[U.hist[j].author]} ${esc(OT.describe(U.hist[j].op))} → <span style="color:${ch ? '#fb923c' : '#94a3b8'}">${esc(OT.describe(inv))}</span>`);
          }
          op = inv;
          lines.push(`<span class="good">✓ submitted as a new op #${U.hist.length + 1}; others' edits kept.</span>`);
        }
        U.hist.push({ author: who, op, docBefore: U.doc, t: 0, undone: false, kind: naive ? 'naive restore' : 'undo' });
        h.undone = true;
        U.doc = OT.apply(U.doc, op);
        $('#ot-un-why').innerHTML = lines.map((l) => `<div>${l}</div>`).join('');
        unSetBoth(); unRender();
      }
      $('#ot-un-a').addEventListener('input', () => unLocal('a'));
      $('#ot-un-b').addEventListener('input', () => unLocal('b'));
      $('#ot-un-ua').onclick = () => unUndo('a', false);
      $('#ot-un-ub').onclick = () => unUndo('b', false);
      $('#ot-un-naive').onclick = () => unUndo('a', true);
      $('#ot-un-reset').onclick = () => unReset();
      $('#ot-un-demo').onclick = () => {
        unReset();
        const add = ' Add tests.'; let k = 0;
        const typeA = () => {
          if (ctx.dead) return;
          const ta = $('#ot-un-a'); ta.value += add[k++]; unLocal('a');
          if (k < add.length) ctx.timeout(typeA, 70);
          else ctx.timeout(() => { const tb = $('#ot-un-b'); tb.value = 'URGENT ' + tb.value; unLocal('b'); ctx.timeout(() => unUndo('a', false), 900); }, 700);
        };
        typeA();
      };
      unReset();
    },
  });
})();
