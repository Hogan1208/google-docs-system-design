/* Module 13 — Version history & undo: op log → revisions, grouping, named versions, restore-as-ops, multi-user undo, diffs */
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
    sql: `
-- Named versions are just labels on revisions — the content is already in the op log.
CREATE TABLE doc_revisions (
  doc_id      UUID        NOT NULL,
  rev         BIGINT      NOT NULL,
  name        TEXT        NOT NULL,           -- "Sent to legal", "v2 final"
  created_by  UUID        NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_id, rev)
);

-- Materialize revision R: nearest snapshot at or below R …
SELECT rev, gcs_uri FROM doc_snapshots
WHERE  doc_id = $1 AND rev <= $2
ORDER  BY rev DESC LIMIT 1;                   -- index (doc_id, rev DESC)

-- … plus the ops after it (≤ 500 with the snapshot cadence)
SELECT rev, author_id, op FROM doc_operations
WHERE  doc_id = $1 AND rev > $snap_rev AND rev <= $2
ORDER  BY rev;

-- The history sidebar: groups, not revisions (S1–S2; S3+ reads precomputed history_chunks)
SELECT author_id,
       min(rev) AS from_rev, max(rev) AS to_rev,
       min(created_at) AS started, max(created_at) AS ended, count(*) AS edits
FROM  (SELECT *, sum(new_group) OVER (ORDER BY rev) AS grp
       FROM (SELECT *, CASE WHEN author_id IS DISTINCT FROM lag(author_id) OVER w
                              OR created_at - lag(created_at) OVER w > interval '5 min'
                            THEN 1 ELSE 0 END AS new_group
             FROM doc_operations WHERE doc_id = $1 WINDOW w AS (ORDER BY rev)) t) g
GROUP BY grp, author_id ORDER BY from_rev DESC LIMIT 50;`,

    goMaterialize: `
// history/materialize.go — "show me revision R" in ≤ 1 snapshot fetch + ≤ 500 op applies.
func (h *History) Materialize(ctx context.Context, docID string, rev int64) (*Doc, error) {
	if d, ok := h.cache.Get(key(docID, rev)); ok {          // rendered revisions are immutable → cache forever
		return d, nil
	}
	snap, err := h.snapshots.Floor(ctx, docID, rev)         // doc_snapshots, rev <= R, newest
	if err != nil {
		return nil, err
	}
	doc, err := h.gcs.Load(ctx, snap.URI)                    // gs://snapshots/{doc}/{rev}.pb.zst  (~30–100 KB)
	if err != nil {
		return nil, err
	}
	// Bigtable range scan: {doc_id}#{snap.rev+1 padded} … {doc_id}#{rev padded}
	it := h.oplog.Range(ctx, docID, snap.Rev+1, rev)
	for it.Next() {
		if err := doc.Apply(it.Op()); err != nil {             // same apply as the live editor
			return nil, fmt.Errorf("replay rev %d: %w", it.Rev(), err)
		}
	}
	h.cache.Add(key(docID, rev), doc)
	return doc, it.Err()
}`,

    jsUndo: `
// undo-manager.js — LOCAL (selective) undo for a collaborative editor.
class UndoManager {
  constructor(doc) { this.doc = doc; this.undoStack = []; this.redoStack = []; }

  // Called for MY ops only. Remote ops never enter my stack, but they DO transform it.
  recordLocal(op, docBefore) {
    this.undoStack.push(OT.invert(op, docBefore));     // inverse is valid on the state right after op
    this.redoStack.length = 0;
  }
  // Every remote op that lands after my op shifts the positions my inverse refers to.
  onRemote(remoteOp) {
    this.undoStack = this.undoStack.map((inv) => OT.transform(remoteOp, inv)[1]);
    this.redoStack = this.redoStack.map((r) => OT.transform(remoteOp, r)[1]);
  }
  undo() {
    const inv = this.undoStack.pop();
    if (!inv) return;
    const before = this.doc.text;
    this.doc.applyLocal(inv);                          // a NEW op: gets a rev, syncs, is attributed to me
    this.redoStack.push(OT.invert(inv, before));
  }
}
// Note: the stack holds inverses already transformed up to the CURRENT head,
// so undo is O(1) at click time; the cost is paid incrementally per remote op.`,

    pyChunks: `
# history_compactor.py — nightly: ops older than 30 days → coarse history chunks in GCS.
# Keeps every NAMED version and one revision per (author × 5-minute window); drops the rest of the
# per-keystroke granularity from Bigtable (TTL) once the chunk is durable.
def compact(doc_id: str, before_rev: int):
    named = {r.rev for r in db.query("SELECT rev FROM doc_revisions WHERE doc_id=%s", doc_id)}
    chunks, cur = [], None
    for op in bigtable.scan(doc_id, end_rev=before_rev):
        window = op.created_at.replace(second=0, microsecond=0, minute=op.created_at.minute // 5 * 5)
        k = (op.author_id, window)
        if cur is None or cur.key != k or op.rev in named:
            cur = Chunk(key=k, from_rev=op.rev); chunks.append(cur)
        cur.ops.append(op.op); cur.to_rev = op.rev
    for ch in chunks:
        ch.composed = compose_all(ch.ops)           # one op per chunk: restore/diff still work
    gcs.write(f"gs://history/{doc_id}/{before_rev}.chunks.zst", zstd(encode(chunks)))
    db.execute("UPDATE documents SET history_compacted_rev=%s WHERE doc_id=%s", before_rev, doc_id)`,

    bigtable: `
# Hot op log: row key {doc_id}#{rev:020d}; one column family 'op', GC rule: max-age 30d.
cbt read doc_ops prefix="d123#" start="d123#00000000000000004500" end="d123#00000000000000004731"
# Snapshot every 500 ops or 60 s idle  →  gs://snapshots/d123/00000000000000004500.pb.zst
# Rendered-revision cache (immutable, so cache keys never need invalidation):
#   Redis  SET hist:d123:4731  <rendered html, zstd>  EX 600`,

    restore: `
// Restore = append ops that turn HEAD into revision R. Never truncate the log.
function restoreOp(history, R) {
  // Option A: compose the inverses of ops HEAD … R+1 (exact, keeps structure, O(HEAD − R)).
  let op = identity(history.textAt(history.head).length);
  for (let rev = history.head; rev > R; rev--) {
    op = OT.compose(op, OT.invert(history.op(rev), history.textAt(rev - 1)));
  }
  return op;                 // apply to HEAD → text of R; append as rev HEAD+1 by the restorer
  // Option B (S3+): diff(materialize(HEAD), materialize(R)) → op. O(doc), independent of distance.
}`,
  };

  const AUTHORS = {
    alice: { name: 'Alice', color: '#f472b6' },
    bob: { name: 'Bob', color: '#60a5fa' },
    chen: { name: 'Chen', color: '#34d399' },
    you: { name: 'You', color: '#fbbf24' },
  };

  CA.register({
    id: 'version-history-undo',
    section: 'core',
    order: 130,
    title: 'Version History, Restore & Undo',
    level: 'Expert',
    minutes: 40,
    labs: 3,
    tags: ['version-history', 'op-log', 'snapshots', 'named-versions', 'restore', 'undo', 'selective-undo', 'diff', 'retention'],
    summary: 'Version history is a view over the op log: materialize any revision from a snapshot + ≤ 500 ops, group keystrokes into human-sized entries, restore by appending ops, and undo only your own work in a doc everyone is editing.',
    render(root, ctx) {
      const H1 = `
<style>
  .m-version-history-undo .vh-row { display:flex; flex-wrap:wrap; gap:10px 18px; align-items:center; }
  .m-version-history-undo .vh-row label { display:inline-flex; gap:6px; align-items:center; font-size:13px; }
  .m-version-history-undo .vh-row input[type=text] { background:var(--bg2); border:1px solid var(--border); color:inherit; border-radius:6px; padding:4px 8px; font-size:13px; width:170px; }
  .m-version-history-undo canvas.vh-tl { height:210px; }
  .m-version-history-undo .vh-verdict { margin-top:10px; padding:10px 12px; border-radius:8px; border:1px solid var(--border); background:var(--bg2); font-size:13.5px; }
  .m-version-history-undo .vh-verdict.bad { border-color:var(--bad); background:#ef444414; }
  .m-version-history-undo .vh-verdict.good { border-color:var(--good); background:#22c55e12; }
  .m-version-history-undo .vh-verdict.warn { border-color:var(--warn); background:#eab30812; }
  .m-version-history-undo .vh-split { display:grid; grid-template-columns: 1.6fr 1fr; gap:12px; margin-top:10px; }
  @media (max-width: 900px) { .m-version-history-undo .vh-split { grid-template-columns: 1fr; } }
  .m-version-history-undo .vh-doc { border:1px solid var(--border); border-radius:8px; background:var(--bg2); padding:10px 12px; font-size:13.5px; line-height:1.6; white-space:pre-wrap; max-height:260px; overflow:auto; }
  .m-version-history-undo .vh-doc h4 { margin:0 0 6px; font-size:12px; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; white-space:normal; }
  .m-version-history-undo .vh-list { border:1px solid var(--border); border-radius:8px; background:var(--bg2); max-height:260px; overflow:auto; font-size:12.5px; }
  .m-version-history-undo .vh-list div { padding:6px 10px; border-bottom:1px solid var(--border); cursor:pointer; display:flex; gap:8px; align-items:center; }
  .m-version-history-undo .vh-list div:hover { background:#ffffff08; }
  .m-version-history-undo .vh-list div.cur { background:#3b82f622; }
  .m-version-history-undo .vh-list b.vh-name { color:var(--warn); }
  .m-version-history-undo .vh-dot { display:inline-block; width:9px; height:9px; border-radius:50%; flex:none; }
  .m-version-history-undo .vh-mono { font-family:var(--mono); font-size:11.5px; color:var(--muted); }
  .m-version-history-undo .vh-log { font-family:var(--mono); font-size:11.5px; background:#070b16; border:1px solid var(--border); border-radius:8px; padding:8px 10px; margin-top:10px; white-space:pre-wrap; color:#cbd5e1; max-height:170px; overflow:auto; }
  .m-version-history-undo .vh-legend { display:flex; flex-wrap:wrap; gap:14px; font-size:12px; color:var(--muted); margin:6px 0; }
  .m-version-history-undo .vh-legend i { display:inline-block; width:10px; height:10px; border-radius:50%; margin-right:6px; vertical-align:-1px; }
  .m-version-history-undo .vh-ed { font-size:16px; line-height:1.7; padding:12px 14px; border:1px solid var(--border); border-radius:8px; background:var(--bg2); margin-top:10px; min-height:52px; }
  .m-version-history-undo .vh-cols { display:grid; grid-template-columns: 1fr 1fr; gap:12px; }
  @media (max-width: 900px) { .m-version-history-undo .vh-cols { grid-template-columns: 1fr; } }
  .m-version-history-undo .vh-diff ins { text-decoration:none; border-radius:3px; padding:0 1px; }
  .m-version-history-undo .vh-diff del { color:#fca5a5; background:#ef44441f; border-radius:3px; }
  .m-version-history-undo .vh-chip { display:inline-block; padding:2px 8px; border-radius:999px; font-size:12px; border:1px solid var(--border); margin:2px 6px 2px 0; }
</style>

<h2>1. History is a view over the op log</h2>
<p>You already store every op (<a href="#/storage-oplog-snapshots">op log + snapshots</a>). Version history, "see changes", named versions, restore, and even undo are all <b>read paths over that log</b>, plus one rule: <b>history is append-only</b> — restoring or undoing never rewrites the past; it adds new ops.</p>
${c.stats([
  { label: 'Revisions per active doc-hour (one per op)', value: '~4 K', tone: 'warn' },
  { label: 'Entries a human wants to see per hour', value: '~3–10', tone: 'good' },
  { label: 'Materialize any rev: snapshot + ops replayed', value: '≤ 500', tone: 'good' },
  { label: 'Op-level history kept (hot log, Bigtable)', value: '30 days' },
  { label: 'After that: author × 5-min chunks (GCS)', value: 'coarse' },
])}
${c.table(['Feature', 'What it really is', 'Read / write path'], [
  ['Revision <code>R</code>', 'state after op <code>rev = R</code>', 'nearest snapshot ≤ R + replay ≤ 500 ops'],
  ['History sidebar entry', 'a <b>group</b> of consecutive revisions (author, time gap)', 'SQL window query (S1–S2) or precomputed <code>history_chunks</code>'],
  ['Named version', 'a label on a rev: <code>doc_revisions(doc_id, rev, name, created_by, created_at)</code>', 'one INSERT; never pruned by retention'],
  ['Restore version', 'new ops that turn HEAD into R\'s content', 'append, rev increments; collaborators just see an edit'],
  ['Undo', 'new op = inverse of <i>my</i> op transformed past later ops', 'append; same path as typing'],
  ['See changes (diff)', 'composed op from A to B, attributed', 'compose ops in (A, B] or diff two materialized revisions'],
])}

<h2>2. Mock interview: "Design version history"</h2>
${c.dialogue([
  { who: 'i', text: 'Users want to see the history of a doc, open any old version, and restore it. How?' },
  { who: 'bad', text: 'Every time the user saves, we store a full copy of the doc as a version. Restore copies the old version over the current one.' },
  { who: 'note', text: 'Docs has no "save": a busy doc produces thousands of ops an hour. Full copies per op are 100 KB × 4 K/h; per "save" loses granularity. And overwriting the current doc breaks every connected client and every offline queue.' },
  { who: 'c', text: 'We already have the op log with a <code>rev</code> per op and snapshots every 500 ops. A revision is just a rev: load the nearest snapshot ≤ R from GCS and replay at most 500 ops from the Bigtable range <code>{doc_id}#{rev}</code>. That is one 50 KB fetch plus sub-millisecond applies, and the result is immutable, so I cache it by <code>(doc_id, rev)</code> forever.' },
  { who: 'i', text: 'Nobody wants to scroll through 40 000 keystrokes.' },
  { who: 'c', text: 'The sidebar shows <b>groups</b>: consecutive ops merged while the gap is under ~5 minutes, labelled by their authors. That\'s a window query at S1–S2. At scale, a background job writes <code>history_chunks</code>, and after 30 days that coarse form is all we keep: one entry per author per 5 minutes, plus every named version, which is pinned.' },
  { who: 'i', text: 'Restore. Bob is typing in the doc while Alice restores yesterday\'s version.' },
  { who: 'c', text: 'Restore is an <b>edit</b>: compute the op that turns HEAD into R — compose the inverses back to R, or diff two materialized revisions — and submit it like any other op. It gets rev HEAD+1, Bob\'s concurrent keystrokes are transformed against it, offline clients rebase onto it, and the restore itself shows up in history and can be undone. Nothing is ever truncated.' },
  { who: 'i', text: 'And Ctrl+Z, with five people typing?' },
  { who: 'c', text: 'Local, selective undo: my stack holds inverses of <i>my</i> ops, and every remote op transforms that stack. Undo submits the transformed inverse as a new op. A global undo would revert Bob\'s last keystroke, and a naive position-based inverse deletes whatever now sits at those offsets.' },
  { who: 'note', text: 'Strong: reuses the op log, bounds replay with snapshots, separates revisions from human-sized groups, treats restore and undo as appended ops, and knows why undo must be local.' },
])}

<h2>3. Materializing a revision</h2>
${c.diagram(`
 rev:  0 ……… 4000 ……… 4500 ……… 4731 (= R)  ……… 5000 ……… HEAD 5212
                         ▲ snapshot              ▲ snapshot
                         └── replay 231 ops ──┘
 cost(R) = 1 GCS read (~50 KB, ~20 ms) + Bigtable range scan (231 rows, ~5 ms) + 231 applies (< 1 ms)`, 'Every revision is at most one snapshot interval (500 ops) of replay away.')}
${c.tabs([
  { label: 'SQL: schema + queries', html: c.code(CODE.sql, { lang: 'sql', title: 'doc_revisions, materialize, grouping' }) },
  { label: 'Go: materialize', html: c.code(CODE.goMaterialize, { lang: 'go', title: 'history/materialize.go' }) },
  { label: 'Bigtable / GCS / Redis', html: c.code(CODE.bigtable, { lang: 'bash', title: 'hot op log & caches' }) },
])}
`;
      const H2 = `
<h2>4. The history timeline</h2>
${c.lab('Version history timeline — built from an op log', 'A generated op log of a real-looking working day: <b>Alice</b>, <b>Bob</b> and <b>Chen</b> edit in sessions, sometimes at the same time. Scrub to any revision: the doc is rebuilt from the nearest snapshot (every 50 ops here, 500 in production) plus a replay — the yellow band. Change the <b>grouping</b> to see how 300 revisions become a readable sidebar. <b>Name</b> the current version, or <b>Restore</b> it and watch HEAD grow instead of shrink.', `
<div class="controls vh-row">
  <label>Revision <input type="range" id="vh-tl-rev" min="0" max="300" step="1" value="300" style="width:320px"><span class="control-val" id="vh-tl-rev-v">300</span></label>
  <label>Group by
    <select id="vh-tl-group">
      <option value="rev">every revision (raw op log)</option>
      <option value="author">author runs</option>
      <option value="session" selected>sessions: new entry after a 5-min gap</option>
      <option value="chunk">author × 5-min chunks (after 30 days)</option>
    </select></label>
  <label><input type="checkbox" id="vh-tl-named"> only named versions</label>
</div>
<div class="controls vh-row">
  <label>Name <input type="text" id="vh-tl-name" value="Before Bob's rewrite" maxlength="40"></label>
  <button class="btn btn-sm" id="vh-tl-nameBtn">Name this version</button>
  <button class="btn btn-primary btn-sm" id="vh-tl-restore">Restore this version</button>
</div>
<canvas id="vh-tl-canvas" class="vh-tl"></canvas>
<div class="vh-legend"><span><i style="background:#f472b6"></i>Alice</span><span><i style="background:#60a5fa"></i>Bob</span><span><i style="background:#34d399"></i>Chen</span><span><i style="background:#fbbf24"></i>You (restore)</span><span>▼ snapshot · ⚑ named version · yellow = ops replayed</span></div>
${c.stats([
  { label: 'Viewing', value: '—', id: 'vh-tl-at' },
  { label: 'Nearest snapshot', value: '—', id: 'vh-tl-snap' },
  { label: 'Ops replayed', value: '—', id: 'vh-tl-replay' },
  { label: 'History entries', value: '—', id: 'vh-tl-entries' },
  { label: 'HEAD', value: '—', id: 'vh-tl-head' },
])}
<div class="vh-split">
  <div class="vh-doc" id="vh-tl-doc"></div>
  <div class="vh-list" id="vh-tl-list"></div>
</div>
<div class="vh-log" id="vh-tl-log"></div>`)}

<h2>5. Grouping, retention and what is kept forever</h2>
${c.table(['Age', 'Granularity kept', 'Storage', 'Why'], [
  ['0–30 days', 'every op (each is a revision)', 'Bigtable hot op log, <code>{doc_id}#{rev}</code>; snapshots every 500 ops in GCS', 'exact restore, rebase of offline clients, audit'],
  ['&gt; 30 days', 'one composed op per <b>author × 5 minutes</b>', '<code>history_chunks</code> in GCS (zstd); hot rows expire by Bigtable GC', '~50–200× fewer entries; humans never needed the keystrokes'],
  ['forever', 'every <b>named version</b>, the latest revision, and snapshots at chunk boundaries', 'pinned rows in <code>doc_revisions</code>; snapshot never GC\'d', 'a name is a promise to the user'],
  ['legal hold', 'everything, frozen', 'retention lock on bucket + Bigtable backup', 'e-discovery overrides compaction'],
])}
${c.code(CODE.pyChunks, { lang: 'python', title: 'history_compactor.py — op log → history_chunks' })}
${c.callout('info', 'Attribution survives compaction', 'Each chunk keeps <code>author_id</code> and its time window, and the composed op still says which characters were inserted. So "See changes" can still colour text by author for a 3-year-old doc, just with 5-minute resolution instead of per keystroke.')}

<h2>6. Restore = new ops, never a rewind</h2>
<p>Rewinding (truncating the log to R) would be simpler and is always wrong in a collaborative system:</p>
<ul>
  <li><b>Connected clients</b> hold <code>rev &gt; R</code>; their next op would reference revisions that no longer exist.</li>
  <li><b>Offline clients</b> (<a href="#/offline-editing-sync">module 12</a>) have queues based on revs after R; they could never rebase.</li>
  <li><b>History and audit</b> lose the intermediate work; the restore itself can't be undone.</li>
</ul>
${c.code(CODE.restore, { lang: 'js', title: 'restore.js' })}
${c.proscons(['Restore is just an op: same validation, ACL, fan-out, offline rebase', 'Undoable and visible in history ("Alice restored version from Tue 10:42")', 'Concurrent typing is transformed, not lost'], ['Big ops for big distances (≈ doc size) — chunk the fan-out', 'Concurrent inserts into removed text survive as fragments (flag them)', 'Doubles history length on restore storms (rate-limit restores per doc)'])}

<h2>7. Undo when everyone is typing</h2>
<p>Single-user undo is a stack of inverses. In a shared doc there are three candidate meanings of ⌘Z, and only one is acceptable.</p>
${c.lab('Multi-user undo — naive vs global vs local', 'Alice and Bob edit the same sentence. Click the buttons to make each of them type (in any order), then press <b>Alice ⌘Z</b>. Switch the undo <b>mode</b> and replay to see why naive undo corrupts text and global undo destroys Bob\'s work.', `
<div class="controls vh-row">
  <label>Undo mode
    <select id="vh-un-mode">
      <option value="naive">naive: apply Alice's stored inverse at its original position</option>
      <option value="global">global: undo the last op in the doc (anyone's)</option>
      <option value="local" selected>local (selective): Alice's inverse, transformed past later ops</option>
    </select></label>
</div>
<div class="controls vh-row">
  <button class="btn btn-sm" id="vh-un-a" style="border-color:#f472b6">Alice types</button>
  <button class="btn btn-sm" id="vh-un-b" style="border-color:#60a5fa">Bob types</button>
  <button class="btn btn-primary btn-sm" id="vh-un-undo">Alice ⌘Z</button>
  <button class="btn btn-sm" id="vh-un-redo">Alice ⇧⌘Z</button>
  <button class="btn btn-sm" id="vh-un-script">Play: Alice, Bob, Bob, then ⌘Z</button>
  <button class="btn btn-sm" id="vh-un-reset">Reset</button>
</div>
<div class="vh-ed" id="vh-un-doc"></div>
<div class="vh-cols">
  <div class="vh-log" id="vh-un-log"></div>
  <div class="vh-log" id="vh-un-stack"></div>
</div>
<div id="vh-un-verdict" class="vh-verdict"></div>`)}
${c.table(['Undo model', 'What ⌘Z does', 'Result with concurrent editors', 'Used by'], [
  ['Naive local (positions)', 'apply my stored inverse at original offsets', 'deletes/inserts at the wrong place; may even fail (offset past end)', 'single-user editors (correct there)'],
  ['Global (linear)', 'revert the most recent op in the doc', 'reverts <b>someone else\'s</b> typing', 'shared terminals / whiteboard "undo last action"'],
  ['Local selective', 'inverse of <b>my</b> latest op, transformed past every later op', 'removes exactly my change; others\' edits intact', 'Google Docs, Figma, most collaborative editors'],
])}
${c.code(CODE.jsUndo, { lang: 'js', title: 'undo-manager.js' })}
${c.callout('warn', 'Undo has its own edge cases', '<ul><li>If Bob deleted the text Alice wants to undo, the transformed inverse becomes a no-op: ⌘Z appears to do nothing. Skip it and undo the next entry.</li><li>Undo groups: one ⌘Z should undo a typed word or a paste, not one character. Group local ops by time (≈ 1 s idle) and by action type.</li><li>The undo stack is per <b>client session</b> and lives in memory: reloading the tab empties it. Version history is the durable undo.</li></ul>')}

<h2>8. "See changes": diffing two revisions</h2>
${c.lab('Revision diff viewer', 'Uses the same op log as the timeline lab (including any restores you made). Pick two revisions and see the composed op between them, then switch between a <b>word-level diff</b> (what users read) and the <b>raw composed op</b> (what the server computes).', `
<div class="controls vh-row">
  <label>From rev <input type="range" id="vh-df-a" min="0" max="300" step="1" value="120" style="width:220px"><span class="control-val" id="vh-df-a-v">120</span></label>
  <label>To rev <input type="range" id="vh-df-b" min="0" max="300" step="1" value="200" style="width:220px"><span class="control-val" id="vh-df-b-v">200</span></label>
  <label>View <select id="vh-df-mode"><option value="word" selected>word-level diff (LCS on words)</option><option value="op">raw composed op (char-level)</option></select></label>
</div>
<div id="vh-df-authors"></div>
<div class="vh-doc vh-diff" id="vh-df-out"></div>
${c.stats([
  { label: 'Ops in range', value: '—', id: 'vh-df-ops' },
  { label: 'Sum of op sizes', value: '—', id: 'vh-df-sum' },
  { label: 'Composed op size', value: '—', id: 'vh-df-comp' },
  { label: 'Chars +/−', value: '—', id: 'vh-df-chars' },
])}
<div class="vh-log" id="vh-df-op"></div>`)}
${c.details('Why compose instead of diffing two texts?', '<p>Composing the ops in (A, B] is O(ops in range) with no ambiguity: it knows exactly which characters were inserted, by whom, even when a diff algorithm would guess wrong (e.g. moved paragraphs or repeated words). Text diff (Myers / LCS) is O(N·D) and is the fallback when ops are compacted or the range is huge (then diff two cached materialized revisions). Docs shows a word-snapped view of the composed op, coloured per author.</p>')}

<h2>9. Scale lens: what changes S0 → S5</h2>
${c.table(['Stage', 'History storage', 'Materialize rev', 'Sidebar', 'Undo / restore'], [
  ['S0', 'full copy per save in <code>documents_history</code>', 'read the copy', 'list of saves', 'browser undo; restore overwrites (single user, acceptable)'],
  ['S1', 'Postgres <code>doc_operations</code> + <code>doc_snapshots</code>', 'snapshot + replay (Postgres)', 'window-function grouping query', 'local undo stack; restore = op'],
  ['S2', 'same, partitioned by doc_id hash', 'same + Redis cache of rendered revs', 'same, LIMIT 50 with keyset pagination', 'same'],
  ['S3', 'Bigtable hot log (30 d) + GCS snapshots; <code>history_chunks</code> after 30 d', 'GCS snapshot + Bigtable range ≤ 500', 'precomputed history entries written by an async consumer of the op stream', 'restore op computed by a history service (diff of materialized revs) to keep the owner light'],
  ['S4', 'same, per-region; compaction jobs per shard', 'history service fleet, immutable cache by <code>(doc, rev)</code>', 'same', 'restore rate-limited per doc'],
  ['S5', 'home-region primary, cross-region async backup; legal holds', 'served in home region; read replicas for history browsing', 'same', 'same; restore goes through the doc owner like any op'],
])}
`;
      const H3 = `
<h2>10. Failure scenarios</h2>
${c.scenario({
  title: 'Opening an old version takes 40 seconds',
  severity: 'high',
  context: 'S3. Snapshots are written only on "idle 60 s". A team edited a long contract continuously for 3 days with no idle minute.',
  symptoms: ['History panel spinner for 20–60 s on this doc only', 'Bigtable range scans of 300 K rows per click; history service CPU spikes', 'Restore requests time out and users click again (duplicate restore ops)'],
  rootCause: 'The snapshot policy had only an idle trigger, so replay distance was unbounded. Every revision request replayed from the doc\'s creation-era snapshot.',
  impact: 'History unusable on the most important (busiest) docs; retries amplify load.',
  solutions: [
    { name: 'Snapshot on count OR idle', how: 'Snapshot every 500 ops <b>or</b> 60 s idle, whichever comes first (DESIGN canon). Replay is then ≤ 500 ops by construction.', pros: ['Bounded cost per rev'], cons: ['More snapshot writes on hot docs (~30–100 KB per 500 ops — fine)'], when: 'Always.' },
    { name: 'Backfill snapshots lazily', how: 'When a materialize replays &gt; 500 ops, write a snapshot at the midpoint asynchronously.', pros: ['Self-healing for old docs'], cons: ['First reader pays'], when: 'Migrations, old data.' },
    { name: 'Idempotent restore', how: 'Restore requests carry a client-minted id (same <code>client_seq</code> mechanism) so a retried click doesn\'t append a second restore.', pros: ['No duplicate restores'], cons: ['—'], when: 'Always.' },
  ],
  takeaway: 'Every read path over the log needs a hard bound; "snapshot when idle" has no bound on busy docs.',
})}
${c.scenario({
  title: 'Global undo shipped: users undo each other\'s typing',
  severity: 'critical',
  context: 'A team builds collaborative editing on top of a single-user editor and keeps its global undo history, now fed with remote ops.',
  symptoms: ['"I pressed Ctrl+Z and my colleague\'s paragraph vanished"', 'Undo wars: two users repeatedly undoing each other', 'Undo after a remote edit sometimes deletes random characters (naive offsets)'],
  rootCause: 'Remote ops were pushed onto the local undo stack (global undo), and local inverses were never transformed against later remote ops (naive offsets).',
  impact: 'Data loss and trust loss; users stop using real-time collaboration.',
  solutions: [
    { name: 'Local selective undo', how: 'Only local ops enter the stack; each remote op transforms every stack entry; undo submits the transformed inverse as a new op.', code: { lang: 'js', title: 'transform the stack on every remote op', code: 'onRemote(op) { this.undoStack = this.undoStack.map((inv) => OT.transform(op, inv)[1]); }' }, pros: ['Correct intent'], cons: ['Stack maintenance cost per remote op (cheap for small stacks; cap at ~100 entries)'], when: 'Any multi-user editor.' },
  ],
  takeaway: 'Undo means "undo my last action", and positions must be transformed like any other op.',
})}
${c.scenario({
  title: 'Retention job deleted a named version that legal needed',
  severity: 'high',
  context: 'S4. The 30-day compactor coarsened ops into 5-minute chunks. A named version "Signed v3" sat in the middle of a chunk, so its exact revision could no longer be materialized.',
  symptoms: ['"Signed v3" opens a state that includes edits made 3 minutes after signing', 'Legal asks for the exact signed text; engineering can\'t produce it', 'Audit finding'],
  rootCause: 'The compactor grouped by (author, 5-min window) without treating named revisions as chunk boundaries, and no snapshot was pinned at the named rev.',
  impact: 'Compliance incident; trust in "named versions" broken.',
  solutions: [
    { name: 'Named revs are boundaries + pinned snapshots', how: 'Compactor starts a new chunk at every named rev and writes / pins a snapshot exactly at that rev (see the Python job above).', pros: ['Exact forever'], cons: ['A few more chunks'], when: 'Always.' },
    { name: 'Legal hold', how: 'A hold flag on the doc stops compaction and enables bucket retention lock.', pros: ['Defensible'], cons: ['Storage cost'], when: 'Litigation, regulated customers.' },
  ],
  takeaway: 'Retention is a product promise: anything the user named is not yours to coarsen.',
})}
${c.scenario({
  title: 'A restore storm floods collaborators with 1 MB ops',
  severity: 'medium',
  context: 'S3. An automation script (Apps Script) "restores" a template version into 2 000 docs every hour; each restore op is ≈ the whole doc (~1 MB rich model).',
  symptoms: ['Collaborators on those docs get a 1 MB op every hour; mobile clients stall', 'Op log storage grows 2 GB/hour from one customer', 'Offline clients rebasing over these giant ops spend seconds per reconnect'],
  rootCause: 'Restore ops are as large as the distance between versions; no rate limit or size-aware fan-out for restores.',
  impact: 'Cost spike and degraded editing for unrelated collaborators.',
  solutions: [
    { name: 'Rate-limit restores per doc / per principal', how: 'Token bucket in <code>quotas</code>: e.g. 10 restores per doc per hour; API callers get 429.', pros: ['Stops abuse'], cons: ['Legit bulk tools need quotas raised'], when: 'Always.' },
    { name: 'Send restore as "resync" to clients', how: 'For ops larger than the snapshot, tell clients to load the new snapshot instead of applying the op; offline clients rebase against the composed delta.', pros: ['Bandwidth ≈ snapshot, not op + snapshot'], cons: ['Client complexity'], when: 'Ops &gt; 64 KB.' },
  ],
  takeaway: 'Restore is an op — so it needs the same size limits and quotas as any op.',
})}

<h2>11. Hard follow-up questions</h2>
${c.details('Q1. Why not store a full snapshot per revision? Storage is cheap.', '<p>100 KB × ~4 000 ops per active doc-hour = 400 MB per doc-hour of writes, versus 120 B × 4 000 = 480 KB of ops. At S4 (4 M ops/s) that is 400 GB/s of snapshot writes. Snapshots every 500 ops bound replay to ≤ 500 applies (&lt; 1 ms) at 1/500 of the cost. Rendered revisions are cached on demand instead.</p>')}
${c.details('Q2. How do you show "who wrote this sentence" for the current doc?', '<p>Keep an attribution layer alongside the text: runs of <code>(length, author_id, rev)</code>, transformed by every op exactly like text (inserts add runs, deletes remove them). It\'s ~1–2 % extra size in the snapshot. Rebuilding it from the full op log on demand is too slow for big docs.</p>')}
${c.details('Q3. Should undo cross a restore?', '<p>The restorer\'s ⌘Z right after a restore undoes the restore (it\'s their op). Other users\' undo stacks are transformed by the restore op like any remote op; if their text was removed by the restore, their inverse becomes a no-op and is skipped. Version history covers everything else.</p>')}
${c.details('Q4. Is the undo stack persisted? Shared across tabs?', '<p>No and no. It\'s per client session and in memory: persisting and syncing it adds complexity for little value, and version history is the durable form. It does survive a socket reconnect (the client keeps its state and transforms the stack against the resync delta).</p>')}
${c.details('Q5. How do you paginate history for a doc with 2 M ops?', '<p>Never compute groups over the raw log at read time at that size. An async consumer of the op stream writes history entries (author, from_rev, to_rev, started, ended) as groups close (5-minute gap timer). The sidebar does a keyset-paginated read: <code>WHERE doc_id=$1 AND to_rev &lt; $cursor ORDER BY to_rev DESC LIMIT 50</code>.</p>')}
${c.details('Q6. Permissions: can a viewer see version history?', '<p>In Docs, history requires edit access, because old revisions may contain content that was deliberately removed (e.g. a leaked salary line). The history service checks <code>can_edit</code>, not just <code>can_view</code>, and "Restore" requires edit. A "remove from history" feature (true redaction) would have to rewrite snapshots and chunks — a rare, audited admin operation, the only exception to append-only.</p>')}
${c.details('Q7. How does a diff stay correct across a restore?', '<p>Composing ops across a restore just works: the restore op deletes the newer text and re-inserts the old one, so the composed diff A→B shows exactly the net change. Attribution of the reinserted text should point to the <i>original</i> authors, so the restore op carries an attribution hint (source rev) and the attribution layer copies runs from rev R rather than crediting the restorer.</p>')}
${c.details('Q8. What does history look like with CRDTs instead of OT?', '<p>Similar shape: a CRDT update log plus periodic snapshots (Yjs stores a state vector; old states are materialized by replaying updates or keeping snapshots with GC disabled). The extra wrinkle is tombstones: to show old versions you must keep deleted items (no GC), which grows documents. See <a href="#/crdts">CRDTs</a>.</p>')}

${c.quiz([
  { q: 'How is revision R materialized efficiently?', options: ['Replay all ops from rev 0', 'Nearest snapshot ≤ R plus replay of ≤ 500 ops', 'Store a full copy of every revision', 'Ask a connected client'], answer: 1, explain: 'Snapshots every 500 ops bound replay; the result is immutable and cacheable.' },
  { q: 'Why is "restore" implemented as appending ops instead of truncating the log?', options: ['Appending is faster', 'Connected and offline clients hold revs after R; truncation breaks them, loses history, and can\'t be undone', 'Bigtable can\'t delete rows', 'To save storage'], answer: 1, explain: 'Append-only keeps every client\'s base_rev valid and the restore auditable and undoable.' },
  { q: 'Alice inserted "quarterly ", then Bob inserted text before it. Alice presses ⌘Z with naive position-based undo. What happens?', options: ['It works', 'Her stored inverse deletes 10 characters at the old offset — which now holds Bob\'s text', 'Nothing happens', 'The server rejects it'], answer: 1, explain: 'The inverse must be transformed past Bob\'s op so it targets the shifted position.' },
  { q: 'What does global (linear) undo do in a shared doc?', options: ['Undo my last op', 'Undo the most recent op in the doc — possibly someone else\'s', 'Undo all ops', 'Restore the last named version'], answer: 1, explain: 'That\'s why collaborative editors use local selective undo.' },
  { q: 'What happens to per-keystroke history after 30 days?', options: ['Deleted entirely', 'Compacted into author × 5-minute chunks in GCS; named versions stay exact', 'Kept forever in Bigtable', 'Moved to Redis'], answer: 1, explain: 'Coarsening reduces entries ~50–200× while keeping attribution and named versions.' },
  { q: 'Bob deleted the sentence Alice now wants to undo. Her transformed inverse becomes…', options: ['A huge insert', 'A no-op (skip it and undo the next entry)', 'An error that blocks the editor', 'A delete of Bob\'s text'], answer: 1, explain: 'Alice\'s inverse is "delete my text"; transformed past Bob\'s delete of that same text, nothing is left to delete.' },
  { q: 'Cheapest way to compute "See changes" from rev A to B in the hot window?', options: ['Myers diff on two materialized texts', 'Compose the ops in (A, B] — exact, attributed, O(ops)', 'Compare snapshots byte-wise', 'Replay from rev 0 twice'], answer: 1, explain: 'Text diff is the fallback when ops are compacted or the range is huge.' },
])}
${c.takeaways([
  'Version history is a <b>view over the op log</b>: revision = rev; materialize = snapshot ≤ R + ≤ 500 ops; cache by <code>(doc, rev)</code> forever.',
  'Humans see <b>groups</b> (author runs, 5-min gaps), not revisions; precompute them at scale.',
  'Named versions are rows in <code>doc_revisions</code>, pinned through retention and compaction.',
  'Restore = new ops (HEAD → R), never a rewind: clients, offline queues, audit and undo all keep working.',
  'Undo is <b>local and selective</b>: inverses of my ops, transformed by every remote op, submitted as new ops.',
  'Diff = compose ops in (A, B] (exact, attributed); text diff only as the fallback.',
  'Retention: 30 days per-op in Bigtable, then author × 5-min chunks in GCS; legal hold overrides.',
])}
`;
      root.innerHTML = H1 + H2 + H3;
      const $ = (s) => root.querySelector(s);
      const setStat = (id, v, tone) => {
        const el = $('#' + id);
        if (!el) return;
        el.querySelector('.stat-value').innerHTML = v;
        el.className = 'stat' + (tone ? ' stat-' + tone : '');
      };
      const verdict = (id, cls, html) => {
        const el = $('#' + id);
        el.className = 'vh-verdict ' + (cls || '');
        el.innerHTML = html;
      };
      const esc = (s) => String(s).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]);
      const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
      function applyAttr(chars, op, who, rev) {
        const out = [];
        let i = 0;
        for (const comp of op) {
          if (OT.isR(comp)) { for (let k = 0; k < comp; k++) out.push(chars[i++]); }
          else if (OT.isI(comp)) { for (const ch of comp) out.push({ ch, a: who, r: rev }); }
          else i -= comp;
        }
        return out;
      }
      function renderAttr(chars, hiFrom) {
        let html = '', cur = null, buf = '', hi = false;
        const flush = () => {
          if (!buf) return;
          const col = cur && AUTHORS[cur] ? AUTHORS[cur].color : null;
          html += col ? `<span style="color:${col}${hi ? ';background:' + col + '26;border-radius:2px' : ''}">${esc(buf)}</span>` : esc(buf);
          buf = '';
        };
        for (const x of chars) {
          const h = hiFrom != null && x.r > hiFrom;
          if (x.a !== cur || h !== hi) { flush(); cur = x.a; hi = h; }
          buf += x.ch;
        }
        flush();
        return html;
      }

      /* ---------------- Shared op log (labs 1 and 3) ---------------- */
      const HIST = (() => {
        const rand = sim.rng(1307);
        const BANK = {
          alice: ['Goal: ship offline editing to every user by the end of Q3.', 'Success metric is weekly active editors, not installs.', 'Risks: storage eviction on Safari and giant rebases after flights.', 'Launch plan: dogfood in August, 5 % rollout, then everyone.'],
          bob: ['Sync uses OT with one owner per doc and a durable op log.', 'Snapshots every 500 ops keep replay bounded.', 'Reconnect sends composed deltas instead of thousands of ops.', 'Undo stays local: only my ops, transformed by everyone else.'],
          chen: ['The history sidebar groups edits by author and time.', 'Named versions get a flag and are never pruned.', 'Restoring a version adds new edits on top of the latest one.', 'Colours show who wrote each sentence.'],
        };
        const words = {}, cursor = { alice: 0, bob: 0, chen: 0 };
        Object.keys(BANK).forEach((a) => (words[a] = BANK[a].join(' ').split(' ').map((w, i, arr) => w + (i < arr.length - 1 ? ' ' : '\n'))));
        const wi = { alice: 0, bob: 0, chen: 0 };
        const ops = [{ rev: 0, who: null, t: 0, op: [], before: '', kind: 'base' }];
        let text = '', attr = [], t = 0;
        const snaps = new Map([[0, { text: '', attr: [] }]]);
        const shiftPos = (pos, op) => {
          let i = 0, out = pos;
          for (const c of op) {
            if (i > pos) break;
            if (OT.isR(c)) i += c;
            else if (OT.isI(c)) { if (i < pos) out += c.length; }
            else { const d = -c; out -= Math.max(0, Math.min(pos, i + d) - i); i += d; }
          }
          return Math.max(0, out);
        };
        function push(who, op, extra) {
          const rev = ops.length;
          ops.push({ rev, who, t, op, before: text, kind: 'edit', ...(extra || {}) });
          attr = applyAttr(attr, op, who, rev);
          text = OT.apply(text, op);
          Object.keys(cursor).forEach((a) => (cursor[a] = Math.min(text.length, shiftPos(cursor[a], op))));
          if (rev % 50 === 0) snaps.set(rev, { text, attr: attr.slice() });
        }
        const pick = () => ['alice', 'bob', 'chen'][Math.floor(rand() * 3)];
        while (ops.length <= 300) {
          const a = pick();
          let b = rand() < 0.35 ? pick() : null;
          if (b === a) b = null;
          cursor[a] = text.length;
          if (b) {
            const paras = [0];
            for (let i = 0; i < text.length; i++) if (text[i] === '\n') paras.push(i + 1);
            cursor[b] = paras[Math.floor(rand() * paras.length)];
          }
          const len = 12 + Math.floor(rand() * 26);
          for (let k = 0; k < len && ops.length <= 300; k++) {
            const who = b && rand() < 0.45 ? b : a;
            t += 3 + Math.floor(rand() * 22);
            if (rand() < 0.09 && text.length > 60) {
              const starts = [];
              for (let i = 1; i < text.length; i++) if (text[i - 1] === ' ' && attr[i].a !== who) starts.push(i);
              if (starts.length) {
                const s0 = starts[Math.floor(rand() * starts.length)];
                let e = text.indexOf(' ', s0);
                if (e < 0) e = text.length - 1;
                push(who, OT.edit(text.length, s0, e - s0 + 1, ''));
                continue;
              }
            }
            const wlist = words[who];
            const w = wlist[wi[who] % wlist.length];
            wi[who]++;
            const pos = Math.min(cursor[who], text.length);
            push(who, OT.edit(text.length, pos, 0, w));
            cursor[who] = pos + w.length;
          }
          t += rand() < 0.4 ? 60 + Math.floor(rand() * 200) : 360 + Math.floor(rand() * 4800);
        }
        const H = {
          ops, snaps, listeners: [],
          named: [{ rev: 120, name: 'Draft for review', by: 'alice' }, { rev: 240, name: 'Sent to Chen', by: 'bob' }],
          get head() { return ops.length - 1; },
          materialize(rev) {
            let s = 0;
            for (const k of snaps.keys()) if (k <= rev && k > s) s = k;
            const sn = snaps.get(s);
            let tx = sn.text, at = sn.attr;
            for (let r = s + 1; r <= rev; r++) { at = applyAttr(at, ops[r].op, ops[r].who, r); tx = OT.apply(tx, ops[r].op); }
            return { text: tx, attr: at, snap: s, replayed: rev - s };
          },
          append(who, op, extra) {
            const m = H.materialize(H.head);
            t = ops[ops.length - 1].t + 600;
            text = m.text;
            attr = m.attr;
            push(who, op, extra);
            H.listeners.forEach((f) => f());
          },
          clock(sec) { const m = 9 * 60 + Math.floor(sec / 60); return 'Tue ' + String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); },
        };
        return H;
      })();

      /* ---------------- Lab 1: version history timeline ---------------- */
      {
        const cv = $('#vh-tl-canvas');
        const slider = $('#vh-tl-rev');
        let logLines = [];
        function groups(mode) {
          const ops = HIST.ops.slice(1);
          const namedSet = new Set(HIST.named.map((n) => n.rev));
          const out = [];
          if (mode === 'chunk') {
            const m = new Map();
            let seg = 0;
            for (const o of ops) {
              const k = o.who + '|' + Math.floor(o.t / 300) + '|' + seg;
              if (!m.has(k)) { const e = { from: o.rev, to: o.rev, authors: new Set([o.who]), t0: o.t, t1: o.t, n: 0 }; m.set(k, e); out.push(e); }
              const e = m.get(k);
              e.to = o.rev; e.t1 = o.t; e.n++;
              if (namedSet.has(o.rev)) seg++;
            }
          } else {
            let cur = null, prev = null;
            for (const o of ops) {
              const brk = !cur || mode === 'rev' || (mode === 'author' && o.who !== prev.who) || (mode === 'session' && o.t - prev.t > 300) || namedSet.has(prev.rev) || o.kind === 'restore' || prev.kind === 'restore';
              if (brk) { cur = { from: o.rev, to: o.rev, authors: new Set(), t0: o.t, t1: o.t, n: 0 }; out.push(cur); }
              cur.authors.add(o.who); cur.to = o.rev; cur.t1 = o.t; cur.n++;
              prev = o;
            }
          }
          return out.sort((x, y) => y.to - x.to);
        }
        function draw(rev, mat, gs) {
          const P = sim.prepCanvas(cv);
          if (!P) return;
          const { ctx: g, w, h } = P;
          const L = 64, R = w - 14, head = HIST.head;
          const X = (r) => L + (r / Math.max(1, head)) * (R - L);
          const lanes = ['alice', 'bob', 'chen', 'you'];
          const y0 = 44, lh = 28;
          g.font = '11px ui-monospace, monospace';
          gs.slice().reverse().forEach((e, i) => {
            g.fillStyle = i % 2 ? '#1e293b' : '#334155';
            g.fillRect(X(e.from - 1), 22, Math.max(1, X(e.to) - X(e.from - 1)), 10);
          });
          g.fillStyle = '#64748b';
          g.fillText('groups', 6, 31);
          g.fillStyle = 'rgba(234,179,8,0.16)';
          g.fillRect(X(mat.snap), y0 - 6, Math.max(2, X(rev) - X(mat.snap)), lh * 4);
          lanes.forEach((a, i) => {
            const y = y0 + i * lh;
            g.fillStyle = AUTHORS[a].color;
            g.fillText(AUTHORS[a].name, 6, y + 12);
            g.strokeStyle = '#1e293b';
            g.beginPath(); g.moveTo(L, y + 8); g.lineTo(R, y + 8); g.stroke();
          });
          HIST.ops.forEach((o) => {
            if (!o.who) return;
            const i = lanes.indexOf(o.who);
            g.fillStyle = AUTHORS[o.who].color;
            g.globalAlpha = o.rev <= rev ? 1 : 0.3;
            g.fillRect(X(o.rev) - 0.8, y0 + i * lh, o.kind === 'restore' ? 4 : 1.6, 16);
          });
          g.globalAlpha = 1;
          HIST.snaps.forEach((_, r) => {
            g.fillStyle = '#94a3b8';
            g.beginPath(); g.moveTo(X(r) - 5, h - 34); g.lineTo(X(r) + 5, h - 34); g.lineTo(X(r), h - 26); g.fill();
            g.fillText(String(r), X(r) - 8, h - 12);
          });
          HIST.named.forEach((n) => {
            g.fillStyle = '#eab308';
            g.fillText('⚑', X(n.rev) - 3, 16);
          });
          g.strokeStyle = '#f8fafc';
          g.lineWidth = 2;
          g.beginPath(); g.moveTo(X(rev), 18); g.lineTo(X(rev), h - 36); g.stroke();
          g.lineWidth = 1;
          g.fillStyle = '#f8fafc';
          const lab = 'rev ' + rev;
          g.fillText(lab, Math.min(R - g.measureText(lab).width, X(rev) + 5), 16);
        }
        function update() {
          const head = HIST.head;
          slider.max = head;
          const rev = Math.min(+slider.value, head);
          $('#vh-tl-rev-v').textContent = rev;
          const mode = $('#vh-tl-group').value;
          const gs = groups(mode);
          const mat = HIST.materialize(rev);
          draw(rev, mat, gs);
          const o = HIST.ops[rev];
          setStat('vh-tl-at', 'rev ' + rev + ' <span class="vh-mono">' + HIST.clock(o.t) + '</span>');
          setStat('vh-tl-snap', 'rev ' + mat.snap);
          setStat('vh-tl-replay', mat.replayed + ' <span class="vh-mono">~' + (20 + 5 + mat.replayed * 0.01).toFixed(0) + ' ms</span>', mat.replayed > 40 ? 'warn' : 'good');
          setStat('vh-tl-entries', gs.length + ' <span class="vh-mono">of ' + head + ' revs</span>', gs.length > 60 ? 'bad' : gs.length > 25 ? 'warn' : 'good');
          setStat('vh-tl-head', String(head), head > 300 ? 'warn' : '');
          const grp = gs.find((e) => e.from <= rev && rev <= e.to);
          $('#vh-tl-doc').innerHTML = `<h4>Rev ${rev} · ${HIST.clock(o.t)}${o.who ? ' · last edit by ' + AUTHORS[o.who].name : ''} — highlighted: this history entry</h4>` + renderAttr(mat.attr, grp ? grp.from - 1 : null);
          const namedMap = new Map(HIST.named.map((n) => [n.rev, n]));
          const onlyNamed = $('#vh-tl-named').checked;
          let rows = gs;
          if (onlyNamed) rows = HIST.named.slice().sort((a, b) => b.rev - a.rev).map((n) => ({ from: n.rev, to: n.rev, authors: new Set([n.by]), t0: HIST.ops[n.rev].t, t1: HIST.ops[n.rev].t, n: 0 }));
          $('#vh-tl-list').innerHTML = rows.slice(0, 400).map((e) => {
            const nm = namedMap.get(e.to);
            const dots = [...e.authors].map((a) => `<span class="vh-dot" style="background:${AUTHORS[a].color}"></span>`).join('');
            const names = [...e.authors].map((a) => AUTHORS[a].name).join(', ');
            const isRestore = HIST.ops[e.to].kind === 'restore';
            return `<div data-rev="${e.to}" class="${e.from <= rev && rev <= e.to ? 'cur' : ''}">${dots}<span>${nm ? '<b class="vh-name">⚑ ' + esc(nm.name) + '</b><br>' : ''}${isRestore ? '<b>' + esc(HIST.ops[e.to].note) + '</b><br>' : ''}${HIST.clock(e.t0)}${e.t1 - e.t0 >= 60 ? '–' + HIST.clock(e.t1).slice(4) : ''} · ${names}<br><span class="vh-mono">rev ${e.from === e.to ? e.to : e.from + '–' + e.to}${e.n ? ' · ' + e.n + ' edit' + (e.n > 1 ? 's' : '') : ''}</span></span></div>`;
          }).join('') || '<div>No named versions yet.</div>';
          const pad = (r) => String(r).padStart(20, '0');
          const read = [`-- materialize rev ${rev}`, `GET gs://snapshots/d123/${pad(mat.snap)}.pb.zst          # snapshot rev ${mat.snap}`, mat.replayed ? `cbt read doc_ops start=d123#${pad(mat.snap + 1)} end=d123#${pad(rev + 1)}   # ${mat.replayed} ops` : '# no ops to replay: exactly on a snapshot', `apply × ${mat.replayed} → ${mat.text.length} chars; cache hist:d123:${rev} (immutable)`];
          $('#vh-tl-log').textContent = logLines.concat(read).join('\n');
        }
        $('#vh-tl-list').addEventListener('click', (e) => {
          const d = e.target.closest('[data-rev]');
          if (!d) return;
          slider.value = d.dataset.rev;
          update();
        });
        $('#vh-tl-nameBtn').addEventListener('click', () => {
          const rev = +slider.value;
          const name = ($('#vh-tl-name').value || 'Untitled version').slice(0, 40);
          const ex = HIST.named.find((n) => n.rev === rev);
          if (ex) ex.name = name; else HIST.named.push({ rev, name, by: 'you' });
          logLines = [`INSERT INTO doc_revisions (doc_id, rev, name, created_by) VALUES ('d123', ${rev}, '${name.replace(/'/g, "''")}', 'you')`, `  ON CONFLICT (doc_id, rev) DO UPDATE SET name = EXCLUDED.name;   -- 1 row, no content copied`, ''];
          update();
        });
        $('#vh-tl-restore').addEventListener('click', () => {
          const R = +slider.value, head = HIST.head;
          if (R >= head) {
            logLines = ['-- already at HEAD: nothing to restore. Scrub back first.', ''];
            update();
            return;
          }
          const t0 = performance.now();
          let op = OT.B().r(HIST.materialize(head).text.length).ops;
          for (let r = head; r > R; r--) op = OT.compose(op, OT.invert(HIST.ops[r].op, HIST.ops[r].before));
          const ms = performance.now() - t0;
          HIST.append('you', op, { kind: 'restore', note: '↺ You restored rev ' + R, src: R });
          logLines = [
            `-- Restore rev ${R}: compose inverses of revs ${head}…${R + 1} (${head - R} ops, ${ms.toFixed(1)} ms) → ONE new op`,
            `INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op)`,
            `VALUES ('d123', ${head + 1}, 'you', 'c-hist', 1, '${short(OT.fmt(op), 90)}');`,
            `-- HEAD ${head} → ${head + 1}. Nothing deleted; collaborators receive it as a normal op.`, '',
          ];
          slider.max = HIST.head;
          slider.value = HIST.head;
          update();
        });
        slider.addEventListener('input', update);
        $('#vh-tl-group').addEventListener('change', update);
        $('#vh-tl-named').addEventListener('change', update);
        HIST.listeners.push(update);
        update();
      }

      /* ---------------- Lab 2: multi-user undo ---------------- */
      {
        const BASE = 'The meeting is on Monday.';
        const at = (t, s, fallback) => { const i = t.indexOf(s); return i < 0 ? fallback : i; };
        const SCRIPT = {
          alice: [
            { d: 'inserts "quarterly "', f: (t) => OT.edit(t.length, at(t, 'meeting', 0), 0, 'quarterly ') },
            { d: 'appends " Bring slides."', f: (t) => OT.edit(t.length, t.length, 0, ' Bring slides.') },
            { d: 'inserts "budget "', f: (t) => OT.edit(t.length, at(t, 'meeting', 0), 0, 'budget ') },
          ],
          bob: [
            { d: 'prepends "Please confirm: "', f: (t) => OT.edit(t.length, 0, 0, 'Please confirm: ') },
            { d: 'changes Monday → Tuesday', f: (t) => { const i = t.indexOf('Monday'); return i < 0 ? OT.edit(t.length, t.length, 0, ' (Tuesday)') : OT.edit(t.length, i, 6, 'Tuesday'); } },
            { d: 'adds " in Room 4"', f: (t) => { const i = Math.max(t.indexOf('Monday'), t.indexOf('Tuesday')); const e = i < 0 ? t.length : t.indexOf('day', i) + 3; return OT.edit(t.length, e, 0, ' in Room 4'); } },
          ],
        };
        let S;
        function reset() {
          S = { text: BASE, attr: [...BASE].map((ch) => ({ ch, a: '', r: 0 })), log: [], next: { alice: 0, bob: 0 }, undo: [], redo: [], last: null };
          render();
        }
        const insText = (op) => op.filter(OT.isI).join('');
        function apply(who, op, desc, kind, extra) {
          const before = S.text;
          S.attr = applyAttr(S.attr, op, who === 'alice' || who === 'bob' ? who : who, S.log.length + 1);
          S.text = OT.apply(S.text, op);
          S.log.push({ rev: S.log.length + 1, who, op, before, desc, kind, undone: false, ...(extra || {}) });
          return S.log.length - 1;
        }
        function type(who) {
          const sc = SCRIPT[who][S.next[who] % SCRIPT[who].length];
          S.next[who]++;
          const idx = apply(who, sc.f(S.text), sc.d, 'edit');
          S.redo = [];
          S.last = { kind: 'type', who, idx };
          render();
        }
        const later = (k) => S.log.slice(k + 1).map((o) => o.op);
        function naivePlace(inv) {
          // Read the inverse as "at offset p: delete d, insert s" and apply it at that offset in the CURRENT text.
          let p = 0, d = 0, s = '';
          let i = 0;
          for (const comp of inv) {
            if (OT.isR(comp)) { if (d || s) break; p += comp; }
            else if (OT.isI(comp)) s += comp;
            else d += -comp;
            i++;
          }
          const len = S.text.length, pos = Math.min(p, len);
          return { op: OT.edit(len, pos, Math.min(d, len - pos), s), pos, removed: S.text.slice(pos, pos + Math.min(d, len - pos)) };
        }
        function candidates(mode) {
          return S.log.map((o, i) => ({ o, i })).filter(({ o }) => o.kind === 'edit' && !o.undone && (mode === 'global' || o.who === 'alice'));
        }
        function undo() {
          const mode = $('#vh-un-mode').value;
          const cand = candidates(mode);
          if (!cand.length) { S.last = { kind: 'empty' }; render(); return; }
          const { o, i: k } = cand[cand.length - 1];
          const inv = OT.invert(o.op, o.before);
          let op, info = {};
          if (mode === 'naive') { const np = naivePlace(inv); op = np.op; info = np; }
          else op = OT.rebase(inv, later(k));
          const noop = op.every((c2) => OT.isR(c2));
          const u = apply('alice', op, (mode === 'global' && o.who !== 'alice' ? 'UNDO of ' + (o.who === 'bob' ? 'Bob' : 'Alice') + '\'s r' + o.rev : 'undo r' + o.rev), 'undo', { target: k });
          o.undone = true;
          S.redo.push({ k, u });
          S.last = { kind: 'undo', mode, target: k, targetWho: o.who, noop, info, laterCount: later(k).length - 1 };
          render();
        }
        function redo() {
          const r = S.redo.pop();
          if (!r) { S.last = { kind: 'noredo' }; render(); return; }
          const mode = $('#vh-un-mode').value;
          const uo = S.log[r.u];
          const inv = OT.invert(uo.op, uo.before);
          const op = mode === 'naive' ? naivePlace(inv).op : OT.rebase(inv, later(r.u));
          apply('alice', op, 'redo r' + S.log[r.k].rev, 'redo');
          S.log[r.k].undone = false;
          S.last = { kind: 'redo' };
          render();
        }
        function render() {
          const ed = $('#vh-un-doc');
          ed.innerHTML = renderAttr(S.attr) || '<span class="vh-mono">(empty)</span>';
          const W = { alice: 'Alice', bob: 'Bob' };
          $('#vh-un-log').textContent = 'op log (server order)\n' + (S.log.length ? S.log.map((o) => `r${o.rev} ${W[o.who].padEnd(5)} ${o.kind === 'edit' ? '' : '[' + o.kind + '] '}${o.desc}${o.undone ? '  (undone)' : ''}\n    ${short(OT.fmt(o.op), 64)}`).join('\n') : '(no ops yet — click "Alice types" / "Bob types")');
          const mode = $('#vh-un-mode').value;
          const cand = candidates(mode);
          const lines = cand.slice().reverse().map(({ o, i }) => {
            const inv = OT.invert(o.op, o.before);
            const shown = mode === 'naive' ? inv : OT.rebase(inv, later(i));
            return `r${o.rev} ${W[o.who]}: ${o.desc}\n    inverse${mode === 'naive' ? ' (as recorded)' : ' → at HEAD'}: ${short(OT.fmt(shown), 56)}`;
          });
          $('#vh-un-stack').textContent = (mode === 'global' ? 'GLOBAL undo stack (everyone\'s ops)' : 'Alice\'s undo stack') + ' — top first\n' + (lines.join('\n') || '(empty)');
          const L = S.last;
          const bobIns = S.log.filter((o) => o.who === 'bob' && o.kind === 'edit' && !o.undone).map((o) => insText(o.op)).filter(Boolean);
          const bobOk = bobIns.every((s) => S.text.includes(s));
          if (!L) verdict('vh-un-verdict', '', 'Make Alice and Bob type (Alice first, then Bob), then press <b>Alice ⌘Z</b>. Or press <b>Play</b>.');
          else if (L.kind === 'empty') verdict('vh-un-verdict', 'warn', 'Nothing to undo for Alice in this mode.');
          else if (L.kind === 'noredo') verdict('vh-un-verdict', 'warn', 'Nothing to redo.');
          else if (L.kind === 'type') verdict('vh-un-verdict', '', `${W[L.who]} typed. ${L.who === 'bob' ? 'Bob\'s op shifts every offset after it — Alice\'s recorded inverse is now stale.' : ''} Press <b>Alice ⌘Z</b> when ready.`);
          else if (L.kind === 'redo') verdict('vh-un-verdict', bobOk ? 'good' : 'bad', 'Redo = the inverse of the undo op, transformed past anything that happened since — also appended as a new op.');
          else if (L.kind === 'undo') {
            const target = S.log[L.target];
            const aliceGone = !insText(target.op) || !S.text.includes(insText(target.op));
            if (L.mode === 'naive') {
              if (L.laterCount <= 0) verdict('vh-un-verdict', 'warn', 'Naive undo worked — but only because nobody typed after Alice. Let <b>Bob type</b> after Alice and undo again.');
              else verdict('vh-un-verdict', 'bad', `<b>Corrupted.</b> Alice's inverse said "delete ${insText(target.op).length || 'n'} chars at offset ${L.info.pos}". After ${L.laterCount} later op(s) that offset holds different text, so it removed <code>${esc(L.info.removed) || '∅'}</code>${aliceGone ? '' : ' and Alice\'s own text is still there'}. ${bobOk ? '' : 'Bob\'s text is damaged.'}`);
            } else if (L.mode === 'global') {
              if (L.targetWho === 'bob') verdict('vh-un-verdict', 'bad', `<b>Alice just undid Bob's work</b> ("${esc(target.desc)}"). Global undo reverts the most recent op in the doc, whoever made it. Bob sees his edit vanish; if he presses ⌘Z too, they start an undo war.`);
              else verdict('vh-un-verdict', 'warn', 'Global undo hit Alice\'s own op only because she typed last. Make <b>Bob type</b> after Alice and press ⌘Z again.');
            } else if (L.noop) verdict('vh-un-verdict', 'warn', 'The transformed inverse is a <b>no-op</b>: the text Alice wanted to remove no longer exists (Bob deleted or replaced it). A real editor skips it and undoes the next entry.');
            else verdict('vh-un-verdict', bobOk && aliceGone ? 'good' : 'warn', `<b>Local selective undo:</b> Alice's inverse was transformed past ${Math.max(0, L.laterCount)} later op(s), so it removed exactly "${esc(insText(target.op))}". ${bobOk ? 'All of Bob\'s text is intact.' : ''} The undo is a new op (r${S.log.length}) — Bob receives it like any edit.`);
          }
        }
        $('#vh-un-a').addEventListener('click', () => type('alice'));
        $('#vh-un-b').addEventListener('click', () => type('bob'));
        $('#vh-un-undo').addEventListener('click', undo);
        $('#vh-un-redo').addEventListener('click', redo);
        $('#vh-un-reset').addEventListener('click', reset);
        $('#vh-un-mode').addEventListener('change', () => { reset(); });
        $('#vh-un-script').addEventListener('click', () => {
          reset();
          ctx.timeout(() => type('alice'), 300);
          ctx.timeout(() => type('bob'), 1000);
          ctx.timeout(() => type('bob'), 1700);
          ctx.timeout(undo, 2600);
        });
        reset();
      }

      /* ---------------- Lab 3: revision diff viewer ---------------- */
      {
        const tokens = (s) => s.match(/\S+\s*|\s+/g) || [];
        function lcsDiff(a, b) {
          const n = a.length, m = b.length;
          const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
          for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
          const out = [];
          let i = 0, j = 0;
          while (i < n || j < m) {
            if (i < n && j < m && a[i] === b[j]) { out.push(['=', a[i], j]); i++; j++; }
            else if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) { out.push(['+', b[j], j]); j++; }
            else { out.push(['-', a[i], -1]); i++; }
          }
          return out;
        }
        const insSpan = (txt, who) => { const col = who && AUTHORS[who] ? AUTHORS[who].color : '#22c55e'; return `<ins style="background:${col}2e;color:${col}">${esc(txt)}</ins>`; };
        function update() {
          const head = HIST.head;
          ['#vh-df-a', '#vh-df-b'].forEach((s) => ($(s).max = head));
          let a = Math.min(+$('#vh-df-a').value, head), b = Math.min(+$('#vh-df-b').value, head);
          $('#vh-df-a-v').textContent = a;
          $('#vh-df-b-v').textContent = b;
          const lo = Math.min(a, b), hi = Math.max(a, b);
          const A = HIST.materialize(lo), B = HIST.materialize(hi);
          const range = HIST.ops.slice(lo + 1, hi + 1);
          const comp = range.length ? range.map((o) => o.op).reduce((x, y) => OT.compose(x, y)) : OT.B().r(A.text.length).ops;
          const per = {};
          range.forEach((o) => {
            const p = (per[o.who] = per[o.who] || { ins: 0, del: 0, n: 0 });
            p.n++;
            o.op.forEach((c2) => { if (OT.isI(c2)) p.ins += c2.length; else if (OT.isD(c2)) p.del += -c2; });
          });
          $('#vh-df-authors').innerHTML = (a > b ? '<span class="vh-chip">showing rev ' + lo + ' → ' + hi + ' (swapped)</span>' : '') + Object.keys(per).map((w) => `<span class="vh-chip" style="border-color:${AUTHORS[w].color};color:${AUTHORS[w].color}">${AUTHORS[w].name}: ${per[w].n} op${per[w].n > 1 ? 's' : ''} · +${per[w].ins} −${per[w].del} chars</span>`).join('') || '<span class="vh-chip">no changes: same revision</span>';
          let html = '';
          const mode = $('#vh-df-mode').value;
          if (mode === 'op') {
            let i = 0, o = 0;
            for (const c2 of comp) {
              if (OT.isR(c2)) { html += esc(A.text.slice(i, i + c2)); i += c2; o += c2; }
              else if (OT.isI(c2)) { let k = 0; while (k < c2.length) { const who = B.attr[o + k] && B.attr[o + k].a; let e = k; while (e < c2.length && (B.attr[o + e] && B.attr[o + e].a) === who) e++; html += insSpan(c2.slice(k, e), who); k = e; } o += c2.length; }
              else { html += `<del>${esc(A.text.slice(i, i - c2))}</del>`; i -= c2; }
            }
          } else {
            const ta = tokens(A.text), tb = tokens(B.text);
            const offs = [];
            let acc = 0;
            tb.forEach((tk) => { offs.push(acc); acc += tk.length; });
            lcsDiff(ta, tb).forEach(([k, tk, j]) => {
              if (k === '=') html += esc(tk);
              else if (k === '-') html += `<del>${esc(tk)}</del>`;
              else { const ch = B.attr[offs[j]]; html += insSpan(tk, ch && ch.a); }
            });
          }
          $('#vh-df-out').innerHTML = `<h4>rev ${lo} → rev ${hi} · ${mode === 'op' ? 'composed op applied to rev ' + lo : 'word-level LCS diff'}</h4>` + (html || '<span class="vh-mono">(empty document)</span>');
          const sum = range.reduce((s, o) => s + OT.bytes(o.op), 0), cb = OT.bytes(comp);
          let ins = 0, del = 0;
          comp.forEach((c2) => { if (OT.isI(c2)) ins += c2.length; else if (OT.isD(c2)) del += -c2; });
          setStat('vh-df-ops', String(range.length));
          setStat('vh-df-sum', sim.fmtBytes(sum));
          setStat('vh-df-comp', sim.fmtBytes(cb) + (sum ? ' <span class="vh-mono">(' + Math.round((cb / sum) * 100) + ' %)</span>' : ''), cb < sum ? 'good' : '');
          setStat('vh-df-chars', '+' + ins + ' / −' + del);
          $('#vh-df-op').textContent = `-- composed op: ${range.length} ops (revs ${lo + 1}…${hi}) → 1 op; apply to rev ${lo} to get rev ${hi}\n` + short(OT.fmt(comp), 700);
        }
        ['#vh-df-a', '#vh-df-b'].forEach((s) => $(s).addEventListener('input', update));
        $('#vh-df-mode').addEventListener('change', update);
        HIST.listeners.push(update);
        update();
      }
    },
  });
})();
