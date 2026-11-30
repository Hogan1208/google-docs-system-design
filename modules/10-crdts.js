/* Module 10 — CRDTs: counters, registers, sets, sequence CRDTs (RGA / Logoot / YATA), tombstones & GC, OT vs CRDT */
(function () {
  const { c, sim } = CA;

  /* ------------------------------------------------------------------------------------------
   * Engines (real, tested by e2e/crdt-tests.js)
   * ------------------------------------------------------------------------------------------ */
  const cmpId = (a, b) => (a.c !== b.c ? a.c - b.c : a.s < b.s ? -1 : a.s > b.s ? 1 : 0);
  const idKey = (id) => id.c + '@' + id.s;

  // RGA (Replicated Growable Array): every char has a unique id (Lamport counter, site);
  // insert = "put ch right after element <after>"; delete = tombstone. Ops need causal delivery
  // (an insert waits until its <after> element exists) — we buffer out-of-order ops.
  function RGA(site) { this.site = site; this.clock = 0; this.list = []; this.byKey = new Map(); this.buffer = []; this.seen = new Set(); }
  RGA.prototype.visible = function () { return this.list.filter((e) => !e.del); };
  RGA.prototype.text = function () { return this.visible().map((e) => e.ch).join(''); };
  RGA.prototype._integrate = function (op) {
    let i = op.after == null ? 0 : this.list.indexOf(this.byKey.get(op.after)) + 1;
    // skip elements with a greater id: they were inserted concurrently at the same spot (or after them) and win
    while (i < this.list.length && cmpId(this.list[i].id, op.id) > 0) i++;
    const e = { id: op.id, key: idKey(op.id), ch: op.ch, del: false, after: op.after };
    this.list.splice(i, 0, e); this.byKey.set(e.key, e);
    if (op.id.c > this.clock) this.clock = op.id.c;
  };
  RGA.prototype.localInsert = function (pos, ch) {
    const vis = this.visible();
    const op = { t: 'ins', id: { c: this.clock + 1, s: this.site }, after: pos > 0 ? vis[pos - 1].key : null, ch };
    this._integrate(op); this.seen.add('i' + idKey(op.id));
    return op;
  };
  RGA.prototype.localDelete = function (pos) {
    const e = this.visible()[pos]; e.del = true;
    return { t: 'del', key: e.key };
  };
  RGA.prototype._ready = function (op) { return op.t === 'ins' ? op.after == null || this.byKey.has(op.after) : this.byKey.has(op.key); };
  RGA.prototype._apply = function (op) {
    if (op.t === 'ins') { if (!this.byKey.has(idKey(op.id))) this._integrate(op); }
    else this.byKey.get(op.key).del = true;   // idempotent
  };
  // returns {applied, buffered}
  RGA.prototype.receive = function (op) {
    this.buffer.push(op);
    let applied = 0, progress = true;
    while (progress) {
      progress = false;
      for (let k = 0; k < this.buffer.length; k++) {
        if (this._ready(this.buffer[k])) { this._apply(this.buffer.splice(k, 1)[0]); applied++; progress = true; k--; }
      }
    }
    return { applied, buffered: this.buffer.length };
  };
  // drop tombstones (only safe when the delete is causally stable: every replica has seen it)
  RGA.prototype.gc = function () {
    const before = this.list.length;
    // re-point surviving elements whose <after> is a removed tombstone (not needed for local ops; keeps the tree valid)
    this.list = this.list.filter((e) => !e.del);
    this.byKey = new Map(this.list.map((e) => [e.key, e]));
    return before - this.list.length;
  };

  // "Logoot-style" dense identifiers (naive allocation): position = list of [digit, site] pairs, compared
  // lexicographically; a new char gets the midpoint between its neighbours (descending a level when there
  // is no room). Converges, needs no tombstones — but concurrent runs typed at the same spot INTERLEAVE.
  const BASE = 256;
  function pcmp(a, b) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i][0] !== b[i][0]) return a[i][0] - b[i][0];
      if (a[i][1] !== b[i][1]) return a[i][1] < b[i][1] ? -1 : 1;
    }
    return a.length - b.length;
  }
  function between(L, R, site) {
    const out = []; let rB = !!R;
    for (let i = 0; ; i++) {
      const lp = i < L.length ? L[i] : [0, ''];
      const rp = rB && i < R.length ? R[i] : [BASE, ''];
      if (rp[0] - lp[0] > 1) { out.push([(lp[0] + rp[0]) >> 1, site]); return out; }
      out.push(i < L.length ? lp : [0, site]);
      if (rB && pcmp([out[i]], [rp]) < 0) rB = false;
    }
  }
  const pkey = (p) => p.map((x) => x[0] + x[1]).join('.');
  function Frac(site) { this.site = site; this.ctr = 0; this.list = []; this.buffer = []; this.dead = new Set(); } // dead = deleted keys (dedupe → a tombstone set again!)
  Frac.prototype.text = function () { return this.list.map((e) => e.ch).join(''); };
  Frac.prototype.visible = function () { return this.list; };
  Frac.prototype._ins = function (o) {
    const key = pkey(o.pos);
    if (this.dead.has(key) || this.list.some((x) => x.key === key)) return;
    let i = 0; while (i < this.list.length && pcmp(this.list[i].pos, o.pos) < 0) i++;
    this.list.splice(i, 0, { pos: o.pos, ch: o.ch, key });
  };
  Frac.prototype.localInsert = function (pos, ch) {
    const L = pos > 0 ? this.list[pos - 1].pos : [], R = pos < this.list.length ? this.list[pos].pos : null;
    const op = { t: 'ins', pos: between(L, R, this.site + (++this.ctr)), ch };   // site+counter = unique (Logoot's clock)
    this._ins(op); return op;
  };
  Frac.prototype.localDelete = function (pos) { const e = this.list.splice(pos, 1)[0]; this.dead.add(e.key); return { t: 'del', key: e.key }; };
  Frac.prototype.receive = function (op) {
    this.buffer.push(op);
    let applied = 0, progress = true;
    while (progress) {
      progress = false;
      for (let k = 0; k < this.buffer.length; k++) {
        const o = this.buffer[k];
        if (o.t === 'ins') { this._ins(o); this.buffer.splice(k--, 1); applied++; progress = true; }
        else if (this.dead.has(o.key)) { this.buffer.splice(k--, 1); progress = true; }
        else { const i = this.list.findIndex((x) => x.key === o.key); if (i >= 0) { this.list.splice(i, 1); this.dead.add(o.key); this.buffer.splice(k--, 1); applied++; progress = true; } }
      }
    }
    return { applied, buffered: this.buffer.length };
  };
  Frac.prototype.gc = function () { return 0; };

  // text diff -> list of local ops (deletes then inserts)
  function editOps(rep, oldS, newS) {
    let p = 0; const m = Math.min(oldS.length, newS.length);
    while (p < m && oldS[p] === newS[p]) p++;
    let s = 0; while (s < m - p && oldS[oldS.length - 1 - s] === newS[newS.length - 1 - s]) s++;
    const ops = [];
    for (let k = 0; k < oldS.length - p - s; k++) ops.push(rep.localDelete(p));
    const ins = newS.slice(p, newS.length - s);
    for (let k = 0; k < ins.length; k++) ops.push(rep.localInsert(p + k, ins[k]));
    return ops;
  }

  /* State-based CRDTs: each has init(sites), ops, merge(a, b) (commutative, associative, idempotent), value */
  const SITES = ['A', 'B', 'C'];
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const STATE = {
    gcounter: {
      init: () => ({ A: 0, B: 0, C: 0 }),
      inc: (st, site) => { st[site]++; },
      merge: (a, b) => { const r = {}; SITES.forEach((s) => { r[s] = Math.max(a[s] || 0, b[s] || 0); }); return r; },
      value: (st) => SITES.reduce((x, s) => x + st[s], 0),
    },
    pncounter: {
      init: () => ({ P: { A: 0, B: 0, C: 0 }, N: { A: 0, B: 0, C: 0 } }),
      inc: (st, site) => { st.P[site]++; },
      dec: (st, site) => { st.N[site]++; },
      merge: (a, b) => ({ P: STATE.gcounter.merge(a.P, b.P), N: STATE.gcounter.merge(a.N, b.N) }),
      value: (st) => STATE.gcounter.value(st.P) - STATE.gcounter.value(st.N),
    },
    lww: {
      init: () => ({ v: '', ts: 0, site: '' }),
      set: (st, site, v, ts) => { st.v = v; st.ts = ts; st.site = site; },
      merge: (a, b) => (a.ts > b.ts || (a.ts === b.ts && a.site > b.site) ? clone(a) : clone(b)),
      value: (st) => st.v,
    },
    orset: {
      init: () => ({ adds: {}, rem: [], n: 0 }),
      add: (st, site, e) => { st.n++; (st.adds[e] = st.adds[e] || []).push(site + st.n); },
      remove: (st, site, e) => { (st.adds[e] || []).forEach((t) => { if (!st.rem.includes(t)) st.rem.push(t); }); },
      merge: (a, b) => {
        const adds = {};
        [a, b].forEach((x) => Object.keys(x.adds).forEach((e) => { adds[e] = Array.from(new Set((adds[e] || []).concat(x.adds[e]))).sort(); }));
        const sorted = {}; Object.keys(adds).sort().forEach((e) => { sorted[e] = adds[e]; });
        return { adds: sorted, rem: Array.from(new Set(a.rem.concat(b.rem))).sort(), n: Math.max(a.n, b.n) };
      },
      value: (st) => Object.keys(st.adds).filter((e) => st.adds[e].some((t) => !st.rem.includes(t))).sort(),
    },
    // naive variants used to show what goes wrong
    naivecounter: {
      init: () => ({ total: 0 }),
      inc: (st) => { st.total++; },
      dec: (st) => { st.total--; },
      merge: (a, b) => ({ total: Math.max(a.total, b.total) }),
      value: (st) => st.total,
    },
    twopset: {
      init: () => ({ A: [], R: [] }),
      add: (st, site, e) => { if (!st.A.includes(e)) st.A.push(e); },
      remove: (st, site, e) => { if (!st.R.includes(e)) st.R.push(e); },
      merge: (a, b) => ({ A: Array.from(new Set(a.A.concat(b.A))).sort(), R: Array.from(new Set(a.R.concat(b.R))).sort() }),
      value: (st) => st.A.filter((e) => !st.R.includes(e)).sort(),
    },
  };
  // OR-Set nonce must be unique per site: use site + per-site counter (n is per replica, so prefix with site)

  const CODE = {
    jsRga: `// RGA: insert ch right after element 'after'; concurrent inserts at the same spot are ordered by id (desc).
// id = { c: Lamport counter, s: site }.  Every replica runs exactly this -> same order everywhere.
function integrate(list, op) {                    // op = { id, after, ch }
  let i = op.after == null ? 0 : indexOf(list, op.after) + 1;
  while (i < list.length && cmpId(list[i].id, op.id) > 0) i++;   // skip newer siblings (and their subtrees)
  list.splice(i, 0, { id: op.id, ch: op.ch, deleted: false });
  clock = Math.max(clock, op.id.c);              // Lamport: my next id is larger than anything I've seen
}
function remoteDelete(list, id) { find(list, id).deleted = true; }   // tombstone: it must stay as an anchor

// Why "skip greater ids" is correct: a child is always created after its parent, so its counter is larger;
// everything we skip is either a concurrent sibling that wins, or inside such a sibling's subtree.`,
    goState: `// State-based CRDTs: merge must be commutative, associative and idempotent (a join-semilattice).
type GCounter map[string]uint64                     // replica -> count

func (g GCounter) Inc(replica string)    { g[replica]++ }
func (g GCounter) Value() (v uint64)     { for _, n := range g { v += n }; return }
func (g GCounter) Merge(o GCounter)      { for r, n := range o { if n > g[r] { g[r] = n } } } // max per slot

type PNCounter struct{ P, N GCounter }               // value = P - N (two grow-only counters)

// OR-Set (observed-remove, add-wins): every add gets a unique tag; remove deletes only OBSERVED tags.
type ORSet struct {
    Adds    map[string]map[string]struct{}          // element -> tags
    Removed map[string]struct{}                     // tombstoned tags
}
func (s *ORSet) Add(e, replica string, seq uint64) { s.Adds[e][fmt.Sprintf("%s:%d", replica, seq)] = struct{}{} }
func (s *ORSet) Remove(e string)                   { for t := range s.Adds[e] { s.Removed[t] = struct{}{} } }
func (s *ORSet) Contains(e string) bool {
    for t := range s.Adds[e] { if _, gone := s.Removed[t]; !gone { return true } }   // a concurrent add survives
    return false
}`,
    pyHlc: `# LWW-Register with a Hybrid Logical Clock (HLC): wall-clock-ish timestamps that never go backwards
# and always exceed anything this replica has seen -> a later edit is not lost to a slow device clock.
class HLC:
    def __init__(self, node): self.l, self.c, self.node = 0, 0, node
    def now(self, wall_ms):
        l_old = self.l
        self.l = max(l_old, wall_ms)
        self.c = self.c + 1 if self.l == l_old else 0
        return (self.l, self.c, self.node)               # total order: (time, counter, node id)
    def observe(self, ts, wall_ms):                       # call on every received message
        l_old = self.l
        self.l = max(l_old, ts[0], wall_ms)
        if self.l == l_old == ts[0]: self.c = max(self.c, ts[1]) + 1
        elif self.l == l_old:        self.c += 1
        elif self.l == ts[0]:        self.c = ts[1] + 1
        else:                        self.c = 0

def lww_merge(a, b):                                      # a, b = (value, ts)
    return a if a[1] > b[1] else b                        # ties impossible: node id is part of ts`,
    jsYjs: `// A Yjs-style sync server (y-websocket / Hocuspocus shape). The server does NOT sequence or transform:
// it authenticates, persists and relays. Merge happens identically on every replica.
wss.on('connection', async (ws, req) => {
  const { docId, user } = await authenticate(req);
  if (!(await authz.check('doc', docId, 'editor', user))) return ws.close(4403);
  const doc = await docs.load(docId);                     // snapshot + update log tail, merged

  ws.on('message', (buf) => {
    const msg = decode(buf);
    if (msg.type === 'sync-step-1') {                     // client: "here is my state vector"
      ws.send(encode('sync-step-2', Y.encodeStateAsUpdate(doc, msg.stateVector)));  // only what it lacks
    } else if (msg.type === 'update') {
      validateSize(msg.update);                           // you can't easily validate intent, only shape/size
      Y.applyUpdate(doc, msg.update, ws);                 // idempotent, any order
      store.append(docId, msg.update);                    // Bigtable row {doc_id}#{seq} -> update bytes
      broadcast(docId, msg.update, ws);                   // fan-out to others
    }
  });
  ws.send(encode('sync-step-1', Y.encodeStateVector(doc))); // and ask what WE are missing from the client
});
// compaction worker: Y.mergeUpdates(updates) -> one snapshot blob in GCS; delete merged rows.`,
    sqlUpdates: `-- CRDT update log at S1/S2 (Postgres): order is NOT needed for correctness, only for "give me what I missed"
CREATE TABLE doc_updates (
  doc_id     UUID   NOT NULL,
  seq        BIGINT NOT NULL,                 -- per-doc append counter (storage offset, not a revision)
  client_id  BIGINT NOT NULL,                 -- Yjs clientID / Automerge actor
  update     BYTEA  NOT NULL,                 -- binary CRDT update (often 20-200 bytes)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_id, seq)
);
-- open:      SELECT update FROM doc_updates WHERE doc_id=$1 AND seq > $snapshot_seq ORDER BY seq;
-- compact:   merged = Y.mergeUpdates(rows) -> gs://snapshots/{doc_id}/{seq}.yjs ; DELETE ... WHERE seq <= $seq;

-- S3+: Bigtable row key  {doc_id}#{seq:020d}  family u: update, client_id, ts   (same shape as the OT op log)
-- Unlike OT there is no CheckAndMutate on a head row: concurrent appends from two servers are SAFE to merge.`,
  };

  CA.register({
    id: 'crdts',
    section: 'core',
    order: 100,
    title: 'CRDTs: Conflict-free Replicated Data Types',
    level: 'Expert',
    minutes: 45,
    labs: 4,
    tags: ['crdt', 'rga', 'yjs', 'automerge', 'logoot', 'tombstones', 'or-set', 'lww', 'gc', 'ot-vs-crdt'],
    summary: 'Converge without a sequencer: counters, registers, sets and sequence CRDTs (RGA, Logoot, YATA/Yjs) with ids and tombstones — merge in any order, see interleaving anomalies, size the metadata, and decide OT vs CRDT like a staff engineer.',
    _engine: { RGA, Frac, STATE, editOps },
    render(root, ctx) {
      root.innerHTML = `
<style>
  .m-crdts .cr-row { display:flex; flex-wrap:wrap; gap:8px 14px; align-items:center; margin:6px 0; }
  .m-crdts .cr-row label { display:flex; gap:6px; align-items:center; font-size:13px; }
  .m-crdts .cr-reps { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:12px; margin-top:10px; }
  @media (max-width: 1000px) { .m-crdts .cr-reps { grid-template-columns:1fr; } }
  .m-crdts .cr-card { background:var(--panel2); border:1px solid var(--border); border-radius:10px; padding:10px 12px; min-width:0; }
  .m-crdts .cr-card.off { border-color:#7f1d1d; background:#1a1320; }
  .m-crdts .cr-card h4 { margin:0 0 6px; display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:14px; }
  .m-crdts .cr-val { font:700 26px/1.2 var(--mono); margin:2px 0 6px; word-break:break-word; }
  .m-crdts .cr-int { font:11.5px/1.5 var(--mono); color:#a5b4fc; background:#0b1222; border:1px solid var(--border); border-radius:8px; padding:6px 8px; white-space:pre-wrap; word-break:break-word; min-height:34px; }
  .m-crdts textarea { width:100%; height:54px; resize:vertical; background:#0b1222; color:var(--text); border:1px solid var(--border); border-radius:8px; padding:6px 8px; font:14px/1.45 var(--mono); }
  .m-crdts .cr-chips { display:flex; flex-wrap:wrap; gap:3px; margin-top:6px; max-height:150px; overflow:auto; }
  .m-crdts .cr-chip { display:inline-flex; flex-direction:column; align-items:center; min-width:24px; padding:1px 4px; border-radius:5px; background:#13213b; border:1px solid #2c3f66; }
  .m-crdts .cr-chip b { font:700 14px/1.2 var(--mono); color:#e2e8f0; }
  .m-crdts .cr-chip i { font:9.5px/1.2 var(--mono); color:#94a3b8; font-style:normal; }
  .m-crdts .cr-chip.tomb { background:#2a1316; border-color:#7f1d1d; }
  .m-crdts .cr-chip.tomb b { color:#f87171; text-decoration:line-through; }
  .m-crdts .cr-chip.sA { border-bottom:3px solid #60a5fa; } .m-crdts .cr-chip.sB { border-bottom:3px solid #f472b6; } .m-crdts .cr-chip.sC { border-bottom:3px solid #34d399; }
  .m-crdts .cr-meta { font:12px var(--mono); color:var(--muted); margin-top:4px; }
  .m-crdts .cr-pool { display:flex; flex-wrap:wrap; gap:4px; min-height:28px; padding:6px; background:#0b1222; border:1px dashed #2b3b5c; border-radius:8px; margin-top:8px; }
  .m-crdts .cr-msg { font:11px/18px var(--mono); padding:0 7px; border-radius:9px; background:#3b2a12; border:1px solid #f59e0b; color:#fef3c7; white-space:nowrap; }
  .m-crdts .cr-msg.held { background:#1f2937; border-color:#475569; color:#94a3b8; }
  .m-crdts .cr-badge { display:inline-block; padding:2px 10px; border-radius:12px; font-size:12px; font-weight:700; }
  .m-crdts .cr-badge.ok { background:#14361f; color:#86efac; border:1px solid #22c55e; }
  .m-crdts .cr-badge.bad { background:#3b1418; color:#fca5a5; border:1px solid #ef4444; }
  .m-crdts .cr-badge.wait { background:#2a2a12; color:#fde68a; border:1px solid #eab308; }
  .m-crdts .cr-cA { color:#60a5fa; } .m-crdts .cr-cB { color:#f472b6; } .m-crdts .cr-cC { color:#34d399; }
  .m-crdts .cr-links { display:flex; gap:10px; align-items:center; }
  .m-crdts .cr-links label { padding:2px 8px; border-radius:8px; border:1px solid var(--border); }
  .m-crdts input[type=text].cr-in { width:110px; background:#0b1222; color:var(--text); border:1px solid var(--border); border-radius:6px; padding:3px 6px; font-family:var(--mono); }
  .m-crdts .cr-res { margin-top:8px; font:13px/1.6 var(--mono); }
  .m-crdts .cr-bars td { vertical-align:middle; }
  .m-crdts .cr-bar { height:12px; border-radius:6px; background:linear-gradient(90deg,#3b82f6,#a78bfa); min-width:2px; }
  .m-crdts .cr-bar.bad { background:linear-gradient(90deg,#f97316,#ef4444); }
  .m-crdts .cr-bar.good { background:linear-gradient(90deg,#16a34a,#22c55e); }
  .m-crdts .cr-dm { display:grid; grid-template-columns: minmax(0,1.1fr) minmax(0,1fr); gap:14px; }
  @media (max-width: 1000px) { .m-crdts .cr-dm { grid-template-columns:1fr; } }
  .m-crdts .cr-dm-row { display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:13px; padding:3px 0; border-bottom:1px solid #1b2640; }
  .m-crdts .cr-dm-row select { min-width:96px; }
  .m-crdts .cr-score { display:grid; grid-template-columns: 190px 1fr 46px; gap:8px; align-items:center; font-size:13px; margin:5px 0; }
  .m-crdts .cr-tree { font:12px var(--mono); }
</style>

<h2>1. What a CRDT is, in one picture</h2>
<p>OT (<a href="#/operational-transformation">previous module</a>) needs a server to put ops in one order. A <b>CRDT</b> (Conflict-free Replicated Data Type) is designed so that
<b>replicas can apply updates in any order, any number of times, and still end up identical</b> — no sequencer, no transform. The price is paid in <b>metadata</b>.</p>
${c.diagram(`        replica A            replica B            replica C
          |  +1                 |  +1  +1              |
          |                     |                      |        <- partition: nobody can talk
          v                     v                      v
      {A:1,B:0,C:0}        {A:0,B:2,C:0}        {A:0,B:0,C:0}
             \\______ merge = max per slot ______/
                       {A:1,B:2,C:0}  value = 3     <- same on every replica, whatever order merges happen

  merge(a,b) = merge(b,a)          commutative   (order of delivery doesn't matter)
  merge(a,merge(b,c)) = ...        associative   (grouping / batching doesn't matter)
  merge(a,a) = a                   idempotent    (duplicates / retries don't matter)`, 'A G-Counter: the "hello world" of CRDTs — a join-semilattice')}
${c.table(['Flavour', 'What is shipped', 'Delivery needed', 'Example'], [
  ['<b>State-based</b> (CvRDT)', 'the whole state; receiver merges', 'any: lossy, duplicated, reordered', 'G-Counter, OR-Set, Riak/Redis CRDB'],
  ['<b>Op-based</b> (CmRDT)', 'each operation', 'exactly-once* + causal order (*or idempotent ops)', 'RGA, Automerge ops, collaborative editors'],
  ['<b>Delta-state</b>', 'small state fragments (deltas) that merge like state', 'any', 'Yjs updates, Akka/Riak deltas'],
])}

<h2>2. The building blocks: counters, registers, sets</h2>
${c.table(['CRDT', 'State', 'Merge', 'Gotcha'], [
  ['<b>G-Counter</b>', 'one slot per replica', 'max per slot', 'size grows with #replicas ever seen'],
  ['<b>PN-Counter</b>', 'two G-Counters P, N', 'merge both; value P − N', 'can\'t enforce "never below 0" without coordination'],
  ['<b>LWW-Register</b>', '(value, timestamp, replica)', 'larger (ts, replica) wins', '<b>clock skew silently drops later writes</b> → HLC'],
  ['<b>MV-Register</b>', 'set of concurrent values + version vectors', 'keep all concurrent values', 'app must show/resolve siblings'],
  ['<b>OR-Set</b> (add-wins)', 'element → unique add-tags; removed tags', 'union both', 'removed tags are tombstones'],
  ['<b>2P-Set</b>', 'added set, removed set', 'union both', 'removed element can never be re-added'],
])}
${c.tabs([
  { label: 'Go: counters + OR-Set', html: c.code(CODE.goState, { lang: 'go', title: 'State-based CRDTs' }) },
  { label: 'Python: LWW + HLC', html: c.code(CODE.pyHlc, { lang: 'python', title: 'Fixing LWW clock skew with a hybrid logical clock' }) },
])}
${c.lab('Counters, registers & sets with partitions', 'Three replicas, three links. Cut links to create a partition, make changes on different sides, then heal and gossip (state-based merge). Toggle "naive merge" to see what a non-CRDT merge loses. For LWW, skew a replica\'s clock and watch a later write lose.', `
  <div class="cr-row">
    <label>Type <select id="cr-st-type"><option value="gcounter">G-Counter</option><option value="pncounter">PN-Counter</option><option value="lww">LWW-Register</option><option value="orset">OR-Set</option></select></label>
    <label><input type="checkbox" id="cr-st-naive"> naive merge</label>
    <span class="cr-links"><span class="small muted">links:</span>
      <label><input type="checkbox" id="cr-st-ab" checked> A–B</label><label><input type="checkbox" id="cr-st-bc" checked> B–C</label><label><input type="checkbox" id="cr-st-ac" checked> A–C</label></span>
    <label><input type="checkbox" id="cr-st-auto" checked> auto-gossip (1 s)</label>
    <button class="btn btn-sm" id="cr-st-gossip">Gossip now</button>
    <button class="btn btn-primary btn-sm" id="cr-st-demo">Partition demo</button>
    <button class="btn btn-ghost btn-sm" id="cr-st-reset">Reset</button>
    <span id="cr-st-conv" class="cr-badge ok">converged</span>
  </div>
  <div class="small muted" id="cr-st-help"></div>
  <div class="cr-reps" id="cr-st-reps"></div>
  ${c.stats([
    { label: 'Merges performed', value: '0', id: 'cr-st-m' },
    { label: 'State bytes shipped', value: '0 B', id: 'cr-st-b' },
    { label: 'Ops done (all replicas)', value: '0', id: 'cr-st-o' },
  ])}`)}

<h2>3. Sequence CRDTs: giving every character an identity</h2>
<p>Text is the hard case. An index like "position 6" changes meaning when someone inserts before it — that's why OT transforms indices. Sequence CRDTs replace indices with <b>immutable unique ids</b>: "insert <i>x</i> right after the char with id <code>3@A</code>". Deleted chars become <b>tombstones</b> because other ops may still point at them.</p>
${c.table(['Algorithm', 'Identity of a char', 'Concurrent same-spot inserts', 'Used by'], [
  ['<b>RGA</b> (2011)', '(Lamport counter, site) + "after" pointer', 'ordered by id, newest first', 'Automerge (text), many research systems'],
  ['<b>Logoot / LSEQ</b>', 'dense position path, e.g. [128A,64B]', 'ordered by position, then site → <b>interleaves</b>', 'early CRDT editors, Treedoc'],
  ['<b>YATA</b> (Yjs)', '(clientID, clock) + left & right origins', 'origins + clientID rules; avoids forward interleaving', 'Yjs (Jupyter, many editors), y-crdt (Rust)'],
  ['<b>Fugue</b> (2023)', 'tree with left/right children', 'proved maximally non-interleaving', 'Loro, research'],
])}
${c.diagram(`RGA as a tree (each char hangs off the char it was typed after; siblings sorted by id, newest first)

  ⊢ root
  ├── H(1@A) ── e(2@A) ── l(3@A) ── l(4@A) ── o(5@A)          Alice typed "Hello"
  └── W(1@B) ── o(2@B) ── r(3@B) ── l(4@B) ── d(5@B)          Bob typed "World" offline at the same spot
  siblings of root: 1@B > 1@A (same counter, site B > A)  ->  pre-order walk = "WorldHello" on every replica

  delete "l"(3@A)  ->  mark tombstone, KEEP the node: Bob's later insert "after 3@A" must still find its anchor`, 'Ids + "after" pointers make every insert position-independent')}
${c.code(CODE.jsRga, { lang: 'js', title: 'RGA integrate — the whole merge rule in 6 lines (the lab below runs this)' })}
${c.lab('Sequence CRDT visualizer: ids, tombstones, merge in any order', 'Type in any replica. Every keystroke becomes ops (chips show char + id; red = tombstone). Messages wait in the pool and can be delivered in ANY order — out-of-order inserts are buffered until their anchor arrives. Take replicas offline to create long divergence. Try the interleaving demos under both algorithms.', `
  <div class="cr-row">
    <label>Algorithm <select id="cr-sq-algo"><option value="rga">RGA (ids + tombstones)</option><option value="frac">Logoot-style dense positions</option></select></label>
    <label><input type="checkbox" id="cr-sq-auto" checked> auto-deliver (random order)</label>
    <button class="btn btn-sm" id="cr-sq-one">Deliver 1 random</button>
    <button class="btn btn-primary btn-sm" id="cr-sq-all">Deliver all (shuffled)</button>
    <button class="btn btn-sm" id="cr-sq-gc">GC tombstones</button>
    <button class="btn btn-ghost btn-sm" id="cr-sq-reset">Reset</button>
    <span id="cr-sq-conv" class="cr-badge ok">converged</span>
  </div>
  <div class="cr-row">
    <span class="small muted">Demos:</span>
    <button class="btn btn-sm" id="cr-sq-inter">Offline: "Hello" vs "World" at the same spot</button>
    <button class="btn btn-sm" id="cr-sq-back">Backward typing (each char at start)</button>
    <button class="btn btn-sm" id="cr-sq-race">Delete vs insert-after (why tombstones)</button>
  </div>
  <div class="cr-reps">
    ${['A', 'B', 'C'].map((s) => `<div class="cr-card" id="cr-sq-card-${s}"><h4><span class="cr-c${s}">Replica ${s}</span><label class="small"><input type="checkbox" id="cr-sq-on-${s}" checked> online</label></h4>
      <textarea id="cr-sq-ta-${s}" spellcheck="false"></textarea>
      <div class="cr-chips" id="cr-sq-int-${s}"></div>
      <div class="cr-meta" id="cr-sq-meta-${s}"></div></div>`).join('')}
  </div>
  <div class="small muted" style="margin-top:8px">Message pool (undelivered ops; grey = held by a partition):</div>
  <div class="cr-pool" id="cr-sq-pool"></div>
  <div class="cr-res" id="cr-sq-res"></div>`)}

<h2>4. Interleaving anomalies</h2>
<p>All these algorithms <b>converge</b>. Not all converge to something a human wants. If Alice types "Hello" and Bob types "World" at the same spot while offline, a valid merge is "HWeolrllod" — every replica agrees, and everyone hates it.</p>
${c.table(['Case', 'Logoot / LSEQ', 'RGA', 'YATA (Yjs)', 'Fugue'], [
  ['Forward typing, same spot', '<span class="bad">interleaves</span>', '<span class="good">no</span>', '<span class="good">no</span>', '<span class="good">no</span>'],
  ['Backward typing (each char at the start)', '<span class="bad">can interleave</span>', '<span class="bad">interleaves</span>', '<span class="warn">mostly ok</span>', '<span class="good">no</span>'],
  ['Mixed / cursor jumps', '<span class="bad">yes</span>', 'rare', 'rare', 'minimal (proved)'],
])}
${c.callout('warn', 'Why this matters for a Docs-scale product', 'Real-time collaborators see each other within 100 ms, so same-spot runs are short and anomalies rare. <b>Offline</b> editing is exactly when long concurrent runs happen — the case CRDTs are chosen for. Pick an algorithm with forward and backward non-interleaving (YATA/Fugue-style), and for very long divergence consider a "review merged changes" UI.')}

<h2>5. Syncing replicas: state vectors, causality, deltas</h2>
${c.steps([
  { title: 'Every update carries ids', html: 'Yjs: <code>(clientID, clock)</code> per run of chars; Automerge: <code>(actor, seq)</code> + dependency hashes.' },
  { title: 'State vector = "what I have"', html: '<code>{clientA: 1520, clientB: 88, …}</code> — the highest clock seen per client. Tiny compared to the doc.' },
  { title: 'Sync step 1 / step 2', html: 'Peer sends its state vector; the other replies with exactly the updates it lacks (<code>encodeStateAsUpdate(doc, sv)</code>). Works after hours offline — no rebase, no transform.' },
  { title: 'Causal readiness', html: 'An update whose anchor (origin/after) is missing is <b>pending</b> until the dependency arrives — the lab\'s buffered count.' },
  { title: 'Server role', html: 'Optional for correctness, essential for product: auth, persistence, fan-out, compaction, search indexing.' },
])}
${c.tabs([
  { label: 'Sync server (JS, Yjs-style)', html: c.code(CODE.jsYjs, { lang: 'js', title: 'Authenticate, persist, relay — no sequencing' }) },
  { label: 'Storage (SQL / Bigtable)', html: c.code(CODE.sqlUpdates, { lang: 'sql', title: 'The CRDT update log next to DESIGN.md\'s schema' }) },
])}

<h2>6. Metadata overhead & tombstone GC</h2>
<p>The bill for "merge in any order": every char that ever existed keeps an id, and deleted ones stay as tombstones until <b>every replica that might reference them</b> has seen the delete (causal stability). One laptop offline for a month blocks GC for everybody.</p>
${c.lab('Metadata & tombstone GC calculator', 'Size a document under different representations. Churn = how many characters were ever typed per character still visible (real docs: 3–20×). Run length = how many chars are typed contiguously (run-length encoding is why Yjs is practical). Estimates — orders of magnitude, not benchmarks.', `
  <div class="cr-row">
    <label>Visible chars <select id="cr-gc-v"><option value="30000">30 K (avg doc)</option><option value="100000" selected>100 K</option><option value="1000000">1 M (doc limit)</option></select></label>
    <label>Churn <input type="range" id="cr-gc-k" min="1" max="40" value="8"> <span class="control-val" id="cr-gc-kv">8×</span></label>
    <label>Avg run length <input type="range" id="cr-gc-r" min="1" max="60" value="12"> <span class="control-val" id="cr-gc-rv">12</span></label>
  </div>
  <div class="cr-row">
    <label><input type="checkbox" id="cr-gc-on"> tombstone GC enabled</label>
    <label>Deletes NOT causally stable (offline replica) <input type="range" id="cr-gc-f" min="0" max="100" value="30"> <span class="control-val" id="cr-gc-fv">30%</span></label>
  </div>
  ${c.stats([
    { label: 'Chars ever inserted', value: '—', id: 'cr-gc-s1' },
    { label: 'Tombstones kept', value: '—', id: 'cr-gc-s2', tone: 'warn' },
    { label: 'Per-char RGA overhead vs text', value: '—', id: 'cr-gc-s3', tone: 'bad' },
    { label: 'Yjs-style encoded vs text', value: '—', id: 'cr-gc-s4', tone: 'good' },
  ])}
  <div id="cr-gc-out"></div>`)}
${c.table(['GC strategy', 'How', 'Trade-off'], [
  ['Causal-stability GC', 'drop a tombstone once every known replica\'s state vector covers the delete', 'one stale replica blocks it; need membership (who are "all replicas"?)'],
  ['Yjs gc mode', 'deleted content is dropped, a tiny GC struct (id range + length) remains; adjacent ones merge', 'can\'t restore old versions from the doc itself (keep snapshots elsewhere)'],
  ['Epoch reset / "new doc generation"', 'server snapshots plain content, starts a fresh CRDT, forces old clients to rebase local changes as text diffs', 'long-offline clients get a 3-way merge instead of a CRDT merge'],
  ['Server-authoritative history', 'clients keep a GC\'d doc; full history lives in server storage (like OT op log)', 'history features need the server'],
])}

<h2>7. CRDTs in a Docs-scale system (S1 → S5)</h2>
${c.table(['Stage', 'What changes vs the OT design', 'Numbers / gotchas'], [
  ['S1', 'server relays updates and appends to <code>doc_updates</code>; no OT engine', '1 K updates/s; snapshot by merging updates every 500'],
  ['S2', 'still route a doc to one server (memory, fan-out) — but a <b>split brain is harmless for convergence</b>', 'fencing protects storage compaction, not merge correctness'],
  ['S3', 'update log in Bigtable <code>{doc_id}#{seq}</code>; compaction workers merge into GCS snapshots', 'same shape as the op log; no CheckAndMutate on a head row'],
  ['S4', 'server does not need the doc in memory to relay: store-and-forward + workers', 'a 1 M-char Y.Doc ≈ tens of MB in RAM — don\'t hold millions of them'],
  ['S5', '<b>multi-region active-active becomes possible</b>: two regions accept edits and merge', 'ACL checks & validation still need a home for authority'],
])}

<h2>8. OT vs CRDT: the staff-interview decision</h2>
${c.table(['Dimension', 'Central OT (Google Docs)', 'CRDT (Yjs / Automerge)'], [
  ['Needs a server to converge', 'yes (sequencer)', 'no'],
  ['Offline for days', 'long rebase; may need RESYNC', 'native: exchange state vectors'],
  ['Per-char metadata', 'none', 'ids + tombstones (run-length helps)'],
  ['Reject an op centrally (ACL, schema, size)', 'natural', 'possible at the relay, harder to "undo" if peers already merged'],
  ['Revision numbers for history / anchors', 'free (rev)', 'needs snapshots / version vectors'],
  ['Correctness burden', 'transform functions + TP1 (fuzz them)', 'merge rules (simpler), but anomaly & GC design'],
  ['Multi-region writes', 'one home region per doc', 'active-active possible'],
])}
${c.lab('OT vs CRDT decision matrix', 'Weight what matters for the product (0 = irrelevant, 3 = critical). Scores per option are the course\'s opinion — argue with them. Load a preset to see how Google Docs, Figma, a local-first notes app and a Notion-like block editor land differently.', `
  <div class="cr-row">
    <button class="btn btn-sm" id="cr-dm-p-docs">Preset: Google Docs</button>
    <button class="btn btn-sm" id="cr-dm-p-figma">Preset: Figma-like canvas</button>
    <button class="btn btn-sm" id="cr-dm-p-notes">Preset: local-first E2E notes</button>
    <button class="btn btn-sm" id="cr-dm-p-notion">Preset: Notion-like blocks</button>
  </div>
  <div class="cr-dm"><div id="cr-dm-crit"></div><div id="cr-dm-out"></div></div>`)}

<h2>9. Deep-dive interview: "Would you use a CRDT for Google Docs?"</h2>
${c.dialogue([
  { who: 'i', text: 'You chose OT for the collab tier. A teammate says CRDTs are strictly better — no server needed, works offline. Convince me either way.' },
  { who: 'bad', text: 'CRDTs are newer and mathematically proven to converge, so we should use them. OT is legacy.' },
  { who: 'note', text: 'Convergence is table stakes; both converge. The question is which constraints the product has. "Newer" is not an argument.' },
  { who: 'good', text: 'Start from constraints. Docs already needs a per-doc server: ACL checks on every op, durable ack, revision numbers for history and comment anchors, search indexing, 1 M-char docs on cheap phones. Given that server, OT costs me only TP1 and keeps the doc a compact string + runs. A CRDT would add ids + tombstones for every char ever typed — for a 100 K-char doc with 8× churn that is ~800 K items before run-length encoding — and I would still run the server for everything except ordering. If the product were offline-first or E2E-encrypted (server can\'t read content), I would flip to a CRDT.' },
  { who: 'i', text: 'Fine. Suppose we do go CRDT. What breaks first at scale?' },
  { who: 'c', text: 'Memory and load time: server-side docs are tens of MB for big docs, and every client must load the full CRDT state, not just text. Then tombstone GC: membership is unbounded (any device that ever opened the doc), so causal stability is never reached; I would use Yjs-style content GC plus periodic epoch resets with full history kept server-side. Then validation: a buggy client can emit a valid-but-garbage update that peers merge before the server sees it, so the relay must validate updates and be the only path to other clients.' },
  { who: 'i', text: 'Two users fix the same typo offline. One deletes the word, the other replaces a letter in it. What does each approach show?' },
  { who: 'c', text: 'CRDT: the delete tombstones the word\'s chars; the other\'s inserted letter is anchored after a tombstoned char so it survives — you get a lone letter. OT: the delete transformed against the insert splits around it — the same lone letter. Both converge to the "intent-preserving" union; neither knows they were fixing the same typo. That\'s why long offline merges benefit from a "review changes" UI regardless of algorithm.' },
  { who: 'i', text: 'Where would you use CRDTs in Docs anyway?' },
  { who: 'c', text: 'Small replicated state with simple semantics: presence is ephemeral LWW per session; a per-doc "view count" is a G-Counter; reactions are an OR-Set; document-level settings are LWW registers with HLC timestamps. And the offline client can use CRDT-like ids locally for comment anchors so they survive a long rebase.' },
  { who: 'i', text: 'Last: Figma says it uses neither OT nor a text CRDT. What does it do and why is that fine there?' },
  { who: 'c', text: 'A central server with last-writer-wins per object property (x, y, fill), ordered by the server, plus fractional indices for child order. Canvas edits are mostly property sets on different objects, so LWW per property loses almost nothing; text inside shapes is small. Different data shape, different answer — that\'s the whole point. See <a href="#/real-world-architectures">real-world architectures</a>.' },
], 'Mock interview — OT vs CRDT')}

<h2>10. Failure scenarios</h2>
${c.scenario({
  title: 'Tombstone bloat: a 6-year-old doc takes 40 s to open on a phone',
  severity: 'high',
  context: 'A team wiki page in a CRDT-based editor: 300 K visible chars, but 9 M chars ever typed (pasted logs, rewrites). No GC because "some old laptop may still sync".',
  symptoms: ['Doc state 60+ MB; mobile OOM / 40 s open', 'Server relay memory spikes when the doc is opened', 'Sync step 2 for a new device ships the full history'],
  rootCause: 'Tombstones and ids for every char ever typed; causal stability never reached because membership is unbounded.',
  impact: 'The most valuable (oldest, most edited) docs become the slowest — users copy-paste into new docs, losing history and comments.',
  solutions: [
    { name: 'Content GC (Yjs-style)', how: 'Drop deleted content, keep merged GC ranges (id range + length) so references still resolve.', pros: ['10–100× smaller for churn-heavy docs', 'no protocol change'], cons: ['old versions can\'t be rebuilt from the doc alone'], when: 'Default on; keep history snapshots server-side.' },
    { name: 'Epoch reset', how: 'Server writes a plain snapshot, starts generation N+1; clients on generation N rebase their unsynced local edits as a text diff.', pros: ['bounded state forever'], cons: ['clients offline across a reset get a 3-way merge, not a CRDT merge'], when: 'Docs above a size/churn threshold.' },
  ],
  takeaway: 'CRDT metadata grows with history, not with the document. Plan GC and its membership problem on day one.',
})}
${c.scenario({
  title: 'LWW + clock skew: the later title edit silently loses',
  severity: 'medium',
  context: 'Doc title is an LWW-Register using device wall-clock timestamps. A Chromebook\'s clock is 4 minutes behind.',
  symptoms: ['"I renamed it and it changed back"', 'Only for some devices; not reproducible on dev machines'],
  rootCause: 'LWW compares timestamps from different clocks; the skewed device\'s newer write has an older timestamp and loses on every replica (convergent, but wrong).',
  impact: 'Lost user intent with no error; trust erosion.',
  solutions: [
    { name: 'Hybrid logical clock', how: 'ts = max(wall, last seen) + counter; a reply to an edit is always later than the edit it saw.', pros: ['causally later always wins', 'still close to wall time'], cons: ['concurrent edits still resolved arbitrarily'], when: 'Any LWW field.' },
    { name: 'Server-assigned timestamps', how: 'Relay stamps on receipt (when a server exists).', pros: ['single clock'], cons: ['offline edits stamped at sync time'], when: 'Server-mediated products.' },
    { name: 'MV-Register', how: 'Keep both concurrent values, show a choice.', pros: ['no silent loss'], cons: ['UI burden'], when: 'High-value fields.' },
  ],
  takeaway: 'Convergent is not the same as correct. LWW needs a clock you can defend.',
})}
${c.scenario({
  title: 'Interleaved paragraphs after an offline merge',
  severity: 'medium',
  context: 'A Logoot-style editor: two people wrote different intros at the top of the same doc on a flight.',
  symptoms: ['After sync the intro reads "WThe hielcome…"', 'Both devices show the same garbage (it converged!)'],
  rootCause: 'Dense-position allocation gives both runs the same position prefixes; ties broken per char by site id → character-level interleaving.',
  impact: 'Manual cleanup; users stop trusting offline mode.',
  solutions: [
    { name: 'Non-interleaving sequence CRDT', how: 'RGA/YATA/Fugue anchor each char to its predecessor so runs stay contiguous.', pros: ['fixes the class of bug'], cons: ['migration of existing docs'], when: 'Any text CRDT.' },
    { name: 'Block-level merge UI', how: 'Detect long concurrent runs and present them as a suggested change / conflict block.', pros: ['user control'], cons: ['product complexity'], when: 'Long offline edits.' },
  ],
  takeaway: 'Evaluate sequence CRDTs on merge quality, not just convergence.',
})}
${c.scenario({
  title: 'State-vector explosion from per-session client ids',
  severity: 'medium',
  context: 'Each browser tab gets a fresh random Yjs clientID. A popular doc has been opened in 2 M sessions.',
  symptoms: ['State vector ≈ 2 M entries (~10+ MB) exchanged on every sync step 1', 'Doc open latency grows linearly with doc age'],
  rootCause: 'Metadata keyed per writer; writers are unbounded. (G-Counters and version vectors have the same issue.)',
  impact: 'Slow open, bandwidth waste, mobile battery.',
  solutions: [
    { name: 'Only count writers', how: 'Viewers never get a clientID entry (only first local edit allocates one).', pros: ['cuts 90%+ of entries'], cons: ['none significant'], when: 'Always.' },
    { name: 'Epoch reset + server-side sync', how: 'Compact into a new generation; server computes diffs so clients send a short "last synced generation + offset" instead of a full vector.', pros: ['bounded'], cons: ['server becomes required'], when: 'Large shared docs.' },
  ],
  takeaway: 'Anything "per replica" must be bounded or periodically reset — replicas in a SaaS product are not a fixed set of servers.',
})}

<h2>11. Hard follow-up questions</h2>
${c.details('1. Why does RGA need tombstones but our Logoot-style lab claims "no tombstones"?', `<p>RGA ops reference other chars by id ("after 3@A"); if a deleted char vanished, a concurrent insert anchored to it would have nowhere to go. Logoot positions are self-contained (dense paths), so a delete can remove the element. But to be idempotent under duplicate delivery you still remember deleted ids (the lab's <code>dead</code> set) — tombstones by another name — unless the transport guarantees exactly-once causal delivery.</p>`)}
${c.details('2. How does Yjs avoid one object per character?', `<p>Items are <b>runs</b>: consecutive chars typed by one client with consecutive clocks are a single struct (clientID, clock, length, content). Splits happen only where concurrent edits land. Encoded updates use variable-length integers and run-length encoding, so a typing session of 5,000 chars is a handful of structs.</p>`)}
${c.details('3. Can a CRDT enforce invariants like "balance ≥ 0" or "max 100 editors"?', `<p>Not on its own: invariants that need global knowledge need coordination (escrow/bounded counters split quota per replica, or a central check). In Docs, ACLs, size limits and quotas live in the server path regardless of OT vs CRDT.</p>`)}
${c.details('4. Rich text in a CRDT: how is bold represented?', `<p>Options: formatting marks as special items in the sequence (Yjs: format items with key/value spanning a range), or anchored spans with ids at both ends (Peritext). Hard cases: should text typed at the end of a bold span be bold (expand)? Concurrent bold/unbold over overlapping ranges? Peritext specifies per-mark expand rules and LWW per mark key — the same questions OT answers with attribute transform.</p>`)}
${c.details('5. Undo in a CRDT?', `<p>Track which items you inserted/deleted locally in a transaction; undo = delete your inserted items + re-insert (as new items) your deleted content at the tombstones' positions. Yjs UndoManager does this with "tracked origins" so remote changes are not undone. Same semantics as OT selective undo, different mechanics.</p>`)}
${c.details('6. Is a CRDT server cheaper to scale than an OT server?', `<p>Ordering is free, so you can use stateless relays + pub/sub (e.g. Redis streams per doc) and any server can accept any update — no owner lease, no epochs for correctness. But you still want one place to compact, enforce ACLs, and fan out efficiently, and clients load bigger state. Net: simpler failover, higher bytes per doc.</p>`)}
${c.details('7. Search indexing and comment anchors with CRDTs?', `<p>Index the materialized text (from compacted snapshots) — same as OT. Comment anchors become CRDT ids (start item id, end item id) — actually <i>nicer</i> than OT index remapping, because ids are stable across edits for free.</p>`)}

<h2>12. Quiz</h2>
${c.quiz([
  { q: 'Which three properties must a state-based merge have?', options: ['Commutative, associative, idempotent', 'Linearizable, durable, isolated', 'Total order, causal, FIFO', 'Monotonic, atomic, fenced'], answer: 0, explain: 'A join-semilattice: delivery order, grouping and duplicates do not matter.' },
  { q: 'Replica A increments a G-Counter twice, B once, both offline. After gossip, the value is…', options: ['2', '3', '1', 'depends on order'], answer: 1, explain: 'max per slot: {A:2, B:1} → 3. A naive "max of totals" would give 2.' },
  { q: 'Why does RGA keep deleted characters as tombstones?', options: ['For undo only', 'Concurrent inserts may reference them as their anchor', 'To compute revision numbers', 'Because deletes are slow'], answer: 1, explain: 'An insert "after 3@A" must find 3@A even if someone deleted it concurrently.' },
  { q: 'Alice adds "milk" to an OR-Set while Bob concurrently removes "milk". Result?', options: ['Removed', 'Present (add-wins)', 'Depends on timestamps', 'Error'], answer: 1, explain: 'Bob only removes tags he observed; Alice\'s new tag survives.' },
  { q: 'What blocks tombstone garbage collection?', options: ['A replica that has not yet seen the delete', 'Too many CPUs', 'Run-length encoding', 'Using RGA instead of Logoot'], answer: 0, explain: 'GC is safe only when the delete is causally stable — every replica that could reference the char has seen it.' },
  { q: 'Two offline users type "Hello" and "World" at the same spot. Which allocation interleaves them?', options: ['RGA', 'Naive dense positions (Logoot-style)', 'YATA', 'All of them'], answer: 1, explain: 'Both runs get the same position prefixes; per-char tie-breaks interleave them.' },
  { q: 'What is the strongest reason Google Docs can stay on central OT?', options: ['CRDTs are slower', 'It already needs a per-doc server for ACLs, durability, history — so ordering is free and TP2 disappears', 'OT works offline better', 'CRDTs cannot do rich text'], answer: 1, explain: 'Constraint-driven: the server exists anyway; OT then needs only TP1 and no per-char metadata.' },
  { q: 'LWW-Register with device clocks: a later edit loses. Best fix?', options: ['Bigger timeouts', 'Hybrid logical clocks (or server timestamps)', 'More replicas', 'Use a G-Counter'], answer: 1, explain: 'HLC guarantees causally later edits get larger timestamps.' },
])}

<h2>13. Key takeaways</h2>
${c.takeaways([
  'CRDT = merge that is <b>commutative, associative, idempotent</b> → replicas converge with any delivery order, duplicates and partitions.',
  'Counters/registers/sets are easy; <b>LWW needs a defensible clock</b> (HLC), OR-Set gives add-wins with tag tombstones.',
  'Sequence CRDTs give every char an <b>immutable id</b>; deletes leave <b>tombstones</b> because other ops anchor to them.',
  '<b>Converging ≠ good merge</b>: naive dense positions interleave; RGA/YATA/Fugue keep runs together.',
  'The bill is <b>metadata</b>: ids for every char ever typed, tombstone GC blocked by any stale replica, per-writer vectors — bound them.',
  'Docs stays on central OT because the server exists anyway; pick CRDTs when offline-first, P2P/E2E or multi-region active-active dominate.',
])}
`;
      const $ = (s) => root.querySelector(s);
      const esc = c.esc;
      const setStat = (id, v) => { const el = root.querySelector('#' + id + ' .stat-value'); if (el) el.textContent = v; };
      const fmtB = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : b >= 1e3 ? (b / 1e3).toFixed(1) + ' KB' : Math.round(b) + ' B');
      const badge = (el, cls, txt) => { el.className = 'cr-badge ' + cls; el.textContent = txt; };

      /* ---------------- Lab 0: counters / registers / sets ---------------- */
      const NAIVE_LWW = Object.assign({}, STATE.lww, { merge: (local, remote) => clone(remote) }); // "last arrival wins"
      const LINKS = [['A', 'B', 'ab'], ['B', 'C', 'bc'], ['A', 'C', 'ac']];
      const ST = { type: 'gcounter', naive: false, reps: {}, merges: 0, bytes: 0, ops: 0, truth: 0, t0: performance.now(), lastTs: {}, skew: { A: 0, B: 0, C: 0 } };
      function stImpl() {
        const t = ST.type, n = ST.naive;
        if (t === 'gcounter' || t === 'pncounter') return n ? STATE.naivecounter : STATE[t];
        if (t === 'orset') return n ? STATE.twopset : STATE.orset;
        return n ? NAIVE_LWW : STATE.lww;
      }
      const HELP = {
        gcounter: ['Each replica only increments <b>its own slot</b>; merge = max per slot. Increments on both sides of a partition all survive.', 'Naive: one shared total, merge = max(total). Concurrent increments are <b>lost</b> (compare with the true count).'],
        pncounter: ['Two G-Counters: P (increments) and N (decrements); value = P − N.', 'Naive: one total, merge = max — decrements and concurrent increments vanish.'],
        lww: ['Value + (timestamp, replica). Larger timestamp wins everywhere. Skew a replica\'s clock: its <i>later</i> write can lose — convergent but wrong.', 'Naive: "last arrival wins" — merge takes whatever was received. Replicas swap values and never agree.'],
        orset: ['Each add creates a unique tag; remove tombstones only the tags it has seen. Concurrent add + remove → <b>add wins</b>; re-adding works.', 'Naive 2P-Set: removed elements are gone <b>forever</b> — re-adding does nothing; concurrent remove beats add.'],
      };
      function stTs(s) {
        let ts = Math.round(performance.now() - ST.t0) + ST.skew[s] * 1000;
        ts = Math.max(ts, (ST.lastTs[s] || 0) + 1);
        ST.lastTs[s] = ts; return ts;
      }
      function stReset() {
        ST.reps = {}; ST.merges = 0; ST.bytes = 0; ST.ops = 0; ST.truth = 0; ST.lastTs = {}; ST.t0 = performance.now();
        const im = stImpl(); SITES.forEach((s) => { ST.reps[s] = im.init(); });
        stBuild(); stUpdate();
      }
      function linkUp(k) { return $('#cr-st-' + k).checked; }
      function stBuild() {
        const t = ST.type;
        $('#cr-st-help').innerHTML = HELP[t][ST.naive ? 1 : 0];
        $('#cr-st-reps').innerHTML = SITES.map((s) => {
          let ctl = '';
          if (t === 'gcounter' || t === 'pncounter') ctl = `<button class="btn btn-sm" id="cr-st-inc-${s}">+1</button>` + (t === 'pncounter' ? ` <button class="btn btn-sm" id="cr-st-dec-${s}">−1</button>` : '');
          if (t === 'lww') ctl = `<div class="cr-row"><input type="text" class="cr-in" id="cr-st-val-${s}" value="${s === 'A' ? 'Final' : s === 'B' ? 'Draft' : 'Notes'}"><button class="btn btn-sm" id="cr-st-set-${s}">Set</button></div>
            <div class="cr-row"><label class="small">clock skew <input type="range" id="cr-st-skew-${s}" min="-10" max="10" value="${ST.skew[s]}"> <span class="control-val" id="cr-st-skv-${s}">${ST.skew[s]} s</span></label></div>`;
          if (t === 'orset') ctl = `<div class="cr-row"><input type="text" class="cr-in" id="cr-st-el-${s}" value="milk"><button class="btn btn-sm" id="cr-st-add-${s}">Add</button><button class="btn btn-sm" id="cr-st-rem-${s}">Remove</button></div>`;
          return `<div class="cr-card" id="cr-st-card-${s}"><h4><span class="cr-c${s}">Replica ${s}</span><span class="small muted" id="cr-st-lk-${s}"></span></h4>
            <div class="cr-val" id="cr-st-v-${s}"></div>${ctl}<div class="small muted" style="margin-top:6px">internal state</div><div class="cr-int" id="cr-st-i-${s}"></div></div>`;
        }).join('');
        SITES.forEach((s) => {
          const on = (id, fn) => { const el = $('#cr-st-' + id + '-' + s); if (el) el.onclick = fn; };
          on('inc', () => stOp(s, 'inc'));
          on('dec', () => stOp(s, 'dec'));
          on('set', () => stOp(s, 'set', $('#cr-st-val-' + s).value));
          on('add', () => stOp(s, 'add', $('#cr-st-el-' + s).value.trim() || 'milk'));
          on('rem', () => stOp(s, 'remove', $('#cr-st-el-' + s).value.trim() || 'milk'));
          const sk = $('#cr-st-skew-' + s);
          if (sk) sk.oninput = () => { ST.skew[s] = +sk.value; $('#cr-st-skv-' + s).textContent = sk.value + ' s'; };
        });
      }
      function stOp(s, kind, arg) {
        const im = stImpl(), st = ST.reps[s];
        if (kind === 'inc') { im.inc(st, s); ST.truth++; }
        if (kind === 'dec') { im.dec(st, s); ST.truth--; }
        if (kind === 'set') im.set(st, s, arg, stTs(s));
        if (kind === 'add') im.add(st, s, arg);
        if (kind === 'remove') im.remove(st, s, arg);
        ST.ops++; stUpdate();
      }
      function stGossip() {
        const im = stImpl();
        const old = {}; SITES.forEach((s) => { old[s] = clone(ST.reps[s]); });
        LINKS.forEach(([x, y, k]) => {
          if (!linkUp(k)) return;
          ST.bytes += JSON.stringify(old[x]).length + JSON.stringify(old[y]).length;
          ST.reps[x] = im.merge(ST.reps[x], old[y]);
          ST.reps[y] = im.merge(ST.reps[y], old[x]);
          ST.merges += 2;
        });
        stUpdate();
      }
      function stFmtVal(v) { return Array.isArray(v) ? '{' + v.join(', ') + '}' : v === '' ? '∅' : String(v); }
      function stFmtInt(st) {
        const t = ST.type;
        if (t === 'lww') return ST.naive ? `value=${JSON.stringify(st.v)}  (no timestamp used)` : `value=${JSON.stringify(st.v)}\nts=${(st.ts / 1000).toFixed(3)} s  replica=${st.site || '-'}`;
        if (t === 'orset' && !ST.naive) return 'adds: ' + (Object.keys(st.adds).map((e) => e + '→[' + st.adds[e].join(',') + ']').join('  ') || '∅') + '\ntombstoned tags: [' + st.rem.join(',') + ']';
        if (t === 'orset') return 'added: {' + st.A.join(',') + '}\nremoved (forever): {' + st.R.join(',') + '}';
        return JSON.stringify(st);
      }
      function stUpdate() {
        const im = stImpl();
        const vals = SITES.map((s) => JSON.stringify(im.value(ST.reps[s])));
        SITES.forEach((s) => {
          const v = $('#cr-st-v-' + s); if (!v) return;
          v.textContent = stFmtVal(im.value(ST.reps[s]));
          $('#cr-st-i-' + s).textContent = stFmtInt(ST.reps[s]);
          const ups = LINKS.filter((l) => l.includes(s) && linkUp(l[2])).map((l) => (l[0] === s ? l[1] : l[0]));
          $('#cr-st-lk-' + s).textContent = ups.length ? 'linked: ' + ups.join(', ') : 'isolated';
          $('#cr-st-card-' + s).classList.toggle('off', !ups.length);
        });
        const same = vals.every((x) => x === vals[0]);
        const allUp = LINKS.every((l) => linkUp(l[2]));
        const counter = ST.type === 'gcounter' || ST.type === 'pncounter';
        const lost = counter && same ? ST.truth - im.value(ST.reps.A) : 0;
        const el = $('#cr-st-conv');
        if (same && lost) badge(el, 'bad', `agree on ${im.value(ST.reps.A)}, but the true count is ${ST.truth} — updates lost`);
        else if (same) badge(el, 'ok', 'converged');
        else if (!allUp) badge(el, 'wait', 'partitioned — diverged (heal links)');
        else badge(el, ST.naive ? 'bad' : 'wait', ST.naive ? 'not converging' : 'waiting for gossip');
        setStat('cr-st-m', String(ST.merges)); setStat('cr-st-b', fmtB(ST.bytes)); setStat('cr-st-o', String(ST.ops));
      }
      function setLinks(on) { LINKS.forEach((l) => { $('#cr-st-' + l[2]).checked = on; }); stUpdate(); }
      $('#cr-st-type').onchange = () => { ST.type = $('#cr-st-type').value; stReset(); };
      $('#cr-st-naive').onchange = () => { ST.naive = $('#cr-st-naive').checked; stReset(); };
      LINKS.forEach((l) => { $('#cr-st-' + l[2]).onchange = stUpdate; });
      $('#cr-st-gossip').onclick = stGossip;
      $('#cr-st-reset').onclick = () => { ST.skew = { A: 0, B: 0, C: 0 }; stReset(); };
      ctx.interval(() => { if ($('#cr-st-auto').checked) stGossip(); }, 1000);
      let stDemoTok = 0;
      $('#cr-st-demo').onclick = () => {
        const tok = ++stDemoTok; const at = (ms, fn) => ctx.timeout(() => { if (tok === stDemoTok && !ctx.dead) fn(); }, ms);
        const t = ST.type;
        ST.skew = { A: 0, B: 0, C: 0 }; stReset();
        if (t === 'orset') { stOp('A', 'add', 'milk'); stGossip(); }
        setLinks(false);
        if (t === 'gcounter' || t === 'pncounter') {
          at(150, () => stOp('A', 'inc')); at(300, () => stOp(t === 'pncounter' ? 'C' : 'A', t === 'pncounter' ? 'dec' : 'inc'));
          at(450, () => stOp('B', 'inc')); at(600, () => stOp('C', t === 'pncounter' ? 'dec' : 'inc'));
        } else if (t === 'lww') {
          ST.skew.A = -5; stBuild(); stUpdate();
          at(150, () => { $('#cr-st-val-B').value = 'Draft'; stOp('B', 'set', 'Draft'); });
          at(700, () => { $('#cr-st-val-A').value = 'Final'; stOp('A', 'set', 'Final'); });
        } else {
          at(150, () => stOp('B', 'remove', 'milk')); at(350, () => stOp('A', 'add', 'milk'));
          at(500, () => { $('#cr-st-el-C').value = 'eggs'; stOp('C', 'add', 'eggs'); });
        }
        at(1300, () => { setLinks(true); stGossip(); });
      };
      stReset();

      /* ---------------- Lab 1: sequence CRDT visualizer ---------------- */
      const SQ = { algo: 'rga', reps: {}, pool: [], text: {}, online: { A: true, B: true, C: true }, msgId: 0 };
      const showCh = (ch) => (ch === ' ' ? '␣' : ch === '\n' ? '↵' : ch);
      function sqReset(keepOnline) {
        const K = SQ.algo === 'rga' ? RGA : Frac;
        SITES.forEach((s) => { SQ.reps[s] = new K(s); SQ.text[s] = ''; if (!keepOnline) SQ.online[s] = true; });
        SQ.pool = [];
        $('#cr-sq-res').innerHTML = '';
        sqRender();
      }
      function sqBroadcast(src, ops) { ops.forEach((op) => SITES.forEach((d) => { if (d !== src) SQ.pool.push({ id: ++SQ.msgId, src, dst: d, op }); })); }
      const sqCan = (m) => SQ.online[m.src] && SQ.online[m.dst];
      function sqDeliver(m) { SQ.pool.splice(SQ.pool.indexOf(m), 1); SQ.reps[m.dst].receive(m.op); SQ.text[m.dst] = SQ.reps[m.dst].text(); }
      function sqDeliverOne() { const c2 = SQ.pool.filter(sqCan); if (!c2.length) return false; sqDeliver(c2[Math.floor(Math.random() * c2.length)]); return true; }
      function sqDeliverAll() { let n = 0; while (sqDeliverOne()) n++; sqRender(); return n; }
      function sqLocal(s, newText) {
        const ops = editOps(SQ.reps[s], SQ.text[s], newText);
        SQ.text[s] = SQ.reps[s].text(); sqBroadcast(s, ops);
      }
      function sqTypeAt(s, pos, ch) { const op = SQ.reps[s].localInsert(pos, ch); SQ.text[s] = SQ.reps[s].text(); sqBroadcast(s, [op]); }
      function sqDelAt(s, pos) { const op = SQ.reps[s].localDelete(pos); SQ.text[s] = SQ.reps[s].text(); sqBroadcast(s, [op]); }
      function opLabel(op) {
        if (SQ.algo === 'rga') return op.t === 'ins' ? `+${showCh(op.ch)} ${idKey(op.id)}←${op.after || '⊢'}` : `− ${op.key}`;
        return op.t === 'ins' ? `+${showCh(op.ch)} [${op.pos.map((x) => x[0]).join('.')}]` : `− [${op.key.replace(/[A-C]\d+/g, '')}]`;
      }
      function sqRender() {
        SITES.forEach((s) => {
          const rep = SQ.reps[s], ta = $('#cr-sq-ta-' + s);
          if (ta.value !== SQ.text[s]) {
            const focused = document.activeElement === ta, pos = ta.selectionStart;
            ta.value = SQ.text[s];
            if (focused) { const p = Math.min(pos, ta.value.length); ta.setSelectionRange(p, p); }
          }
          $('#cr-sq-card-' + s).classList.toggle('off', !SQ.online[s]);
          $('#cr-sq-on-' + s).checked = SQ.online[s];
          let chips;
          if (SQ.algo === 'rga') {
            chips = rep.list.slice(0, 300).map((e) => `<span class="cr-chip s${e.id.s}${e.del ? ' tomb' : ''}" title="id ${e.key}, after ${e.after || 'root'}"><b>${esc(showCh(e.ch))}</b><i>${e.key}</i></span>`).join('');
            const tomb = rep.list.filter((e) => e.del).length;
            $('#cr-sq-meta-' + s).textContent = `clock=${rep.clock}  elements=${rep.list.length}  tombstones=${tomb}  buffered=${rep.buffer.length}`;
          } else {
            chips = rep.list.slice(0, 300).map((e) => { const st = e.pos[e.pos.length - 1][1][0]; return `<span class="cr-chip s${st}" title="position ${e.key}"><b>${esc(showCh(e.ch))}</b><i>${e.pos.map((x) => x[0]).join('.')}</i></span>`; }).join('');
            const depth = rep.list.length ? (rep.list.reduce((a, e) => a + e.pos.length, 0) / rep.list.length).toFixed(2) : '0';
            $('#cr-sq-meta-' + s).textContent = `elements=${rep.list.length}  avg id depth=${depth}  dead keys=${rep.dead.size}  buffered=${rep.buffer.length}`;
          }
          $('#cr-sq-int-' + s).innerHTML = chips || '<span class="small muted">(empty)</span>';
        });
        const pool = SQ.pool;
        $('#cr-sq-pool').innerHTML = pool.length ? pool.slice(0, 80).map((m) => `<span class="cr-msg${sqCan(m) ? '' : ' held'}">${m.src}→${m.dst} ${esc(opLabel(m.op))}</span>`).join('') + (pool.length > 80 ? `<span class="small muted">… +${pool.length - 80} more</span>` : '') : '<span class="small muted">empty — everything delivered</span>';
        const texts = SITES.map((s) => SQ.text[s]);
        const same = texts.every((x) => x === texts[0]);
        const buffered = SITES.reduce((a, s) => a + SQ.reps[s].buffer.length, 0);
        if (same && !pool.length && !buffered) badge($('#cr-sq-conv'), 'ok', 'converged');
        else if (pool.length || buffered) badge($('#cr-sq-conv'), 'wait', `${pool.length} in flight${buffered ? ', ' + buffered + ' buffered' : ''}`);
        else badge($('#cr-sq-conv'), 'bad', 'diverged');
      }
      SITES.forEach((s) => {
        $('#cr-sq-ta-' + s).addEventListener('input', () => { sqLocal(s, $('#cr-sq-ta-' + s).value); sqRender(); });
        $('#cr-sq-on-' + s).onchange = () => { SQ.online[s] = $('#cr-sq-on-' + s).checked; sqRender(); };
      });
      $('#cr-sq-algo').onchange = () => { SQ.algo = $('#cr-sq-algo').value; sqReset(); };
      $('#cr-sq-one').onclick = () => { sqDeliverOne(); sqRender(); };
      $('#cr-sq-all').onclick = () => { sqDeliverAll(); };
      $('#cr-sq-reset').onclick = () => { sqTok++; sqReset(); };
      $('#cr-sq-gc').onclick = () => {
        const res = $('#cr-sq-res');
        const off = SITES.filter((s) => !SQ.online[s]);
        const buffered = SITES.reduce((a, s) => a + SQ.reps[s].buffer.length, 0);
        if (off.length || SQ.pool.length || buffered) {
          res.innerHTML = `<span class="bad">✗ GC refused:</span> deletes are not causally stable — ${off.length ? 'replica ' + off.join(', ') + ' is offline (it may still send inserts anchored to a tombstone)' : ''}${off.length && SQ.pool.length ? '; ' : ''}${SQ.pool.length ? SQ.pool.length + ' messages in flight' : ''}${buffered ? '; ' + buffered + ' buffered' : ''}. Dropping a tombstone now could orphan a concurrent insert.`;
          return;
        }
        let n = 0;
        SITES.forEach((s) => { const r = SQ.reps[s]; if (SQ.algo === 'rga') n += r.gc(); else { n += r.dead.size; r.dead.clear(); } });
        res.innerHTML = `<span class="good">✓ GC done:</span> every replica has seen every delete, so ${n} ${SQ.algo === 'rga' ? 'tombstones' : 'dead keys'} (summed over 3 replicas) were dropped safely.`;
        sqRender();
      };
      function pureRun(K, a, b, backward) {
        const A = new K('A'), B = new K('B');
        const typeAll = (R, s) => (backward ? s.split('').reverse().map((ch) => R.localInsert(0, ch)) : s.split('').map((ch) => R.localInsert(R.text().length, ch)));
        const oa = typeAll(A, a), ob = typeAll(B, b);
        ob.forEach((o) => A.receive(o)); oa.forEach((o) => B.receive(o));
        return A.text() === B.text() ? A.text() : 'DIVERGED';
      }
      function interTable() {
        const cell = (s) => (/^(HelloWorld|WorldHello)$/.test(s) ? `<span class="good">${s}</span> ✓ runs kept together` : `<span class="bad">${s}</span> ✗ interleaved`);
        return `<table class="tbl"><thead><tr><th>Same input, computed offline by both engines</th><th>RGA</th><th>Logoot-style</th></tr></thead><tbody>
          <tr><td>Forward typing</td><td>${cell(pureRun(RGA, 'Hello', 'World'))}</td><td>${cell(pureRun(Frac, 'Hello', 'World'))}</td></tr>
          <tr><td>Backward typing (each char inserted at the start)</td><td>${cell(pureRun(RGA, 'Hello', 'World', true))}</td><td>${cell(pureRun(Frac, 'Hello', 'World', true))}</td></tr></tbody></table>`;
      }
      let sqTok = 0;
      function sqScript(steps, done) {
        const tok = ++sqTok; let k = 0;
        const next = () => { if (tok !== sqTok || ctx.dead) return; if (k < steps.length) { steps[k++](); sqRender(); ctx.timeout(next, 90); } else done(); };
        next();
      }
      function interDemo(backward) {
        sqReset();
        SQ.online.A = false; SQ.online.B = false; sqRender();
        const steps = [];
        const a = 'Hello', b = 'World';
        for (let i = 0; i < 5; i++) {
          steps.push(() => (backward ? sqTypeAt('A', 0, a[4 - i]) : sqTypeAt('A', SQ.text.A.length, a[i])));
          steps.push(() => (backward ? sqTypeAt('B', 0, b[4 - i]) : sqTypeAt('B', SQ.text.B.length, b[i])));
        }
        sqScript(steps, () => {
          SQ.online.A = true; SQ.online.B = true; sqDeliverAll();
          const got = SQ.text.A, ok = /^(HelloWorld|WorldHello)$/.test(got);
          $('#cr-sq-res').innerHTML = `${SQ.algo === 'rga' ? 'RGA' : 'Logoot-style'}, ${backward ? 'backward' : 'forward'} typing → all replicas: <b class="${ok ? 'good' : 'bad'}">"${esc(got)}"</b> — ${ok ? 'converged and readable' : 'converged, but interleaved: a valid merge nobody wants'}.<br>${interTable()}`;
        });
      }
      $('#cr-sq-inter').onclick = () => interDemo(false);
      $('#cr-sq-back').onclick = () => interDemo(true);
      $('#cr-sq-race').onclick = () => {
        sqReset();
        const base = 'The cat sat';
        const steps = base.split('').map((ch, i) => () => sqTypeAt('A', i, ch));
        steps.push(() => { sqDeliverAll(); SITES.forEach((s) => { SQ.online[s] = false; }); });
        steps.push(() => { for (let k = 0; k < 3; k++) sqDelAt('A', 4); });                       // A deletes "cat"
        'black '.split('').forEach((ch, i) => steps.push(() => sqTypeAt('B', 4 + i, ch)));        // B: "The black cat sat"
        steps.push(() => sqTypeAt('C', 7, 's'));                                                    // C: "The cats sat"
        sqScript(steps, () => {
          SITES.forEach((s) => { SQ.online[s] = true; }); sqDeliverAll();
          $('#cr-sq-res').innerHTML = `A deleted "cat", B inserted "black " before it, C appended "s" to it — all offline. Merged: <b class="good">"${esc(SQ.text.A)}"</b> on every replica.<br>` +
            (SQ.algo === 'rga' ? 'C\'s "s" was anchored <i>after the id of "t"</i>, which A deleted. RGA still finds the <span class="bad">tombstone</span> (red chips) and places "s" correctly — drop tombstones early and that insert would have no anchor.' : 'Logoot positions are self-contained, so deleted chars can leave the list — but each replica still remembers deleted keys (dead set) so a duplicate insert can\'t resurrect them.');
        });
      };
      ctx.interval(() => { if ($('#cr-sq-auto') && $('#cr-sq-auto').checked && sqDeliverOne()) sqRender(); }, 350);
      sqReset();

      /* ---------------- Lab 2: metadata & GC calculator ---------------- */
      function gcCalc() {
        const V = +$('#cr-gc-v').value, k = +$('#cr-gc-k').value, r = +$('#cr-gc-r').value, gc = $('#cr-gc-on').checked, f = +$('#cr-gc-f').value / 100;
        $('#cr-gc-kv').textContent = k + '×'; $('#cr-gc-rv').textContent = r; $('#cr-gc-fv').textContent = Math.round(f * 100) + '%';
        const I = V * k, D = I - V;
        const kept = gc ? D * f : D;                              // per-char tombstones that must stay (causal stability)
        const visItems = Math.ceil(V / r) * 2, delItems = Math.ceil(D / r);   // concurrent edits split visible runs ~2×
        const rows = [
          ['Plain text (what users see)', V, 'yes'],
          ['OT snapshot, rich-text model (DESIGN: 100 KB / 30 K chars)', V * 3.3, 'yes'],
          ['Naive CRDT: one JS object per char (~96 B)', (V + kept) * 96, 'yes'],
          ['Compact RGA: 16 B id + char + flags (~24 B)', (V + kept) * 24, 'yes'],
          ['Yjs-style runs, in memory (~100 B / item + content)', visItems * 100 + V + (gc ? delItems * 0.25 * 100 : delItems * 100 + D), 'yes'],
          ['Yjs-style runs, encoded (wire / disk)', visItems * 6 + V + (gc ? delItems * 0.25 * 5 : delItems * 6 + D), 'yes (download)'],
          ['Automerge-style full history, columnar compressed (~1.5 B/op)', (I + D) * 1.5 + V, 'yes'],
          ['OT op log (120 B / op of ~5 chars) — cold storage', ((I + D) / 5) * 120, 'no'],
        ];
        const lo = Math.log10(Math.min(...rows.map((x) => x[1]))) - 0.3, hi = Math.log10(Math.max(...rows.map((x) => x[1])));
        $('#cr-gc-out').innerHTML = `<table class="tbl cr-bars"><thead><tr><th>Representation</th><th>Size</th><th>× text</th><th>Loaded on open</th><th style="width:32%">log scale</th></tr></thead><tbody>${rows.map(([n, b, ld]) => {
          const ratio = b / V, w = Math.max(2, ((Math.log10(b) - lo) / (hi - lo)) * 100);
          const cls = ld === 'no' ? '' : ratio > 50 ? 'bad' : ratio < 4 ? 'good' : '';
          return `<tr><td>${n}</td><td style="white-space:nowrap"><b>${fmtB(b)}</b></td><td>${ratio.toFixed(ratio < 10 ? 1 : 0)}×</td><td>${ld}</td><td><div class="cr-bar ${cls}" style="width:${w.toFixed(1)}%"></div></td></tr>`;
        }).join('')}</tbody></table>
        <p class="small muted">Per-char structures can only drop tombstones that are causally stable (${gc ? Math.round(f * 100) + '% still pinned by an offline replica' : 'GC off: all ' + sim.fmt(D) + ' deleted chars kept'}). Yjs-style GC drops <i>content</i> immediately but keeps tiny id ranges, so it does not need stability. Mobile budget: a phone tab should stay well under ~200 MB — ${(V + kept) * 96 > 2e8 ? '<span class="bad">the naive representation blows it</span>' : 'all fit at this size'}.</p>`;
        setStat('cr-gc-s1', sim.fmt(I)); setStat('cr-gc-s2', sim.fmt(Math.round(kept)));
        setStat('cr-gc-s3', ((V + kept) * 24 / V).toFixed(0) + '×'); setStat('cr-gc-s4', (rows[5][1] / V).toFixed(1) + '×');
      }
      ['#cr-gc-v', '#cr-gc-k', '#cr-gc-r', '#cr-gc-on', '#cr-gc-f'].forEach((id) => { $(id).addEventListener('input', gcCalc); $(id).addEventListener('change', gcCalc); });
      gcCalc();

      /* ---------------- Lab 3: OT vs CRDT decision matrix ---------------- */
      const OPTS = ['Central OT (Jupiter)', 'CRDT + sync server', 'Pure P2P / local-first CRDT', 'Server-ordered LWW per property'];
      const CRIT = [
        ['Concurrent editing of the same text', [3, 3, 3, 0]],
        ['Rich text with formatting', [2, 3, 3, 0]],
        ['Long offline editing (days)', [1, 3, 3, 2]],
        ['P2P / end-to-end encryption (server can\'t read)', [0, 2, 3, 1]],
        ['Central server already required (ACL, durability)', [3, 2, 0, 3]],
        ['Validate / reject every edit centrally', [3, 2, 0, 3]],
        ['Huge docs on low-end devices (memory)', [3, 1, 1, 3]],
        ['Revision numbers, history, comment anchors', [3, 2, 1, 2]],
        ['Small team, off-the-shelf library', [1, 3, 3, 2]],
        ['Structured non-text data (JSON / canvas)', [1, 3, 3, 3]],
        ['Multi-region active-active writes', [0, 3, 3, 1]],
      ];
      const PRESETS = {
        docs: [3, 3, 1, 0, 3, 3, 3, 3, 0, 0, 1],
        figma: [0, 0, 1, 0, 3, 3, 2, 1, 1, 3, 0],
        notes: [2, 1, 3, 3, 0, 0, 1, 0, 2, 1, 1],
        notion: [2, 2, 2, 0, 2, 1, 1, 1, 2, 3, 1],
      };
      const MITIGATE = [
        'fuzzing transform functions for TP1, an offline op queue with RESYNC after long gaps, and per-doc ownership leases',
        'content GC, epoch resets for huge docs, and validating every update at the relay before fan-out',
        'aggressive GC/compaction, signed updates and a merge-review UI for long divergence',
        'fractional indexing for ordering and a separate text CRDT or OT for text-heavy fields',
      ];
      const WN = ['0 · ignore', '1 · nice', '2 · important', '3 · critical'];
      $('#cr-dm-crit').innerHTML = CRIT.map(([n], i) => `<div class="cr-dm-row"><span>${n}</span><select id="cr-dm-w-${i}">${WN.map((w, j) => `<option value="${j}">${w}</option>`).join('')}</select></div>`).join('');
      function dmCalc() {
        const w = CRIT.map((_, i) => +$('#cr-dm-w-' + i).value);
        const tw = w.reduce((a, b) => a + b, 0) || 1;
        const scores = OPTS.map((_, o) => CRIT.reduce((a, cr, i) => a + w[i] * cr[1][o], 0) / (3 * tw));
        const rank = OPTS.map((_, o) => o).sort((a, b) => scores[b] - scores[a]);
        const win = rank[0];
        const why = CRIT.map((cr, i) => ({ n: cr[0], v: w[i] * cr[1][win], w: w[i], s: cr[1][win] })).filter((x) => x.w > 0);
        const strengths = why.slice().sort((a, b) => b.v - a.v).slice(0, 3).map((x) => x.n.toLowerCase());
        const weak = why.filter((x) => x.w >= 2 && x.s <= 1).sort((a, b) => a.s - b.s)[0];
        const margin = scores[win] - scores[rank[1]];
        $('#cr-dm-out').innerHTML = rank.map((o) => `<div class="cr-score"><span>${o === win ? '🏆 ' : ''}${OPTS[o]}</span><div class="cr-bar${o === win ? ' good' : ''}" style="width:${Math.max(2, scores[o] * 100).toFixed(0)}%"></div><b>${Math.round(scores[o] * 100)}</b></div>`).join('') +
          `<div class="callout callout-info" style="margin-top:10px"><b>Say it like a staff engineer:</b> "Given ${strengths.join(', ') || 'these requirements'}, I'd pick <b>${OPTS[win]}</b>${margin < 0.06 ? ` — narrowly over ${OPTS[rank[1]]}, so I'd prototype both` : ''}. ${weak ? `Its weak spot here is <i>${weak.n.toLowerCase()}</i>, which I'd mitigate with ` : 'I\'d de-risk it with '}${MITIGATE[win]}."</div>`;
      }
      CRIT.forEach((_, i) => { $('#cr-dm-w-' + i).onchange = dmCalc; });
      const dmPreset = (k) => { PRESETS[k].forEach((v, i) => { $('#cr-dm-w-' + i).value = String(v); }); dmCalc(); };
      ['docs', 'figma', 'notes', 'notion'].forEach((k) => { $('#cr-dm-p-' + k).onclick = () => dmPreset(k); });
      dmPreset('docs');
    },
  });
})();
