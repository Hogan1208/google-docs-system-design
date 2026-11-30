/* Module 12 — Offline editing & sync: IndexedDB queue, reconnect + rebase, conflict cases, storage budgets */
(function () {
  const { c, sim } = CA;

  /* Compact text OT (ot.js-style): retain n>0, insert 'str', delete n<0 */
  const OT = (() => {
    const isR = (c) => typeof c === 'number' && c > 0;
    const isI = (c) => typeof c === 'string';
    const isD = (c) => typeof c === 'number' && c < 0;
    function B() {
      const ops = [];
      const b = {
        ops,
        r(n) { if (n <= 0) return b; const l = ops.length; if (l && isR(ops[l - 1])) ops[l - 1] += n; else ops.push(n); return b; },
        i(s) {
          if (!s) return b;
          const l = ops.length;
          if (l && isI(ops[l - 1])) ops[l - 1] += s;
          else if (l && isD(ops[l - 1])) { if (l > 1 && isI(ops[l - 2])) ops[l - 2] += s; else ops.splice(l - 1, 0, s); }
          else ops.push(s);
          return b;
        },
        d(n) { if (n <= 0) return b; const l = ops.length; if (l && isD(ops[l - 1])) ops[l - 1] -= n; else ops.push(-n); return b; },
      };
      return b;
    }
    const baseLen = (op) => op.reduce((s, c) => s + (isI(c) ? 0 : Math.abs(c)), 0);
    function apply(doc, op) {
      if (baseLen(op) !== doc.length) throw new Error('base length mismatch');
      let i = 0, out = '';
      for (const c of op) {
        if (isR(c)) { out += doc.slice(i, i + c); i += c; }
        else if (isI(c)) out += c;
        else i -= c;
      }
      return out;
    }
    function invert(op, doc) {
      const b = B();
      let i = 0;
      for (const c of op) {
        if (isR(c)) { b.r(c); i += c; }
        else if (isI(c)) b.d(c.length);
        else { b.i(doc.slice(i, i - c)); i -= c; }
      }
      return b.ops;
    }
    function compose(a, b2) {
      const res = B();
      let i1 = 0, i2 = 0, o1 = a[i1++], o2 = b2[i2++];
      for (;;) {
        if (o1 === undefined && o2 === undefined) break;
        if (isD(o1)) { res.d(-o1); o1 = a[i1++]; continue; }
        if (isI(o2)) { res.i(o2); o2 = b2[i2++]; continue; }
        if (o1 === undefined || o2 === undefined) throw new Error('compose: length mismatch');
        if (isR(o1) && isR(o2)) {
          if (o1 > o2) { res.r(o2); o1 -= o2; o2 = b2[i2++]; } else if (o1 === o2) { res.r(o1); o1 = a[i1++]; o2 = b2[i2++]; } else { res.r(o1); o2 -= o1; o1 = a[i1++]; }
        } else if (isI(o1) && isD(o2)) {
          if (o1.length > -o2) { o1 = o1.slice(-o2); o2 = b2[i2++]; } else if (o1.length === -o2) { o1 = a[i1++]; o2 = b2[i2++]; } else { o2 += o1.length; o1 = a[i1++]; }
        } else if (isI(o1) && isR(o2)) {
          if (o1.length > o2) { res.i(o1.slice(0, o2)); o1 = o1.slice(o2); o2 = b2[i2++]; } else if (o1.length === o2) { res.i(o1); o1 = a[i1++]; o2 = b2[i2++]; } else { res.i(o1); o2 -= o1.length; o1 = a[i1++]; }
        } else if (isR(o1) && isD(o2)) {
          if (o1 > -o2) { res.d(-o2); o1 += o2; o2 = b2[i2++]; } else if (o1 === -o2) { res.d(-o2); o1 = a[i1++]; o2 = b2[i2++]; } else { res.d(o1); o2 += o1; o1 = a[i1++]; }
        }
      }
      return res.ops;
    }
    // transform(a, b) → [a', b'] with apply(apply(S,a),b') === apply(apply(S,b),a'); a wins insert ties.
    function transform(a, b2) {
      const A = B(), Bp = B();
      let i1 = 0, i2 = 0, o1 = a[i1++], o2 = b2[i2++], m;
      for (;;) {
        if (o1 === undefined && o2 === undefined) break;
        if (isI(o1)) { A.i(o1); Bp.r(o1.length); o1 = a[i1++]; continue; }
        if (isI(o2)) { A.r(o2.length); Bp.i(o2); o2 = b2[i2++]; continue; }
        if (o1 === undefined || o2 === undefined) throw new Error('transform: length mismatch');
        if (isR(o1) && isR(o2)) {
          if (o1 > o2) { m = o2; o1 -= o2; o2 = b2[i2++]; } else if (o1 === o2) { m = o2; o1 = a[i1++]; o2 = b2[i2++]; } else { m = o1; o2 -= o1; o1 = a[i1++]; }
          A.r(m); Bp.r(m);
        } else if (isD(o1) && isD(o2)) {
          if (-o1 > -o2) { o1 -= o2; o2 = b2[i2++]; } else if (o1 === o2) { o1 = a[i1++]; o2 = b2[i2++]; } else { o2 -= o1; o1 = a[i1++]; }
        } else if (isD(o1) && isR(o2)) {
          if (-o1 > o2) { m = o2; o1 += o2; o2 = b2[i2++]; } else if (-o1 === o2) { m = o2; o1 = a[i1++]; o2 = b2[i2++]; } else { m = -o1; o2 += o1; o1 = a[i1++]; }
          A.d(m);
        } else if (isR(o1) && isD(o2)) {
          if (o1 > -o2) { m = -o2; o1 += o2; o2 = b2[i2++]; } else if (o1 === -o2) { m = o1; o1 = a[i1++]; o2 = b2[i2++]; } else { m = o1; o2 += o1; o1 = a[i1++]; }
          Bp.d(m);
        }
      }
      return [A.ops, Bp.ops];
    }
    const edit = (len, pos, del, ins) => B().r(pos).d(del).i(ins).r(len - pos - del).ops;
    const fmt = (op) => '[' + op.map((c) => (isR(c) ? `{"r":${c}}` : isI(c) ? `{"i":${JSON.stringify(c)}}` : `{"d":${-c}}`)).join(',') + ']';
    const bytes = (op) => fmt(op).length;
    // Transform op x (made on the same base as the list) past a list of concurrent ops; returns x'.
    function rebase(x, list) { let cur = x; for (const s of list) cur = transform(s, cur)[1]; return cur; }
    return { B, apply, invert, compose, transform, edit, fmt, bytes, rebase, baseLen, isR, isI, isD };
  })();

  const CODE = {
    idb: `
// offline-store.js — IndexedDB is the client's durable "op log replica".
const db = await openDB('docs-offline', 3, {
  upgrade(db) {
    db.createObjectStore('docs',      { keyPath: 'doc_id' });            // {doc_id, title, base_rev, snapshot(blob), last_opened}
    const q = db.createObjectStore('pending', { keyPath: ['doc_id', 'client_seq'] });
    q.createIndex('by_doc', 'doc_id');                                    // {doc_id, client_seq, base_rev, op, created_at}
    db.createObjectStore('meta',      { keyPath: 'key' });               // client_id, last_sync, quota_state
    db.createObjectStore('blobs',     { keyPath: 'url' });               // images referenced by cached docs (evict first)
  },
});

// Every local edit: apply to the editor AND append to 'pending' in ONE transaction.
// If the tab crashes after this resolves, the op is not lost.
async function enqueue(docId, op) {
  const tx = db.transaction(['pending', 'meta'], 'readwrite');
  const meta = await tx.objectStore('meta').get('seq:' + docId) || { key: 'seq:' + docId, v: 0 };
  meta.v += 1;                                           // client_seq is monotonic per (doc, client_id)
  await tx.objectStore('meta').put(meta);
  await tx.objectStore('pending').put({ doc_id: docId, client_seq: meta.v, base_rev: state.rev, op, created_at: Date.now() });
  await tx.done;
}

// Ask the browser not to evict us under disk pressure (Chrome grants for installed / engaged sites).
if (navigator.storage && navigator.storage.persist) {
  const persisted = await navigator.storage.persisted() || await navigator.storage.persist();
  const { usage, quota } = await navigator.storage.estimate();
  report({ persisted, usage, quota });
}`,

    leader: `
// Only ONE tab per doc may own the pending queue and the socket — otherwise two tabs
// rebase the same ops twice. Web Locks give us leader election for free.
navigator.locks.request('doc-leader:' + docId, { mode: 'exclusive' }, async () => {
  becomeLeader();                     // open socket, drain IndexedDB 'pending' for this doc
  await new Promise(() => {});        // hold the lock until the tab dies (lock auto-released)
});

// Followers edit locally and forward ops to the leader; the leader echoes server ops back.
const bc = new BroadcastChannel('doc:' + docId);
bc.onmessage = ({ data }) => {
  if (data.t === 'local-op' && isLeader) enqueueAndSend(data.op);
  if (data.t === 'server-op' && !isLeader) editor.applyRemote(data.op);
};`,

    sw: `
// sw.js — the app shell must load with no network, or "offline mode" is a lie.
const SHELL = 'shell-v42';
self.addEventListener('install', (e) => e.waitUntil(
  caches.open(SHELL).then((c) => c.addAll(['/', '/editor.js', '/editor.css', '/fonts/roboto.woff2']))));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith('/api/')) return;                 // data goes through IndexedDB + sync, never the HTTP cache
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});
// Background Sync (Chromium only): flush the queue even if the tab was closed.
self.addEventListener('sync', (e) => { if (e.tag === 'flush-pending') e.waitUntil(flushPendingFromIDB()); });`,

    goRebase: `
// session/reconnect.go — server side of "I was offline; here are my 9 600 ops on base_rev 41 200".
func (s *Session) SubmitBatch(ctx context.Context, b *Batch) (*BatchAck, error) {
	doc := s.doc                                   // single-threaded owner of this doc (see module 10)
	if err := s.authz.Check(ctx, b.User, "edit", doc.ID); err != nil {
		return nil, status.Error(codes.PermissionDenied, "ACCESS_REVOKED")   // conflict case 2
	}
	if doc.DeletedAt != nil {
		return nil, status.Error(codes.FailedPrecondition, "DOC_IN_TRASH")  // conflict case 1
	}
	if b.Epoch != doc.OwnerEpoch {
		return nil, redirect(doc.HomeRegion)          // doc moved; client retries with same client_seq
	}
	if b.BaseRev < doc.OldestHotRev {                // older than the 30-day hot op log
		return nil, status.Error(codes.OutOfRange, "BASE_COMPACTED") // client must 3-way merge
	}
	// Dedupe: ops already accepted before the connection dropped (ack lost) are skipped.
	ops := s.dedupe(b.ClientID, b.Ops)               // UNIQUE(doc_id, client_id, client_seq)
	// Transform the WHOLE batch once against the composed concurrent delta, not op × op.
	concurrent := doc.ComposedSince(b.BaseRev)       // cached; O(ops since base) once, then O(1)
	batch := ot.ComposeAll(ops)
	rebased, _ := ot.Transform(batch, concurrent)    // one transform, size ~ O(doc components)
	if time.Since(start) > 50*time.Millisecond {     // never stall the doc loop: yield & continue
		metrics.SlowRebase.Inc()
	}
	rev, err := doc.Append(ctx, b.ClientID, ops[len(ops)-1].Seq, rebased)
	return &BatchAck{Rev: rev, LastSeq: ops[len(ops)-1].Seq}, err
}`,

    sql: `
-- 1. Is the doc still there, and where does it live?
SELECT d.head_rev, d.snapshot_rev, d.deleted_at, d.owner_epoch, r.home_region
FROM   documents d JOIN doc_routes r USING (doc_id)
WHERE  d.doc_id = $1;

-- 2. Which of my queued ops did the server already accept (ack lost before disconnect)?
SELECT max(client_seq) AS last_applied
FROM   doc_operations
WHERE  doc_id = $1 AND client_id = $2;           -- served by UNIQUE(doc_id, client_id, client_seq)

-- 3. Idempotent append of the rebased batch (one row per original op keeps attribution).
INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op, created_at)
VALUES ($1, $2, $3, $4, $5, $6, now())
ON CONFLICT (doc_id, client_id, client_seq) DO NOTHING
RETURNING rev;`,

    bigtable: `
# Delta for the reconnecting client: range scan of the hot op log (Bigtable, 30 days).
# row key = {doc_id}#{rev zero-padded to 20}
cbt read doc_ops start="d123#00000000000000041200" end="d123#99999999999999999999" \\
    columns=op:payload,meta:author count=5000
# > 5 000 ops behind → don't stream them: serve the cached composed delta, or the
# nearest snapshot  gs://snapshots/d123/{rev}.pb.zst  + the tail after it.`,

    py3way: `
# merge3.py — fallback when base_rev is older than the hot op log (no ops to transform against).
# Inputs: base = client's last synced snapshot (IndexedDB), mine = base + pending ops (local view),
#         theirs = current server snapshot. Output: merged text + conflict regions to show the user.
import difflib

def merge3(base: str, mine: str, theirs: str):
    a = difflib.SequenceMatcher(None, base, mine, autojunk=False).get_opcodes()
    b = difflib.SequenceMatcher(None, base, theirs, autojunk=False).get_opcodes()
    # Convert both diffs into retain/insert/delete ops on 'base', then OT-transform them:
    op_mine, op_theirs = to_text_op(a, mine), to_text_op(b, theirs)
    mine_prime = transform(op_mine, op_theirs)[1]       # same algorithm, synthetic ops
    merged = apply(theirs, mine_prime)
    conflicts = overlapping_ranges(a, b)               # both edited the same base span → flag
    return merged, conflicts`,

    redis: `
# Reconnect wave guard (S2–S3): cap concurrent big rebases per session server.
SET   rebase:slot:{server}:{doc_id} 1 NX EX 30      # one heavy rebase per doc at a time
INCR  rebase:inflight:{server}                      # global cap, e.g. 8 per server
EXPIRE rebase:inflight:{server} 30
# over the cap → reply 429 + retry_after_ms; client keeps editing locally meanwhile`,
  };

  const BROWSERS = {
    chrome: { name: 'Chrome / Edge', quota: (disk, persisted) => disk * 0.6, note: 'per-origin up to ~60 % of total disk; best-effort data evicted LRU-by-origin under pressure', itp: false },
    firefox: { name: 'Firefox', quota: (disk, persisted) => (persisted ? Math.min(disk * 0.5, 8 * 2 ** 40) : Math.min(disk * 0.1, 10 * 2 ** 30)), note: 'best-effort: min(10 % disk, 10 GiB) per site group; persisted: up to 50 % of disk', itp: false },
    safari: { name: 'Safari (macOS/iOS)', quota: (disk, persisted) => disk * 0.6, note: 'Safari 17+: ~60 % of disk for the browser app; <b>ITP deletes all script-writable storage after 7 days without user interaction</b> unless installed to Home Screen', itp: true },
  };

  CA.register({
    id: 'offline-editing-sync',
    section: 'core',
    order: 120,
    title: 'Offline Editing & Sync',
    level: 'Expert',
    minutes: 40,
    labs: 3,
    tags: ['offline', 'indexeddb', 'service-worker', 'rebase', 'operational-transformation', 'conflicts', 'storage-quota', 'idempotency'],
    summary: 'Keep typing on a plane, reconnect 8 hours later and converge: the IndexedDB op queue, client-side rebase, idempotent batch upload, and what happens when the doc was deleted, shared away or moved while you were gone.',
    render(root, ctx) {
      const H1 = `
<style>
  .m-offline-editing-sync .of-row { display:flex; flex-wrap:wrap; gap:10px 18px; align-items:center; }
  .m-offline-editing-sync .of-row label { display:inline-flex; gap:6px; align-items:center; font-size:13px; }
  .m-offline-editing-sync canvas.of-tall { height:300px; }
  .m-offline-editing-sync canvas.of-bar { height:150px; }
  .m-offline-editing-sync .of-verdict { margin-top:10px; padding:10px 12px; border-radius:8px; border:1px solid var(--border); background:var(--bg2); font-size:13.5px; }
  .m-offline-editing-sync .of-verdict.bad { border-color:var(--bad); background:#ef444414; }
  .m-offline-editing-sync .of-verdict.good { border-color:var(--good); background:#22c55e12; }
  .m-offline-editing-sync .of-verdict.warn { border-color:var(--warn); background:#eab30812; }
  .m-offline-editing-sync .of-docs { display:grid; grid-template-columns: repeat(3, 1fr); gap:10px; margin-top:10px; }
  @media (max-width: 900px) { .m-offline-editing-sync .of-docs { grid-template-columns: 1fr; } }
  .m-offline-editing-sync .of-doc { border:1px solid var(--border); border-radius:8px; background:var(--bg2); padding:8px 10px; font-size:13px; min-height:86px; }
  .m-offline-editing-sync .of-doc h4 { margin:0 0 6px; font-size:12px; color:var(--muted); font-weight:600; text-transform:uppercase; letter-spacing:.04em; }
  .m-offline-editing-sync .of-doc.ok { border-color:var(--good); }
  .m-offline-editing-sync .of-doc ins { background:#22c55e26; color:inherit; text-decoration:none; border-radius:2px; }
  .m-offline-editing-sync .of-doc mark { background:#60a5fa2e; color:inherit; border-radius:2px; }
  .m-offline-editing-sync .of-ops { font-family:var(--mono); font-size:11.5px; max-height:150px; overflow:auto; background:#070b16; border:1px solid var(--border); border-radius:8px; padding:8px 10px; margin-top:10px; white-space:pre; color:#cbd5e1; }
  .m-offline-editing-sync .of-steps { list-style:none; padding:0; margin:10px 0 0; counter-reset: ofs; }
  .m-offline-editing-sync .of-steps li { position:relative; padding:7px 10px 7px 38px; margin:4px 0; border:1px solid var(--border); border-radius:8px; background:var(--bg2); font-size:13px; opacity:.35; transition:opacity .25s, border-color .25s; }
  .m-offline-editing-sync .of-steps li::before { counter-increment: ofs; content: counter(ofs); position:absolute; left:10px; top:7px; width:20px; height:20px; border-radius:50%; background:var(--border); text-align:center; font-size:12px; line-height:20px; }
  .m-offline-editing-sync .of-steps li.on { opacity:1; }
  .m-offline-editing-sync .of-steps li.pass { border-color:var(--good); }
  .m-offline-editing-sync .of-steps li.fail { border-color:var(--bad); }
  .m-offline-editing-sync .of-steps li.warn { border-color:var(--warn); }
  .m-offline-editing-sync .of-steps li code.of-q { display:block; margin-top:4px; font-size:11.5px; color:var(--muted); white-space:pre-wrap; }
  .m-offline-editing-sync .of-badge { display:inline-block; font-size:11px; padding:1px 7px; border-radius:999px; margin-left:6px; border:1px solid var(--border); }
  .m-offline-editing-sync .of-badge.pass { color:var(--good); border-color:var(--good); }
  .m-offline-editing-sync .of-badge.fail { color:var(--bad); border-color:var(--bad); }
  .m-offline-editing-sync .of-badge.warn { color:var(--warn); border-color:var(--warn); }
  .m-offline-editing-sync .of-ux { margin-top:10px; border:1px dashed var(--border); border-radius:10px; padding:10px 12px; background:#0b1222; font-size:13px; }
  .m-offline-editing-sync .of-ux .of-btns span { display:inline-block; margin:6px 6px 0 0; padding:4px 10px; border-radius:6px; border:1px solid var(--accent); color:var(--accent); font-size:12px; }
  .m-offline-editing-sync .of-legend { display:flex; flex-wrap:wrap; gap:14px; font-size:12px; color:var(--muted); margin:6px 0; }
  .m-offline-editing-sync .of-legend i { display:inline-block; width:12px; height:12px; margin-right:6px; vertical-align:-2px; border-radius:3px; }
  .m-offline-editing-sync .of-mini { font-size:12px; color:var(--muted); }
  .m-offline-editing-sync .of-lru { font-family:var(--mono); font-size:11.5px; margin-top:8px; display:flex; flex-wrap:wrap; gap:4px; }
  .m-offline-editing-sync .of-lru span { padding:2px 6px; border-radius:4px; border:1px solid var(--border); background:var(--bg2); }
  .m-offline-editing-sync .of-lru span.gone { opacity:.35; text-decoration:line-through; border-color:var(--bad); }
  .m-offline-editing-sync .of-lru span.pin { border-color:var(--warn); }
</style>

<h2>1. "Offline" is a spectrum, not a mode</h2>
<p>Every client of a collaborative editor is <i>always</i> a little offline: its unacknowledged ops are a tiny offline queue (see the Jupiter client in <a href="#/operational-transformation">OT</a>).
"Offline editing" is the same machinery stretched from 200 ms to 8 hours (or 3 weeks) — and that stretch breaks three assumptions: the queue must survive a tab crash, the rebase can no longer be cheap, and the world (ACLs, trash, region) may have moved on.</p>
${c.stats([
  { label: 'Ops queued per hour of offline typing', value: '~1 200', tone: 'warn' },
  { label: 'Bytes per queued op (DESIGN canon)', value: '~120 B' },
  { label: '8 h flight, busy doc: server ops to rebase over', value: '~29 K', tone: 'bad' },
  { label: 'Hot op log window (after: coarse history only)', value: '30 days', tone: 'warn' },
  { label: 'Goal on reconnect', value: 'converge, lose nothing', tone: 'good' },
])}
${c.table(['Offline for…', 'Typical cause', 'Where the pending ops live', 'Reconnect path', 'What can go wrong'], [
  ['&lt; 5 s', 'Wi-Fi blip, LB failover', 'in-memory pending + IndexedDB mirror', 'resume socket, resend unacked (same <code>client_seq</code>)', 'duplicate apply → prevented by <code>UNIQUE(doc_id, client_id, client_seq)</code>'],
  ['minutes', 'train tunnel, laptop lid', 'IndexedDB <code>pending</code> store', 'delta of ≤ few K ops, normal transform', 'little'],
  ['hours', 'flight, field work', 'IndexedDB, thousands of ops', 'composed delta + <b>client-side rebase</b>, batched upload', 'M×N transform cost, queue size, ACL changed'],
  ['days–weeks', 'vacation, forgotten tab', 'IndexedDB (if not evicted!)', 'snapshot + composed delta; batch in chunks', 'doc deleted / moved / access revoked; storage eviction'],
  ['&gt; 30 days', 'old laptop', 'IndexedDB', 'base is older than the hot op log → <b>3-way merge</b> or "save as copy"', 'no ops to transform against'],
])}
${c.callout('key', 'The one-line design', 'Offline = <b>durable local op queue</b> (IndexedDB, written in the same transaction as the edit) + <b>idempotent ops</b> (<code>client_id</code>, <code>client_seq</code>, <code>base_rev</code>) + <b>rebase on reconnect</b> (transform the queue past whatever the server accepted meanwhile) + <b>policy checks first</b> (does the doc still exist, may I still write, where does it live now).')}

<h2>2. Mock interview: "I edit on a plane for 8 hours"</h2>
${c.dialogue([
  { who: 'i', text: 'User edits offline on an 8-hour flight while two colleagues keep editing the same doc online. They land and reconnect. Walk me through it.' },
  { who: 'bad', text: 'We store the doc locally and, on reconnect, upload it. The server does a last-writer-wins merge, or we show a conflict dialog.' },
  { who: 'note', text: 'Whole-doc upload + LWW silently destroys 8 hours of one side. A conflict dialog for a text doc is a UX failure Google Docs never shows. The interviewer wants op-level merge and the edge cases.' },
  { who: 'c', text: 'Every keystroke while offline becomes an op appended to an IndexedDB <code>pending</code> store, in the same transaction that updates the local snapshot, tagged <code>(client_id, client_seq, base_rev)</code>. The service worker serves the app shell, so the editor even reloads offline.' },
  { who: 'i', text: 'You land. 9 600 ops in your queue, 29 000 new ops on the server. What does the server do?' },
  { who: 'c', text: 'Ideally very little. The client fetches the <b>composed</b> delta since its <code>base_rev</code> (the server caches it; if the gap is large it is one op, not 29 K), composes its own queue, transforms <i>locally</i> — one transform of two big ops instead of 278 M pairwise transforms — and uploads the rebased batch against the new head. The server only transforms it against what arrived during the upload.' },
  { who: 'i', text: 'Doesn\'t composing your queue lose history?' },
  { who: 'c', text: 'For the <i>transform</i>, no — compose is associative. For <i>attribution and history</i>, I still upload per-op rows (chunked, e.g. 500 ops per request) so version history shows my edits at their original times; only the transformation is done on the composed form. Each chunk is idempotent, so a drop mid-upload just resumes.' },
  { who: 'i', text: 'And if, while you were in the air, the owner deleted the doc, or removed you, or the doc migrated to the EU region?' },
  { who: 'c', text: 'Policy before merge: reconnect first checks ACL (Zanzibar, fresh — not the cached grant), <code>deleted_at</code>, and <code>owner_epoch/home_region</code>. Trash → offer restore (owner) or save-as-copy; revoked → never write, wipe the cached doc, let the user copy only <i>their own</i> unsynced text; moved → redirect and resend — the same <code>client_seq</code> makes it safe. Past 30 days the ops are compacted, so I fall back to a 3-way merge of snapshots.' },
  { who: 'note', text: 'Strong: names the cost blow-up and the fix (compose + client rebase), keeps attribution, idempotency, and treats permissions and lifecycle as first-class conflict cases.' },
])}

<h2>3. Client architecture: what has to exist on the device</h2>
${c.steps([
  { title: 'Service worker + Cache Storage', html: 'App shell (HTML/JS/CSS/fonts) cached at install, versioned. Without it, "offline" ends at the first reload.' },
  { title: 'IndexedDB: docs', html: 'Per doc: <code>base_rev</code>, last synced snapshot (compressed model, ~30–100 KB), title, <code>last_opened</code> for LRU.' },
  { title: 'IndexedDB: pending', html: 'Key <code>[doc_id, client_seq]</code>. Append-only while offline; deleted only after the server acks that seq. Written in the same transaction as the edit.' },
  { title: 'Leader tab (Web Locks)', html: 'One tab per doc owns the socket and the queue; others forward ops over BroadcastChannel. Prevents two tabs rebasing the same queue.' },
  { title: 'Sync engine', html: 'On <code>online</code> / socket open: policy check → delta or snapshot → rebase → chunked idempotent upload → trim queue → resume live mode.' },
])}
${c.tabs([
  { label: 'JS: IndexedDB queue', html: c.code(CODE.idb, { lang: 'js', title: 'offline-store.js' }) },
  { label: 'JS: leader tab', html: c.code(CODE.leader, { lang: 'js', title: 'tab-leader.js' }) },
  { label: 'JS: service worker', html: c.code(CODE.sw, { lang: 'js', title: 'sw.js' }) },
])}
${c.callout('warn', 'Why localStorage is not an option', 'localStorage is synchronous (blocks the main thread on every keystroke), string-only, ~5 MB per origin, and has no transactions — a crash between "update text" and "append op" leaves the two out of sync. IndexedDB is async, transactional, stores Blobs, and gets the real quota. (OPFS is a good choice for large snapshot blobs.)')}
`;
      const H2 = `
<h2>4. Reconnect &amp; rebase: the cost that explodes</h2>
<p>While B is offline, the server keeps accepting A's ops (M of them) and B's IndexedDB queue grows (N ops). Both sides started from the same <code>base_rev</code>.
On reconnect, B's N ops must be transformed past A's M ops. Done naïvely — each queued op sent separately, the server transforming it against every concurrent op — that is <b>M × N</b> transforms <i>on the doc's single-threaded owner</i>, which also serves everyone else in the doc.</p>
${c.lab('Go-offline simulator — queue, reconnect, rebase', 'User <b>A</b> (plus the rest of the team) stays online; user <b>B</b> goes offline. Choose how long and how busy both sides are, then press <b>Go offline → reconnect</b>. The top lane is the server op log, the bottom lane is B\'s IndexedDB queue; on reconnect you see the rebase. The three boxes below run a <b>real OT rebase</b> on a sample of the ops (up to 24 per side) to prove convergence; the cost numbers use the full M and N.', `
<div class="controls of-row">
  <label>B offline for <input type="range" id="of-go-min" min="0" max="11" step="1" value="6"><span class="control-val" id="of-go-min-v">4 h</span></label>
  <label>B typing (ops/min while active) <input type="range" id="of-go-brate" min="5" max="60" step="5" value="20"><span class="control-val" id="of-go-brate-v">20</span></label>
  <label>Online team (ops/min) <input type="range" id="of-go-arate" min="0" max="300" step="10" value="60"><span class="control-val" id="of-go-arate-v">60</span></label>
</div>
<div class="controls of-row">
  <label>Rebase strategy
    <select id="of-go-strat">
      <option value="pairwise">Server, op-by-op (M × N transforms on the doc owner)</option>
      <option value="client" selected>Client composes delta + queue, rebases locally, uploads batch</option>
      <option value="squash">Squash queue into ONE op, server transforms once</option>
    </select></label>
  <label><input type="checkbox" id="of-go-sleep" checked> B is not typing every minute (active 30 % of the time)</label>
  <button class="btn btn-primary btn-sm" id="of-go-run">Go offline → reconnect</button>
</div>
<canvas id="of-go-canvas" class="of-tall"></canvas>
<div class="of-legend"><span><i style="background:#60a5fa"></i>server ops (A + team)</span><span><i style="background:#f97316"></i>B's queued ops (IndexedDB)</span><span><i style="background:#22c55e"></i>rebased &amp; acked</span><span><i style="background:#ef4444"></i>transform work on the doc owner</span></div>
${c.stats([
  { label: 'B\'s queue (N)', value: '—', id: 'of-go-queue' },
  { label: 'Server ops while away (M)', value: '—', id: 'of-go-behind' },
  { label: 'Transforms on the server', value: '—', id: 'of-go-cost' },
  { label: 'Doc-owner CPU stall', value: '—', id: 'of-go-cpu' },
  { label: 'Download on reconnect', value: '—', id: 'of-go-down' },
])}
<div class="of-docs">
  <div class="of-doc" id="of-go-docA"><h4>A sees (server head)</h4></div>
  <div class="of-doc" id="of-go-docB"><h4>B sees (offline, local)</h4></div>
  <div class="of-doc" id="of-go-docM"><h4>After rebase (A and B)</h4></div>
</div>
<div class="of-ops" id="of-go-ops"></div>
<div id="of-go-verdict" class="of-verdict">Press <b>Go offline → reconnect</b>.</div>`)}
${c.table(['Strategy', 'Server work', 'Client work', 'History / attribution', 'Verdict'], [
  ['Op-by-op on server', 'M × N transforms, inside the doc\'s single-threaded loop', 'none', 'perfect', 'fine for blips (N ≤ ~50), catastrophic for flights'],
  ['Client rebase + batch upload', 'transform one composed batch vs. ops that arrived <i>during</i> upload', 'compose M (or download the server\'s cached composed delta) + compose N + 1 transform', 'per-op rows still uploaded (chunked), original <code>created_at</code> kept', '<b>default</b>'],
  ['Squash queue into one op', '1 transform vs. composed delta', 'compose N', 'one giant op by B at reconnect time; undo granularity lost', 'acceptable fallback (e.g. old clients)'],
  ['Snapshot + 3-way merge', 'serve snapshot', 'diff3 of base/mine/theirs', 'synthetic ops', 'only when ops are compacted (&gt; 30 days)'],
])}

<h2>5. The reconnect protocol, step by step</h2>
${c.steps([
  { title: 'Refresh auth', html: 'Offline for 8 h means the access token expired. Refresh first (OAuth refresh token / session cookie). If the <i>account</i> was disabled, stop here: keep the queue, show "sign in again".' },
  { title: 'Policy check (before any merge)', html: 'One RPC returns: ACL for this user <b>now</b> (Zanzibar check with a fresh zookie — cached grants are exactly what changed), <code>deleted_at</code>, <code>owner_epoch</code>, <code>home_region</code>, <code>head_rev</code>, <code>oldest_hot_rev</code>.' },
  { title: 'Dedupe', html: 'Server tells me <code>last_applied_seq</code> for my <code>client_id</code>. Ops ≤ that were accepted before I lost the ack: drop them from the queue (and treat their revs as mine when rebasing).' },
  { title: 'Fetch concurrent changes', html: '≤ 5 K ops behind: stream ops from the Bigtable range <code>{doc_id}#{base_rev+1}…</code>. More: server returns a <b>composed</b> delta (cached per doc per base window) or snapshot + tail.' },
  { title: 'Rebase locally', html: 'Compose my queue → transform against the composed server delta → apply theirs to my view. Runs in a Web Worker so the UI never freezes; the user can keep typing (new ops queue behind).' },
  { title: 'Chunked idempotent upload', html: 'Batches of ~500 ops with <code>base_rev = head I rebased onto</code>. Each chunk: <code>INSERT … ON CONFLICT (doc_id, client_id, client_seq) DO NOTHING</code>. A drop mid-upload resumes from the last acked seq.' },
  { title: 'Trim and go live', html: 'Delete acked seqs from IndexedDB, set <code>base_rev = acked rev</code>, switch to the normal one-op-in-flight Jupiter loop.' },
])}
${c.tabs([
  { label: 'Go: batch submit', html: c.code(CODE.goRebase, { lang: 'go', title: 'session/reconnect.go' }) },
  { label: 'SQL: policy + dedupe + append', html: c.code(CODE.sql, { lang: 'sql', title: 'reconnect queries' }) },
  { label: 'Bigtable: delta read', html: c.code(CODE.bigtable, { lang: 'bash', title: 'hot op log range scan' }) },
  { label: 'Redis: rebase admission', html: c.code(CODE.redis, { lang: 'redis', title: 'reconnect-wave guard' }) },
])}
${c.callout('info', 'Where should the transform run?', 'Client-side rebase moves CPU to where it is free (the user\'s laptop) and keeps the doc owner\'s loop short. The server still validates: it transforms the uploaded batch against anything that landed after the client\'s new <code>base_rev</code> (usually a handful of ops), and rejects malformed ops (base length mismatch → <code>INVALID_OP</code> → client resyncs from snapshot). Never trust a client-computed <i>document</i>; only accept <i>ops</i>.')}

<h2>6. Conflicts OT cannot solve: the world moved on</h2>
<p>OT resolves concurrent <i>edits</i>. It has nothing to say when the doc itself was deleted, when you lost permission, or when the doc now lives in another region. These are policy decisions, checked <b>before</b> the merge — and each needs a UX that never silently drops the user's work.</p>
${c.lab('Conflict cases — what the server decides, what the user sees', 'B reconnects after 3 hours offline with 412 queued ops. Pick what happened in the meantime and press <b>Reconnect</b>: watch the reconnect steps pass or fail, the exact query or check behind each, and the UX the client must show.', `
<div class="controls of-row">
  <label>While B was offline…
    <select id="of-cf-case">
      <option value="none">nothing special (happy path)</option>
      <option value="trash">owner moved the doc to trash</option>
      <option value="purged">doc permanently deleted (trash emptied / &gt; 30 days)</option>
      <option value="viewer">B was downgraded to viewer</option>
      <option value="revoked">B's access was removed entirely</option>
      <option value="moved">doc migrated to another home region (S5)</option>
      <option value="restored">someone restored an older version</option>
      <option value="compacted">B was offline 45 days (base older than hot op log)</option>
    </select></label>
  <button class="btn btn-primary btn-sm" id="of-cf-run">Reconnect</button>
</div>
<ol class="of-steps" id="of-cf-steps"></ol>
<div class="of-ux" id="of-cf-ux">Pick a case and press <b>Reconnect</b>.</div>
<div id="of-cf-verdict" class="of-verdict"></div>`)}
${c.table(['Case', 'Server signal', 'Client action', 'Never do'], [
  ['Doc in trash', '<code>FAILED_PRECONDITION DOC_IN_TRASH</code> (+ who, when)', 'owner: "Restore and apply your changes"; others: save as copy', 'silently apply to a trashed doc (it may be purged)'],
  ['Doc purged', '<code>NOT_FOUND DOC_GONE</code> (tombstone)', 'create a <b>new</b> doc from local view (new doc_id, B is owner)', 'reuse the old doc_id'],
  ['Downgraded to viewer', '<code>PERMISSION_DENIED</code> on write; read OK', 'fetch latest, keep my edits as a downloadable copy (or suggestions, if commenter)', 'retry forever / drop silently'],
  ['Access removed', '<code>PERMISSION_DENIED</code> on read', '<b>wipe cached doc</b>; offer only B\'s own inserted text', 'keep showing others\' content from cache'],
  ['Region move', '<code>redirect</code> + new <code>owner_epoch</code>', 'reconnect to new home, resend same <code>client_seq</code>s', 'accept writes at the old owner (fenced by epoch)'],
  ['Version restored', 'normal ops (restore = new ops)', 'rebase as usual; flag edits that landed in removed text', 'treat restore as a reset that discards the queue'],
  ['Base compacted', '<code>OUT_OF_RANGE BASE_COMPACTED</code>', '3-way merge of snapshots; highlight overlaps', 'upload ops with a base_rev the server cannot transform from'],
])}
`;
      const H3 = `
<h2>7. Storage budgets &amp; eviction</h2>
<p>"Make 200 docs available offline" is a storage-engineering problem. Browsers give each origin a quota and, for best-effort storage, may evict the <b>whole origin</b> under disk pressure — including the pending queue. Persisted storage, LRU of your own cached docs, and never evicting docs with unsynced ops are the three defences.</p>
${c.lab('IndexedDB storage budget', 'Estimate what offline mode costs on a user\'s device and whether the browser will keep it. Unsynced docs are <b>pinned</b> (never evicted by our LRU); images are evicted first.', `
<div class="controls of-row">
  <label>Browser <select id="of-st-browser"><option value="chrome" selected>Chrome / Edge</option><option value="firefox">Firefox</option><option value="safari">Safari</option></select></label>
  <label>Disk free <select id="of-st-disk"><option value="8">8 GB (phone)</option><option value="32">32 GB</option><option value="128" selected>128 GB</option><option value="512">512 GB</option></select></label>
  <label><input type="checkbox" id="of-st-persist"> <code>navigator.storage.persist()</code> granted</label>
</div>
<div class="controls of-row">
  <label>Docs offline <input type="range" id="of-st-docs" min="1" max="2000" step="1" value="200"><span class="control-val" id="of-st-docs-v">200</span></label>
  <label>Avg snapshot <input type="range" id="of-st-size" min="10" max="2000" step="10" value="100"><span class="control-val" id="of-st-size-v">100 KB</span></label>
  <label>Images per doc <input type="range" id="of-st-img" min="0" max="40" step="1" value="3"><span class="control-val" id="of-st-img-v">3 MB</span></label>
  <label>Queued ops <input type="range" id="of-st-q" min="0" max="200000" step="1000" value="10000"><span class="control-val" id="of-st-q-v">10 K</span></label>
  <label>Days since last visit <input type="range" id="of-st-days" min="0" max="30" step="1" value="2"><span class="control-val" id="of-st-days-v">2</span></label>
  <label>Our cap <input type="range" id="of-st-cap" min="50" max="5000" step="50" value="1000"><span class="control-val" id="of-st-cap-v">1 GB</span></label>
</div>
<canvas id="of-st-canvas" class="of-bar"></canvas>
<div class="of-legend"><span><i style="background:#f97316"></i>pending ops (pinned)</span><span><i style="background:#60a5fa"></i>doc snapshots + op tail</span><span><i style="background:#a78bfa"></i>images</span><span><i style="background:#334155"></i>app shell</span><span>│ white = our cap · red = browser quota</span></div>
${c.stats([
  { label: 'Total offline footprint', value: '—', id: 'of-st-total' },
  { label: 'Browser quota (this origin)', value: '—', id: 'of-st-quota' },
  { label: 'Docs kept by our LRU', value: '—', id: 'of-st-kept' },
  { label: 'Risk to unsynced ops', value: '—', id: 'of-st-risk' },
])}
<div class="of-lru" id="of-st-lru"></div>
<div id="of-st-verdict" class="of-verdict"></div>`)}
${c.table(['Browser', 'Origin quota (approx., varies by version)', 'Eviction', 'Gotcha'], [
  ['Chrome / Edge', '~60 % of total disk per origin', 'best-effort origins evicted LRU when the disk is nearly full; persisted origins are not', '<code>persist()</code> auto-granted by engagement / installed PWA, else denied silently'],
  ['Firefox', 'best-effort: min(10 % disk, 10 GiB) per site group; persisted: up to 50 %', 'LRU by origin under pressure', '<code>persist()</code> shows a permission prompt'],
  ['Safari', '~60 % of disk (Safari 17+); older: ~1 GB then prompt', 'ITP: <b>all script-writable storage deleted after 7 days of browser use without interaction</b> (not for Home-Screen web apps)', 'an unsynced queue older than 7 days can vanish → nag to reconnect, prefer installed app'],
])}
${c.callout('warn', 'Budget rules we enforce ourselves', '<ul><li>Hard cap (e.g. 1 GB or 10 % of quota) with <b>our own LRU</b> by <code>last_opened</code>, so the browser never needs to evict us.</li><li>Pending ops and the snapshots they depend on are <b>pinned</b>; images go first, then the op tail (keep only snapshot + last 500 ops), then whole docs.</li><li>Keep only a short op tail per doc: the server is the history; the device needs a base to rebase from.</li><li>Check <code>navigator.storage.estimate()</code> at startup and on every write burst; warn the user before the queue is at risk, not after.</li></ul>')}

<h2>8. Multi-tab, multi-device and mobile</h2>
${c.details('Two tabs of the same doc, both offline', '<p>Without coordination each tab has its own <code>client_id</code> and queue and both rebase on reconnect — correct (they are just two clients) but wasteful, and if they <i>share</i> one IndexedDB queue they will double-send. Use a Web Lock per doc to elect a leader that owns the queue and socket; followers send local ops over BroadcastChannel. If the leader tab closes, the lock passes to another tab, which reads the queue from IndexedDB and continues — no op is lost because the queue was durable.</p>')}
${c.details('Laptop and phone both edited offline', '<p>They are two independent clients with different <code>client_id</code>s and base revs. Each reconnects and rebases separately; OT converges regardless of order. The <i>second</i> to reconnect simply has more concurrent ops to transform against (including the first device\'s). No device-to-device sync is needed — the server is the only merge point.</p>')}
${c.details('Native mobile apps', '<p>Same design, different storage: SQLite (Android Room / iOS Core Data) for the queue and snapshots, with no browser quota but OS "offload" and low-storage purges. Background upload via WorkManager / BGTaskScheduler with OS-chosen timing — so the upload <b>must</b> be chunked and idempotent. Battery: batch, compress (ops compress ~5× with zstd), avoid waking the radio per op.</p>')}
${c.code(CODE.py3way, { lang: 'python', title: 'merge3.py — the > 30-day fallback' })}

<h2>9. Scale lens: what changes S0 → S5</h2>
${c.table(['Stage', 'Offline support', 'Reconnect rebase', 'Policy checks', 'Biggest risk'], [
  ['S0', 'none — "you are offline" banner, edits blocked', 'n/a (whole-doc save)', 'cookie', 'lost edits on refresh'],
  ['S1', 'in-memory pending + localStorage mirror; short blips only', 'server op-by-op (N small)', 'Postgres ACL row', 'tab crash loses queue'],
  ['S2', 'IndexedDB queue + service worker; "available offline" per doc', 'client composes, server transforms batch; <code>client_seq</code> dedupe', 'ACL re-check on reconnect; trash/purge codes', 'eviction (Safari 7-day), big queues'],
  ['S3', 'offline for all recent docs, LRU-capped; Web Worker rebase', 'composed delta cached per doc; snapshot + tail when &gt; 5 K behind', 'Zanzibar check with fresh zookie', 'Monday-morning reconnect wave (rebase admission)'],
  ['S4', 'same + native apps (SQLite), background sync', 'chunked 500-op batches; owner yields every 50 ms', 'policy RPC returns ACL + lifecycle + route in one hop', '30-day hot-log edge → 3-way merge path'],
  ['S5', 'same', 'redirect to the doc\'s <code>home_region</code>; epoch-fenced', 'region-local Zanzibar replicas (bounded staleness → zookie)', 'doc migrated while offline → stale epoch writes (fenced)'],
])}
`;
      const H4 = `
<h2>10. Failure scenarios</h2>
${c.scenario({
  title: 'Safari evicted IndexedDB: a week of offline edits vanished',
  severity: 'critical',
  context: 'S2. A field researcher used the web app in Safari on an iPad, offline for 9 days at a remote site, opening Safari only to read cached docs saved by another site.',
  symptoms: ['On reconnect the doc shows the 9-day-old version; the pending queue is empty', 'No error anywhere: storage simply was not there', 'Support tickets cluster on iOS Safari, never Chrome'],
  rootCause: 'Safari ITP deletes all script-writable storage (IndexedDB, Cache Storage, localStorage) for a site after 7 days of Safari use without user interaction with that site. Best-effort storage can also be evicted under disk pressure in any browser.',
  impact: 'Irrecoverable data loss — the worst failure class for an editor; trust in "offline mode" collapses.',
  solutions: [
    { name: 'Push users to an installed app / Home-Screen PWA', how: 'Home-Screen web apps and native apps are exempt from the 7-day ITP rule; request <code>persist()</code>.', pros: ['Fixes the root cause'], cons: ['Not every user installs'], when: 'Any user who enables offline for a doc.' },
    { name: 'Nag before the deadline', how: 'Track <code>oldest_pending_at</code>; show "connect to save your changes — local storage may be cleared in N days" from day 4.', pros: ['Cheap'], cons: ['Relies on the user'], when: 'Always for Safari.' },
    { name: 'Detect and explain loss', how: 'Store a server-side "client had N unacked ops at seq S" hint whenever online; if the client returns with an empty queue but seq &lt; S, tell the user honestly and offer recovery from any other device.', pros: ['No silent loss'], cons: ['Cannot recover the bytes'], when: 'Defence in depth.' },
  ],
  takeaway: 'The client is a cache that can disappear: pin, persist, nag, and never claim "saved" for data that only lives in best-effort storage.',
})}
${c.scenario({
  title: 'A giant rebase stalls the doc owner — everyone in the doc freezes',
  severity: 'high',
  context: 'S3. A sales VP reconnects after a 10-hour flight with 14 K queued ops to a busy pipeline doc (40 K concurrent ops). Old client sends ops one at a time; the server transforms each against all concurrent ops.',
  symptoms: ['Every collaborator in the doc sees edits freeze for ~10 minutes', 'Owner CPU 100 % on one core; op-append latency p99 from 30 ms to 600 s', 'Other docs on the same session server lag (shared event loop)'],
  rootCause: 'M × N = 560 M transforms executed inside the single-threaded per-doc loop, with no time slicing and no admission control for large rebases.',
  impact: 'One user\'s reconnect becomes an outage for the whole doc (and neighbours).',
  solutions: [
    { name: 'Compose + client-side rebase', how: 'Client downloads the composed delta, composes its queue, transforms once locally, uploads a batch with the new <code>base_rev</code>.', pros: ['Server work ≈ O(ops during upload)'], cons: ['New client version required'], when: 'Default.' },
    { name: 'Time-slice on the server', how: 'Process rebases in ≤ 50 ms slices, interleaving normal ops; recompute against the moving head.', pros: ['Protects interactive users'], cons: ['Rebase finishes later'], when: 'Legacy clients.' },
    { name: 'Rebase admission', how: 'Cap concurrent heavy rebases per server (Redis counter); over the cap → 429 + retry_after. Users keep editing locally.', pros: ['Bounded blast radius'], cons: ['Some users wait'], when: 'Reconnect waves.' },
  ],
  takeaway: 'Never let reconnect cost scale with M × N on a shared, single-threaded owner; compose first.',
})}
${c.scenario({
  title: 'Duplicate paragraphs after a flaky reconnect',
  severity: 'high',
  context: 'S2. A mobile client uploads 800 queued ops; the connection drops after the server committed them but before the ack arrived. The client retries the whole batch.',
  symptoms: ['Users see every paragraph they typed offline twice', 'Happens on bad networks (trains, elevators), rarely on Wi-Fi', 'doc_operations has two rows with identical op payloads from the same client'],
  rootCause: 'Ops were identified only by content + base_rev; nothing made the retried batch idempotent.',
  impact: 'Corrupted docs, manual cleanup, and repeated duplicates on every retry.',
  solutions: [
    { name: 'Idempotency keys', how: '<code>UNIQUE(doc_id, client_id, client_seq)</code>; <code>ON CONFLICT DO NOTHING</code> and return the original rev.', code: { lang: 'sql', title: 'dedupe', code: 'INSERT INTO doc_operations (...) VALUES (...)\nON CONFLICT (doc_id, client_id, client_seq) DO NOTHING;' }, pros: ['Exactly-once effect over at-least-once delivery'], cons: ['client_id must be stable and persisted in IndexedDB'], when: 'Always.' },
    { name: 'Ask before resending', how: 'On reconnect the server returns <code>last_applied_seq</code> for this client; the client trims its queue first.', pros: ['Avoids re-uploading and re-transforming'], cons: ['One extra round trip'], when: 'Large queues.' },
  ],
  takeaway: 'At-least-once delivery + idempotent apply = exactly-once effect. The key must be minted on the device, before the first send.',
})}
${c.scenario({
  title: 'Monday morning: 200 K laptops wake up at 9:00 with queued ops',
  severity: 'medium',
  context: 'S4. Many users edited on weekend trains and flights. At 9:00 local time laptops open, sockets connect and queues flush within the same minute.',
  symptoms: ['Composed-delta cache miss storm on the op log (Bigtable read QPS 20×)', 'Policy RPC (ACL check) latency rises; some reconnects time out and retry', 'Session servers spend most CPU in validation transforms'],
  rootCause: 'Correlated reconnects (time zones) + every client doing the heaviest path at once. Retries without jitter amplify it.',
  impact: 'Slow "Saving…" for 10–20 minutes; risk of a retry storm (see the reconnection lab in module 11).',
  solutions: [
    { name: 'Jittered flush', how: 'Live editing resumes immediately; the bulk upload of an old queue waits random(0, 60 s).', pros: ['Spreads load'], cons: ['A minute more of "Saving…"'], when: 'Queues &gt; 100 ops.' },
    { name: 'Precompute composed deltas', how: 'When a doc snapshot is taken, also store composed deltas for the last day/week windows.', pros: ['Cache hits instead of 5 K-op scans'], cons: ['Extra storage'], when: 'S3+.' },
  ],
  takeaway: 'Reconnects correlate with the clock; plan for the wave, not the average.',
})}

<h2>11. Hard follow-up questions</h2>
${c.details('Q1. Why not CRDTs, which are "designed for offline"?', '<p>CRDTs (Yjs, Automerge) merge without a server, which is great for peer-to-peer and local-first apps. Google Docs already has a central sequencer, so OT\'s cost (transform on reconnect) is affordable once you compose; CRDTs trade it for per-character metadata (IDs, tombstones) that grows docs 2–10× and complicates rich-text intent. Either way, the <i>non-merge</i> conflicts (permissions, deletion, regions) remain and dominate the design. See <a href="#/crdts">CRDTs</a>.</p>')}
${c.details('Q2. Does client-side rebase let a malicious client corrupt the doc?', '<p>No: the server never accepts a document, only ops. It checks the batch\'s base length matches the state at the claimed <code>base_rev</code>, transforms it against anything newer, enforces size and rate limits, and checks ACLs. The worst a malicious client can do is submit valid-but-unwanted edits — which it could also do online, and which version history can undo.</p>')}
${c.details('Q3. The user keeps typing during a 20-second rebase. What happens?', '<p>The rebase runs in a Web Worker on a snapshot of the queue (seq ≤ K). New keystrokes append seq &gt; K to IndexedDB and apply to the editor immediately. When the worker finishes, the editor applies the transformed server delta transformed again past the new local ops (a small transform), and the upload of seq ≤ K proceeds; seq &gt; K go in the next batch. The user never waits.</p>')}
${c.details('Q4. How long can a client stay offline before you refuse its ops?', '<p>The hard limit is the hot op log: 30 days in Bigtable. Before that, ops transform normally. After it, the server cannot transform from <code>base_rev</code>, so the client must 3-way merge against the current snapshot (character-level diff, then synthesize ops) and show overlapping regions for review — or save as a copy if the doc has drifted too far (e.g. &gt; 50 % changed). Communicate this limit in the UI ("Offline changes older than 30 days need review").</p>')}
${c.details('Q5. What exactly is "pinned" in storage, and why the snapshot too?', '<p>A queued op is meaningless without the state it applies to: you need the snapshot at <code>base_rev</code> to show the local view, to rebuild the editor after reload, and for the 3-way merge fallback. So the pin covers <code>pending</code> + the base snapshot of that doc. Everything else (other docs, images, op tails) is ordinary LRU cache.</p>')}
${c.details('Q6. ACLs: why not trust the grant the client cached when it went offline?', '<p>Because the interesting case is precisely "access changed while offline" — e.g. an employee was terminated and their laptop reconnects. The reconnect path must do a fresh authorization check (Zanzibar with a zookie at least as new as the revocation), and the client must also <b>delete</b> cached content when told access is gone. Offline read access to a revoked doc is an accepted, bounded risk (the bytes were already on the device); make the cache encrypted with a key that is fetched online and expires.</p>')}
${c.details('Q7. How do comments and suggestions behave offline?', '<p>They are anchored to text ranges, so they travel as ops in the same queue (anchor positions are transformed like cursors). A comment on text that was deleted concurrently becomes an orphan and is shown as "on deleted text". Suggestions are ops in a "suggestion" layer — rebased the same way.</p>')}
${c.details('Q8. How do you test this?', '<p>Property-based tests on the OT core (random concurrent ops, assert convergence and intention preservation), a network chaos proxy in CI (drop acks, duplicate, reorder, delay hours of simulated time), crash tests that kill the tab between IndexedDB write and send, and fleet metrics: queue size at reconnect, rebase duration, dedupe hits, <code>BASE_COMPACTED</code> rate, and "client returned with fewer ops than server expected" (silent loss detector).</p>')}

${c.quiz([
  { q: 'Why must the edit and the IndexedDB append happen in the same transaction?', options: ['IndexedDB requires it', 'Otherwise a crash between them leaves the local view and the queue disagreeing — an op is shown but never sent (or sent but not shown)', 'For performance', 'To satisfy the service worker'], answer: 1, explain: 'Atomicity of "change view + record op" is what makes the queue a faithful log of local edits.' },
  { q: 'B has N = 9 600 queued ops; the server got M = 29 000 meanwhile. Cheapest correct rebase?', options: ['Transform each queued op against each server op on the server', 'Compose both sides, transform once (client-side), upload the batch with the new base_rev', 'Upload B\'s whole document and let the server diff it', 'Last writer wins'], answer: 1, explain: 'Compose is associative; one transform of two composed ops replaces M × N pairwise transforms.' },
  { q: 'The upload times out after the server committed it. The client retries. What prevents duplicates?', options: ['Checking op text equality', 'UNIQUE(doc_id, client_id, client_seq) with ON CONFLICT DO NOTHING', 'Bigtable timestamps', 'Retrying is never allowed'], answer: 1, explain: 'Idempotency keys minted on the device make retries safe.' },
  { q: 'While B was offline, the owner moved the doc to trash. Best behaviour on reconnect?', options: ['Apply B\'s ops anyway', 'Drop B\'s ops', 'Server returns DOC_IN_TRASH; owner can restore-and-apply, others save a copy', 'Restore the doc automatically'], answer: 2, explain: 'Lifecycle conflicts are policy decisions surfaced to the user, never silent.' },
  { q: 'B was offline for 45 days. The hot op log keeps 30 days. What is the fallback?', options: ['Transform against history_chunks', 'Reject and discard', '3-way merge: base snapshot vs B\'s local view vs current snapshot, synthesize ops, flag overlaps', 'Upload the whole doc'], answer: 2, explain: 'Coarsened history cannot be transformed against op-by-op; diff3 recreates ops from snapshots.' },
  { q: 'Why is Safari a special risk for offline mode?', options: ['No IndexedDB support', 'ITP can delete all script-writable storage after 7 days without user interaction with the site', 'It has no service workers', 'Its quota is 5 MB'], answer: 1, explain: 'Unsynced queues older than a week are at risk unless the app is installed to the Home Screen.' },
  { q: 'B\'s access was revoked entirely while offline. What should the client do with its cached copy?', options: ['Keep it read-only forever', 'Delete it, and offer only B\'s own unsynced inserted text', 'Upload it as a new doc', 'Nothing'], answer: 1, explain: 'Revocation must remove access to others\' content; the user\'s own typing can be handed back.' },
])}
${c.takeaways([
  'Offline = the normal pending queue made <b>durable</b> (IndexedDB, same transaction as the edit) and <b>long</b>.',
  'Every op carries <code>(client_id, client_seq, base_rev)</code>: retries are idempotent, rebase knows its base.',
  'Reconnect: auth → <b>policy check</b> (ACL, trash, epoch/region) → dedupe → delta or snapshot → rebase → chunked upload.',
  'Never M × N on the doc owner: compose both sides and transform once, preferably on the client in a Web Worker.',
  'Keep per-op rows for history/attribution even when the transform used composed ops.',
  'Past the 30-day hot op log, fall back to a 3-way merge; past permissions, never write and wipe the cache.',
  'Storage is best-effort: request <code>persist()</code>, cap with your own LRU, pin docs with unsynced ops, warn Safari users at day 4.',
])}
`;
      root.innerHTML = H1 + H2 + H3 + H4;
      const $ = (s) => root.querySelector(s);
      const fmtK = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' B' : n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + ' M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + ' K' : String(Math.round(n)));
      const fmtMs = (ms) => (ms >= 60000 ? (ms / 60000).toFixed(1) + ' min' : ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : ms >= 1 ? ms.toFixed(0) + ' ms' : '< 1 ms');
      const setStat = (id, v, tone) => {
        const el = $('#' + id);
        if (!el) return;
        el.querySelector('.stat-value').innerHTML = v;
        el.className = 'stat' + (tone ? ' stat-' + tone : '');
      };
      const verdict = (id, cls, html) => {
        const el = $('#' + id);
        el.className = 'of-verdict ' + (cls || '');
        el.innerHTML = html;
      };
      const esc = (s) => String(s).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]);

      /* ---------------- Lab 1: go-offline simulator ---------------- */
      {
        const PRESETS = [1, 5, 15, 30, 60, 120, 240, 480, 1440, 4320, 10080, 64800];
        const PLAB = ['1 min', '5 min', '15 min', '30 min', '1 h', '2 h', '4 h', '8 h', '1 day', '3 days', '7 days', '45 days'];
        const BASE_REV = 41200;
        const BASE_TEXT = 'Q3 plan: ship the editor, fix sync bugs and hire two engineers before the review.';
        const WORDS_A = ['budget', 'EU', 'launch', 'metrics', 'Friday', 'legal', 'beta'];
        const WORDS_B = ['offline', 'draft', 'risk', 'TODO', 'owner', 'mobile', 'notes'];
        const cv = $('#of-go-canvas');
        let st = null;

        function params() {
          const idx = +$('#of-go-min').value;
          const minutes = PRESETS[idx];
          const brate = +$('#of-go-brate').value, arate = +$('#of-go-arate').value;
          const sleepy = $('#of-go-sleep').checked;
          $('#of-go-min-v').textContent = PLAB[idx];
          $('#of-go-brate-v').textContent = brate;
          $('#of-go-arate-v').textContent = arate;
          const days = minutes / 1440;
          const bActiveMin = (minutes <= 480 ? minutes : days * 240) * (sleepy ? 0.3 : 1);
          const teamMin = minutes <= 480 ? minutes : days * 480;
          const N = Math.max(1, Math.round(brate * bActiveMin));
          const M = Math.round(arate * teamMin);
          return { idx, minutes, label: PLAB[idx], N, M, arate, strat: $('#of-go-strat').value, compacted: minutes > 30 * 1440 };
        }

        function genOps(rand, text, count, words) {
          const ops = [];
          let cur = text;
          for (let k = 0; k < count; k++) {
            const bounds = [0];
            for (let i = 0; i < cur.length; i++) if (cur[i] === ' ') bounds.push(i + 1);
            const pos = bounds[Math.floor(rand() * bounds.length)];
            let op;
            if (rand() < 0.22 && cur.length > 20) {
              const end = cur.indexOf(' ', pos);
              const del = end > pos ? end - pos + 1 : 0;
              op = OT.edit(cur.length, pos, del, '');
              if (!del) op = OT.edit(cur.length, pos, 0, words[Math.floor(rand() * words.length)] + ' ');
            } else op = OT.edit(cur.length, pos, 0, words[Math.floor(rand() * words.length)] + ' ');
            ops.push(op);
            cur = OT.apply(cur, op);
          }
          return { ops, text: cur };
        }
        function applyAttr(chars, op, who) {
          const out = [];
          let i = 0;
          for (const comp of op) {
            if (OT.isR(comp)) { for (let k = 0; k < comp; k++) out.push(chars[i++]); }
            else if (OT.isI(comp)) { for (const ch of comp) out.push({ ch, a: who }); }
            else i -= comp;
          }
          return out;
        }
        function renderAttr(chars) {
          let html = '', cur = null, buf = '';
          const flush = () => { if (!buf) return; html += cur === 'A' ? '<mark>' + esc(buf) + '</mark>' : cur === 'B' ? '<ins>' + esc(buf) + '</ins>' : esc(buf); buf = ''; };
          for (const x of chars) { if (x.a !== cur) { flush(); cur = x.a; } buf += x.ch; }
          flush();
          return html;
        }
        const short = (s, n = 120) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

        function simulate(p) {
          const rand = sim.rng(11 + p.idx * 7 + p.N % 97 + p.M % 89);
          const mS = Math.min(p.M, 24), nS = Math.min(p.N, 24);
          const A = genOps(rand, BASE_TEXT, mS, WORDS_A);
          const Bq = genOps(rand, BASE_TEXT, nS, WORDS_B);
          const base = [...BASE_TEXT].map((ch) => ({ ch, a: '' }));
          let attrA = base, attrB = base;
          A.ops.forEach((o) => (attrA = applyAttr(attrA, o, 'A')));
          Bq.ops.forEach((o) => (attrB = applyAttr(attrB, o, 'B')));
          const ident = (len) => OT.B().r(len).ops;
          let serverSide, clientSide, attrM = attrA, lines = [];
          if (p.strat === 'pairwise') {
            const As = A.ops.slice();
            const Bout = [];
            for (const b of Bq.ops) {
              let cur = b;
              for (let k = 0; k < As.length; k++) { const [a2, b2] = OT.transform(As[k], cur); As[k] = a2; cur = b2; }
              Bout.push(cur);
            }
            serverSide = Bout.reduce((t, o) => OT.apply(t, o), A.text);
            clientSide = As.reduce((t, o) => OT.apply(t, o), Bq.text);
            Bout.forEach((o) => (attrM = applyAttr(attrM, o, 'B')));
            lines.push(`# server transforms each queued op against all ${fmtK(p.M)} concurrent ops (sample: ${nS} × ${mS})`);
            Bq.ops.slice(0, 4).forEach((o, k) => lines.push(`seq ${k + 1}  base_rev ${BASE_REV}  ${short(OT.fmt(o), 70)}\n        → rev ${BASE_REV + p.M + k + 1}  ${short(OT.fmt(Bout[k]), 70)}`));
          } else {
            const Ac = A.ops.length ? A.ops.reduce((x, y) => OT.compose(x, y)) : ident(BASE_TEXT.length);
            const Bc = Bq.ops.length ? Bq.ops.reduce((x, y) => OT.compose(x, y)) : ident(BASE_TEXT.length);
            const [Ap, Bp] = OT.transform(Ac, Bc);
            serverSide = OT.apply(A.text, Bp);
            clientSide = OT.apply(Bq.text, Ap);
            attrM = applyAttr(attrA, Bp, 'B');
            lines.push(`# composed server delta (${fmtK(p.M)} ops → 1):  ${short(OT.fmt(Ac), 90)}`);
            lines.push(`# composed queue (${fmtK(p.N)} ops → 1):          ${short(OT.fmt(Bc), 90)}`);
            lines.push(`# ONE transform ${p.strat === 'client' ? 'in a Web Worker on B\'s laptop' : 'on the server'} → B' on base_rev ${BASE_REV + p.M}:`);
            lines.push('  ' + short(OT.fmt(Bp), 110));
            if (p.strat === 'client') lines.push(`# upload: ${Math.ceil(p.N / 500)} chunk(s) of ≤ 500 per-op rows (client_seq 1…${p.N}), ON CONFLICT DO NOTHING`);
            else lines.push(`# upload: ONE op row for client_seq ${p.N} — per-op history & attribution of the flight is gone`);
          }
          return { A, Bq, serverSide, clientSide, attrA, attrB, attrM, lines, mS, nS };
        }

        function costs(p) {
          const T = 2e-3, C = 1e-3; // ms per transform pair / per compose step
          const upKBps = 125, rttMs = 120;
          const queueBytes = p.N * 120;
          const uploadMs = rttMs * Math.ceil(p.N / 500) + (queueBytes / 1024 / upKBps) * 1000;
          const during = (p.arate / 60000) * uploadMs;
          const streamDown = p.M * 120;
          const composedDown = Math.min(streamDown, 120 * 1024);
          if (p.strat === 'pairwise') return { transforms: p.M * p.N, cpu: p.M * p.N * T, client: 0, down: streamDown, uploadMs };
          if (p.strat === 'client') return { transforms: Math.ceil(during) + Math.ceil(p.N / 500), cpu: (Math.ceil(during) + 1) * T * 50 + p.N * C * 0.2, client: (p.M + p.N) * C + 5, down: p.M > 5000 ? composedDown : streamDown, uploadMs };
          return { transforms: 1, cpu: p.M * C + T * 50, client: p.N * C, down: p.M > 5000 ? composedDown : streamDown, uploadMs };
        }

        function draw() {
          const P = sim.prepCanvas(cv);
          if (!P || !st) return;
          const { ctx: g, w, h } = P;
          const p = st.p, t = st.t;
          const off = Math.min(1, t), rec = Math.max(0, Math.min(1, (t - 1) / 0.35)), reb = Math.max(0, Math.min(1, (t - 1.35) / 0.85));
          const L = 150, R = w - 16, yS = 62, yB = h - 70;
          g.font = '12px ui-monospace, monospace';
          g.fillStyle = '#cbd5e1';
          g.fillText('Server op log', 10, yS - 4);
          g.fillStyle = '#64748b';
          g.fillText('A + team, online', 10, yS + 12);
          g.fillStyle = '#cbd5e1';
          g.fillText('B · IndexedDB', 10, yB - 4);
          g.fillStyle = '#64748b';
          g.fillText('pending queue', 10, yB + 12);
          g.strokeStyle = '#334155';
          g.lineWidth = 1;
          g.beginPath(); g.moveTo(L, yS); g.lineTo(R, yS); g.moveTo(L, yB); g.lineTo(R, yB); g.stroke();
          const span = (R - L) * 0.62;
          const mDraw = Math.round(Math.min(p.M, 140) * off), nDraw = Math.round(Math.min(p.N, 140) * off);
          g.fillStyle = '#60a5fa';
          for (let i = 0; i < mDraw; i++) g.fillRect(L + 4 + (i / 140) * span, yS - 9, Math.max(1.5, span / 140 - 1), 18);
          g.fillStyle = reb >= 1 ? '#22c55e' : '#f97316';
          for (let i = 0; i < nDraw; i++) g.fillRect(L + 4 + (i / 140) * span, yB - 9, Math.max(1.5, span / 140 - 1), 18);
          g.fillStyle = '#e2e8f0';
          g.fillText(`M = ${fmtK(Math.round(p.M * off))} ops · rev ${BASE_REV} → ${BASE_REV + Math.round(p.M * off)}`, L + 4, yS - 16);
          g.fillText(`N = ${fmtK(Math.round(p.N * off))} ops · ${sim.fmtBytes(Math.round(p.N * off) * 120)}`, L + 4, yB + 28);
          const midY = (yS + yB) / 2;
          if (t < 1) {
            g.setLineDash([5, 5]);
            g.strokeStyle = '#ef4444';
            g.beginPath(); g.moveTo(L + span * 0.3, yS + 22); g.lineTo(L + span * 0.3, yB - 22); g.stroke();
            g.setLineDash([]);
            g.fillStyle = '#ef4444';
            const mins = p.minutes * off;
            const clock = mins >= 1440 ? (mins / 1440).toFixed(1) + ' days' : mins >= 60 ? Math.floor(mins / 60) + ' h ' + Math.floor(mins % 60) + ' m' : Math.floor(mins) + ' min';
            g.fillText('✕ offline · ' + clock, L + span * 0.3 + 8, midY + 4);
          }
          const xr = L + span + 30;
          if (rec > 0) {
            g.strokeStyle = '#94a3b8';
            g.fillStyle = '#94a3b8';
            g.beginPath(); g.moveTo(xr, yB - 14); g.lineTo(xr, yB - 14 - (yB - yS - 28) * rec); g.stroke();
            g.fillText('open(doc, base_rev ' + BASE_REV + ')', xr + 6, yB - 24);
            if (rec >= 1) {
              g.strokeStyle = '#60a5fa';
              g.beginPath(); g.moveTo(xr + 14, yS + 14); g.lineTo(xr + 14, yB - 14); g.stroke();
              g.fillStyle = '#60a5fa';
              g.fillText((p.compacted ? 'BASE_COMPACTED' : 'delta ' + sim.fmtBytes(st.cost.down)), xr + 20, yS + 30);
            }
          }
          if (reb > 0 && !p.compacted) {
            const bx = L + span * 0.35, by = midY - 34, bw = span * 0.55, bh = 68;
            if (p.strat === 'pairwise') {
              const cells = 18;
              const filled = Math.floor(cells * cells * reb);
              for (let k = 0; k < filled; k++) {
                const i = k % cells, j = Math.floor(k / cells);
                g.fillStyle = `rgba(239,68,68,${0.35 + 0.65 * ((i + j) % 3) / 3})`;
                g.fillRect(bx + (i * bw) / cells, by + (j * bh) / cells, bw / cells - 1, bh / cells - 1);
              }
              g.fillStyle = '#fca5a5';
              g.fillText(`M × N = ${fmtK(p.M * p.N)} transforms on the doc owner`, bx, by - 6);
            } else {
              g.fillStyle = '#60a5fa';
              g.fillRect(bx, by, bw * 0.4 * Math.min(1, reb * 2), 14);
              g.fillStyle = '#f97316';
              g.fillRect(bx, by + bh - 14, bw * 0.4 * Math.min(1, reb * 2), 14);
              g.fillStyle = '#cbd5e1';
              g.fillText('compose → 1 op', bx + 4, by + 30);
              g.fillText('compose → 1 op', bx + 4, by + bh - 20);
              if (reb > 0.5) {
                g.fillStyle = '#ef4444';
                g.fillRect(bx + bw * 0.62, midY - 8, 16, 16);
                g.fillStyle = '#fca5a5';
                g.fillText('× 1 transform ' + (p.strat === 'client' ? '(client)' : '(server)'), bx + bw * 0.62 + 22, midY + 4);
              }
            }
          }
          if (reb >= 1) {
            g.fillStyle = p.compacted ? '#eab308' : '#22c55e';
            g.fillText(p.compacted ? '→ 3-way merge (no ops to transform against)' : '✓ converged at rev ' + (BASE_REV + p.M + (p.strat === 'squash' ? 1 : p.N)), L + 4, h - 14);
          }
        }

        function finish() {
          const p = st.p, k = st.cost, r = st.res;
          setStat('of-go-queue', fmtK(p.N) + ' <span class="of-mini">' + sim.fmtBytes(p.N * 120) + '</span>', p.N > 5000 ? 'warn' : '');
          setStat('of-go-behind', fmtK(p.M), p.M > 5000 ? 'warn' : '');
          if (p.compacted) {
            setStat('of-go-cost', 'n/a', 'warn');
            setStat('of-go-cpu', 'n/a', 'warn');
            setStat('of-go-down', 'snapshot ~100 KB', 'warn');
          } else {
            setStat('of-go-cost', fmtK(k.transforms), k.transforms > 1e6 ? 'bad' : k.transforms > 1e4 ? 'warn' : 'good');
            setStat('of-go-cpu', fmtMs(k.cpu), k.cpu > 1000 ? 'bad' : k.cpu > 50 ? 'warn' : 'good');
            setStat('of-go-down', sim.fmtBytes(k.down), k.down > 1024 * 1024 ? 'warn' : '');
          }
          const ok = r.serverSide === r.clientSide;
          $('#of-go-docA').innerHTML = '<h4>A sees (server head, ' + r.mS + ' sample ops)</h4>' + renderAttr(r.attrA);
          $('#of-go-docB').innerHTML = '<h4>B sees offline (' + r.nS + ' sample ops)</h4>' + renderAttr(r.attrB);
          $('#of-go-docM').innerHTML = '<h4>After rebase — ' + (ok ? '✓ A and B identical' : '✗ diverged') + '</h4>' + renderAttr(r.attrM);
          $('#of-go-docM').className = 'of-doc' + (ok ? ' ok' : '');
          $('#of-go-ops').textContent = r.lines.join('\n');
          if (p.compacted) {
            verdict('of-go-verdict', 'warn', `<b>45 days</b> is past the 30-day hot op log: ops before rev ${BASE_REV + p.M - 1000} are compacted into coarse history chunks, so the server answers <code>BASE_COMPACTED</code>. The client must do a <b>3-way merge</b> (base snapshot in IndexedDB vs. local view vs. current snapshot), synthesize ops, and flag overlapping regions for review — assuming Safari's 7-day ITP or eviction didn't delete the queue first. (The boxes above show what a normal rebase would have produced.)`);
          } else if (p.strat === 'pairwise') {
            const cls = k.cpu > 1000 ? 'bad' : k.cpu > 50 ? 'warn' : 'good';
            verdict('of-go-verdict', cls, `Op-by-op: <b>${fmtK(p.M)} × ${fmtK(p.N)} = ${fmtK(k.transforms)} transforms</b> at ~2 µs each = <b>${fmtMs(k.cpu)}</b> of single-threaded work on the doc's owner. ${k.cpu > 1000 ? 'Every other editor of this doc is frozen meanwhile. Fine for a 5-second blip, an outage for a flight.' : k.cpu > 50 ? 'Noticeable hiccup for co-editors.' : 'Cheap at this size — which is why naive designs pass the demo and fail the flight.'} Try the <b>client rebase</b> strategy.`);
          } else if (p.strat === 'client') {
            verdict('of-go-verdict', 'good', `Client rebase: B's laptop composes ${fmtK(p.M)} server ops and ${fmtK(p.N)} queued ops (~${fmtMs(k.client)} in a Web Worker), transforms <b>once</b>, and uploads ${Math.ceil(p.N / 500)} idempotent chunk(s) against rev ${BASE_REV + p.M}. The owner only validates and transforms against ops that arrived during the ~${fmtMs(k.uploadMs)} upload: <b>${fmtMs(k.cpu)}</b>. Per-op rows keep history and attribution intact.`);
          } else {
            verdict('of-go-verdict', 'warn', `Squash: a single transform (${fmtMs(k.cpu)} on the server, mostly composing the delta) — cheap and convergent, but B's ${fmtK(p.N)} ops become <b>one op at reconnect time</b>: version history shows one giant edit by B at landing, timestamps of the flight are lost, and B cannot undo step by step.`);
          }
        }

        function run() {
          const p = params();
          st = { p, t: 0, cost: costs(p), res: simulate(p), done: false };
          verdict('of-go-verdict', '', 'B is offline… queue growing in IndexedDB.');
        }
        ctx.interval(() => {
          if (!st || st.done) return;
          st.t += 0.033 / 2.4;
          if (st.t >= 1 && st.t - 0.033 / 2.4 < 1) verdict('of-go-verdict', '', 'Reconnecting: auth → policy check → fetch delta…');
          if (st.t >= 2.2) { st.t = 2.2; st.done = true; finish(); }
          draw();
        }, 33);
        $('#of-go-run').addEventListener('click', run);
        ['#of-go-min', '#of-go-brate', '#of-go-arate'].forEach((s) => $(s).addEventListener('input', () => { params(); }));
        ['#of-go-min', '#of-go-brate', '#of-go-arate', '#of-go-strat', '#of-go-sleep'].forEach((s) => $(s).addEventListener('change', () => {
          const p = params();
          st = { p, t: 2.2, cost: costs(p), res: simulate(p), done: true };
          draw();
          finish();
        }));
        {
          const p = params();
          st = { p, t: 2.2, cost: costs(p), res: simulate(p), done: true };
          draw();
          finish();
        }
      }

      /* ---------------- Lab 2: conflict cases ---------------- */
      {
        const STEPS = [
          ['Refresh auth token', 'POST /oauth2/token grant_type=refresh_token → 200 (access token valid 1 h)'],
          ['Fresh authorization check', 'Zanzibar Check(doc:d123#writer @ user:bea, zookie ≥ now) → ALLOWED'],
          ['Lifecycle &amp; routing', 'SELECT head_rev, deleted_at, owner_epoch, home_region FROM documents JOIN doc_routes … → head 41 950 · deleted_at NULL · epoch 7 · us-east'],
          ['Dedupe already-applied ops', "SELECT max(client_seq) FROM doc_operations WHERE doc_id='d123' AND client_id='c-b42' → 3  (ops 1–3 landed before the drop; trim them)"],
          ['Fetch concurrent ops', 'Bigtable scan d123#…41201 → d123#…41950: 750 ops (≤ 5 K → stream them)'],
          ['Rebase in a Web Worker', 'compose(409 queued) · compose(750 server) · transform × 1 → 4 ms on the laptop'],
          ['Chunked idempotent upload', 'INSERT … ON CONFLICT (doc_id, client_id, client_seq) DO NOTHING → revs 41 951 … 42 359'],
          ['Trim queue, go live', 'IndexedDB delete pending[d123, 4…412]; base_rev = 42 359; resume 1-op-in-flight loop'],
        ];
        const CASES = {
          none: {
            s: ['pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass'],
            ux: '<b>✓ All changes saved to Drive</b><div class="of-mini">The user sees a 2-second "Saving…" and nothing else.</div>',
            v: ['good', 'Happy path: policy check passes, 3 duplicate ops are trimmed thanks to <code>client_seq</code>, one composed transform, 1 upload chunk. Every later case is a deviation from this sequence.'],
          },
          trash: {
            s: ['pass', 'pass', 'fail', 'skip', 'skip', 'skip', 'skip', 'skip'],
            q: { 2: 'deleted_at = 11:42 by alice (in trash, purged in 29 days) → FAILED_PRECONDITION DOC_IN_TRASH' },
            ux: '<b>🗑 Alice moved "Q3 plan" to trash while you were offline.</b><div>Your 412 changes are safe on this device.</div><div class="of-btns"><span>Restore &amp; apply my changes (owner only)</span><span>Save my version as a copy</span><span>Download .docx</span></div>',
            v: ['warn', 'Lifecycle beats merge. The queue stays <b>pinned</b> in IndexedDB until the user decides. If the owner restores (<code>UPDATE documents SET deleted_at = NULL</code>), the client re-runs from step 3 and merges normally. A non-owner can\'t restore, so "save as copy" is their path — never silently write into a trashed doc that may be purged.'],
          },
          purged: {
            s: ['pass', 'pass', 'fail', 'skip', 'skip', 'skip', 'skip', 'skip'],
            q: { 2: 'documents row gone; doc_tombstones(d123, purged_at 3 days ago) → NOT_FOUND DOC_GONE' },
            ux: '<b>This document no longer exists.</b><div>It was permanently deleted. Your offline version (base + 412 changes) is still on this device.</div><div class="of-btns"><span>Create a new doc from my version</span><span>Download .docx</span></div>',
            v: ['warn', 'Create a <b>new</b> <code>doc_id</code> (Bea is owner, rev 1 = composed local view, no sharing inherited — the old ACL must not leak to the copy). Never resurrect the old id: purge was a deliberate, possibly legal, action. The tombstone is what lets the server say "gone" rather than a confusing 404.'],
          },
          viewer: {
            s: ['pass', 'warn', 'pass', 'pass', 'pass', 'skip', 'fail', 'warn'],
            q: { 1: 'Check(writer) → DENIED · Check(reader) → ALLOWED (downgraded by alice at 13:10)', 4: 'fetch latest so the view is current (read is still allowed)', 5: 'not rebased: there is nothing we may write', 6: 'would be PERMISSION_DENIED — not attempted', 7: 'move queue to an "unsent" store (kept 30 days, pinned), doc switches to view mode' },
            ux: '<b>You now have view access to "Q3 plan".</b><div>Your 412 changes weren\'t saved to this document.</div><div class="of-btns"><span>Copy my version to a new doc</span><span>Request edit access</span><span>Download</span></div>',
            v: ['warn', 'Write denied, read allowed: refresh the doc so the user sees the truth, keep their edits as an explicit artifact (copy / download / request access, or "submit as suggestions" if they are a commenter). The fresh Zanzibar check with a zookie is essential — a cached grant would have accepted the writes.'],
          },
          revoked: {
            s: ['pass', 'fail', 'skip', 'skip', 'skip', 'skip', 'skip', 'warn'],
            q: { 1: 'Check(reader) → DENIED (removed from the doc at 12:03)', 7: 'WIPE: delete docs[d123], blobs, snapshot; keep only Bea\'s own inserted text from pending (1.9 KB)' },
            ux: '<b>You no longer have access to this document.</b><div>The local copy has been removed from this device.</div><div class="of-btns"><span>Copy the text I typed offline (1.9 KB)</span></div>',
            v: ['bad', 'Security first: others\' content must leave the device. What the user typed is theirs, so extract only the <b>inserts</b> from their pending ops (no surrounding context) and hand it back. This is why the offline cache should be encrypted with a key fetched online that expires — a revoked laptop that never reconnects can\'t decrypt it after the key TTL.'],
          },
          moved: {
            s: ['pass', 'pass', 'warn', 'pass', 'pass', 'pass', 'pass', 'pass'],
            q: { 2: 'home_region = eu-west (was us-east), owner_epoch 7 → 8 → REDIRECT gw-eu-17', 3: 'at the new home: ops 1–3 were migrated with the op log → still deduped by client_seq', 6: 'sent to eu-west owner (epoch 8). A write to the old us-east owner would be rejected: STALE_EPOCH (fenced)' },
            ux: '<b>✓ All changes saved to Drive</b><div class="of-mini">The user notices nothing — maybe ~100 ms more latency for an EU doc.</div>',
            v: ['good', 'Region moves are invisible when (1) the route lookup happens on reconnect, (2) the old owner is fenced by <code>owner_epoch</code>, and (3) idempotency keys travel with the op log, so ops accepted just before the migration are not applied twice at the new home.'],
          },
          restored: {
            s: ['pass', 'pass', 'pass', 'pass', 'pass', 'warn', 'pass', 'pass'],
            q: { 4: 'includes rev 41 900: Bob restored version "Board draft" (restore = new ops replacing the body)', 5: '37 of Bea\'s inserts were inside text the restore removed → OT keeps them as orphan fragments; flagged for review' },
            ux: '<b>Bob restored an earlier version at 14:05.</b><div>Some of your offline edits were in text that is no longer there — 3 sections highlighted.</div><div class="of-btns"><span>Review my changes</span><span>See version history</span></div>',
            v: ['warn', 'Restore is <b>not</b> a reset: it appends ops, so offline queues rebase on top as usual (see module 13). OT preserves concurrent inserts, so Bea\'s typing survives as fragments inside the restored text — correct but surprising. Detect inserts whose surrounding context was deleted concurrently and highlight them.'],
          },
          compacted: {
            s: ['pass', 'pass', 'warn', 'pass', 'warn', 'warn', 'pass', 'pass'],
            q: { 2: 'base_rev 41 200 < oldest_hot_rev 52 000 (30-day hot log) → OUT_OF_RANGE BASE_COMPACTED', 4: 'no op stream available: fetch current snapshot gs://snapshots/d123/60100.pb.zst', 5: 'merge3(base snapshot, my local view, current snapshot) → synthetic ops; 6 overlapping regions', 6: 'upload the synthetic diff as one batch (author bea), base_rev 60 100' },
            ux: '<b>You were offline for 45 days.</b><div>We merged your changes into the current version. 6 places changed on both sides — please review.</div><div class="of-btns"><span>Review 6 conflicts</span><span>Keep my version as a copy instead</span></div>',
            v: ['warn', 'History beyond 30 days is coarsened (author × 5-minute chunks), so there are no ops to transform against. A 3-way text merge recovers most intent; overlaps need a human. (And on Safari, 45 days without visiting the site means ITP probably deleted the queue — the server-side "expected seq" hint is how you notice.)'],
          },
        };
        let timer = null;
        function show(k, upto, kase) {
          const ol = $('#of-cf-steps');
          ol.innerHTML = STEPS.map(([t, q], i) => {
            const s = kase.s[i];
            const on = i <= upto;
            const cls = on ? 'on ' + (s === 'skip' ? '' : s) : '';
            const badge = on ? `<span class="of-badge ${s === 'skip' ? '' : s}">${{ pass: 'ok', fail: 'stop', warn: 'attention', skip: 'skipped' }[s]}</span>` : '';
            return `<li class="${cls}"><b>${t}</b>${badge}<code class="of-q">${(kase.q && kase.q[i]) || q}</code></li>`;
          }).join('');
        }
        function run() {
          const key = $('#of-cf-case').value;
          const kase = CASES[key];
          if (timer) clearInterval(timer);
          let i = -1;
          show(key, -1, kase);
          $('#of-cf-ux').innerHTML = '<span class="of-mini">Reconnecting…</span>';
          verdict('of-cf-verdict', '', '');
          const last = kase.s.length - 1;
          timer = ctx.interval(() => {
            i++;
            show(key, i, kase);
            if (i >= last) {
              clearInterval(timer);
              timer = null;
              $('#of-cf-ux').innerHTML = kase.ux;
              verdict('of-cf-verdict', kase.v[0], kase.v[1]);
            }
          }, 320);
        }
        $('#of-cf-run').addEventListener('click', run);
        $('#of-cf-case').addEventListener('change', run);
        const k0 = CASES.none;
        show('none', 7, k0);
        $('#of-cf-ux').innerHTML = k0.ux;
        verdict('of-cf-verdict', k0.v[0], k0.v[1]);
      }

      /* ---------------- Lab 3: storage budget ---------------- */
      {
        const MB = 1024 * 1024, GB = 1024 * MB;
        const cv = $('#of-st-canvas');
        function calc() {
          const b = $('#of-st-browser').value, disk = +$('#of-st-disk').value * GB, persisted = $('#of-st-persist').checked;
          const n = +$('#of-st-docs').value, sizeKB = +$('#of-st-size').value, img = +$('#of-st-img').value, q = +$('#of-st-q').value;
          const days = +$('#of-st-days').value, capMB = +$('#of-st-cap').value;
          $('#of-st-docs-v').textContent = n;
          $('#of-st-size-v').textContent = sizeKB >= 1000 ? (sizeKB / 1000).toFixed(1) + ' MB' : sizeKB + ' KB';
          $('#of-st-img-v').textContent = img + ' MB';
          $('#of-st-q-v').textContent = fmtK(q);
          $('#of-st-days-v').textContent = days;
          $('#of-st-cap-v').textContent = capMB >= 1000 ? (capMB / 1000).toFixed(capMB % 1000 ? 2 : 0) + ' GB' : capMB + ' MB';
          const shell = 8 * MB, tail = 500 * 120, snap = sizeKB * 1024, imgB = img * MB;
          const pinnedDocs = q ? Math.min(n, Math.max(1, Math.ceil(q / 2000))) : 0;
          const pendingB = q * 120;
          const before = { shell, pending: pendingB, docs: n * (snap + tail), img: n * imgB };
          const totalBefore = shell + pendingB + before.docs + before.img;
          const cap = capMB * MB;
          // Our own LRU (most-recent first): drop images oldest-first, then op tails, then whole unpinned docs.
          const docs = Array.from({ length: n }, (_, i) => ({ i, pin: false, img: true, tail: true, keep: true }));
          for (let i = 0; i < pinnedDocs; i++) docs[Math.floor((i * n) / Math.max(1, pinnedDocs))].pin = true;
          const used = () => shell + pendingB + docs.reduce((s, d) => s + (d.keep ? snap + (d.tail ? tail : 0) + (d.img ? imgB : 0) : 0), 0);
          let u = used();
          for (let i = n - 1; i >= 0 && u > cap; i--) if (docs[i].img) { docs[i].img = false; u -= imgB; }
          for (let i = n - 1; i >= 0 && u > cap; i--) if (docs[i].tail) { docs[i].tail = false; u -= tail; }
          for (let i = n - 1; i >= 0 && u > cap; i--) if (docs[i].keep && !docs[i].pin) { docs[i].keep = false; u -= snap; }
          const after = { shell, pending: pendingB, docs: docs.reduce((s, d) => s + (d.keep ? snap + (d.tail ? tail : 0) : 0), 0), img: docs.reduce((s, d) => s + (d.keep && d.img ? imgB : 0), 0) };
          const totalAfter = shell + pendingB + after.docs + after.img;
          const B = BROWSERS[b];
          const quota = B.quota(disk, persisted);
          return { b, B, disk, persisted, n, q, days, cap, before, after, totalBefore, totalAfter, quota, docs, pinnedDocs };
        }
        function draw(r) {
          const P = sim.prepCanvas(cv);
          if (!P) return;
          const { ctx: g, w, h } = P;
          const L = 110, Rr = w - 20;
          const scaleMax = Math.max(r.totalBefore, r.cap) * 1.25;
          const X = (v) => L + (Math.min(v, scaleMax) / scaleMax) * (Rr - L);
          const cols = { pending: '#f97316', docs: '#60a5fa', img: '#a78bfa', shell: '#334155' };
          g.font = '12px ui-monospace, monospace';
          [['wanted', r.before, 22, 0.45], ['stored', r.after, 70, 1]].forEach(([lab, parts, y, a]) => {
            g.fillStyle = '#cbd5e1';
            g.fillText(lab, 10, y + 17);
            g.globalAlpha = a;
            let x = L;
            ['shell', 'pending', 'docs', 'img'].forEach((k) => {
              const ww = X(parts[k]) - L;
              g.fillStyle = cols[k];
              g.fillRect(x, y, Math.max(0, Math.min(ww, Rr - x)), 26);
              x += ww;
            });
            g.globalAlpha = 1;
            const tot = parts.shell + parts.pending + parts.docs + parts.img;
            g.fillStyle = '#e2e8f0';
            g.fillText(sim.fmtBytes(tot), Math.min(X(tot) + 6, Rr - 70), y + 17);
          });
          g.strokeStyle = '#f8fafc';
          g.lineWidth = 2;
          g.beginPath(); g.moveTo(X(r.cap), 12); g.lineTo(X(r.cap), 104); g.stroke();
          g.fillStyle = '#f8fafc';
          g.fillText('our cap', X(r.cap) - 24, 124);
          if (r.quota <= scaleMax) {
            g.strokeStyle = '#ef4444';
            g.beginPath(); g.moveTo(X(r.quota), 12); g.lineTo(X(r.quota), 104); g.stroke();
            g.fillStyle = '#ef4444';
            g.fillText('quota ' + sim.fmtBytes(r.quota), Math.max(L, X(r.quota) - 60), 140);
          } else {
            g.fillStyle = '#64748b';
            g.fillText('browser quota ' + sim.fmtBytes(r.quota) + ' → off the scale', L, 140);
          }
        }
        function update() {
          const r = calc();
          draw(r);
          const kept = r.docs.filter((d) => d.keep).length;
          setStat('of-st-total', sim.fmtBytes(r.totalAfter) + (r.totalBefore > r.totalAfter ? ' <span class="of-mini">(wanted ' + sim.fmtBytes(r.totalBefore) + ')</span>' : ''), r.totalAfter > r.cap ? 'bad' : '');
          setStat('of-st-quota', sim.fmtBytes(r.quota) + ' <span class="of-mini">' + (r.persisted ? 'persisted' : 'best-effort') + '</span>', r.quota < r.totalAfter ? 'bad' : r.persisted ? 'good' : 'warn');
          setStat('of-st-kept', kept + ' / ' + r.n + (r.docs.some((d) => d.keep && !d.img) ? ' (some without images)' : ''), kept < r.n ? 'warn' : 'good');
          let risk, tone, msg;
          const pinnedOverCap = r.totalAfter > r.cap;
          if (r.B.itp && r.days >= 7 && r.q > 0) { risk = 'deleted by ITP'; tone = 'bad'; msg = `<b>Safari ITP:</b> ${r.days} days without interacting with the site → all script-writable storage (IndexedDB included) is deleted. ${fmtK(r.q)} unsynced ops are <b>gone</b>, regardless of quota or <code>persist()</code>. Only Home-Screen web apps / native apps are exempt. This is why the client nags from day 4.`; }
          else if (r.totalAfter > r.quota) { risk = 'QuotaExceeded'; tone = 'bad'; msg = `Footprint ${sim.fmtBytes(r.totalAfter)} exceeds the browser quota ${sim.fmtBytes(r.quota)}: the next IndexedDB write throws <code>QuotaExceededError</code> — including the write that would enqueue the user's next keystroke. Lower the cap or offline fewer docs.`; }
          else if (r.B.itp && r.days >= 4 && r.q > 0) { risk = 'ITP in ' + (7 - r.days) + ' d'; tone = 'warn'; msg = `Safari: ${r.days} days since the last visit. In ${7 - r.days} more day(s) of browsing without opening the app, ITP deletes the queue. Show "Connect to save your offline changes" now.`; }
          else if (!r.persisted && r.disk <= 8 * GB && r.totalAfter > 256 * MB) { risk = 'evictable'; tone = 'warn'; msg = `Best-effort storage on an almost-full ${sim.fmtBytes(r.disk)} device: under disk pressure the browser evicts <b>whole origins</b>, LRU — including ${fmtK(r.q)} unsynced ops. Request <code>navigator.storage.persist()</code> and keep the footprint small.`; }
          else if (pinnedOverCap) { risk = 'over our cap'; tone = 'warn'; msg = `Pinned data (pending ops + their base snapshots) alone exceeds our cap. We never evict unsynced work, so we exceed the cap and warn the user to reconnect.`; }
          else { risk = r.q ? 'low' : 'none (nothing unsynced)'; tone = 'good'; msg = `Fits: ${sim.fmtBytes(r.totalAfter)} under our ${$('#of-st-cap-v').textContent} cap and far below the ${sim.fmtBytes(r.quota)} quota.${kept < r.n ? ` Our LRU dropped images, then op tails, then ${r.n - kept} least-recently-opened docs — the browser never had to evict us.` : ''} ${r.persisted ? 'Persisted: the browser won\'t evict us under pressure.' : 'Still best-effort: consider <code>persist()</code>.'}`; }
          setStat('of-st-risk', risk, tone);
          verdict('of-st-verdict', tone, msg + `<div class="of-mini" style="margin-top:6px">${r.B.name}: ${r.B.note}.</div>`);
          const show = r.docs.slice(0, 48);
          $('#of-st-lru').innerHTML = '<span style="border:none;background:none;color:var(--muted)">most recent →</span>' + show.map((d) => `<span class="${d.keep ? (d.pin ? 'pin' : '') : 'gone'}" title="${d.pin ? 'has unsynced ops: pinned' : ''}">doc${d.i + 1}${d.pin ? '📌' : ''}${d.keep && !d.img ? '·txt' : ''}</span>`).join('') + (r.n > 48 ? `<span>… +${r.n - 48}</span>` : '');
        }
        root.querySelectorAll('[id^="of-st-"]').forEach((el) => {
          if (/INPUT|SELECT/.test(el.tagName)) el.addEventListener(el.type === 'range' ? 'input' : 'change', update);
        });
        update();
      }
    },
  });
})();
