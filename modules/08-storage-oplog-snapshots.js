/* Module 08 — Storage: op log, snapshots, compaction, durability, partitioning, change streams, blobs */
(function () {
  const { c, sim } = CA;
  const S = {};
  const M = '.m-storage-oplog-snapshots';
  const OP_B = 120;

  /* ------------------------------------------------------------------ */
  /* Styles                                                              */
  /* ------------------------------------------------------------------ */
  S.style = () => `<style>
    ${M} .so-two { display: grid; grid-template-columns: minmax(300px, 1fr) 1fr; gap: 14px; align-items: start; }
    @media (max-width: 980px) { ${M} .so-two { grid-template-columns: 1fr; } }
    ${M} canvas.so-chart { width: 100%; height: 180px; display: block; background: var(--bg2); border: 1px solid var(--border); border-radius: 8px; margin-top: 8px; }
    ${M} canvas.so-strip { width: 100%; height: 96px; display: block; background: var(--bg2); border: 1px solid var(--border); border-radius: 8px; margin-top: 8px; }
    ${M} .so-legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 12px; color: var(--muted); margin-top: 6px; }
    ${M} .so-legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 4px; vertical-align: -1px; }
    ${M} .so-steps { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    ${M} .so-step { flex: 1 1 120px; background: var(--bg2); border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; font-size: 12px; transition: border-color .2s, background .2s; }
    ${M} .so-step b { display: block; font-family: var(--mono); font-size: 13px; }
    ${M} .so-step.on { border-color: var(--accent); background: #172554; }
    ${M} .so-step.done { border-color: var(--good); }
    ${M} .so-grid { display: grid; grid-template-columns: 128px repeat(24, 1fr); gap: 3px; align-items: center; font-size: 11.5px; margin-top: 8px; }
    ${M} .so-grid .so-rl { color: var(--muted); font-family: var(--mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    ${M} .so-cell { height: 18px; border-radius: 3px; background: #0b1222; border: 1px solid #1e293b; font-size: 9px; text-align: center; line-height: 16px; color: #0b1222; font-weight: 700; }
    ${M} .so-cell.have { background: #1d4ed8; border-color: #3b82f6; }
    ${M} .so-cell.acked { background: #15803d; border-color: #22c55e; color: #dcfce7; }
    ${M} .so-cell.pend { background: #854d0e; border-color: #eab308; }
    ${M} .so-cell.lost { background: #991b1b; border-color: #ef4444; color: #fee2e2; }
    ${M} .so-cell.resent { background: #6d28d9; border-color: #a78bfa; color: #ede9fe; }
    ${M} .so-cell.dead { background: repeating-linear-gradient(45deg, #1f2937, #1f2937 4px, #111827 4px, #111827 8px); border-color: #374151; }
    ${M} .so-badge { display: inline-block; font-size: 10.5px; font-weight: 700; padding: 0 6px; border-radius: 8px; border: 1px solid var(--border); background: var(--panel2); }
    ${M} .so-badge.g { color: #bbf7d0; background: #14532d; border-color: #166534; }
    ${M} .so-badge.r { color: #fecaca; background: #7f1d1d; border-color: #991b1b; }
    ${M} .so-badge.y { color: #fef08a; background: #422006; border-color: #854d0e; }
    ${M} .so-badge.b { color: #bfdbfe; background: #172554; border-color: #1e40af; }
    ${M} .so-note { font-size: 12.5px; color: var(--muted); margin-top: 6px; line-height: 1.5; }
    ${M} .so-note b { color: var(--text, #e2e8f0); }
    ${M} .so-keys { font-family: var(--mono); font-size: 12px; background: var(--bg2); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; margin-top: 8px; line-height: 1.6; max-height: 170px; overflow: auto; }
    ${M} .so-keys .hot { color: #fca5a5; }
    ${M} .so-keys .ok { color: #86efac; }
    ${M} .so-keys .warn { color: #fde68a; }
    ${M} svg.so-seq { width: 100%; height: auto; display: block; background: var(--bg2); border: 1px solid var(--border); border-radius: 10px; }
    ${M} svg.so-seq text { font-family: ui-monospace, monospace; }
    ${M} .so-parts { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; margin-top: 8px; }
    ${M} .so-part { background: var(--bg2); border: 1px solid var(--border); border-radius: 8px; padding: 6px; font-size: 11.5px; font-family: var(--mono); }
    ${M} .so-part .bar { height: 8px; border-radius: 4px; background: #1e293b; margin-top: 4px; overflow: hidden; }
    ${M} .so-part .bar i { display: block; height: 100%; background: var(--good); transition: width .2s; }
    ${M} .so-part.warn .bar i { background: var(--warn); }
    ${M} .so-part.bad { border-color: var(--bad); }
    ${M} .so-part.bad .bar i { background: var(--bad); }
    @media (max-width: 900px) { ${M} .so-parts { grid-template-columns: repeat(3, 1fr); } ${M} .so-grid { grid-template-columns: 90px repeat(24, 1fr); } }
  </style>`;

  /* ------------------------------------------------------------------ */
  /* Intro                                                               */
  /* ------------------------------------------------------------------ */
  S.intro = () => `
    <h2>A document is a log, not a file</h2>
    <p>At S0 a document is one row and "save" overwrites it. From S1 on, the <b>source of truth is the append-only op log</b>:
    every accepted operation gets a gap-free, server-assigned <code>rev</code> and is written <i>before</i> it is acknowledged.
    The "document" anyone sees is a <b>materialisation</b>: the latest <b>snapshot</b> plus the <b>tail</b> of ops after it.
    Almost every storage question in this design — how fast a doc opens, what happens on a crash, how big a partition gets, how search finds out
    about an edit, what version history costs — is a question about that log.</p>
    ${c.stats([
      { label: 'stored op (op + metadata, compressed)', value: '≈ 120 B' },
      { label: 'snapshot (text / rich model)', value: '30 / 100 KB' },
      { label: 'snapshot policy', value: '500 ops or 60 s idle' },
      { label: 'raw op-log growth at S4', value: '≈ 15 TB/day' },
    ])}
    ${c.diagram(`
  collab owner (one per doc)                                  readers / workers
  ───────────────────────────                                 ─────────────────
  op rev 4,212 ──fenced append──▶ ┌──────────────────────┐     doc open:  GET snapshot@4000  (GCS / cache)
                                  │ OP LOG  (hot, 30 d)  │ ──▶            + scan revs 4001…4212 (Bigtable)
                                  │ doc_ops {doc}#{rev}  │                 = doc @ head
                                  └──────────┬───────────┘
            every 500 ops / 60 s idle        │  snapshot worker            change stream
                                  ┌──────────▼───────────┐     ┌─────────────────────────────────┐
                                  │ SNAPSHOTS (GCS)      │     │ outbox → Kafka "doc-changes"    │
                                  │ {doc}/{rev}.pb.zst   │     │  → search, notifs, thumbnails   │
                                  │ + pointer row (SQL)  │     └─────────────────────────────────┘
                                  └──────────┬───────────┘
            after 30 days                    │  compaction
                                  ┌──────────▼───────────┐     ┌─────────────────────────────────┐
                                  │ HISTORY CHUNKS (GCS) │     │ BLOBS: images → GCS via signed  │
                                  │ author × 5-min groups│     │ URLs; ops reference blob_id     │
                                  └──────────────────────┘     └─────────────────────────────────┘`, 'One log is the truth; everything else (snapshots, history chunks, search index, thumbnails) is derived and rebuildable.')}
    ${c.table(['Data', 'Shape', 'Size / rate (S4)', 'Store', 'Access pattern'], [
      ['Op log (<code>doc_ops</code>)', 'append-only, ordered by <code>(doc_id, rev)</code>', '4 M op msgs/s peak · ~15 TB/day raw', 'Postgres (S1–S2) → Bigtable (S3+)', 'fenced append; range scan "rev > snap" on open'],
      ['Snapshots', 'immutable blob per (doc, rev)', '~30–100 KB each · zstd', 'GCS + pointer row in sharded SQL', 'GET latest ≤ head on open; cached hot'],
      ['Doc metadata, ACL, comments', 'small rows, relational, transactional', '5 B docs · KBs each', 'sharded SQL → Spanner (S5)', 'point reads, txns, secondary indexes'],
      ['History chunks', 'immutable, coarsened ops', '≈ 5–10× smaller than raw ops', 'GCS (nearline after 1 y)', 'rare: version-history UI, restore'],
      ['Blobs (images, attachments)', 'large immutable bytes', 'MBs each', 'GCS + <code>blobs</code> row; CDN for reads', 'signed PUT / signed GET'],
      ['Change events', 'ordered per doc', '≈ ops ÷ batching', 'outbox table → Kafka', 'consumers: search, notifs, audit, <code>user_docs</code>'],
    ])}
  `;

  /* ------------------------------------------------------------------ */
  /* Interview dialogue                                                  */
  /* ------------------------------------------------------------------ */
  S.dialogue = () => `
    <h2>The interview: "Where do the keystrokes actually go?"</h2>
    ${c.dialogue([
      { who: 'i', text: `Your collab server has ops in memory. How do you persist the document?` },
      { who: 'bad', text: `Every few seconds the server writes the whole document JSON to the database. Ops stay in memory; if the server dies we just reload the last save.` },
      { who: 'good', text: `Then "acknowledged" doesn't mean saved: a crash loses up to a few seconds of edits that users already saw confirmed. It also rewrites ~100 KB to record a 5-character change, and you lose the per-op history you need for version history, undo across sessions and transforming late ops.` },
      { who: 'c', text: `The op log is the source of truth. Each accepted op is appended as <code>(doc_id, rev, client_id, client_seq, op)</code> with a fenced conditional write, and I only ack after that write is <b>durable and replicated</b> — 2 of 3 zones. That's ~120 B per op. To open docs quickly I write a <b>snapshot</b> every 500 ops or after 60 s idle to object storage, so open = one snapshot GET + a short tail scan.` },
      { who: 'i', text: `Why not snapshot every op? Then open is just one read.` },
      { who: 'c', text: `Write amplification. A 100 KB snapshot per 120 B op is ~800× more bytes. At 500 ops the snapshot adds about 1.7× the op bytes (0.5× for a 30 KB text doc) while the average tail is ~250 ops — a 30 KB scan and a few ms of replay. And with the 60-second idle snapshot, most opens hit a quiet doc with a tail near zero. It's a classic read-vs-write trade; the lab shows the curve.` },
      { who: 'i', text: `At S3 you're writing 400 K ops a second. Still Postgres?` },
      { who: 'c', text: `The op log has a very simple shape — append by key, scan a key range — and is ~1.5 TB a day. That's Bigtable's sweet spot: row key <code>{doc_id}#{rev padded to 20}</code>, so one doc's ops are contiguous and sorted, and random doc ids spread writes across tablets. The fence moves to a <code>{doc_id}#head</code> row updated with CheckAndMutate. Relational things — ACLs, comments, metadata — stay in sharded SQL.` },
      { who: 'i', text: `Search needs to know about edits. The collab server calls Elasticsearch after the commit?` },
      { who: 'c', text: `No dual writes — a crash between commit and the call silently drops the event. I'd write an <b>outbox</b> row in the same transaction as the state change (or tail the log with CDC), and a relay publishes to Kafka <code>doc-changes</code> keyed by <code>doc_id</code>. That's at-least-once and ordered per doc, so consumers are idempotent on <code>(doc_id, rev)</code>. Search debounces to ~30 s per doc anyway.` },
      { who: 'i', text: `And a user pastes a 20 MB image?` },
      { who: 'c', text: `Bytes never go through the collab or API servers. The API creates a <code>pending</code> <code>blobs</code> row and returns a V4 <b>signed URL</b> (PUT, 15-minute expiry, content-type and length pinned). The browser uploads straight to GCS; a finalize notification triggers a malware scan and thumbnails; the op inserted into the doc only references <code>blob_id</code>. Reads go through signed GETs behind a CDN. Abandoned pending rows are GC'd after a day.` },
      { who: 'note', text: `Staff signals: "ack only after durable + replicated" stated precisely; quantifying snapshot interval vs open cost vs write amplification; choosing stores by access shape; row-key design that avoids hotspots and unbounded partitions; outbox/CDC instead of dual writes; keeping bulk bytes off the request path.` },
    ], 'Interviewer ↔ staff candidate — persisting a collaborative document')}
  `;

  /* ------------------------------------------------------------------ */
  /* Op log + snapshots (Lab 1)                                          */
  /* ------------------------------------------------------------------ */
  S.oplog = () => `
    <h2>Opening a doc: snapshot + tail, and the snapshot interval trade-off</h2>
    <p>Open = <b>(1)</b> read metadata and the latest snapshot pointer ≤ <code>head_rev</code>, <b>(2)</b> GET the snapshot object
    (from the recent-snapshot cache if warm, else GCS), <b>(3)</b> range-scan ops <code>rev &gt; snapshot_rev</code>, <b>(4)</b> replay them
    on the snapshot, <b>(5)</b> ship model + <code>rev</code> to the browser, which renders and opens the WebSocket at that <code>rev</code>.
    The target is <b>p50 &lt; 500 ms, p99 &lt; 1.5 s</b>.</p>
    ${c.code(`-- S1 (one Postgres): open
SELECT rev, content FROM doc_snapshots WHERE doc_id = $1 ORDER BY rev DESC LIMIT 1;        -- snap
SELECT rev, op FROM doc_operations WHERE doc_id = $1 AND rev > $snap ORDER BY rev;           -- tail (PK range scan)

-- S3+ (Bigtable): tail is one contiguous row range thanks to the padded key
ReadRows(table="doc_ops", start="d123#00000000000000004001", end="d123#~")             -- '~' sorts after digits
-- snapshot body:  GET gs://snapshots/d123/4000.pb.zst   (pointer row: snapshots(doc_id, rev, object_key, bytes))`, { lang: 'sql' })}
    ${c.lab('Op log + snapshot simulator: open cost vs snapshot interval',
      'Pick how often the snapshot worker runs and how much history the doc has. The strip shows the doc\'s revisions (ticks = snapshots); <b>Open doc</b> samples a random open and highlights the tail it must scan and replay. The chart sweeps every interval so you can see the knee. Then run <b>compaction</b> to move old ops into history chunks.',
      `<div class="controls">
        <label>Snapshot every <select id="so-k">
          <option value="50">50 ops</option><option value="100">100 ops</option><option value="250">250 ops</option>
          <option value="500" selected>500 ops</option><option value="1000">1,000 ops</option><option value="2500">2,500 ops</option>
          <option value="10000">10,000 ops</option><option value="0">never</option></select></label>
        <label><input type="checkbox" id="so-idle" checked> + snapshot after 60 s idle</label>
        <label>Doc model <select id="so-model"><option value="30">text ~30 KB</option><option value="100" selected>rich ~100 KB</option></select></label>
        <label>History <select id="so-hist"><option value="2000">2 K ops</option><option value="20000" selected>20 K ops</option><option value="200000">200 K ops (busy team doc)</option></select></label>
        <label>Snapshot cache hit <input type="range" id="so-cache" min="0" max="95" step="5" value="70"> <span id="so-cache-v" class="mono">70%</span></label>
        <button class="btn btn-primary btn-sm" id="so-open">Open doc</button>
      </div>
      ${c.stats([
        { label: 'open p50', value: '—', id: 'so-o-p50' },
        { label: 'open p99', value: '—', id: 'so-o-p99' },
        { label: 'avg tail (ops replayed)', value: '—', id: 'so-o-tail' },
        { label: 'storage write amplification', value: '—', id: 'so-o-amp' },
      ])}
      <canvas class="so-strip" id="so-strip"></canvas>
      <div class="so-legend"><span><i style="background:#334155"></i>ops in log</span><span><i style="background:#60a5fa"></i>snapshot</span><span><i style="background:#f97316"></i>tail to replay on this open</span><span><i style="background:#a78bfa"></i>compacted into history chunks</span></div>
      <div class="so-steps" id="so-osteps"></div>
      <div class="so-two">
        <div><canvas class="so-chart" id="so-ochart"></canvas><div class="so-note">Open latency (ms) vs snapshot interval: p50 / p99 across 2,000 simulated opens. Grey / dark-red lines: 500 ms and 1.5 s targets.</div></div>
        <div><canvas class="so-chart" id="so-obytes"></canvas><div class="so-note">Bytes written per 1,000 ops: op rows vs snapshot objects. Left = frequent snapshots, right = rare.</div></div>
      </div>
      <h4 style="margin-top:14px">Compaction &amp; tiering (this doc, after 90 days)</h4>
      <div class="controls">
        <button class="btn btn-ghost btn-sm" id="so-compact">Run compaction (ops &gt; 30 days → history chunks)</button>
        <button class="btn btn-ghost btn-sm" id="so-uncompact">Reset</button>
      </div>
      ${c.stats([
        { label: 'Bigtable op rows', value: '—', id: 'so-c-rows' },
        { label: 'hot storage (×3 replicas)', value: '—', id: 'so-c-hot' },
        { label: 'cold objects (GCS)', value: '—', id: 'so-c-cold' },
        { label: 'version-history entries', value: '—', id: 'so-c-hist' },
      ])}
      <div class="so-note" id="so-cnote"></div>`)}
  `;

  S.snapdetail = () => `
    ${c.table(['Snapshot every', 'Avg tail on a busy doc', 'Snapshot bytes per op (rich 100 KB)', 'Write amplification (ops + snaps ÷ ops)', 'Verdict'], [
      ['every op', '0', '100 KB', '≈ 830×', 'absurd — the S0 "save whole doc" in disguise'],
      ['50 ops', '~25', '2 KB', '≈ 18×', 'fast opens, storage bill dominated by snapshots'],
      ['<b>500 ops (+60 s idle)</b>', '<b>~250 (≈0 for idle docs)</b>', '<b>200 B</b>', '<b>≈ 2.7×</b> (1.5× for 30 KB text)', '<b>default</b>: open well under budget'],
      ['10,000 ops', '~5,000', '10 B', '≈ 1.1×', 'p99 opens of busy docs replay ~10 K ops — slow'],
      ['never', 'whole history', '0', '1×', 'open cost grows forever; 200 K ops ≈ 24 MB scan + seconds of replay'],
    ])}
    ${c.callout('info', 'Who writes the snapshot?', `Not the request path. The owner (or a snapshot worker fed by the change stream) materialises the model at a
    <code>rev</code> it already has in memory, serialises (protobuf + zstd), PUTs <code>gs://snapshots/{doc_id}/{rev}.pb.zst</code>,
    <b>then</b> inserts the pointer row. Order matters: a pointer to an object that doesn't exist yet would break opens; an object without a
    pointer is just garbage for a GC sweep. Snapshots are immutable and keyed by <code>rev</code>, so retries are idempotent.`)}
    ${c.details('Deep dive: making snapshots correct, not just fast', `
      <ul>
        <li><b>Snapshot = f(previous snapshot, ops)</b>, deterministic. Workers can verify: replay from an older snapshot and compare a checksum. A mismatch means a bug in OT apply or a corrupted op — alert before users see it.</li>
        <li><b>Never snapshot ahead of durability.</b> Only snapshot at a <code>rev ≤ durable head</code>; otherwise a crash leaves a snapshot containing ops the log doesn't have.</li>
        <li><b>Schema evolution:</b> the snapshot carries a model version. Old snapshots are upgraded on read (or rewritten lazily); the op log keeps the original ops so you can always rebuild.</li>
        <li><b>Retention:</b> keep the latest few snapshots + one per day for 30 days + named versions forever. Older snapshots are deleted by GC; history chunks + periodic "checkpoint" snapshots let you reconstruct any version.</li>
        <li><b>Huge docs</b> (1 M chars, tables, many images): snapshot size grows to MBs. Split the model into chunks (per section / per table) so a snapshot write rewrites only dirty chunks — content-addressed chunk keys give dedup for free.</li>
      </ul>`)}
    ${c.details('Deep dive: the open path at S4 (300 K opens/s)', `
      <p>Opens are skewed: ~70 % of opens are of docs touched in the last day. A <b>recent-snapshot cache</b> (in-memory on the session servers, plus a
      regional memcache tier) keyed by <code>(doc_id, rev)</code> absorbs most GETs; it never needs invalidation because snapshots are immutable —
      only the <i>pointer</i> (latest rev) can go stale, and a stale pointer just means a slightly longer tail. 300 K opens/s × 70 KB ≈
      <b>21 GB/s</b> of snapshot bytes; at a 70 % hit rate GCS serves ~6 GB/s. If the doc is already loaded on its owner, the open is served from
      the owner's in-memory model at <code>head_rev</code> and skips storage completely — the fastest and most common path for docs being actively edited.</p>`)}
  `;

  /* ------------------------------------------------------------------ */
  /* Durability (Lab 2)                                                  */
  /* ------------------------------------------------------------------ */
  S.durability = () => `
    <h2>Durability: when is it safe to say "Saved"?</h2>
    <p>The requirement is precise: <b>an acknowledged op is never lost</b>. The client keeps every op until it is acked, and resends unacked ops
    after a reconnect (deduplicated by <code>UNIQUE (doc_id, client_id, client_seq)</code>). So an op lost <i>before</i> the ack is harmless —
    the client still has it. The only real loss is an op that was <b>acked and then disappeared</b>. Everything hinges on <i>when</i> the ack is sent.</p>
    ${c.table(['Ack after…', 'Added ack latency', 'Survives process crash', 'Survives machine / disk loss', 'Survives zone loss', 'Survives region loss'], [
      ['write to owner memory', '~0', '✗', '✗', '✗', '✗'],
      ['local fsync (WAL, group commit)', '1–5 ms', '✓', '✗', '✗', '✗'],
      ['<b>quorum: 2 of 3 zones</b> (Bigtable / Spanner-regional, Postgres sync replica)', '<b>3–8 ms</b>', '✓', '✓', '✓', '✗ (RPO ≈ async lag)'],
      ['sync to paired region (opt-in, RPO 0)', '+60–100 ms', '✓', '✓', '✓', '✓'],
    ])}
    <p class="small muted">The 200 ms ack budget (p99 in-region) easily absorbs a 3–8 ms quorum write, so there is no reason to cheat at S2+.
    At S1 (one Postgres box) "durable" means <code>synchronous_commit = on</code> to a local WAL — honest only if you also say "and a box loss loses
    the last few seconds unless we add a sync standby".</p>
    ${c.lab('Durability lab: ack before vs after durable / replicated write',
      'Ops stream left to right (one column per op). Rows show where each op physically exists. A green top cell means the user saw it as <b>saved</b>. Pick when to ack, start the stream, then crash things. <b>Red</b> = acked then lost (a real data-loss bug). <b>Purple</b> = un-acked, safely resent by the client.',
      `<div class="controls">
        <label>Ack after <select id="so-dmode">
          <option value="mem">owner memory (async flush every 1 s)</option>
          <option value="fsync">local fsync (async replication)</option>
          <option value="quorum" selected>2 of 3 zones (quorum)</option>
          <option value="region">+ paired region (sync, RPO 0)</option></select></label>
        <button class="btn btn-primary btn-sm" id="so-dstart">▶ Start stream</button>
        <button class="btn btn-ghost btn-sm" id="so-dstop">⏸ Pause</button>
        <button class="btn btn-ghost btn-sm" id="so-dreset">Reset</button>
      </div>
      <div class="controls">
        <button class="btn btn-danger btn-sm" id="so-cproc">💥 Crash owner process</button>
        <button class="btn btn-danger btn-sm" id="so-cnode">🔥 Lose owner machine + disk (zone A)</button>
        <button class="btn btn-danger btn-sm" id="so-cregion">☄️ Lose whole region</button>
      </div>
      ${c.stats([
        { label: 'ack latency (p50)', value: '—', id: 'so-d-lat' },
        { label: 'ops acked', value: '0', id: 'so-d-acked' },
        { label: 'ACKED ops LOST', value: '0', id: 'so-d-lost' },
        { label: 'un-acked ops resent (safe)', value: '0', id: 'so-d-resent' },
      ])}
      <div class="so-grid" id="so-dgrid"></div>
      <div class="so-legend"><span><i style="background:#15803d"></i>acked to user ("Saved")</span><span><i style="background:#854d0e"></i>sent, waiting for ack</span><span><i style="background:#1d4ed8"></i>copy exists</span><span><i style="background:#991b1b"></i>ACKED + LOST</span><span><i style="background:#6d28d9"></i>resent after crash, deduped by client_seq</span></div>
      <div id="so-dlog" style="height:150px;margin-top:8px"></div>`)}
    ${c.details('Deep dive: group commit — why durable acks are cheap', `
      <p>An fsync costs ~1–5 ms on SSD (less with battery-backed write cache), but it covers <i>everything</i> written since the last fsync. A log writer that
      batches all ops arriving in a 2 ms window into one fsync turns 30 K ops/s (S2) into ~500 fsyncs/s. Replication works the same way: one
      round trip to the other zones carries a batch. So the cost of "ack after durable + replicated" is <b>latency (a few ms), not throughput</b>. The owner's
      per-doc pipeline keeps accepting ops while the previous batch is in flight; acks are released in <code>rev</code> order as batches commit.</p>`)}
    ${c.details('Deep dive: the classic ways teams accidentally ack before durable', `
      <ul>
        <li><b>Async commit flags:</b> Postgres <code>synchronous_commit = off</code>, MySQL <code>innodb_flush_log_at_trx_commit = 2</code>, Mongo <code>w:1, j:false</code>, Kafka <code>acks=1</code>. All are fine for metrics; none are fine for the op log.</li>
        <li><b>Disks that lie:</b> consumer SSDs / VM disks with volatile write cache acknowledge fsync before data is on stable media. Use enterprise drives or cloud persistent disks with documented durability.</li>
        <li><b>Async replica promoted on failover:</b> primary acked after local fsync, replica was 2 s behind, the failover promotes it → 2 s of acked ops gone. Either sync replication (quorum) or fence the old primary and reconcile.</li>
        <li><b>Ack from a write-behind cache</b> (Redis as "buffer" in front of the DB). Redis AOF <code>everysec</code> loses up to 1 s by design.</li>
        <li><b>Batching the ack, not the write:</b> client-side batching (100–200 ms) is fine because the client still holds the ops; server-side "ack now, persist in the next batch" is the bug.</li>
      </ul>`)}
  `;

  /* ------------------------------------------------------------------ */
  /* Storage per stage + schemas                                         */
  /* ------------------------------------------------------------------ */
  S.schemas = () => `
    <h2>From one Postgres to "split by shape" (S1 → S5)</h2>
    <p>The op log, the relational metadata and the bytes have completely different shapes, so at S3 they stop sharing a database.
    The rule: <b>pick the store by access pattern</b>, and keep everything that must change atomically together on the same shard key (<code>doc_id</code>).</p>
    ${c.tabs([
      { label: 'S1 Postgres', html: c.code(`CREATE TABLE doc_operations (                     -- append-only, one row per op
  doc_id      UUID   NOT NULL REFERENCES documents(id),
  rev         BIGINT NOT NULL,                    -- server-assigned, gap-free
  author_id   BIGINT NOT NULL,
  client_id   TEXT   NOT NULL,                    -- one per browser tab/session
  client_seq  INT    NOT NULL,                    -- per-client counter → idempotent retries
  op          JSONB  NOT NULL,                    -- e.g. [{"r":120},{"i":"hello"},{"d":3}]
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_id, rev),
  UNIQUE (doc_id, client_id, client_seq)
);
CREATE TABLE doc_snapshots (doc_id UUID NOT NULL, rev BIGINT NOT NULL, content JSONB NOT NULL, PRIMARY KEY (doc_id, rev));
-- commit: INSERT INTO doc_operations … (rev = head_rev+1);
--         UPDATE documents SET head_rev=$rev WHERE id=$1 AND head_rev=$rev-1      -- same transaction`, { lang: 'sql', title: 'S1 — op log + snapshots in one Postgres (~3.6 GB/day)' }) },
      { label: 'S2 partitioned', html: c.code(`ALTER TABLE documents ADD COLUMN owner_epoch BIGINT NOT NULL DEFAULT 0;  -- fencing token
-- doc_operations PARTITION BY HASH (doc_id), 16 partitions: smaller indexes, parallel vacuum
CREATE TABLE doc_operations_p0 PARTITION OF doc_operations FOR VALUES WITH (MODULUS 16, REMAINDER 0);
-- … p1 … p15
CREATE TABLE blobs (id UUID PRIMARY KEY, doc_id UUID, object_key TEXT, sha256 BYTEA, bytes BIGINT, mime TEXT);
-- ~110 GB/day of ops: one primary + sync standby (quorum) still copes at 30 K op msgs/s with group commit,
-- but vacuum, index bloat and backup/restore time are what break next.`, { lang: 'sql', title: 'S2 — fenced commits, hash partitions, blobs' }) },
      { label: 'S3 Bigtable', html: c.code(`table doc_ops, column family "o" (GC: max versions 1; age > 30 d handled by compaction job, not GC)
  row key: {doc_id}#{rev zero-padded to 20}       e.g.  "7f3a…c2#00000000000000004213"
    o:author  o:client_id  o:client_seq  o:op (bytes, ~120 B)  o:ts
  row key: {doc_id}#head                          -- the fencing row
    o:head_rev = 4212   o:owner_epoch = 43

CheckAndMutateRow(row="{doc}#head",
  predicate = head_rev == 4212 AND owner_epoch == 43,
  true_mutations = [ set head_rev = 4213 ])  +  write row "{doc}#…4213"  (head row is the commit point;
                                                 orphan op rows above head are ignored and overwritten)`, { lang: 'text', title: 'S3 — Bigtable op log (~1.5 TB/day, 400 K op msgs/s)' }) },
      { label: 'S3 Cassandra', html: c.code(`CREATE TABLE doc_ops (
  doc_id uuid, bucket bigint,        -- bucket = rev / 10000  → partition ≤ 10 K ops ≈ 1.2 MB
  rev bigint, author bigint, client_id text, client_seq int, op blob, ts timestamp,
  PRIMARY KEY ((doc_id, bucket), rev)
) WITH CLUSTERING ORDER BY (rev ASC) AND compaction = {'class': 'TimeWindowCompactionStrategy'};

CREATE TABLE doc_head (doc_id uuid PRIMARY KEY, head_rev bigint, epoch bigint);
UPDATE doc_head SET head_rev = 4213 WHERE doc_id = ? IF head_rev = 4212 AND epoch = 43;   -- LWT (Paxos): the fence
-- tail read spanning a bucket boundary = 2 partition reads (bucket 0 and 1)`, { lang: 'sql', title: 'S3 alt — Cassandra / Scylla equivalent' }) },
      { label: 'S3 SQL side', html: c.code(`-- Vitess/Citus, 64 shards, shard key doc_id
CREATE TABLE snapshots (doc_id UUID, rev BIGINT, object_key TEXT, bytes INT, PRIMARY KEY (doc_id, rev));
                                                   -- object_key = gs://snapshots/{doc_id}/{rev}.pb.zst
CREATE TABLE outbox (id BIGSERIAL PRIMARY KEY, aggregate_id UUID, type TEXT, payload JSONB,
                     created_at TIMESTAMPTZ DEFAULT now());
-- documents, doc_acl, comments, doc_revisions, blobs live here too, all keyed by doc_id
-- → "rename doc + emit event" or "add comment + emit event" is ONE local transaction.`, { lang: 'sql', title: 'S3 — sharded SQL for relational data + outbox' }) },
      { label: 'S4–S5', html: c.code(`-- S4: ops hot in Bigtable for 30 days, then compacted:
CREATE TABLE history_chunks (doc_id UUID, from_rev BIGINT, to_rev BIGINT, object_key TEXT,
                             PRIMARY KEY (doc_id, from_rev));   -- "author × 5-minute" groups past 30 days
-- caches: recent-snapshot cache (immutable keys), metadata cache, ACL-check cache

-- S5 (Spanner, global): snapshots, blobs, comments, doc_revisions INTERLEAVE IN PARENT documents
CREATE TABLE snapshots (doc_id STRING(36), rev INT64, object_key STRING(MAX), bytes INT64)
  PRIMARY KEY (doc_id, rev), INTERLEAVE IN PARENT documents ON DELETE CASCADE;
-- op log stays REGIONAL (home region, sync quorum across 3 zones, async to paired region; RPO ≈ seconds)`, { lang: 'sql', title: 'S4 tiering, S5 Spanner + regional op log' }) },
    ])}
  `;

  /* ------------------------------------------------------------------ */
  /* Partitioning (Lab 3)                                                */
  /* ------------------------------------------------------------------ */
  S.partitions = () => `
    <h2>Row keys and partition sizing: hot tablets and unbounded partitions</h2>
    <p>Two failure modes decide the key design. <b>Hotspots:</b> a monotonically increasing key prefix (timestamp, global sequence) sends every
    write to the last tablet / one partition, no matter how many nodes you have. <b>Unbounded partitions:</b> a Cassandra partition key of just
    <code>doc_id</code> grows forever with a busy doc; past ~100 MB, compaction, repair and reads degrade badly. Bigtable has the mirror-image rule:
    keep a <i>row</i> small (≤ ~100 MB hard limit 256 MB), so "one row per doc with a column per op" is the trap there.</p>
    ${c.lab('Partition sizing lab: Bigtable / Cassandra key design',
      'Pick a key scheme and stage. Bars show write load on 16 sample nodes (red = over capacity). The partition panel shows how big the hottest doc\'s partition/row gets and whether a doc-open tail read is one contiguous scan. The key list shows how rows actually sort.',
      `<div class="controls">
        <label>Key scheme <select id="so-pkey">
          <option value="bt-docrev" selected>Bigtable  {doc_id}#{rev:020}</option>
          <option value="bt-unpadded">Bigtable  {doc_id}#{rev}  (not padded)</option>
          <option value="bt-ts">Bigtable  {timestamp}#{doc_id}</option>
          <option value="bt-onerow">Bigtable  {doc_id}  (one row, column per op)</option>
          <option value="cs-doc">Cassandra  PRIMARY KEY (doc_id, rev)</option>
          <option value="cs-bucket">Cassandra  ((doc_id, bucket), rev), bucket = rev/10000</option>
          <option value="cs-day">Cassandra  ((day), doc_id, rev)</option></select></label>
        <label>Stage <select id="so-pstage"><option value="400000">S3 · 400 K op msgs/s</option><option value="4000000" selected>S4 · 4 M op msgs/s</option><option value="15000000">S5 · 15 M (all regions)</option></select></label>
        <label>Hottest doc lifetime ops <select id="so-phot"><option value="20000">20 K</option><option value="1000000" selected>1 M (busy team doc, ~2 y)</option><option value="5000000">5 M (bot-edited log doc)</option></select></label>
        <label>Nodes <input type="range" id="so-pnodes" min="50" max="800" step="25" value="400"> <span id="so-pnodes-v" class="mono">400</span></label>
      </div>
      ${c.stats([
        { label: 'hottest node load ÷ capacity', value: '—', id: 'so-p-hot' },
        { label: 'nodes needed (at 60 % target)', value: '—', id: 'so-p-need' },
        { label: 'hottest doc partition / row size', value: '—', id: 'so-p-size' },
        { label: 'doc-open tail read', value: '—', id: 'so-p-scan' },
      ])}
      <div class="so-two">
        <div><canvas class="so-chart" id="so-pbars"></canvas><div class="so-note">Write load on 16 sample nodes (ops/s). Capacity line ≈ 10 K row writes/s per node.</div></div>
        <div><div class="so-keys" id="so-pkeys"></div><div class="so-note" id="so-pnote"></div></div>
      </div>`)}
    ${c.details('Deep dive: capacity numbers behind the lab', `
      <ul>
        <li><b>Bigtable:</b> ~10 K row writes/s per node for ~1 KB rows (our 120 B rows do better, but plan for 10 K); storage up to several TB per node on SSD. At S4, 4 M op msgs/s ÷ (10 K × 60 %) ≈ <b>~670 nodes</b> per region-equivalent — or fewer with per-doc batching of ops into one mutation (ops arriving in the same 100–200 ms batch share one RPC).</li>
        <li><b>Cassandra/Scylla:</b> ~10–20 K writes/s per node (Scylla more), RF = 3 means every write lands on 3 nodes; partitions should stay &lt; 100 MB and &lt; ~100 K rows. 10 K ops × 120 B ≈ 1.2 MB per bucket — tiny and safe, and the head row LWT costs 4 round trips (Paxos) so batch it per commit group.</li>
        <li><b>Why not shard Postgres further?</b> You can (Vitess/Citus with <code>doc_id</code> shard key) and it works to S3. The op log's shape — append-mostly, range scans, TTL-like tiering, huge volume — is cheaper on an LSM wide-column store; and relational niceties (FKs, joins) buy nothing for ops.</li>
        <li><b>Hot doc writes</b> are bounded by the editor cap (≤ 100 editors × ~3 msgs/s ≈ 300 writes/s) — trivially within one tablet. The hot-<i>read</i> problem (10 K viewers) is solved above storage, by the owner fanning out ops and serving opens from memory.</li>
      </ul>`)}
  `;

  /* ------------------------------------------------------------------ */
  /* Change stream (Lab 4)                                               */
  /* ------------------------------------------------------------------ */
  S.stream = () => `
    <h2>The change stream: outbox → Kafka → search, notifications, audit</h2>
    <p>Search indexing, notifications, thumbnails, the <code>user_docs</code> "Recent" index and audit logs all need to know that a doc changed.
    They must never be on the commit path (a slow Elasticsearch must not slow typing), and they must never <b>miss</b> a change. The naive "commit,
    then publish" is a <b>dual write</b>: two systems, no shared transaction, so some crash always leaves them inconsistent.</p>
    ${c.table(['Pattern', 'How', 'Crash between the two writes', 'Ordering', 'Use for'], [
      ['Dual write', 'app commits DB, then <code>producer.send()</code>', '<b>event lost</b> (or, if publish-first, a phantom event for a rolled-back write)', 'per producer only', 'nothing important'],
      ['<b>Transactional outbox</b>', 'insert <code>outbox</code> row in the same txn; relay polls / tails and publishes, then marks sent', 'relay retries → <b>duplicate</b>, never lost', 'per <code>aggregate_id</code> if relay is partitioned by it', 'metadata / ACL / comment events (sharded SQL)'],
      ['<b>CDC / log tailing</b>', 'Debezium on the WAL / binlog, or a tailer on the op log itself', 'resumes from stored offset → duplicate, never lost', 'commit order', 'op-log changes (the log <i>is</i> the outbox)'],
    ])}
    ${c.code(`BEGIN;
  UPDATE documents SET title = 'Q3 plan', updated_at = now() WHERE id = $doc;
  INSERT INTO outbox (aggregate_id, type, payload)
    VALUES ($doc, 'doc.renamed', '{"doc_id":"…","title":"Q3 plan","rev":4213}');
COMMIT;                                   -- both or neither

-- relay (one per shard, leader-elected):
SELECT id, aggregate_id, type, payload FROM outbox WHERE id > $last_sent ORDER BY id LIMIT 500;
producer.send(topic="doc-changes", key=aggregate_id, value=payload)   -- acks=all, idempotent producer
UPDATE relay_offsets SET last_sent = $max_id WHERE shard = $s;       -- crash before this → re-send (dup)
DELETE FROM outbox WHERE id <= $max_id AND created_at < now() - interval '1 day';`, { lang: 'sql', title: 'transactional outbox + relay' })}
    ${c.lab('Outbox → Kafka lab: lost events, duplicates and consumer lag',
      'Top: pick how events leave the database and crash the publisher at the worst moment. Bottom: <code>doc-changes</code> has 6 partitions keyed by <code>doc_id</code>; consumers (the search indexer) drain them. Make a burst, a hot doc, or kill a consumer and watch per-partition lag and search freshness.',
      `<div class="controls">
        <label>Publish via <select id="so-omode"><option value="dual">dual write (commit, then send)</option><option value="outbox" selected>transactional outbox + relay</option><option value="cdc">CDC (tail WAL / op log)</option></select></label>
        <button class="btn btn-danger btn-sm" id="so-ocrash">💥 Crash publisher between commit and publish</button>
        <button class="btn btn-ghost btn-sm" id="so-o100">Run 1,000 commits with random crashes</button>
      </div>
      ${c.stats([
        { label: 'committed changes', value: '0', id: 'so-o-commit' },
        { label: 'events LOST (index never updated)', value: '0', id: 'so-o-lost' },
        { label: 'duplicates delivered (idempotent)', value: '0', id: 'so-o-dup' },
        { label: 'index matches DB?', value: '—', id: 'so-o-match' },
      ])}
      <div class="controls" style="margin-top:12px">
        <label>Produce rate <input type="range" id="so-orate" min="2000" max="40000" step="1000" value="12000"> <span id="so-orate-v" class="mono">12K/s</span></label>
        <label>Consumers <select id="so-ocons"><option>1</option><option>2</option><option selected>3</option><option>6</option><option>12</option></select></label>
        <button class="btn btn-primary btn-sm" id="so-ostart">▶ Run stream</button>
        <button class="btn btn-ghost btn-sm" id="so-oburst">⚡ 3× burst (10 s)</button>
        <button class="btn btn-ghost btn-sm" id="so-ohot">🔥 Hot doc (40 % of events)</button>
        <button class="btn btn-danger btn-sm" id="so-okill">☠ Kill a consumer</button>
      </div>
      ${c.stats([
        { label: 'max partition lag', value: '—', id: 'so-o-lag' },
        { label: 'search freshness (lag + 30 s debounce)', value: '—', id: 'so-o-fresh' },
        { label: 'consumer capacity', value: '—', id: 'so-o-cap' },
        { label: 'idle consumers', value: '—', id: 'so-o-idle' },
      ])}
      <div class="so-parts" id="so-oparts"></div>
      <canvas class="so-chart" id="so-olagc" style="height:160px"></canvas>
      <div id="so-olog" style="height:130px;margin-top:8px"></div>`)}
    ${c.details('Deep dive: what each consumer does with at-least-once, per-doc-ordered events', `
      <ul>
        <li><b>Search indexer:</b> keyed by <code>doc_id</code>, debounced ~30 s per doc: keep the max <code>rev</code> seen, then read the doc at that rev (snapshot + tail) and upsert with <code>version = rev</code>, <code>version_type = external</code>. Duplicates and reordering become no-ops.</li>
        <li><b>Notifications:</b> dedupe key <code>(event_id)</code> in a TTL'd set; mentions are computed per comment event, not per keystroke.</li>
        <li><b><code>user_docs</code> (Recent / Shared with me):</b> upsert <code>last_opened_at = greatest(existing, event_ts)</code> — commutative, so order doesn't matter.</li>
        <li><b>Audit / compliance export:</b> append-only into a separate store with exactly the event id as the key.</li>
        <li><b>Partitions:</b> pick partition count for <i>peak consumer parallelism</i>, not throughput alone: more consumers than partitions just idle. Hot docs (one key) can't be split — debounce/coalesce per key at the producer instead.</li>
      </ul>`)}
  `;

  /* ------------------------------------------------------------------ */
  /* Blobs (Lab 5)                                                       */
  /* ------------------------------------------------------------------ */
  S.blobs = () => `
    <h2>Blobs: images and attachments via signed URLs</h2>
    <p>An image is 100 KB–20 MB; an op is 120 B. If bytes flow through the API or collab servers, a few uploads saturate NICs and memory and
    a slow mobile upload pins a request thread for a minute. So the doc never contains bytes — only a <code>blob_id</code> reference — and the
    bytes go <b>browser → object storage directly</b> with a short-lived, narrowly-scoped <b>signed URL</b>.</p>
    ${c.lab('Blob upload lab: signed URL sequence',
      'Step through the upload. Then try the failure toggles: replay an expired URL, abandon an upload half-way, or paste the same image again. Compare <b>proxy through API</b> to see what it does to the API tier.',
      `<div class="controls">
        <label>Upload path <select id="so-bmode"><option value="signed" selected>signed URL, direct to GCS</option><option value="proxy">proxy bytes through API servers</option></select></label>
        <button class="btn btn-primary btn-sm" id="so-bnext">Next step ▶</button>
        <button class="btn btn-ghost btn-sm" id="so-bplay">▶▶ Play all</button>
        <button class="btn btn-ghost btn-sm" id="so-breset">Reset</button>
      </div>
      <div class="controls">
        <button class="btn btn-ghost btn-sm" id="so-bexpire">⌛ Reuse URL after 20 min</button>
        <button class="btn btn-ghost btn-sm" id="so-babandon">🚪 Abandon upload half-way</button>
        <button class="btn btn-ghost btn-sm" id="so-bdedup">♻️ Paste same image again</button>
        <label>Image uploads/s (S4) <input type="range" id="so-brate" min="200" max="10000" step="200" value="2000"> <span id="so-brate-v" class="mono">2K/s</span></label>
      </div>
      ${c.stats([
        { label: 'blob row status', value: '—', id: 'so-b-status' },
        { label: 'bytes through API tier (fleet)', value: '—', id: 'so-b-api' },
        { label: 'API servers busy moving upload bytes', value: '—', id: 'so-b-srv' },
        { label: 'storage saved by dedup', value: '0', id: 'so-b-dedup' },
      ])}
      <svg class="so-seq" id="so-bseq" viewBox="0 0 860 430"></svg>
      <div class="so-note" id="so-bnote"></div>
      <div id="so-blog" style="height:120px;margin-top:8px"></div>`)}
    ${c.tabs([
      { label: 'Issue signed URL', html: c.code(`// API: POST /docs/{doc}/blobs  {mime:"image/png", bytes: 2_310_442, sha256:"9f2c…"}
authz.check(user, "editor", doc)                               // only editors may attach
if row := blobs.findBySha(doc.owner_org, sha256); row != nil && row.status == "ready" {
    return {blob_id: row.id, dedup: true}                        // no upload at all
}
id := uuid.New()
key := fmt.Sprintf("uploads/%s/%s", doc, id)                    // never user-controlled paths
db.Exec(\`INSERT INTO blobs (id, doc_id, object_key, sha256, bytes, mime, status, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,'pending', now())\`, …)
url, _ := storage.SignedURL("docs-blobs", key, &storage.SignedURLOptions{
    Scheme: storage.SigningSchemeV4, Method: "PUT", Expires: time.Now().Add(15 * time.Minute),
    ContentType: "image/png",
    Headers: []string{"x-goog-content-length-range:0,26214400",   // ≤ 25 MB
                      "x-goog-meta-blob-id:" + id.String()},
})
return {blob_id: id, upload_url: url}`, { lang: 'go', title: 'blobs.go — pending row + V4 signed PUT (15 min)' }) },
      { label: 'Finalize + scan', html: c.code(`// GCS "OBJECT_FINALIZE" → Pub/Sub → blob-finalizer
on finalize(obj):
  row = SELECT … FROM blobs WHERE object_key = obj.name FOR UPDATE
  if row.status != 'pending' → ack & return                      // idempotent (notifications are at-least-once)
  if obj.size != row.bytes or sha256(obj) != row.sha256 → mark 'rejected', delete object
  verdict = malware_scan(obj); if !ok → 'quarantined'
  thumbs  = make_thumbnails(obj, [200, 800, 1600])               // webp, stored under thumbs/{id}/{w}.webp
  UPDATE blobs SET status='ready', bytes=obj.size WHERE id=row.id
  INSERT INTO outbox (aggregate_id,type,payload) VALUES (row.doc_id,'blob.ready',…)

// client: until ready, the op inserts a placeholder {type:"image", blob_id, w, h}; it renders "uploading…"
// GC: DELETE pending rows older than 24 h + their objects (bucket lifecycle on uploads/ prefix as backstop)`, { lang: 'text', title: 'finalize, verify, scan, thumbnail, GC' }) },
      { label: 'Serve', html: c.code(`GET /blobs/{id}?w=800
  → authz.check(user, "viewer", blobs[id].doc_id)               // ACL is the DOC's ACL
  → 302 to CDN URL signed for 5 min:  https://cdn…/thumbs/{id}/800.webp?Expires=…&Signature=…
CDN caches by path (signature params excluded from cache key); private, no public bucket.
Revoking access = stop issuing URLs; outstanding URLs die within ≤ 5 min (accepted risk, documented).`, { lang: 'text', title: 'reads: signed GET via CDN' }) },
    ])}
  `;

  /* ------------------------------------------------------------------ */
  /* Retention, tiering, caches                                          */
  /* ------------------------------------------------------------------ */
  S.tiering = () => `
    <h2>Retention, compaction and tiering (S4: 15 TB of ops a day)</h2>
    <p>Raw ops are needed at full fidelity only while they might still be transformed against, replayed into a recent snapshot, or shown as
    fine-grained recent history. After that, the product only needs <b>version history at human granularity</b>. So at S4: ops stay
    <b>hot in Bigtable for 30 days</b>, then a compaction job rewrites them into <code>history_chunks</code> objects in GCS, coarsened to
    <b>"author × 5-minute" groups</b>, and deletes the rows.</p>
    ${c.table(['Tier', 'What', 'Retention', 'Approx. size at S4', 'Cost lever'], [
      ['Hot', 'raw op rows (Bigtable SSD, ×3 zones)', '30 days', '15 TB/day × 30 ≈ 450 TB logical, ~1.35 PB replicated (before compression)', 'the biggest line item → keep the window short'],
      ['Warm', 'latest snapshots + daily snapshots (GCS standard)', 'latest 3 + daily × 30 d + named versions', '5 B docs × ~70 KB × few ≈ 1–2 PB, dominated by "latest"', 'immutable, zstd, dedup unchanged docs (same hash → skip write)'],
      ['Cold', '<code>history_chunks</code> (GCS nearline → coldline after 1 y)', 'forever (or per org retention policy)', '≈ 5–10× smaller than raw ops after grouping + compression', 'cheap per GB, retrieval fee only for the rare history view'],
      ['Gone', 'presence, cursors, typing indicators', 'never stored', '0', 'ephemeral by design'],
    ])}
    ${c.callout('warn', 'Compaction is a correctness feature too', `Coarsening history must never break invariants: (1) never compact past the oldest rev an online client might
    still send ops against (OT needs the ops between its base rev and head — bounded by the 30-day window and by forcing clients older than
    the window to reload); (2) write the chunk + pointer row <b>before</b> deleting rows, idempotently, so a crashed job just reruns;
    (3) legal holds / e-discovery override deletion; (4) a user's "delete my data" request must reach chunks, snapshots and blobs too.`)}
    ${c.table(['Cache', 'Key', 'Invalidation', 'Why it works'], [
      ['Recent-snapshot cache', '<code>(doc_id, rev)</code>', 'none needed — immutable', 'only the "latest rev" pointer can go stale → slightly longer tail, still correct'],
      ['Doc metadata cache', '<code>doc_id</code>', 'change stream event + short TTL', 'title/owner change rarely; staleness is cosmetic'],
      ['ACL-check cache', '<code>(user, doc, zookie)</code>', 'zookie / snapshot token from the ACL write', 'avoids the new-enemy problem (see sharing module)'],
      ['Owner in-memory model', 'doc at <code>head_rev</code>', 'it <i>is</i> the writer', 'the fastest open: no storage read at all'],
    ])}
  `;

  /* ------------------------------------------------------------------ */
  /* Stages                                                              */
  /* ------------------------------------------------------------------ */
  S.stages = () => `
    <h2>Storage at every stage (S0 → S5)</h2>
    ${c.table(['Stage', 'Op msgs/s · opens/s', 'Op-log growth/day', 'Op log & snapshots', 'Durability', 'Change stream / blobs'], [
      ['S0', '~2 saves/s · ~1', '— (whole-doc overwrite)', '<code>documents.content</code> overwritten on save', 'single box, LWW clobbers', 'none · files on local disk'],
      ['S1', '1 K · 50', '~3.6 GB', '<code>doc_operations</code> + <code>doc_snapshots</code> in one Postgres; snapshot every 500 ops / 60 s idle', 'local WAL fsync before ack (box loss = loss)', 'none'],
      ['S2', '30 K · 3 K', '~110 GB', 'same, 16 hash partitions; fenced commits', 'sync standby (quorum) before ack', '<code>blobs</code> table + GCS signed URLs'],
      ['S3', '400 K · 40 K', '~1.5 TB', 'Bigtable <code>doc_ops</code> + <code>{doc}#head</code>; snapshots in GCS + pointer rows in 64-shard SQL', 'Bigtable / quorum replication across zones', 'outbox → Kafka <code>doc-changes</code>; ES debounced ~30 s'],
      ['S4', '4 M · 300 K', '~15 TB', 'hot 30 d, then <code>history_chunks</code>; recent-snapshot cache', 'same + per-cell isolation', 'consumer fleets per topic; CDN for blob reads'],
      ['S5', '15 M · 1 M', '~55 TB (before compaction)', 'regional op log in the home region; Spanner for metadata, snapshots/blobs interleaved', '3-zone quorum + async to paired region (RPO ≈ s); opt-in sync (RPO 0, +60–100 ms)', 'regional Kafka; blobs replicated within residency boundary'],
    ])}
    <p class="small muted">Growth ≈ peak op msgs/s × 0.35 (avg/peak) × 86,400 s × 120 B. S4: 4 M × 0.35 × 86,400 × 120 B ≈ 14.5 TB/day.</p>
  `;

  /* ------------------------------------------------------------------ */
  /* Failure scenarios                                                   */
  /* ------------------------------------------------------------------ */
  S.scenarios = () => `
    <h2>Things that break (and how staff engineers fix them)</h2>
    ${c.scenario({
      title: '"It said Saved" — acked edits gone after a database failover',
      severity: 'critical',
      context: 'S2. Postgres primary with an async streaming replica; the collab server acks after the primary commits. The primary\'s host dies; the orchestrator promotes the replica, which was 1.8 s behind.',
      symptoms: [
        'Support tickets: "my last paragraph disappeared" from ~200 users within one minute',
        'Clients reconnect, resync at a <code>head_rev</code> <i>lower</i> than revisions they were already acked for',
        'Owner logs show acks for revs that don\'t exist in the new primary',
      ],
      rootCause: 'Ack was sent after a local commit only; replication was asynchronous. Failover promoted a replica missing the last ~1.8 s of acked ops. Clients had already discarded those ops because they were acked.',
      impact: 'Violates the core durability promise. Loss is small in bytes but enormous in trust; also corrupts the OT state of reconnecting clients until they reload.',
      solutions: [
        { name: 'Ack only after quorum commit', how: '<code>synchronous_standby_names = \'ANY 1 (r1, r2)\'</code> + <code>synchronous_commit = on</code> (or remote_apply); at S3 Bigtable/Spanner-regional give this by default.', pros: ['Acked = survives node and zone loss', 'Costs 3–8 ms of a 200 ms budget'], cons: ['Writes stall if no standby is reachable (choose availability policy explicitly)'], when: 'Always, from S2 onward' },
        { name: 'Client-side "acked but unconfirmed" buffer', how: 'Client keeps acked ops for ~30 s; on resync, if server head &lt; client\'s last acked rev, re-submit them as new ops.', pros: ['Recovers most loss even with async replication'], cons: ['Complex; reintroduced ops may conflict; not a guarantee'], when: 'Defense in depth, and for cross-region RPO > 0' },
        { name: 'Fence the old primary', how: 'Promotion bumps a term/epoch; the old primary (if alive) can\'t accept writes; reconcile its orphaned tail.', pros: ['No split brain on partitions'], cons: ['Doesn\'t by itself recover lost acked ops'], when: 'Any failover design' },
      ],
      takeaway: '"Durable" means durable <i>after failover</i>. Ack after the write that survives the failure you promise to survive.',
    })}
    ${c.scenario({
      title: 'Big docs take 6–9 s to open: the snapshot worker silently stopped',
      severity: 'high',
      context: 'S3. Snapshot workers consume <code>doc-changes</code> from Kafka. A deploy changed the serializer; snapshots for docs with embedded tables started failing and were skipped with a warning.',
      symptoms: [
        'Doc-open p99 creeps from 1.1 s to 9 s over two weeks; p50 is fine',
        'Bigtable read throughput up 4×, dominated by long range scans',
        'The slowest docs are the busiest team docs — exactly the ones with the most opens',
      ],
      rootCause: 'With no new snapshots, the tail grows with every edit: a busy doc gained 80 K ops, so every open scanned ~10 MB and replayed 80 K ops. Nothing alerted because snapshot failure was a warning, not a metric.',
      impact: 'Opens blow the p99 budget; replay CPU on session servers spikes; Bigtable hot-tablet throttling hurts unrelated docs.',
      solutions: [
        { name: 'SLO on tail length', how: 'Export <code>head_rev − snapshot_rev</code> per open; alert when p99 tail &gt; 2× interval.', pros: ['Catches any cause of missing snapshots'], cons: ['One more metric'], when: 'Always' },
        { name: 'Open-path fallback snapshot', how: 'If the open replays &gt; N ops, the session server enqueues a high-priority snapshot of the result it just built.', pros: ['Self-healing; a single open fixes it'], cons: ['Must be rate-limited and correct (only ≤ durable head)'], when: 'S3+' },
        { name: 'Snapshot verification', how: 'Shadow-rebuild and checksum on a sample; fail the deploy on mismatch.', pros: ['Catches serializer bugs before prod'], cons: ['Extra CPU'], when: 'Before rollouts touching the model' },
      ],
      takeaway: 'Snapshots are an optimisation with a <b>correctness-sized blast radius</b> — monitor tail length, not worker logs.',
    })}
    ${c.scenario({
      title: 'Cassandra cluster degrades: one 2 GB partition',
      severity: 'high',
      context: 'A team moved the op log to Cassandra with <code>PRIMARY KEY (doc_id, rev)</code>. A bot appends a status line to one doc every second, for 2 years.',
      symptoms: [
        'Compaction and repair on 3 nodes take hours; read timeouts on those nodes for <i>other</i> docs',
        '<code>nodetool tablehistograms</code> shows a max partition of ~2 GB',
        'Opening the bot doc OOMs the coordinator',
      ],
      rootCause: 'Partition key <code>doc_id</code> alone → every op of a doc in one partition, unbounded. Large partitions are read and compacted as a unit.',
      impact: 'Replica set of that partition (RF 3) degrades for everyone sharing those nodes.',
      solutions: [
        { name: 'Bucket the partition key', how: '<code>((doc_id, bucket), rev)</code>, <code>bucket = rev / 10000</code> → ≤ ~1.2 MB per partition.', pros: ['Bounded size, same ordering'], cons: ['Tail reads may span 2 buckets'], when: 'Day one' },
        { name: 'Compaction + tiering', how: 'Move ops &gt; 30 days into history chunks in GCS; delete rows.', pros: ['Bounds hot data per doc'], cons: ['Tombstones need TWCS-friendly design'], when: 'S4' },
        { name: 'Per-doc op quota', how: 'Rate-limit and size-limit API/bot writers per doc.', pros: ['Stops abuse'], cons: ['Product decision'], when: 'Always for API clients' },
      ],
      takeaway: 'Partition keys must be bounded <i>by construction</i>, not by hoping docs stay small.',
    })}
    ${c.scenario({
      title: 'Search shows stale docs for hours after a relay deploy',
      severity: 'medium',
      context: 'S3. The outbox relay was "simplified" to publish directly from the request handler after commit, and a separate bug made it skip on timeout.',
      symptoms: [
        'Searching for a phrase added this morning finds nothing; re-saving the doc fixes it',
        'Kafka <code>doc-changes</code> rate is 2 % lower than DB commit rate',
        'No consumer lag — the events were never produced',
      ],
      rootCause: 'A dual write: commit succeeded, publish timed out and was dropped. Nothing ever retried. Consumer lag dashboards can\'t show events that don\'t exist.',
      impact: 'Silent, permanent index divergence for ~2 % of changes; also missed notifications and stale "Recent" lists.',
      solutions: [
        { name: 'Back to the outbox (or CDC)', how: 'Event row in the same transaction; relay with offset tracking; idempotent producer.', pros: ['No lost events by construction'], cons: ['Duplicates → idempotent consumers'], when: 'Always' },
        { name: 'Reconciliation job', how: 'Nightly: compare DB <code>updated_at/rev</code> with index <code>version</code>; re-enqueue mismatches.', pros: ['Repairs any past loss'], cons: ['Batch, not real-time'], when: 'Any derived store' },
        { name: 'End-to-end freshness SLO', how: 'Synthetic doc edited every minute; alert if search doesn\'t reflect it within 2 min.', pros: ['Measures what users feel'], cons: ['Synthetic only'], when: 'S3+' },
      ],
      takeaway: 'Measure <b>produced vs committed</b>, not just consumer lag — a lost event never shows up as lag.',
    })}
  `;

  /* ------------------------------------------------------------------ */
  /* Hard follow-ups                                                     */
  /* ------------------------------------------------------------------ */
  S.hard = () => `
    <h2>Hard follow-up questions</h2>
    ${c.details('Why not store only snapshots (no op log), like a file?', `<p>You'd lose: (1) per-op history for version history and attribution; (2) the ability to transform a late op against the ops since its base rev; (3) cheap writes — 100 KB per save vs 120 B per op; (4) exact crash recovery (resend un-acked ops by <code>client_seq</code>). The log is the truth; snapshots are a cache of it.</p>`)}
    ${c.details('What exactly is the commit point in Bigtable, given op row and head row are two writes?', `<p>The head-row <b>CheckAndMutate</b> is the commit point. Write the op row <code>{doc}#rev</code> first (idempotent, harmless if orphaned), then CAS head <code>(rev−1, epoch) → rev</code>. Readers only read up to <code>head_rev</code>. If the owner dies between the two, the orphan row above head is ignored and overwritten by the next owner. Ack after the CAS succeeds. (Alternative: put head and ops in the same row-range transaction in Spanner — simpler semantics, higher cost.)</p>`)}
    ${c.details('How do you guarantee gap-free revs if two ops race?', `<p>Only the fenced owner assigns revs, sequentially, in memory. Storage enforces it: the conditional write <code>head_rev = rev−1</code> rejects any gap or duplicate. A rejected commit means "you're not the owner any more" (epoch mismatch) or a bug — the owner steps down and reloads, never "retries with rev+1".</p>`)}
    ${c.details('How would you backfill a new consumer (e.g. a new ML feature index) over 5 B docs?', `<p>Don't replay years of Kafka (retention is days). Bootstrap from snapshots: scan the <code>snapshots</code> pointer table shard by shard, emit one "doc at rev R" record per doc, then switch the consumer to the live topic from an offset taken <i>before</i> the scan started; idempotency on <code>(doc_id, rev)</code> handles the overlap. Throttle reads via a separate GCS/Bigtable app profile so opens aren't hurt.</p>`)}
    ${c.details('Point-in-time restore: a bad deploy corrupted ops for 20 minutes. Now what?', `<p>Because ops are immutable and versioned, "restore" is a <b>new forward op</b>, never a rewrite: identify affected docs from the change stream, rebuild each from the last good snapshot + good ops, compute a diff op from current to good state, and append it as rev head+1 (attributed to "system restore"). Collaborators receive it like any other op. Keep backups (Bigtable backups / GCS object versioning) for the disaster case, with RPO/RTO stated.</p>`)}
    ${c.details('Deleting a document (or a user\'s data for GDPR) when data is in 6 stores?', `<p>Soft delete in <code>documents.deleted_at</code> (30-day trash) → outbox event → each store's consumer deletes its derivative: ES document, thumbnails, <code>user_docs</code> rows, caches. Hard delete job removes op rows, history chunks, snapshots and blobs; GCS lifecycle and Bigtable deletes are verified by a crawler that compares against a deletion ledger. For encrypted-at-rest per-doc keys, <b>crypto-shredding</b> (delete the key) makes stragglers in backups unreadable.</p>`)}
    ${c.details('Would you ever put the op log in Kafka itself (log as the database)?', `<p>Tempting — it is a log. But you need per-doc range reads from an arbitrary rev (open, late-op transform), conditional appends (fencing), and years of retention with compaction into coarser history. Kafka gives per-partition offsets, not per-doc revs, and no conditional write. Use Kafka for the <i>derived</i> stream; keep the authoritative log in a store with keyed range scans and CAS.</p>`)}
  `;

  /* ------------------------------------------------------------------ */
  /* Quiz & takeaways                                                    */
  /* ------------------------------------------------------------------ */
  S.quiz = () => `
    ${c.quiz([
      { q: 'What is the source of truth for a document from S1 on?', options: ['The latest snapshot', 'The append-only op log', 'The Elasticsearch index', 'The owner\'s memory'], answer: 1, explain: 'Snapshots, history chunks, indexes and the in-memory model are all derived from the op log and can be rebuilt.' },
      { q: 'Snapshot every 500 ops for a rich (100 KB) doc. Roughly what storage write amplification do you pay vs ops alone?', options: ['≈ 1.01×', '≈ 2.7×', '≈ 50×', '≈ 830×'], answer: 1, explain: '100 KB ÷ (500 × 120 B = 60 KB) ≈ 1.7× extra on top of the ops → ≈ 2.7×. Every op would be ≈ 830×.' },
      { q: 'Which ack policy can lose an op the user already saw as "Saved" when the owner machine and its disk are lost?', options: ['Ack after quorum write across 3 zones', 'Ack after local fsync with async replication', 'Ack after sync write to paired region', 'None of them'], answer: 1, explain: 'The local disk is gone and replication lagged, so acked ops not yet replicated are lost. Quorum or stronger survives it.' },
      { q: 'An op is lost before it was acked. What happens?', options: ['Data loss — page the on-call', 'The client still holds it and resends after reconnect; the UNIQUE (doc_id, client_id, client_seq) key dedupes', 'The server regenerates it from the snapshot', 'It is recovered from Kafka'], answer: 1, explain: 'Clients keep ops until acked. Only acked-then-lost ops are real loss.' },
      { q: 'Why pad the rev in the Bigtable row key <code>{doc_id}#{rev:020}</code>?', options: ['To make keys shorter', 'Row keys sort lexicographically; unpadded "…#10" sorts before "…#9", breaking tail range scans', 'Bigtable requires fixed-width keys', 'To spread writes across tablets'], answer: 1, explain: 'Zero-padding makes lexicographic order equal numeric order so "rev > snap" is one contiguous range.' },
      { q: 'Why is <code>((doc_id, bucket), rev)</code> with <code>bucket = rev/10000</code> better than <code>(doc_id, rev)</code> in Cassandra?', options: ['It spreads one doc\'s writes across all nodes', 'It bounds partition size (~1.2 MB) so busy docs can\'t create multi-GB partitions', 'It removes the need for LWT fencing', 'It makes writes faster'], answer: 1, explain: 'Partition key = (doc_id, bucket) caps rows per partition; ordering within a doc is preserved.' },
      { q: 'The app commits to SQL, then calls <code>producer.send()</code>. The process crashes in between. Result?', options: ['Kafka transactions roll back the DB', 'The event is lost; downstream (search, notifications) silently diverge', 'A duplicate event', 'Nothing — Kafka retries'], answer: 1, explain: 'That is a dual write. The outbox (same-transaction event row) or CDC turns "lost" into "maybe duplicated", which idempotent consumers handle.' },
      { q: 'Why upload images with signed URLs instead of through the API servers?', options: ['Signed URLs are faster to compute', 'Keeps MBs of bytes and slow uploads off the request tier; GCS scales the bytes; URL is short-lived and scoped (method, key, type, size)', 'It avoids ACL checks', 'Signed URLs never expire'], answer: 1, explain: 'At 2 K uploads/s × 2 MB, proxying is ~32 Gbps through your API tier. With signed URLs it is 0; the API only issues the URL and records metadata.' },
    ])}
  `;

  S.takeaways = () => `
    ${c.takeaways([
      'The <b>op log is the truth</b> (≈120 B/op, gap-free <code>rev</code>, idempotent by <code>client_id/client_seq</code>); snapshots, history, indexes are derived and rebuildable.',
      'Open = <b>snapshot + tail</b>. Snapshot every ~500 ops or 60 s idle: avg tail ~250 ops, ~2.7× write amplification for rich docs — the knee of the curve.',
      '<b>Ack only after a durable, replicated write</b> (2 of 3 zones, 3–8 ms). Lost-before-ack is safe (client resends); acked-then-lost is the only real loss.',
      'Pick stores by <b>shape</b>: op log in Bigtable/Cassandra (keyed append + range scan), relational data in sharded SQL/Spanner, bytes in GCS.',
      'Row keys: <b>doc_id first</b> (random → spread), <b>rev padded</b> (sort order), <b>partitions bounded</b> by bucket; never a timestamp prefix.',
      'Fence at the <code>{doc_id}#head</code> row with CheckAndMutate / LWT — that CAS is the commit point.',
      '<b>No dual writes</b>: outbox or CDC → Kafka keyed by <code>doc_id</code>; at-least-once + idempotent consumers; watch produced-vs-committed and lag.',
      'Bytes never touch the request path: <b>signed URLs</b>, pending → ready lifecycle, scan + thumbnails, CDN reads, GC of abandoned uploads; tier ops after 30 days into history chunks.',
    ])}
  `;

  /* ------------------------------------------------------------------ */
  /* Shared helpers                                                      */
  /* ------------------------------------------------------------------ */
  function statSetter(root) {
    return (id, value, tone) => {
      const el = root.querySelector('#' + id);
      if (!el) return;
      el.querySelector('.stat-value').innerHTML = value;
      el.classList.remove('stat-good', 'stat-bad', 'stat-warn');
      if (tone) el.classList.add('stat-' + tone);
    };
  }
  function gauss(r) { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
  const LN = (r, med, sig) => med * Math.exp(sig * gauss(r));
  const quant = (arr, q) => { const a = arr.slice().sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(q * a.length))]; };

  /* ------------------------------------------------------------------ */
  /* Lab 1: op log + snapshots                                           */
  /* ------------------------------------------------------------------ */
  function labOplog(root, ctx) {
    const $ = (q) => root.querySelector(q);
    const set = statSetter(root);
    const KS = [50, 100, 250, 500, 1000, 2500, 10000, 0];
    const KL = ['50', '100', '250', '500', '1K', '2.5K', '10K', 'never'];
    let compacted = false, lastOpen = null, stepTimers = [];

    const P = () => ({ K: +$('#so-k').value, idle: $('#so-idle').checked, model: +$('#so-model').value, hist: +$('#so-hist').value, hit: +$('#so-cache').value / 100 });

    function sampleTail(p, r) {
      if (p.idle && r() < 0.6) return 0;                         // most opens hit a quiet doc that just got its idle snapshot
      if (p.K === 0) return p.idle ? Math.floor(r() * Math.min(p.hist, 3000)) : p.hist;
      return Math.floor(r() * Math.min(p.K, p.hist));
    }
    function openCost(p, tail, r) {
      const meta = LN(r, 3, 0.3);
      const hit = r() < p.hit;
      const snap = hit ? LN(r, 1.5, 0.3) : LN(r, 35, 0.5) + p.model / 100;
      const scan = tail ? 4 + tail * OP_B / 40000 * Math.exp(0.3 * gauss(r)) : 0;  // ~40 MB/s per range scan
      const replay = tail * (p.model >= 100 ? 0.02 : 0.006) * Math.exp(0.2 * gauss(r));
      const ship = 60 + LN(r, (p.model * 0.8) / 1.25, 0.6);         // download + render at ~10 Mbps
      return { meta, snap, hit, scan, replay, ship, tail, total: meta + snap + scan + replay + ship };
    }
    function simulate(p, seed) {
      const r = sim.rng(seed), t = [], tails = [];
      for (let i = 0; i < 2000; i++) { const tail = sampleTail(p, r); tails.push(tail); t.push(openCost(p, tail, r).total); }
      return { p50: quant(t, 0.5), p99: quant(t, 0.99), tail: tails.reduce((a, b) => a + b, 0) / tails.length };
    }
    const amp = (p, K) => K === 0 ? 1 + (p.idle ? 0.15 : 0) : 1 + (p.model * 1024) / (K * OP_B) + (p.idle ? 0.15 : 0);

    function drawStrip() {
      const pc = sim.prepCanvas($('#so-strip'));
      if (!pc) return;
      const { ctx: g, w, h } = pc, p = P();
      const L = 10, R = w - 10, W = R - L;
      const head = lastOpen ? lastOpen.head : p.hist;
      const tail = lastOpen ? lastOpen.tail : 0;
      const old = compacted ? Math.floor(p.hist * 2 / 3) : 0;
      g.font = '11px ui-monospace, monospace';
      // full history band
      g.fillStyle = '#334155'; g.fillRect(L, 16, W, 18);
      if (old) { g.fillStyle = '#7c3aed'; g.fillRect(L, 16, W * old / p.hist, 18); }
      const K = p.K;
      const snapAt = head - tail;                                   // the snapshot this open started from
      const snaps = [];
      if (K) for (let rv = snapAt; rv > 0 && snaps.length < 5000; rv -= K) snaps.push(rv);
      else if (tail < head) snaps.push(snapAt);
      if (snaps.length) {
        g.fillStyle = '#60a5fa';
        const step = Math.max(1, Math.ceil(snaps.length / 300));
        for (let i = 0; i < snaps.length; i += step) { const x = L + W * snaps[i] / p.hist; if (x > L + W * old / p.hist) g.fillRect(x, 14, 1, 22); }
      }
      g.fillStyle = '#f97316'; g.fillRect(L + W * (head - tail) / p.hist, 14, Math.max(2, W * tail / p.hist), 22);
      g.fillStyle = '#94a3b8';
      g.fillText('rev 0', L, 11); const ht = 'head ' + sim.fmt(head); g.fillText(ht, L + W * head / p.hist - g.measureText(ht).width, 11);
      if (old) { g.fillStyle = '#e9d5ff'; g.fillText('history chunks (GCS)', L + 4, 29); }
      // zoom band
      const win = Math.max(200, K ? Math.min(Math.ceil(K * 2.2), p.hist) : Math.min(p.hist, 3000));
      const z0 = Math.max(0, head - win), zx = (rev) => L + W * (rev - z0) / (head - z0 || 1);
      g.strokeStyle = '#475569'; g.beginPath(); g.moveTo(L + W * z0 / p.hist, 36); g.lineTo(L, 52); g.moveTo(L + W * head / p.hist, 36); g.lineTo(R, 52); g.stroke();
      g.fillStyle = '#1e293b'; g.fillRect(L, 54, W, 22);
      g.fillStyle = '#334155';
      const cells = Math.min(head - z0, 400);
      for (let i = 0; i < cells; i++) g.fillRect(L + (W * i) / cells + 0.5, 56, Math.max(0.5, W / cells - 1), 18);
      g.fillStyle = '#f97316'; g.fillRect(zx(head - tail), 56, Math.max(2, zx(head) - zx(head - tail)), 18);
      g.fillStyle = '#60a5fa';
      snaps.forEach((rv) => { if (rv >= z0) g.fillRect(zx(rv) - 1, 52, 3, 26); });
      g.fillStyle = '#94a3b8';
      g.fillText(`zoom: last ${sim.fmt(head - z0)} revs`, L, 90);
      const tt = lastOpen ? (tail ? `tail = ${sim.fmt(tail)} ops ≈ ${sim.fmtBytes(tail * OP_B)} to scan + replay` : 'tail = 0 (idle snapshot at head)') : 'press "Open doc"';
      g.fillText(tt, R - g.measureText(tt).width, 90);
    }

    function showSteps(o) {
      stepTimers.forEach(clearTimeout); stepTimers = [];
      const items = [
        ['metadata + pointer', o.meta, 'sharded SQL'],
        ['snapshot GET', o.snap, o.hit ? 'cache hit' : 'GCS miss'],
        ['tail scan', o.scan, sim.fmt(o.tail) + ' rows'],
        ['replay ops', o.replay, 'apply on model'],
        ['ship + render', o.ship, 'browser'],
      ];
      $('#so-osteps').innerHTML = items.map((it, i) => `<div class="so-step" data-i="${i}"><b>${sim.fmtMs(it[1])}</b>${it[0]} <span class="muted">· ${it[2]}</span></div>`).join('') +
        `<div class="so-step" data-i="5"><b>${sim.fmtMs(o.total)}</b>total ${o.total > 1500 ? '<span class="so-badge r">over p99 budget</span>' : o.total > 500 ? '<span class="so-badge y">over p50 target</span>' : '<span class="so-badge g">fast</span>'}</div>`;
      const els = root.querySelectorAll('#so-osteps .so-step');
      els.forEach((el, i) => stepTimers.push(setTimeout(() => { els.forEach((e, j) => { e.classList.toggle('on', j === i); e.classList.toggle('done', j < i); }); }, i * 220)));
    }

    function update() {
      const p = P();
      $('#so-cache-v').textContent = Math.round(p.hit * 100) + '%';
      const cur = simulate(p, 7);
      set('so-o-p50', sim.fmtMs(cur.p50), cur.p50 > 500 ? 'bad' : cur.p50 > 300 ? 'warn' : 'good');
      set('so-o-p99', sim.fmtMs(cur.p99), cur.p99 > 1500 ? 'bad' : cur.p99 > 1000 ? 'warn' : 'good');
      set('so-o-tail', sim.fmt(Math.round(cur.tail)) + ' ops', cur.tail > 3000 ? 'bad' : cur.tail > 800 ? 'warn' : 'good');
      const a = amp(p, p.K);
      set('so-o-amp', a.toFixed(a < 10 ? 2 : 0) + '×', a > 8 ? 'bad' : a > 4 ? 'warn' : 'good');
      const sweep = KS.map((K) => simulate(Object.assign({}, p, { K }), 7));
      const cap = Math.max(1600, Math.min(6000, Math.max(...sweep.map((x) => x.p99)) * 1.05));
      sim.lineChart($('#so-ochart'), {
        series: [
          { name: 'p50', color: '#22c55e', data: sweep.map((x) => Math.min(x.p50, cap)) },
          { name: 'p99', color: '#f97316', data: sweep.map((x) => Math.min(x.p99, cap)) },
          { name: '', color: '#475569', data: KS.map(() => 500) },
          { name: '', color: '#7f1d1d', data: KS.map(() => 1500) },
        ],
        yMax: cap, xLabel: KL.join(' · '), fmtY: (v) => Math.round(v) + 'ms',
      });
      sim.lineChart($('#so-obytes'), {
        series: [
          { name: 'op rows', color: '#94a3b8', data: KS.map(() => 1000 * OP_B) },
          { name: 'snapshots', color: '#60a5fa', data: KS.map((K) => (K ? (1000 / K) * p.model * 1024 : 0) + (p.idle ? 0.15 * 1000 * OP_B : 0)) },
        ],
        xLabel: KL.join(' · '), fmtY: (v) => sim.fmtBytes(v),
      });
      if (lastOpen) { lastOpen.head = Math.min(lastOpen.head, p.hist); }
      drawStrip();
      updateCompaction();
    }

    function openDoc() {
      const p = P(), r = sim.rng((Date.now() & 0xffff) + 1);
      const head = p.hist;
      const tail = Math.min(head, sampleTail(p, r));
      const o = openCost(p, tail, r);
      lastOpen = { head, tail };
      drawStrip();
      showSteps(o);
    }

    function updateCompaction() {
      const p = P();
      const old = Math.floor(p.hist * 2 / 3), hot = p.hist - old;
      const rows = compacted ? hot : p.hist;
      set('so-c-rows', sim.fmt(rows), compacted ? 'good' : null);
      set('so-c-hot', sim.fmtBytes(rows * OP_B * 3), compacted ? 'good' : 'warn');
      const groups = Math.max(1, Math.round(old / 100));
      const chunkObjs = Math.max(1, Math.ceil(old / 5000));
      set('so-c-cold', compacted ? sim.fmtBytes((old * OP_B) / 6) : '0', compacted ? 'good' : null);
      set('so-c-hist', compacted ? sim.fmt(hot + groups) : sim.fmt(p.hist), compacted ? 'good' : null);
      $('#so-cnote').innerHTML = compacted
        ? `Ops older than 30 days (${sim.fmt(old)} ops) were grouped into <b>${sim.fmt(groups)} "author × 5-min" entries</b>, written as ${chunkObjs} <code>history_chunks</code> objects (zstd, ~6× smaller), the pointer rows inserted, <b>then</b> the Bigtable rows deleted. Hot replicated bytes dropped ${sim.pct(old / p.hist, 0)}; the version-history UI still works, at human granularity.`
        : `Doc is 90 days old with ${sim.fmt(p.hist)} ops, all still hot in Bigtable (×3 zones). Each op is its own version-history point — far finer than anyone browses.`;
      drawStrip();
    }

    ['#so-k', '#so-idle', '#so-model', '#so-hist', '#so-cache'].forEach((q) => $(q).addEventListener(q === '#so-cache' ? 'input' : 'change', () => { lastOpen = null; update(); }));
    $('#so-open').addEventListener('click', openDoc);
    $('#so-compact').addEventListener('click', () => { compacted = true; updateCompaction(); });
    $('#so-uncompact').addEventListener('click', () => { compacted = false; updateCompaction(); });
    ctx.onCleanup(() => stepTimers.forEach(clearTimeout));
    update();
    openDoc();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 2: durability                                                   */
  /* ------------------------------------------------------------------ */
  function labDurability(root, ctx) {
    const $ = (q) => root.querySelector(q);
    const set = statSetter(root);
    const log = sim.logger($('#so-dlog'), { max: 120 });
    const ROWS = [['client', 'client (un-acked buffer)'], ['mem', 'owner memory (A)'], ['wal', 'owner disk / replica A'], ['zb', 'log replica zone B'], ['zc', 'log replica zone C'], ['pr', 'paired region']];
    const LAT = { mem: '≈ 0.1 ms', fsync: '≈ 2 ms', quorum: '≈ 5 ms', region: '≈ 80 ms' };
    let ops, t, seq, timer = null, down, stats, dead;

    function reset() {
      ops = []; t = 0; seq = 0; down = 0; dead = {};
      stats = { acked: 0, lost: 0, resent: 0 };
      log.clear();
      log.log(`Mode: <b>${$('#so-dmode').selectedOptions[0].textContent}</b>. One op per tick (slow motion). Ack when the policy is satisfied.`, 'info');
      render();
    }
    // when does each copy appear (ticks after the op is received), per mode
    function plan(mode, r) {
      const p = { mem: 0 };
      if (mode === 'mem') { p.wal = 4 - (t % 4) + 0; p.zb = p.wal + 3; p.zc = p.wal + 4; p.pr = p.wal + 7; }
      else if (mode === 'fsync') { p.wal = 1; p.zb = 4 + (r() < 0.5 ? 1 : 0); p.zc = 5; p.pr = 8; }
      else { p.wal = 1; p.zb = 1; p.zc = 2; p.pr = mode === 'region' ? 3 : 7; }
      return p;
    }
    function ackReady(mode, o) {
      const h = o.have;
      if (mode === 'mem') return h.mem;
      if (mode === 'fsync') return h.wal;
      const q = (h.wal ? 1 : 0) + (h.zb ? 1 : 0) + (h.zc ? 1 : 0);
      return mode === 'quorum' ? q >= 2 : q >= 2 && h.pr;
    }
    function tick() {
      const mode = $('#so-dmode').value;
      const r = sim.rng(t * 7919 + 3);
      t++;
      if (down > 0) {
        down--;
        if (down === 0) {
          dead = {};
          const pending = ops.filter((o) => !o.acked && !o.lost && o.state !== 'resent');
          pending.forEach((o) => { o.state = 'resent'; });
          if (pending.length) log.log(`New owner up (epoch +1). Clients resend <b>${pending.length}</b> un-acked ops; ${pending.filter((o) => o.survived).length} already in the log → deduped by <code>(client_id, client_seq)</code>, the rest re-committed.`, 'ok');
          pending.forEach((o) => { o.have = { client: false, mem: true, wal: true, zb: true, zc: true, pr: true }; o.acked = true; o.reacked = true; });
        }
        render();
        return;
      }
      seq++;
      ops.push({ seq, born: t, plan: plan(mode, r), have: { client: true, mem: false, wal: false, zb: false, zc: false, pr: false }, acked: false, lost: false });
      ops.forEach((o) => {
        if (o.lost || o.state === 'resent') return;
        Object.entries(o.plan).forEach(([k, d]) => { if (t - o.born >= d && !dead[k]) o.have[k] = true; });
        if (!o.acked && ackReady(mode, o)) { o.acked = true; o.have.client = false; stats.acked++; }
      });
      if (ops.length > 60) ops.splice(0, ops.length - 60);
      render();
    }
    function crash(kind) {
      if (!ops.length) { log.log('Start the stream first.', 'warn'); return; }
      const killed = kind === 'proc' ? ['mem'] : kind === 'node' ? ['mem', 'wal'] : ['mem', 'wal', 'zb', 'zc'];
      const label = kind === 'proc' ? 'owner process crashed (memory gone, disk fine)' : kind === 'node' ? 'owner machine + local disk in zone A lost' : 'whole region lost (zones A, B, C)';
      let lostNow = 0, unacked = 0;
      ops.forEach((o) => {
        if (o.lost || o.state === 'resent') return;
        killed.forEach((k) => { if (o.have[k]) { o.have[k] = false; o.deadCopy = o.deadCopy || {}; o.deadCopy[k] = true; } });
        o.plan = {};                                               // in-flight copies died with their source
        const survives = o.have.wal || o.have.zb || o.have.zc || o.have.pr;
        o.survived = survives;
        if (o.acked && !survives) { o.lost = true; lostNow++; }
        if (!o.acked) unacked++;
      });
      killed.forEach((k) => { dead[k] = true; });
      stats.lost += lostNow; stats.resent += unacked;
      down = 3;
      log.log(`💥 ${label}.`, 'err');
      if (lostNow) log.log(`<b>${lostNow} ops the user saw as "Saved" no longer exist anywhere.</b> The client already dropped them. This is real data loss.`, 'err');
      else log.log(`Every acked op still has a durable copy. ${unacked} un-acked ops are still in client buffers → safe.`, 'ok');
      if (!timer) start();
      render();
    }
    function render() {
      const mode = $('#so-dmode').value;
      const view = ops.slice(-24);
      let html = '';
      ROWS.forEach(([k, lab]) => {
        html += `<div class="so-rl" title="${lab}">${lab}</div>`;
        for (let i = 0; i < 24; i++) {
          const o = view[i];
          let cls = '', txt = '';
          if (o) {
            if (k === 'client') {
              if (o.lost) { cls = 'lost'; txt = '✗'; }
              else if (o.state === 'resent' || o.reacked) { cls = 'resent'; txt = '↻'; }
              else if (o.acked) { cls = 'acked'; txt = '✓'; }
              else cls = 'pend';
            } else if (o.have[k]) cls = o.lost ? 'lost' : 'have';
            else if (o.deadCopy && o.deadCopy[k]) cls = 'dead';
            else if (o.lost) cls = '';
          }
          html += `<div class="so-cell ${cls}">${txt}</div>`;
        }
      });
      $('#so-dgrid').innerHTML = html;
      set('so-d-lat', LAT[mode], mode === 'region' ? 'warn' : 'good');
      set('so-d-acked', sim.fmt(stats.acked));
      set('so-d-lost', String(stats.lost), stats.lost ? 'bad' : 'good');
      set('so-d-resent', String(stats.resent), stats.resent ? 'good' : null);
    }
    function start() { if (!timer) timer = setInterval(tick, 260); }
    function stop() { if (timer) { clearInterval(timer); timer = null; } }
    ctx.onCleanup(stop);
    $('#so-dstart').addEventListener('click', start);
    $('#so-dstop').addEventListener('click', stop);
    $('#so-dreset').addEventListener('click', () => { stop(); reset(); });
    $('#so-dmode').addEventListener('change', () => { reset(); });
    $('#so-cproc').addEventListener('click', () => crash('proc'));
    $('#so-cnode').addEventListener('click', () => crash('node'));
    $('#so-cregion').addEventListener('click', () => crash('region'));
    reset();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 3: partition sizing                                             */
  /* ------------------------------------------------------------------ */
  function labPartitions(root) {
    const $ = (q) => root.querySelector(q);
    const set = statSetter(root);
    const DOCS = ['7f3a91c2', '0b6e44d1', 'c4d2e870', '3a9f5b17'];
    const INFO = {
      'bt-docrev': { rf: 1, cap: 10000, hot: false, scan: ['1 contiguous range ✓', 'good'], note: 'Random <code>doc_id</code> prefix spreads writes over all tablets; zero-padded rev keeps one doc\'s ops contiguous and in numeric order. Bigtable splits tablets automatically as ranges grow.' },
      'bt-unpadded': { rf: 1, cap: 10000, hot: false, scan: ['✗ wrong order ("#10" < "#9")', 'bad'], note: 'Load is fine, but lexicographic order ≠ numeric order: <code>#10000</code> sorts before <code>#9</code>, so "rev &gt; snapshot_rev" is no longer one range scan. A correctness bug that only shows up once a doc passes rev 9, 99, 999…' },
      'bt-ts': { rf: 1, cap: 10000, hot: true, scan: ['✗ a doc\'s ops scattered over time', 'bad'], note: 'Every write goes to the tablet holding "now" — the classic monotonic-key hotspot. Adding nodes does nothing: one tablet serves all writes, and per-doc reads need a secondary index.' },
      'bt-onerow': { rf: 1, cap: 10000, hot: false, scan: ['reads the whole row (all history)', 'warn'], note: 'Writes spread fine, but a busy doc becomes one giant row (Bigtable: keep rows ≲ 100 MB, hard limit 256 MB) and every open reads it all. Bigtable wants <b>tall and narrow</b> tables for time-series-like data.' },
      'cs-doc': { rf: 3, cap: 20000, hot: false, scan: ['1 partition slice ✓', 'good'], note: 'Ordering and locality are perfect, but the partition grows forever with the doc. Past ~100 MB, compaction, repair, streaming and reads of that partition degrade — and they hurt every doc on those 3 replicas.' },
      'cs-bucket': { rf: 3, cap: 20000, hot: false, scan: ['1–2 partitions ✓', 'good'], note: '<code>bucket = rev / 10000</code> caps each partition at 10 K ops ≈ 1.2 MB. A tail read crossing a bucket boundary reads 2 partitions — still cheap. This is the DESIGN.md S3 Cassandra layout.' },
      'cs-day': { rf: 3, cap: 20000, hot: true, scan: ['✗ need to know each op\'s day', 'bad'], note: 'All of today\'s writes land on one partition (and its 3 replicas): a hotspot plus a partition the size of the day\'s whole op log.' },
    };
    function keys(k) {
      const d = DOCS;
      const pad = (n) => String(n).padStart(20, '0');
      switch (k) {
        case 'bt-docrev': return [`${d[1]}…#${pad(9)}`, `${d[1]}…#${pad(10)}`, `${d[1]}…#head`, `${d[3]}…#${pad(4212)}`, `${d[3]}…#${pad(4213)}`, `${d[3]}…#head`, `${d[0]}…#${pad(88)}`, `${d[2]}…#${pad(1)}`].sort().map((x) => [x, 'ok']);
        case 'bt-unpadded': return [[`${d[3]}…#10000`, 'warn'], [`${d[3]}…#10001`, 'warn'], [`${d[3]}…#4212`, 'ok'], [`${d[3]}…#4213`, 'ok'], [`${d[3]}…#9`, 'hot'], [`${d[3]}…#9999`, 'hot'], [`${d[3]}…#head`, 'ok'], ['   ↑ "rev > 4212" is not a contiguous range', 'hot']];
        case 'bt-ts': return [['1730203200001#' + d[0], 'ok'], ['1730203200002#' + d[2], 'ok'], ['…', 'ok'], ['1730289599998#' + d[1], 'hot'], ['1730289599999#' + d[3], 'hot'], ['1730289600000#' + d[0], 'hot'], ['   ↑ every new write lands here (last tablet)', 'hot']];
        case 'bt-onerow': return [[`${d[3]}  o:1 o:2 o:3 … o:999998 o:999999 o:1000000`, 'hot'], [`${d[1]}  o:1 … o:57`, 'ok'], ['   ↑ one row per doc, one column per op: rows grow without bound', 'hot']];
        case 'cs-doc': return [[`partition ${d[3]}:  rev 1 … rev 1,000,000`, 'hot'], [`partition ${d[1]}:  rev 1 … rev 57`, 'ok'], ['   ↑ partition size ∝ doc lifetime', 'hot']];
        case 'cs-bucket': return [[`partition (${d[3]}, 0):    rev 0 … 9,999`, 'ok'], [`partition (${d[3]}, 1):    rev 10,000 … 19,999`, 'ok'], ['…', 'ok'], [`partition (${d[3]}, 99):   rev 990,000 … 999,999`, 'ok'], [`partition (${d[1]}, 0):    rev 0 … 57`, 'ok']];
        case 'cs-day': return [['partition (2026-10-28): every op from every doc yesterday', 'warn'], ['partition (2026-10-29): every op from every doc today', 'hot'], ['   ↑ all current writes on one replica set', 'hot']];
      }
      return [];
    }
    function update() {
      const k = $('#so-pkey').value, W = +$('#so-pstage').value, hotOps = +$('#so-phot').value, N = +$('#so-pnodes').value;
      $('#so-pnodes-v').textContent = N;
      const inf = INFO[k], r = sim.rng(5);
      const per = (W * inf.rf) / N;
      const loads = Array.from({ length: 16 }, () => per * (1 + 0.16 * (r() - 0.5)));
      if (inf.hot) { loads.fill(k === 'cs-day' ? 0 : per * 0.02); loads[11] = W; if (k === 'cs-day') { loads[4] = W; loads[13] = W; } }
      sim.barChart($('#so-pbars'), {
        labels: loads.map((_, i) => 'n' + (i + 1)),
        values: loads,
        colors: loads.map((v) => (v > inf.cap ? '#ef4444' : v > inf.cap * 0.6 ? '#eab308' : '#22c55e')),
        yMax: Math.max(inf.cap * 1.3, Math.min(Math.max(...loads), inf.cap * 6) * 1.05),
        fmt: (v) => sim.fmt(v, 0),
      });
      const hotRatio = Math.max(...loads) / inf.cap;
      set('so-p-hot', hotRatio > 20 ? `${sim.fmt(hotRatio, 0)}× 🔥` : hotRatio.toFixed(2) + '×', hotRatio > 1 ? 'bad' : hotRatio > 0.6 ? 'warn' : 'good');
      set('so-p-need', inf.hot ? '∞ — more nodes don\'t help' : sim.fmt(Math.ceil((W * inf.rf) / (inf.cap * 0.6)), 0), inf.hot ? 'bad' : Math.ceil((W * inf.rf) / (inf.cap * 0.6)) > N ? 'warn' : 'good');
      let size, tone;
      if (k === 'bt-docrev' || k === 'bt-unpadded') { size = `${OP_B} B rows · doc range ${sim.fmtBytes(hotOps * OP_B)}`; tone = 'good'; }
      else if (k === 'cs-bucket') { size = sim.fmtBytes(Math.min(hotOps, 10000) * OP_B) + ' / partition'; tone = 'good'; }
      else if (k === 'bt-ts' || k === 'cs-day') { size = sim.fmtBytes(W * 0.35 * 86400 * OP_B) + ' / day'; tone = 'bad'; }
      else { const b = hotOps * OP_B; size = sim.fmtBytes(b) + (k === 'bt-onerow' ? ' row' : ' partition'); tone = b > (k === 'bt-onerow' ? 256e6 : 100e6) ? 'bad' : b > 50e6 ? 'warn' : 'good'; }
      set('so-p-size', size, tone);
      set('so-p-scan', inf.scan[0], inf.scan[1]);
      $('#so-pkeys').innerHTML = '<div class="muted">sorted storage order (sample):</div>' + keys(k).map(([x, c2]) => `<div class="${c2}">${x}</div>`).join('');
      const need = Math.ceil((W * inf.rf) / (inf.cap * 0.6));
      $('#so-pnote').innerHTML = inf.note + (inf.hot ? '' : ` <br>At ${sim.fmt(W)} op msgs/s${inf.rf > 1 ? ' × RF 3' : ''} you need ≈ <b>${sim.fmt(need, 0)} nodes</b> at 60 % (${N >= need ? 'you have enough' : 'add nodes — or batch a doc\'s ops per RPC'}).`);
    }
    ['#so-pkey', '#so-pstage', '#so-phot'].forEach((q) => $(q).addEventListener('change', update));
    $('#so-pnodes').addEventListener('input', update);
    update();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 4: outbox → Kafka                                               */
  /* ------------------------------------------------------------------ */
  function labOutbox(root, ctx) {
    const $ = (q) => root.querySelector(q);
    const set = statSetter(root);
    const log = sim.logger($('#so-olog'), { max: 120 });
    const NP = 6, T = 5000;
    let c = { commit: 0, lost: 0, dup: 0 };
    let lag, hist, timer = null, burst = 0, hot = false, alive, pause = 0, tsec = 0;

    function resetStream() { lag = new Array(NP).fill(0); hist = []; burst = 0; hot = false; pause = 0; tsec = 0; alive = +$('#so-ocons').value; renderStream(); }
    function crashOnce(r) {
      const mode = $('#so-omode').value;
      c.commit++;
      if (mode === 'dual') { c.lost++; return 'DB commit ✓ → process dies before <code>producer.send()</code> → <b>event lost</b>. Search, notifications and "Recent" never hear about this change.'; }
      c.dup++;
      return mode === 'outbox'
        ? 'DB commit ✓ (doc row + outbox row, one txn) → relay sent to Kafka ✓ → relay dies before saving its offset → restarts and <b>re-sends</b> → consumer sees a duplicate, ignores it (<code>rev</code> ≤ indexed version).'
        : 'DB commit ✓ → CDC connector published ✓ → dies before committing its WAL position → resumes from last offset → <b>duplicate</b>, deduped by <code>(doc_id, rev)</code>.';
    }
    function renderTxn() {
      set('so-o-commit', sim.fmt(c.commit));
      set('so-o-lost', String(c.lost), c.lost ? 'bad' : 'good');
      set('so-o-dup', String(c.dup), c.dup ? 'warn' : null);
      set('so-o-match', c.commit === 0 ? '—' : c.lost ? `NO — ${c.lost} stale` : 'yes ✓', c.commit === 0 ? null : c.lost ? 'bad' : 'good');
    }
    $('#so-ocrash').addEventListener('click', () => { log.log('💥 ' + crashOnce(), $('#so-omode').value === 'dual' ? 'err' : 'warn'); renderTxn(); });
    $('#so-o100').addEventListener('click', () => {
      const r = sim.rng(c.commit + 99), mode = $('#so-omode').value;
      let l = 0, d = 0;
      for (let i = 0; i < 1000; i++) {
        c.commit++;
        if (r() < 0.02) { if (mode === 'dual') { c.lost++; l++; } else { c.dup++; d++; } }
      }
      log.log(`1,000 commits, 2 % hit a crash in the gap → <b>${l} lost</b>, ${d} duplicates.`, l ? 'err' : 'ok');
      renderTxn();
    });
    $('#so-omode').addEventListener('change', () => { c = { commit: 0, lost: 0, dup: 0 }; renderTxn(); log.log('Mode → ' + $('#so-omode').selectedOptions[0].textContent, 'info'); });

    function assignment() {
      const a = Array.from({ length: NP }, () => -1);
      if (alive > 0) for (let p = 0; p < NP; p++) a[p] = p % alive;
      return a;
    }
    function step() {
      tsec++;
      const rate = +$('#so-orate').value * (burst > 0 ? 3 : 1);
      if (burst > 0) { burst--; if (!burst) log.log('Burst over — consumers drain the backlog.', 'info'); }
      const shares = Array.from({ length: NP }, (_, p) => (hot ? 0.6 / NP + (p === 2 ? 0.4 : 0) : 1 / NP));
      const prod = shares.map((s) => rate * s);
      prod.forEach((v, p) => { lag[p] += v; });
      const a = assignment();
      if (pause > 0) { pause--; if (!pause) log.log(`Rebalance done: ${alive} consumers now own ${NP} partitions.`, 'ok'); }
      else {
        for (let ci = 0; ci < Math.min(alive, NP); ci++) {
          const mine = a.map((x, p) => (x === ci ? p : -1)).filter((p) => p >= 0);
          let budget = T;
          let need = mine.filter((p) => lag[p] > 0);
          while (budget > 1 && need.length) {
            const each = budget / need.length;
            need.forEach((p) => { const take = Math.min(each, lag[p]); lag[p] -= take; budget -= take; });
            need = need.filter((p) => lag[p] > 0.5);
          }
        }
      }
      hist.push({ max: Math.max(...lag), sum: lag.reduce((x, y) => x + y, 0) });
      if (hist.length > 120) hist.shift();
      renderStream(prod, a);
    }
    function renderStream(prod, a) {
      prod = prod || new Array(NP).fill(+$('#so-orate').value / NP);
      a = a || assignment();
      const rate = +$('#so-orate').value;
      $('#so-orate-v').textContent = sim.fmt(rate, 0) + '/s';
      const perPartCap = (p) => { if (a[p] < 0 || pause > 0) return 0; const n = a.filter((x) => x === a[p]).length; return T / n; };
      $('#so-oparts').innerHTML = lag.map((l, p) => {
        const secs = l / Math.max(1, prod[p]);
        const cls = secs > 30 ? 'bad' : secs > 5 ? 'warn' : '';
        return `<div class="so-part ${cls}">p${p}${p === 2 && hot ? ' 🔥' : ''}<br>lag ${sim.fmt(l, 0)}<br><span class="muted">${a[p] >= 0 ? 'consumer ' + (a[p] + 1) : 'unassigned'}</span>
          <div class="bar"><i style="width:${Math.min(100, (secs / 60) * 100)}%"></i></div></div>`;
      }).join('');
      const maxSecs = Math.max(...lag.map((l, p) => l / Math.max(1, prod[p])));
      set('so-o-lag', maxSecs < 1 ? '< 1 s' : maxSecs.toFixed(0) + ' s', maxSecs > 30 ? 'bad' : maxSecs > 5 ? 'warn' : 'good');
      set('so-o-fresh', '≈ ' + Math.round(30 + maxSecs) + ' s', maxSecs > 60 ? 'bad' : maxSecs > 10 ? 'warn' : 'good');
      const capTot = Math.min(alive, NP) * T;
      const hotNeed = hot ? rate * (0.6 / NP + 0.4) : rate / NP;
      set('so-o-cap', `${sim.fmt(capTot, 0)}/s vs ${sim.fmt(rate * (burst > 0 ? 3 : 1), 0)}/s`, capTot < rate * (burst > 0 ? 3 : 1) || hotNeed > T ? 'bad' : capTot < rate * 1.25 ? 'warn' : 'good');
      set('so-o-idle', String(Math.max(0, alive - NP)), alive > NP ? 'warn' : null);
      sim.lineChart($('#so-olagc'), {
        series: [
          { name: 'total lag (events)', color: '#f97316', data: hist.length ? hist.map((x) => x.sum) : [0, 0] },
          { name: 'worst partition', color: '#ef4444', data: hist.length ? hist.map((x) => x.max) : [0, 0] },
        ],
        xLabel: 'last 120 s', fmtY: (v) => sim.fmt(v, 0),
      });
    }
    function start() { if (!timer) { timer = setInterval(step, 200); log.log('Stream running: 1 tick = 1 s.', 'info'); } }
    ctx.onCleanup(() => { if (timer) clearInterval(timer); });
    $('#so-ostart').addEventListener('click', () => { if (timer) { clearInterval(timer); timer = null; $('#so-ostart').textContent = '▶ Run stream'; } else { start(); $('#so-ostart').textContent = '⏸ Pause'; } });
    $('#so-orate').addEventListener('input', () => renderStream());
    $('#so-ocons').addEventListener('change', () => { alive = +$('#so-ocons').value; pause = 3; log.log(`Consumer group resized to ${alive} → rebalance (3 s pause).` + (alive > NP ? ` ${alive - NP} consumers will sit idle: max parallelism = partitions.` : ''), alive > NP ? 'warn' : 'info'); renderStream(); });
    $('#so-oburst').addEventListener('click', () => { burst = 10; start(); $('#so-ostart').textContent = '⏸ Pause'; log.log('⚡ 3× burst for 10 s (e.g. a bulk import / mass ACL change).', 'warn'); });
    $('#so-ohot').addEventListener('click', () => { hot = !hot; start(); $('#so-ostart').textContent = '⏸ Pause'; log.log(hot ? '🔥 One doc (key) now produces 40 % of events → all in partition p2. One partition = one consumer: more consumers can\'t help. Fix: coalesce per key at the producer (debounce).' : 'Hot doc cooled down.', hot ? 'warn' : 'ok'); });
    $('#so-okill').addEventListener('click', () => {
      if (alive <= 0) return;
      alive--; pause = 10; start(); $('#so-ostart').textContent = '⏸ Pause';
      log.log(`☠ Consumer killed → session timeout + eager rebalance: <b>nobody consumes for ~10 s</b>, then ${alive} consumer(s) share ${NP} partitions.`, 'err');
    });
    renderTxn();
    resetStream();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 5: blob upload via signed URLs                                  */
  /* ------------------------------------------------------------------ */
  function labBlobs(root, ctx) {
    const $ = (q) => root.querySelector(q);
    const set = statSetter(root);
    const log = sim.logger($('#so-blog'), { max: 60 });
    const LANES = ['Browser', 'API', 'blobs DB', 'GCS', 'Finalizer', 'Collab', 'CDN'];
    const X = (i) => 62 + i * 122;
    const SIZE = 2.3;
    const SIGNED = [
      { f: 0, t: 1, l: 'POST /blobs {mime, 2.3 MB, sha256}', s: 'requesting' },
      { f: 1, t: 2, l: 'INSERT blobs … status=pending', s: 'pending' },
      { f: 1, t: 0, l: '{blob_id, PUT URL · V4 · 15 min}', s: 'pending' },
      { f: 0, t: 5, l: 'op: insert image {blob_id} (placeholder)', s: 'pending' },
      { f: 0, t: 3, l: 'PUT 2.3 MB direct (signed)', s: 'uploaded', big: true },
      { f: 3, t: 4, l: 'OBJECT_FINALIZE (Pub/Sub)', s: 'uploaded' },
      { f: 4, t: 2, l: 'verify sha · scan · thumbs → ready', s: 'ready' },
      { f: 4, t: 5, l: 'blob.ready (outbox→Kafka) → swap placeholder', s: 'ready' },
      { f: 0, t: 1, l: 'GET /blobs/{id}?w=800 → authz(doc ACL)', s: 'ready' },
      { f: 1, t: 0, l: '302 → CDN URL signed 5 min', s: 'ready' },
      { f: 0, t: 6, l: 'GET thumb (CDN miss → GCS once)', s: 'ready' },
    ];
    const PROXY = [
      { f: 0, t: 1, l: 'POST 2.3 MB through API (multipart)', s: 'uploading', big: true, bad: true },
      { f: 1, t: 3, l: 'API streams 2.3 MB to GCS', s: 'uploading', big: true, bad: true },
      { f: 1, t: 2, l: 'INSERT blobs … status=ready', s: 'ready' },
      { f: 0, t: 5, l: 'op: insert image {blob_id}', s: 'ready' },
      { f: 0, t: 1, l: 'GET /blobs/{id}', s: 'ready' },
      { f: 1, t: 3, l: 'API reads 2.3 MB from GCS', s: 'ready', big: true, bad: true },
      { f: 1, t: 0, l: 'API streams 2.3 MB to browser', s: 'ready', big: true, bad: true },
    ];
    let steps, idx, timer = null, dedupMB = 0, status = '—';

    function reset() {
      steps = ($('#so-bmode').value === 'signed' ? SIGNED : PROXY).map((x) => Object.assign({}, x));
      idx = 0; status = '—'; stopPlay();
      $('#so-bnote').innerHTML = $('#so-bmode').value === 'signed'
        ? 'The API only issues a URL and writes a row; bytes go browser → GCS and GCS/CDN → browser. The doc op carries a <code>blob_id</code>, never bytes.'
        : 'Every byte crosses the API tier twice (upload and every read): NIC bandwidth, memory buffers and long-lived connections from slow mobile uploads.';
      draw(); stats();
    }
    function draw() {
      const svg = $('#so-bseq');
      const n = steps.length;
      const H = Math.max(430, 70 + n * 33);
      svg.setAttribute('viewBox', `0 0 860 ${H}`);
      let out = '';
      LANES.forEach((ln, i) => {
        out += `<line x1="${X(i)}" y1="34" x2="${X(i)}" y2="${H - 8}" stroke="#334155" stroke-dasharray="3 4"/>`;
        out += `<rect x="${X(i) - 50}" y="8" width="100" height="22" rx="6" fill="#0f172a" stroke="#475569"/><text x="${X(i)}" y="23" fill="#cbd5e1" font-size="11.5" text-anchor="middle">${ln}</text>`;
      });
      out += '<defs><marker id="so-ah" markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#94a3b8"/></marker></defs>';
      steps.forEach((s, k) => {
        if (k >= idx) return;
        const y = 54 + k * 33;
        const cur = k === idx - 1;
        const col = s.err ? '#ef4444' : s.bad ? '#f97316' : s.ok ? '#a78bfa' : cur ? '#60a5fa' : '#22c55e';
        const x1 = X(s.f), x2 = X(s.t);
        out += `<line x1="${x1}" y1="${y}" x2="${x2 + (x2 > x1 ? -4 : 4)}" y2="${y}" stroke="${col}" stroke-width="${s.big ? 4 : cur ? 2.5 : 1.6}" marker-end="url(#so-ah)" opacity="${cur ? 1 : 0.85}"/>`;
        const mx = (x1 + x2) / 2;
        out += `<text x="${mx}" y="${y - 5}" fill="${cur ? '#e2e8f0' : '#94a3b8'}" font-size="10.5" text-anchor="middle">${k + 1}. ${s.l}</text>`;
      });
      svg.innerHTML = out;
    }
    function stats() {
      const mode = $('#so-bmode').value, rate = +$('#so-brate').value;
      $('#so-brate-v').textContent = sim.fmt(rate, 0) + '/s';
      set('so-b-status', status, status === 'ready' ? 'good' : status === 'expired' || status === 'garbage' ? 'bad' : status === '—' ? null : 'warn');
      if (mode === 'signed') {
        set('so-b-api', '0 B/s', 'good');
        set('so-b-srv', '< 1', 'good');
      } else {
        const gbps = (rate * SIZE * 8) / 1000 * 2;           // upload in + out to GCS
        const conc = rate * 20;                                // ~20 s avg upload on mobile
        const srv = Math.ceil(Math.max(gbps / 5, conc / 5000));
        set('so-b-api', sim.fmt(gbps, 1) + ' Gbps', 'bad');
        set('so-b-srv', String(srv), 'bad');
        $('#so-bnote').innerHTML = `Every byte crosses the API tier twice (upload, and again on every uncached read). At ${sim.fmt(rate, 0)} uploads/s × ${SIZE} MB that is <b>${sim.fmt(gbps, 1)} Gbps</b> in+out, and with ~20 s mobile uploads ≈ <b>${sim.fmt(conc, 0)} uploads held open</b> at once — ${srv} servers doing nothing but shovelling bytes, and every deploy kills in-flight uploads.`;
      }
      set('so-b-dedup', dedupMB ? dedupMB.toFixed(1) + ' MB' : '0', dedupMB ? 'good' : null);
    }
    function next() {
      if (idx >= steps.length) { stopPlay(); return false; }
      const s = steps[idx++];
      status = s.s;
      log.log(`${idx}. ${LANES[s.f]} → ${LANES[s.t]}: ${s.l}`, s.err ? 'err' : s.bad ? 'warn' : s.ok ? 'ok' : 'info');
      draw(); stats();
      return true;
    }
    function play() { stopPlay(); timer = setInterval(() => { if (!next()) stopPlay(); }, 650); }
    function stopPlay() { if (timer) { clearInterval(timer); timer = null; } }
    function inject(extra, note) {
      if ($('#so-bmode').value !== 'signed') { $('#so-bmode').value = 'signed'; }
      reset();
      steps = steps.slice(0, extra.at).concat(extra.steps);
      $('#so-bnote').innerHTML = note;
      while (idx < extra.at) next();
      play();
    }
    $('#so-bnext').addEventListener('click', next);
    $('#so-bplay').addEventListener('click', play);
    $('#so-breset').addEventListener('click', reset);
    $('#so-bmode').addEventListener('change', reset);
    $('#so-brate').addEventListener('input', stats);
    $('#so-bexpire').addEventListener('click', () => inject({ at: 4, steps: [
      { f: 0, t: 3, l: 'PUT with URL issued 20 min ago', s: 'expired', err: true },
      { f: 3, t: 0, l: '400 ExpiredToken — signature window over', s: 'expired', err: true },
      { f: 0, t: 1, l: 'POST /blobs/{id}/url (re-authorized)', s: 'pending', ok: true },
      { f: 1, t: 0, l: 'fresh PUT URL · 15 min', s: 'pending', ok: true },
      { f: 0, t: 3, l: 'PUT 2.3 MB direct (signed)', s: 'uploaded', big: true },
      { f: 3, t: 4, l: 'OBJECT_FINALIZE', s: 'uploaded' },
      { f: 4, t: 2, l: 'verify · scan · thumbs → ready', s: 'ready' },
    ] }, 'A leaked or stale URL is useless after 15 min, and it only ever allowed <b>one PUT to one key with one content-type and size range</b>. The client asks the API for a new URL — which re-checks the user\'s ACL, so a user removed from the doc can\'t keep uploading.'));
    $('#so-babandon').addEventListener('click', () => inject({ at: 4, steps: [
      { f: 0, t: 3, l: 'PUT … 40% … tab closed', s: 'pending', err: true },
      { f: 3, t: 3, l: '(no object finalized — no notification)', s: 'pending' },
      { f: 2, t: 2, l: '24 h later: GC finds pending row, created_at < now − 24 h', s: 'garbage', ok: true },
      { f: 2, t: 3, l: 'delete partial object + row; op placeholder → "upload failed"', s: 'garbage', ok: true },
    ] }, 'Every upload starts as a <code>pending</code> row, so abandoned uploads are <b>findable</b>: a sweeper deletes pending rows older than 24 h and their objects; a bucket lifecycle rule on <code>uploads/</code> is the backstop. The doc op shows a "failed upload" placeholder the user can retry or delete.'));
    $('#so-bdedup').addEventListener('click', () => {
      inject({ at: 0, steps: [
        { f: 0, t: 1, l: 'POST /blobs {sha256: 9f2c…, 2.3 MB}', s: 'requesting' },
        { f: 1, t: 2, l: 'SELECT … WHERE org=? AND sha256=? AND status=ready', s: 'ready', ok: true },
        { f: 1, t: 0, l: '{blob_id: existing, dedup: true} — no upload', s: 'ready', ok: true },
        { f: 0, t: 5, l: 'op: insert image {blob_id} (renders instantly)', s: 'ready' },
      ] }, 'Content-addressed dedup by <code>sha256</code>, scoped to the <b>org</b> (cross-tenant dedup leaks "this file exists elsewhere"). The client hashes before upload; the server still verifies the hash at finalize so a client can\'t claim someone else\'s blob by lying about the hash — it must have uploaded the bytes once.');
      dedupMB += SIZE; stats();
    });
    ctx.onCleanup(stopPlay);
    reset();
  }

  /* ------------------------------------------------------------------ */
  /* Register                                                            */
  /* ------------------------------------------------------------------ */
  CA.register({
    id: 'storage-oplog-snapshots',
    section: 'journey',
    order: 80,
    title: 'Storage: Op Log, Snapshots, Durability & Change Streams',
    level: 'Expert',
    minutes: 50,
    labs: 5,
    tags: ['op log', 'snapshots', 'compaction', 'durability', 'quorum', 'Bigtable', 'Cassandra', 'row keys', 'outbox', 'CDC', 'Kafka', 'consumer lag', 'signed URLs', 'tiering'],
    summary: 'The op log as source of truth: snapshot + tail opens, write amplification, ack-after-durable, Bigtable/Cassandra key design, outbox → Kafka change streams, signed-URL blob uploads and 30-day tiering.',
    render(root, ctx) {
      root.innerHTML = [
        S.style(), S.intro(), S.dialogue(), S.oplog(), S.snapdetail(), S.durability(), S.schemas(), S.partitions(), S.stream(), S.blobs(), S.tiering(), S.stages(), S.scenarios(), S.hard(), S.quiz(), S.takeaways(),
      ].join('\n');
      labOplog(root, ctx);
      labDurability(root, ctx);
      labPartitions(root, ctx);
      labOutbox(root, ctx);
      labBlobs(root, ctx);
    },
  });
})();
