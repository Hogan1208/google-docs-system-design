(function () {
  const { c, sim } = CA;

  /* ------------------------------------------------------------------ */
  /* Styles (scoped)                                                     */
  /* ------------------------------------------------------------------ */
  const STYLE = `<style>
    .m-requirements-estimation .re-grid { display: grid; grid-template-columns: 1fr; gap: 10px; }
    .m-requirements-estimation .re-ctl { display: grid !important; grid-template-columns: 1fr 1fr; gap: 2px 22px; margin-top: 0; }
    @media (max-width: 900px) { .m-requirements-estimation .re-ctl { grid-template-columns: 1fr; } }
    .m-requirements-estimation .re-sl { display: grid; grid-template-columns: 170px 1fr 72px; gap: 8px; align-items: center; margin: 3px 0; font-size: 0.84em; }
    .m-requirements-estimation .re-sl input { width: 100%; }
    .m-requirements-estimation .re-sl .control-val { text-align: right; color: #93c5fd; }
    .m-requirements-estimation .re-presets { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0 10px; }
    .m-requirements-estimation .re-presets .btn.sel { outline: 2px solid var(--accent); background: #1e3a8a; }
    .m-requirements-estimation .re-out { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
    .m-requirements-estimation .re-tile { background: var(--bg2); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; }
    .m-requirements-estimation .re-tile b { display: block; font-family: var(--mono); font-size: 1.2em; color: #e2e8f0; }
    .m-requirements-estimation .re-tile span { font-size: 0.76em; color: var(--muted); }
    .m-requirements-estimation .re-tile.hot { border-color: #b45309; }
    .m-requirements-estimation .re-tile.crit { border-color: #b91c1c; }
    .m-requirements-estimation .re-deriv { font-family: var(--mono); font-size: 0.78em; background: #050913; border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; margin-top: 10px; line-height: 1.55; white-space: pre-wrap; color: #cbd5e1; }
    .m-requirements-estimation .re-deriv i { color: #64748b; font-style: normal; }
    .m-requirements-estimation .re-deriv em { color: #fbbf24; font-style: normal; }
    .m-requirements-estimation .re-impl { list-style: none; padding: 0; margin: 8px 0; }
    .m-requirements-estimation .re-impl li { padding: 6px 10px; margin: 5px 0; border-radius: 8px; border: 1px solid var(--border); font-size: 0.86em; background: var(--bg2); }
    .m-requirements-estimation .re-impl li.lvl-crit { border-color: #991b1b; background: #2c0d0d; }
    .m-requirements-estimation .re-impl li.lvl-warn { border-color: #854d0e; background: #2a2108; }
    .m-requirements-estimation .re-impl li.lvl-ok { border-color: #166534; background: #0b2a1c; }
    .m-requirements-estimation .re-meters { display: grid; grid-template-columns: 170px 1fr 90px; gap: 6px 10px; align-items: center; font-size: 0.8em; margin: 8px 0; }
    .m-requirements-estimation .re-meters .meter { height: 12px; position: relative; }
    .m-requirements-estimation .re-meters .meter > div { transition: width .25s; }
    .m-requirements-estimation .re-cmp td.ok { color: var(--good); } .m-requirements-estimation .re-cmp td.no { color: var(--warn); }
    .m-requirements-estimation .re-stage-badge { display: inline-block; font-family: var(--mono); font-weight: 800; padding: 2px 10px; border-radius: 6px; background: #1e3a8a; color: #dbeafe; }
    .m-requirements-estimation .re-q { display: grid; grid-template-columns: 1fr auto; gap: 6px 10px; align-items: center; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; margin: 6px 0; background: var(--bg2); }
    .m-requirements-estimation .re-q.ok { border-color: #166534; background: #0b2a1c; }
    .m-requirements-estimation .re-q.no { border-color: #991b1b; background: #2c0d0d; }
    .m-requirements-estimation .re-q .re-why { grid-column: 1 / -1; font-size: 0.85em; color: #cbd5e1; display: none; }
    .m-requirements-estimation .re-q.ok .re-why, .m-requirements-estimation .re-q.no .re-why, .m-requirements-estimation .re-q.shown .re-why { display: block; }
    .m-requirements-estimation .re-q .btn.sel { outline: 2px solid var(--accent); }
    .m-requirements-estimation .re-qbtns { display: flex; gap: 4px; flex-wrap: wrap; }
    .m-requirements-estimation .re-score { font-family: var(--mono); font-size: 1.05em; }
    .m-requirements-estimation .re-clock { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 6px; margin: 10px 0; }
    .m-requirements-estimation .re-clock div { padding: 8px; border-radius: 8px; background: var(--bg2); border: 1px solid var(--border); font-size: 0.84em; }
    .m-requirements-estimation .re-clock b { display: block; font-family: var(--mono); color: #93c5fd; }
    .m-requirements-estimation .re-unit { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 8px; margin: 10px 0; }
    .m-requirements-estimation .re-unit div { padding: 10px; border-radius: 10px; border: 1px solid var(--border); background: linear-gradient(180deg, #0f1d3a, var(--bg2)); text-align: center; }
    .m-requirements-estimation .re-unit b { display: block; font-size: 1.5em; font-family: var(--mono); color: #a5b4fc; }
    .m-requirements-estimation .re-unit span { font-size: 0.78em; color: var(--muted); }
    .m-requirements-estimation .re-pipe { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; margin: 10px 0; font-size: 0.84em; }
    .m-requirements-estimation .re-pipe .p { padding: 6px 10px; border-radius: 8px; background: var(--bg2); border: 1px solid var(--border); font-family: var(--mono); }
    .m-requirements-estimation .re-pipe .p b { color: #fbbf24; }
    .m-requirements-estimation .re-pipe .a { color: var(--dim); }
    .m-requirements-estimation #re-dchart { height: 230px; }
  </style>`;

  /* ------------------------------------------------------------------ */
  /* Canonical stage numbers (DESIGN.md)                                 */
  /* ------------------------------------------------------------------ */
  const CANON = {
    S0: { name: 'One server, "Save" button', mau: 100, dau: 50, E: 10, msgs: 2, opens: 1, docs: 1e3, log: 0 },
    S1: { name: 'Real-time collab on one box', mau: 1e4, dau: 3e3, E: 500, msgs: 1e3, opens: 50, docs: 1e5, log: 3.6e9 },
    S2: { name: 'Many collab servers, one owner per doc', mau: 1e6, dau: 2e5, E: 2e4, msgs: 3e4, opens: 3e3, docs: 2e7, log: 110e9 },
    S3: { name: 'Split storage by shape', mau: 2e7, dau: 5e6, E: 3e5, msgs: 4e5, opens: 4e4, docs: 5e8, log: 1.5e12 },
    S4: { name: 'Connections ≠ compute, hot docs, tiering', mau: 2e8, dau: 5e7, E: 3e6, msgs: 4e6, opens: 3e5, docs: 5e9, log: 15e12 },
    S5: { name: 'Global: home regions, cells, Spanner', mau: 1e9, dau: 2.5e8, E: 1.5e7, msgs: 1.5e7, opens: 1e6, docs: 2e10, log: 55e12 },
  };
  // Slider settings that reproduce each stage exactly (the assumptions behind the canonical table).
  const PRESETS = {
    S0: { mau: 100, dauPct: 50, concPct: 20, rt: false, autosave: 5, duty: 30, batch: 200, opB: 120, pa: 0.35, sess: 3, slen: 30, docsPer: 10, snapKB: 100, fan: 1.5 },
    S1: { mau: 1e4, dauPct: 30, concPct: 16.7, rt: true, autosave: 5, duty: 40, batch: 200, opB: 120, pa: 0.35, sess: 3, slen: 30, docsPer: 10, snapKB: 100, fan: 1.5 },
    S2: { mau: 1e6, dauPct: 20, concPct: 10, rt: true, autosave: 5, duty: 30, batch: 200, opB: 120, pa: 0.35, sess: 3, slen: 20, docsPer: 20, snapKB: 100, fan: 1.5 },
    S3: { mau: 2e7, dauPct: 25, concPct: 6, rt: true, autosave: 5, duty: 26.7, batch: 200, opB: 120, pa: 0.35, sess: 3, slen: 22.5, docsPer: 25, snapKB: 100, fan: 1.5 },
    S4: { mau: 2e8, dauPct: 25, concPct: 6, rt: true, autosave: 5, duty: 26.7, batch: 200, opB: 120, pa: 0.35, sess: 3, slen: 30, docsPer: 25, snapKB: 100, fan: 1.5 },
    S5: { mau: 1e9, dauPct: 25, concPct: 6, rt: true, autosave: 5, duty: 20, batch: 200, opB: 120, pa: 0.35, sess: 3, slen: 45, docsPer: 20, snapKB: 100, fan: 1.5 },
  };
  // Per-node capacity assumptions (say them out loud in the interview).
  const CAP = {
    otBoxMsgs: 5000,       // op msgs/s one collab server can sequence + durably commit + fan out
    otBoxSockets: 50000,   // sockets on a box that also runs OT engines
    gwSockets: 750000,     // sockets per dedicated edge/connection gateway (500K–1M)
    pgInserts: 10000,      // comfortable durable small inserts/s on one Postgres primary
    pgBytes: 5e12,         // practical single-primary data size before vacuum/backup pain
    wireB: 300,            // bytes on the wire per op message (JSON + WS frame + TLS)
    presB: 150,            // bytes per presence (cursor) message
    presPerEd: 1,          // presence msgs/s per concurrent editor after coalescing (cap 10/s)
  };

  /* Decimal formatters (DESIGN.md uses decimal units) */
  function fmtB(b) {
    if (!isFinite(b)) return '∞';
    const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
    let i = 0;
    while (Math.abs(b) >= 1000 && i < u.length - 1) { b /= 1000; i++; }
    return (b >= 100 || i === 0 ? Math.round(b) : b.toFixed(1)) + ' ' + u[i];
  }
  function fmtN(n) {
    if (n < 10) return (Math.round(n * 10) / 10).toString();
    if (n < 1000) return String(Math.round(n));
    return sim.fmt(n, n >= 1e3 && n < 1e4 ? 1 : n >= 1e6 && n < 1e7 ? 1 : 0).replace('.0', '');
  }
  function fmtBps(bytesPerSec) {
    const bits = bytesPerSec * 8;
    if (bits >= 1e12) return (bits / 1e12).toFixed(1) + ' Tbit/s';
    if (bits >= 1e9) return (bits / 1e9).toFixed(1) + ' Gbit/s';
    if (bits >= 1e6) return (bits / 1e6).toFixed(1) + ' Mbit/s';
    return (bits / 1e3).toFixed(1) + ' kbit/s';
  }

  /* ------------------------------------------------------------------ */
  /* The estimation model — every DESIGN.md number comes out of this     */
  /* ------------------------------------------------------------------ */
  function compute(p) {
    const r = {};
    r.dau = p.mau * p.dauPct / 100;
    r.E = r.dau * p.concPct / 100;                                   // peak concurrent editors
    r.perEd = p.rt ? (p.duty / 100) * (1000 / p.batch) : 1 / p.autosave; // msgs/s per editor at peak
    r.msgs = r.E * r.perEd;                                          // peak op msgs/s (or saves/s at S0)
    r.avg = r.msgs * p.pa;
    r.opsDay = r.avg * 86400;
    r.logDay = p.rt ? r.opsDay * p.opB : 0;                          // raw op-log growth/day
    r.logYear = r.logDay * 365;
    r.sockets = p.rt ? r.E * p.sess : 0;                             // open WebSockets (editors + viewers + idle tabs)
    r.opens = (r.E * p.sess) / p.slen;                               // Little's law: λ = L / W
    r.docs = p.mau * p.docsPer;
    r.snapBytes = r.docs * p.snapKB * 1000;
    r.snapReadBps = r.opens * p.snapKB * 1000;                      // if every open fetched a cold snapshot
    r.pres = p.rt ? r.E * CAP.presPerEd : 0;
    r.ingress = p.rt ? r.msgs * CAP.wireB + r.pres * CAP.presB : r.msgs * 30e3; // S0: whole-doc PUT (~30 KB text)
    r.egress = p.rt ? r.msgs * (1 + p.fan) * CAP.wireB + r.pres * p.fan * CAP.presB : 0;
    r.otBoxes = p.rt ? Math.max(1, Math.ceil(Math.max(r.msgs / CAP.otBoxMsgs, r.sockets / CAP.otBoxSockets) * 1.3)) : 1;
    r.gateways = Math.max(1, Math.ceil((r.sockets / CAP.gwSockets) * 1.5));
    r.stage = !p.rt ? 'S0' : r.msgs <= 5e3 ? 'S1' : r.msgs <= 1e5 ? 'S2' : r.msgs <= 1e6 ? 'S3' : r.msgs <= 8e6 ? 'S4' : 'S5';
    if (p.rt && r.E >= 8e6) r.stage = 'S5';
    return r;
  }

  /* ------------------------------------------------------------------ */
  /* Clarifying-questions drill data                                     */
  /* a: 'ask' = forks the design; 'assume' = state a default and move on; */
  /* 'skip' = out of scope / irrelevant for the architecture             */
  /* ------------------------------------------------------------------ */
  const QUESTIONS = [
    { t: 'How many people can edit one document at the same time?', a: 'ask', why: '<b>Forks the core algorithm.</b> "≤ 100 editors, more join as viewers" keeps a single central sequencer (Jupiter OT) per doc on one doc session server. "10 K simultaneous editors" would push you to sharded docs or CRDTs plus a broadcast tier.' },
    { t: 'Must an acknowledged edit survive losing a whole datacenter / region?', a: 'ask', why: '<b>Sets the durability contract and the ack latency.</b> In-region multi-zone quorum costs ~5–10 ms; synchronous cross-region commit adds ~60–100 ms to every ack. DESIGN default: never lose an ack in-region, RPO ≈ seconds for a full-region loss, RPO 0 as an enterprise opt-in.' },
    { t: 'Is offline editing required (edit on a plane, sync later)?', a: 'ask', why: '<b>Changes the client and the merge story.</b> Offline means a durable local op queue (IndexedDB), rebasing hours of divergent ops on reconnect, and rules for ACL changes / deletes while offline. Real-time-only lets you reject ops that are too far behind and force a reload.' },
    { t: 'Plain text or rich text (bold, headings, tables, images)?', a: 'ask', why: '<b>Changes the op format and the data model.</b> Rich text needs attributes on runs (<code>{"r":5,"a":{"b":true}}</code>), embedded objects (images as blob refs) and a richer transform function. Plain text is a toy.' },
    { t: 'What colour should each collaborator\'s cursor be?', a: 'skip', why: 'UI detail. It changes nothing in the architecture. Asking it signals you cannot tell design-forking questions from trivia.' },
    { t: 'Do we need version history with restore?', a: 'ask', why: '<b>Decides op-log retention.</b> History means you keep ops (or compacted history chunks) for the doc\'s life, not just since the last snapshot. That is the difference between ~1.5 TB/day you can delete and ~55 TB/day you must tier and compact.' },
    { t: 'Where are users? Any data-residency rules (e.g. EU docs stay in EU)?', a: 'ask', why: '<b>Forces multi-region placement.</b> Every doc gets a home region where its sequencer lives; edge gateways forward to it. Residency constrains home_region and replica placement (S5).' },
    { t: 'How fast must a collaborator see my keystroke?', a: 'ask', why: '<b>Rules out polling and cross-ocean round trips.</b> p50 &lt; 100 ms same region means persistent sockets and an in-memory sequencer close to the editors; p99 &lt; 300 ms cross-continent bounds where the home region can be.' },
    { t: 'Which browsers and versions must we support?', a: 'assume', why: 'Assume evergreen browsers with WebSocket support and a long-poll fallback for hostile proxies (BrowserChannel-style). Say the assumption in one sentence and move on.' },
    { t: 'Do users log in with SSO? How do we design the login page?', a: 'skip', why: 'Out of scope. Assume an existing identity service that issues tokens; we only validate them at the edge and on the socket.' },
    { t: 'Can permissions be per-paragraph, or only per document?', a: 'ask', why: '<b>Per-range ACLs break the model</b>: every op would need an authz check against moving ranges and OT must respect them. Doc-level roles (owner / editor / commenter / viewer) plus "suggesting" mode is what Docs does. Confirm and lock it.' },
    { t: 'Is full-text search over my documents required?', a: 'ask', why: '<b>Adds a pipeline</b>: change stream (outbox → Kafka) → indexer (debounced ~30 s per doc) → ACL-aware search. Without it there is no Kafka/Elasticsearch in the design at all.' },
    { t: 'How big can a document get?', a: 'assume', why: 'Assume the Docs-like limit of ~1.02 M characters per doc and a 30 KB text / ~100 KB rich-model average snapshot. It bounds memory per doc on the session server and doc-open cost — state it, do not debate it.' },
    { t: 'Should the PDF export be pixel-perfect with print layout?', a: 'skip', why: 'Layout engine internals are out of scope. Mention export as an async job (202 + job id) and move on.' },
    { t: 'How many users and how many concurrent editors at peak?', a: 'ask', why: '<b>Every capacity number flows from this.</b> Propose numbers yourself (e.g. 1 B MAU / 250 M DAU / 15 M concurrent editors at the global stage) and let the interviewer correct you.' },
    { t: 'Do comments and suggestions need to show up live too?', a: 'assume', why: 'Assume yes, delivered over the same socket as doc events — but stored outside the op log (comments table, anchors re-mapped through ops). Mention it, do not deep-dive unless asked.' },
  ];

  /* ------------------------------------------------------------------ */
  /* Code samples                                                        */
  /* ------------------------------------------------------------------ */
  const CODE_PY = `
# estimate.py — Google-Docs-like editor, said out loud. Every constant is an ASSUMPTION.
MAU            = 1e9        # S5: 1 B monthly users
DAU_PCT        = 0.25       # 250 M daily
CONC_PCT       = 0.06       # 6 % of DAU editing at the global peak minute -> 15 M
DUTY           = 0.20       # people type ~20-30 % of the time a doc is open
BATCH_MS       = 200        # client batches keystrokes into one op msg every ~200 ms
OP_BYTES       = 120        # stored op incl. metadata, compressed
AVG_TO_PEAK    = 0.35       # diurnal + weekly curve (see the lab below)
SESS_PER_ED    = 3          # open sessions per editor (own tab + viewers + idle tabs)
SESSION_S      = 45         # mean doc session length (Little's law W)
DOCS_PER_MAU   = 20

dau       = MAU * DAU_PCT                       # 250 M
editors   = dau * CONC_PCT                      # 15 M concurrent editors (peak)
per_ed    = DUTY * 1000 / BATCH_MS              # 1.0 op msg/s per editor
msgs_peak = editors * per_ed                    # 15 M op msgs/s
ops_day   = msgs_peak * AVG_TO_PEAK * 86_400    # 4.5e11 ops/day
log_day   = ops_day * OP_BYTES                  # ~54 TB/day raw op log
opens     = editors * SESS_PER_ED / SESSION_S   # 1 M doc opens/s  (lambda = L / W)
sockets   = editors * SESS_PER_ED               # 45 M WebSockets
docs      = MAU * DOCS_PER_MAU                  # 20 B docs

print(f"{editors:,.0f} editors, {msgs_peak:,.0f} msgs/s, {log_day/1e12:.1f} TB/day, "
      f"{opens:,.0f} opens/s, {sockets/1e6:.0f} M sockets, {docs/1e9:.0f} B docs")
`;

  const CODE_GO = `
// capacity.go — turn rates into node counts. Headroom covers zone loss + deploys + spikes.
type Capacity struct {
    OTMsgsPerBox   float64 // 5_000  op msgs/s sequenced + durably committed + fanned out
    SocketsPerBox  float64 // 50_000 when the same box runs OT engines (S1–S3)
    SocketsPerGW   float64 // 750_000 on a dedicated epoll gateway (S4+)
    Headroom       float64 // 1.3 for OT boxes, 1.5 for gateways
}

func CollabServers(msgsPerSec, sockets float64, c Capacity) int {
    byCPU := msgsPerSec / c.OTMsgsPerBox
    byConn := sockets / c.SocketsPerBox
    return int(math.Ceil(math.Max(byCPU, byConn) * c.Headroom))
}

// S2: 30K msgs/s, 60K sockets  -> max(6, 1.2) * 1.3 = 8 collab servers  (DESIGN: N = 8)
// S4: 4M msgs/s,  9M sockets   -> 1,040 OT boxes if sockets lived there too: 9M/50K = 180 by
//     connections alone, so split: ~18 gateways (9M / 750K * 1.5) + session servers sized by CPU only.
`;

  const CODE_LITTLE = `
Little's law:  L = λ × W         (things in the system = arrival rate × time each stays)

Doc opens/s   λ = open sessions / mean session length
              S1:  500 editors × 3 sessions / 30 s   =    50 opens/s
              S2:  20 K × 3 / 20 s                   =   3 K opens/s
              S4:  3 M × 3 / 30 s                    = 300 K opens/s
              S5:  15 M × 3 / 45 s                   =   1 M opens/s

Ops in flight per doc = op msgs/s per doc × ack latency
              5 editors × 1.5/s × 0.1 s = 0.75  → each client has ≤ 1 op awaiting ack (Jupiter)

Sockets       = sessions in progress  (that's L itself) = editors × 3
`;

  const CODE_OPLOG = `
OP-LOG GROWTH  =  peak msgs/s × (avg/peak 0.35) × 86,400 s × 120 B

  S1      1 K/s  →      30 M ops/day  →  3.6 GB/day   → Postgres is fine for years
  S2     30 K/s  →     907 M ops/day  →  109 GB/day   → ~40 TB/yr on one primary: vacuum + backup pain
  S3    400 K/s  →    12.1 B ops/day  →  1.45 TB/day  → wide-column store (Bigtable), row key doc_id#rev
  S4      4 M/s  →     121 B ops/day  →  14.5 TB/day  → tier: 30 days hot, then history chunks in GCS
  S5     15 M/s  →     454 B ops/day  →  54 TB/day    → compaction is mandatory, not optional

SNAPSHOTS      =  docs × ~100 KB rich model (compressed objects in GCS, pointer rows in SQL)
  S2  20 M docs  →  2 TB      S3  500 M  →  50 TB      S5  20 B  →  2 PB (+ history chunks)

WHY COMPACTION WINS: 1 op ≈ 1–5 chars typed but costs 120 B; a 30 KB doc typed from scratch
  ≈ 30 K chars / ~3 chars per op ≈ 10 K ops ≈ 1.2 MB of op log → 40× the snapshot size.
`;

  function slider(id, label, min, max, step, val) {
    return `<div class="re-sl"><label for="${id}">${label}</label><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}"/><span class="control-val" id="${id}-v"></span></div>`;
  }

  /* ------------------------------------------------------------------ */
  /* HTML part 1: framing, conversation, clarifying questions            */
  /* ------------------------------------------------------------------ */
  function htmlIntro() {
    return `
<h2>Why the first ten minutes decide your level</h2>
<p>"Design Google Docs" sounds like one feature. It is really <b>four systems</b>: a real-time sequencer, a durable op log,
a sharing/permissions service and a document store. The opening minutes decide which of those you go deep on — and the
numbers you write down decide <i>how</i>.</p>
${c.steps([
  { title: 'Scope: P0 / P1 / out of scope', html: 'Five to eight functional bullets. Say what you will <b>not</b> build (Sheets, layout engine, billing).' },
  { title: 'Non-functional targets as numbers', html: '"Fast" is junior. "Local echo 0 ms, ack p99 &lt; 200 ms, collaborator sees it p50 &lt; 100 ms, an acked op is never lost" is staff.' },
  { title: 'A capacity sheet that forces decisions', html: 'Concurrent editors, op msgs/s, op-log bytes/day, doc opens/s, sockets. Then point at each number and say what it rules out.' },
])}
<div class="re-clock">
  <div><b>0–4 min</b>Clarify: editors per doc, offline, history, durability, regions.</div>
  <div><b>4–8 min</b>Functional + non-functional, consistency per data type.</div>
  <div><b>8–13 min</b>Estimates → "so we can't…" implications.</div>
  <div><b>13–20 min</b>API + protocol + op format (<a href="#/api-data-model">next module</a>).</div>
  <div><b>20–30 min</b>Life of a keystroke (<a href="#/high-level-architecture">module 3</a>).</div>
  <div><b>30–55 min</b>Deep dives: OT, owner-per-doc, op log, scale.</div>
</div>
${c.callout('key', 'The staff rule', 'Every requirement and every number must <b>change a decision</b>. If it changes nothing ("how many fonts?"), skip it.')}

<h2>The opening conversation</h2>
${c.dialogue([
  { who: 'i', text: 'Design Google Docs.' },
  { who: 'bad', text: '"We\'ll have a load balancer, app servers, and a database. When the user types we save the document." <span class="muted">(boxes in minute one; "save the document" = last-writer-wins)</span>' },
  { who: 'good', text: 'The weak answer has already chosen whole-document saves — which silently destroys concurrent edits. No question was asked that could have caught it.' },
  { who: 'c', text: 'Before boxes: the hard part is <b>real-time co-editing</b>. Three questions fork the design. How many people edit one doc at once? Must an acknowledged edit survive a datacenter loss? Is offline editing in scope? My defaults: ≤ 100 simultaneous editors per doc with more joining as viewers, an acked op is never lost, and offline is a P1.' },
  { who: 'i', text: 'Those defaults are fine. Why does the editor count matter so much?' },
  { who: 'c', text: 'Because with ≤ 100 editors I can give each doc <b>one central sequencer</b> — one server owns the doc, assigns gap-free revision numbers and transforms concurrent ops (Jupiter-style OT). That is simple and strongly ordered. At 10 K editors per doc one box can\'t sequence or fan out alone, and I\'d look at CRDTs or a broadcast tier. So the limit buys us a simpler core.' },
  { who: 'good', text: 'One answer turned into an architectural decision (central sequencer per doc) <i>and</i> named its breaking point.' },
  { who: 'i', text: 'Latency targets?' },
  { who: 'c', text: 'Typing must feel local: <b>0 ms local echo</b> — ops apply on the client first. The server acks p99 &lt; 200 ms in-region. A collaborator sees my keystroke p50 &lt; 100 ms in the same region, p99 &lt; 300 ms across continents. And we only ack after a durable, replicated write.' },
  { who: 'i', text: 'Consistency? Is everything strongly consistent?' },
  { who: 'c', text: 'Per data type. <b>Doc content</b>: one total order per doc, all replicas converge — strong per doc, nothing global. <b>Presence/cursors</b>: ephemeral, lossy, never in the op log. <b>ACLs</b>: a revoke must take effect quickly — no new-enemy problem. <b>Search and "Recent" lists</b>: eventual, seconds of lag is fine.' },
  { who: 'i', text: 'OK. Numbers.' },
  { who: 'note', text: '~4 minutes in: scope, a per-doc editor limit that justifies central OT, four latency/durability targets, and a consistency map. Next: estimation (below).' },
], 'Opening: "Design Google Docs"')}

<h2>Clarifying questions that fork the design</h2>
<p>Ask the questions whose answers <b>change the architecture</b>. Propose a default for each. Skip trivia.</p>
${c.table(['Question', 'Default you propose', 'What it changes'], [
  ['Editors per doc at once?', '≤ 100 editors; extra join as viewers; hot docs 10 K+ viewers', 'Central sequencer per doc (OT) vs CRDT / broadcast tier'],
  ['Durability of an acked edit?', 'Never lost in-region; RPO ≈ seconds on region loss', 'Ack after multi-zone quorum write; async cross-region copy'],
  ['Offline editing?', 'P1: yes, with limits', 'Local op queue, long rebases, conflict rules'],
  ['Rich text? Images?', 'Yes: runs + attributes; images as blobs', 'Op format with attributes, blob store + CDN'],
  ['Version history?', 'Yes: named versions + restore', 'Op-log retention, history chunks, compaction'],
  ['Regions / residency?', 'Global; EU docs stay in EU', 'Home region per doc, edge gateways, cells'],
  ['Search?', 'Yes, over docs you can access', 'Outbox → Kafka → indexer, ACL-aware queries'],
  ['Scale?', '1 B MAU / 250 M DAU at the end state', 'Every capacity number (lab below)'],
])}
${c.lab('Clarifying-questions drill', 'For each question, decide: <b>Ask</b> (the answer forks the design), <b>Assume</b> (state a default and move on) or <b>Skip</b> (irrelevant / out of scope). You get the reason instantly. Aim for 14+/16.', `
<div class="row" style="margin-bottom:6px">
  <span class="re-score" id="re-qscore">0 / ${QUESTIONS.length} answered · 0 correct</span>
  <button class="btn btn-sm" id="re-qreveal">Reveal all</button>
  <button class="btn btn-sm btn-ghost" id="re-qreset">Reset</button>
</div>
<div id="re-qlist"></div>
`)}
`;
  }

  /* ------------------------------------------------------------------ */
  /* HTML part 2: requirements, NFRs, consistency                       */
  /* ------------------------------------------------------------------ */
  function htmlReqs() {
    return `
<h2>Functional requirements (prioritised)</h2>
${c.table(['Priority', 'Requirement', 'Hidden requirement it implies'], [
  ['<span class="pill pill-hit">P0</span>', 'Create / open / rename / delete (trash) a doc', 'Doc metadata store; soft delete 30 days'],
  ['<span class="pill pill-hit">P0</span>', 'Real-time co-editing, sub-second propagation', 'Persistent socket, central sequencer, op log, revisions'],
  ['<span class="pill pill-hit">P0</span>', 'Share with users / groups / domain / link; roles owner, editor, commenter, viewer', 'Authz check on open <i>and on every op</i>; live revocation'],
  ['<span class="pill pill-hit">P0</span>', 'Live cursors and selections (presence)', 'Ephemeral channel, coalesced to ≤ 10 updates/s/user, never stored'],
  ['<span class="pill pill-hit">P0</span>', '"Recent" and "Shared with me" lists', '<code>user_recent_docs</code> / <code>user_docs</code> index keyed by user'],
  ['<span class="pill pill-miss">P1</span>', 'Version history, named versions, restore', 'Keep ops / history chunks; restore = new ops, not a rewind'],
  ['<span class="pill pill-miss">P1</span>', 'Comments, suggestions, @mentions', 'Anchors that move with edits; notification pipeline'],
  ['<span class="pill pill-miss">P1</span>', 'Offline editing', 'IndexedDB op queue, rebase on reconnect'],
  ['<span class="pill pill-miss">P1</span>', 'Full-text search over accessible docs', 'Change stream → debounced indexer, ACL-aware'],
  ['<span class="pill pill-miss">P1</span>', 'Images / embeds; export PDF/DOCX', 'Blob store + CDN + signed URLs; async export workers'],
  ['<span class="pill">Out</span>', 'Sheets / Slides, layout engine, billing', 'Say it explicitly — it protects your time'],
])}

<h2>Non-functional requirements as numbers</h2>
<div class="re-unit">
  <div><b>0 ms</b><span>local echo of a keystroke (optimistic)</span></div>
  <div><b>&lt; 200 ms</b><span>server ack p99, in-region</span></div>
  <div><b>&lt; 100 ms</b><span>collaborator sees it, p50 same region</span></div>
  <div><b>&lt; 300 ms</b><span>p99 cross-continent</span></div>
  <div><b>0 lost</b><span>acked ops (ack after durable replicated write)</span></div>
  <div><b>99.99 %</b><span>editing availability; degrade to read-only / offline</span></div>
  <div><b>&lt; 500 ms</b><span>doc open p50 (p99 &lt; 1.5 s)</span></div>
  <div><b>1.02 M</b><span>chars per doc · ≤ 100 editors · 10 K+ viewers</span></div>
</div>
${c.table(['Target', 'Why this number', 'Design decision it forces'], [
  ['Local echo 0 ms', 'Any visible lag while typing feels broken', 'Optimistic local apply; server is authoritative only for order'],
  ['Ack p99 &lt; 200 ms', 'Client holds ≤ 1 op in flight (Jupiter); slow acks pile up a buffer', 'Sequencer in-memory near the editors; one quorum write per op batch'],
  ['Collaborator p50 &lt; 100 ms', 'Two people in one room must see each other "live"', 'Push over WebSocket, no polling; fan-out straight from the owner'],
  ['Never lose an acked op', 'Users trust "Saved to Drive"', 'Ack after durable multi-zone write; client keeps op until ack'],
  ['99.99 % editing', '~52 min/year of downtime budget', 'Owner failover with epochs; read-only &amp; offline-queue degradation'],
  ['Open p50 &lt; 500 ms', 'Clicking a link must feel instant', 'Snapshot + short op tail; warm owners; snapshot cache'],
])}

<h2>Consistency per data type</h2>
${c.table(['Data', 'Guarantee', 'Mechanism'], [
  ['Doc content (ops)', '<b>Total order per doc</b>; all clients converge', 'One owner assigns gap-free <code>rev</code>; OT transforms; fenced commit'],
  ['Op acknowledgement', '<b>Durable before ack</b>', 'Quorum write, then ack; idempotent retry via <code>client_id</code> + <code>client_seq</code>'],
  ['Presence / cursors', 'Best-effort, lossy, ephemeral', 'In-memory on the owner; TTL 30 s; coalesced'],
  ['Permissions (ACL)', 'Revocation visible quickly; no "new enemy"', 'Zanzibar-style check + zookies; push revoke to live sockets'],
  ['Doc metadata (title, owner)', 'Read-your-writes', 'Primary read for the writer; cache invalidate'],
  ['Recent / Shared-with-me', 'Eventual (seconds)', 'Async from change stream into <code>user_docs</code>'],
  ['Search index', 'Eventual (~30 s debounce)', 'Kafka → indexer → Elasticsearch'],
])}
`;
  }

  /* ------------------------------------------------------------------ */
  /* HTML part 3: unit facts, estimation, calculator lab                 */
  /* ------------------------------------------------------------------ */
  function htmlEstimate() {
    return `
<h2>Unit facts: where "1–1.5 op messages/s per editor" comes from</h2>
<p>Do not estimate keystrokes. Estimate <b>messages</b>. Clients batch keystrokes, and people mostly read.</p>
<div class="re-pipe">
  <span class="p">typing ≈ <b>5 chars/s</b></span><span class="a">→</span>
  <span class="p">batch every <b>200 ms</b> → 5 msgs/s while typing</span><span class="a">→</span>
  <span class="p">typing <b>30 %</b> of the time</span><span class="a">→</span>
  <span class="p">≈ <b>1.5 msgs/s</b> average, peak ≈ 3/s</span>
</div>
<div class="re-unit">
  <div><b>120 B</b><span>stored op (op + metadata, compressed)</span></div>
  <div><b>~300 B</b><span>op message on the wire (JSON + frame + TLS)</span></div>
  <div><b>30 KB</b><span>avg doc text · ~100 KB rich model snapshot</span></div>
  <div><b>90 %</b><span>sessions with a single editor · p99 doc ≤ 5 editors</span></div>
  <div><b>0.35</b><span>avg ÷ peak (diurnal + weekly curve)</span></div>
</div>
${c.callout('tip', 'Why batching is a requirement, not an optimisation', 'Without batching, 5 keystrokes/s = 5 msgs/s = 5 durable writes/s per editor. A 100–200 ms batch window costs nothing perceptible (local echo is 0 ms) and cuts server work 3–5×. It also means one op often carries several characters.')}

<h2>Back-of-the-envelope: the conversation</h2>
${c.dialogue([
  { who: 'i', text: 'How big is this at Google scale?' },
  { who: 'bad', text: '"1 billion users, each types 5 characters a second, so 5 billion writes per second." <span class="muted">(MAU treated as concurrent; keystrokes instead of batched messages; no peak/average)</span>' },
  { who: 'good', text: 'Off by ~300×, and it would justify an absurd design. Estimate <b>concurrency</b> and <b>messages</b>, not headline users.' },
  { who: 'c', text: 'I\'ll go 1 B MAU, 250 M DAU. At the global peak minute maybe <b>6 %</b> of daily users have a doc open and are editing — <b>15 M concurrent editors</b>. Clients batch every ~200 ms and people type ~20–30 % of the time, so ~1 message per second each: <b>~15 M op messages/s</b> at peak.' },
  { who: 'i', text: 'Storage?' },
  { who: 'c', text: 'Average is ~0.35 of peak, so ~5 M/s × 86,400 ≈ 450 B ops/day. At 120 B each that\'s <b>~55 TB/day of raw op log</b>. That kills "keep every op in a SQL table forever" — we need snapshots, compaction and tiering. Docs: 20 B × ~100 KB snapshots ≈ <b>2 PB</b>.' },
  { who: 'i', text: 'And reads?' },
  { who: 'c', text: 'Doc opens by Little\'s law: 15 M editors × ~3 open sessions each ÷ ~45 s average session ≈ <b>1 M opens/s</b>. If every open fetched a 100 KB snapshot from object storage that is 100 GB/s — so most opens must hit a <b>warm owner\'s in-memory doc</b> or a snapshot cache. And 45 M open sockets means sockets live on dedicated gateways, not on the OT servers.' },
  { who: 'good', text: 'Number → constraint → decision, three times in a row. That is the whole skill.' },
  { who: 'i', text: 'What\'s the single number that shapes the design most?' },
  { who: 'c', text: 'Honestly, the <b>per-doc</b> numbers, not the global ones: ≤ 100 editors and p99 ≤ 5 means a single doc\'s load always fits on one core. So we scale by spreading <i>docs</i> across servers — the global 15 M/s is just "how many servers", not a new algorithm.' },
], 'Estimation: the numbers that matter')}

<h2>Estimation step by step</h2>
${c.steps([
  { title: 'Users → concurrent editors', html: '1 B MAU × 25 % = 250 M DAU × 6 % at the peak minute = <b>15 M editors</b>.' },
  { title: 'Editors → op messages/s', html: '20 % typing × (1000 ÷ 200 ms) = 1 msg/s → <b>15 M msgs/s</b> peak.' },
  { title: 'Messages → op-log bytes/day', html: '15 M × 0.35 × 86,400 × 120 B ≈ <b>55 TB/day</b> raw (before compaction).' },
  { title: 'Sessions → doc opens/s (Little\'s law)', html: '15 M × 3 sessions ÷ 45 s ≈ <b>1 M opens/s</b>.' },
  { title: 'Sessions → sockets', html: '15 M × 3 = <b>45 M WebSockets</b> → ~90 gateways at 750 K each with 1.5× headroom.' },
  { title: 'Docs → snapshot storage', html: '1 B × 20 docs = <b>20 B docs</b> × 100 KB ≈ <b>2 PB</b> in object storage.' },
  { title: 'Bandwidth', html: 'Ingress ≈ 15 M × 300 B + presence ≈ <b>~54 Gbit/s</b>; egress with acks + fan-out ≈ 2× that.' },
])}
${c.code(CODE_PY, { lang: 'python', title: 'estimate.py — the same math, runnable' })}

<h2>Live lab: estimation calculator, stage by stage</h2>
${c.lab('Estimation calculator — derive every DESIGN.md number', 'Click a stage preset to load the assumptions behind S0–S5 and watch every canonical number fall out. Then drag any slider: the derivation, the "vs DESIGN.md" check, resource meters and the <b>what breaks</b> list update live.', `
<div class="re-presets" id="re-presets">
  <button class="btn btn-sm" data-stage="S0" id="re-p0">S0 · Save button</button>
  <button class="btn btn-sm" data-stage="S1" id="re-p1">S1 · one box</button>
  <button class="btn btn-sm" data-stage="S2" id="re-p2">S2 · N collab servers</button>
  <button class="btn btn-sm" data-stage="S3" id="re-p3">S3 · split storage</button>
  <button class="btn btn-sm" data-stage="S4" id="re-p4">S4 · gateways + tiering</button>
  <button class="btn btn-sm btn-primary" data-stage="S5" id="re-p5">S5 · global</button>
</div>
<div class="re-grid">
  <div class="controls re-ctl">
    ${slider('re-mau', 'MAU (log scale)', 2, 9.3, 0.01, 9)}
    ${slider('re-daupct', 'DAU ÷ MAU %', 5, 70, 1, 25)}
    ${slider('re-conc', 'Peak concurrent editors % of DAU', 0.5, 25, 0.1, 6)}
    <div class="re-sl"><label for="re-rt">Real-time ops (S1+)</label><input type="checkbox" id="re-rt" checked style="justify-self:start"/><span class="control-val" id="re-rt-v"></span></div>
    ${slider('re-duty', 'Typing duty cycle %', 5, 80, 0.1, 20)}
    ${slider('re-batch', 'Client batch window (ms)', 20, 1000, 10, 200)}
    ${slider('re-auto', 'S0 autosave every (s)', 1, 60, 1, 5)}
    ${slider('re-opb', 'Stored bytes per op', 40, 400, 10, 120)}
    ${slider('re-pa', 'Average ÷ peak', 0.15, 0.8, 0.01, 0.35)}
    ${slider('re-sess', 'Open sessions per editor', 1, 8, 0.5, 3)}
    ${slider('re-slen', 'Mean doc session (s)', 5, 300, 0.5, 45)}
    ${slider('re-docs', 'Docs per MAU', 1, 100, 1, 20)}
    ${slider('re-snap', 'Snapshot size (KB)', 10, 1000, 10, 100)}
    ${slider('re-fan', 'Avg recipients per op', 0, 20, 0.1, 1.5)}
  </div>
  <div>
    <div class="row" style="margin-bottom:8px">This looks like <span class="re-stage-badge" id="re-stage">S5</span> <span class="muted small" id="re-stage-name"></span></div>
    <div class="re-out" id="re-out"></div>
    <div class="re-deriv" id="re-deriv"></div>
  </div>
</div>
<h4>Resource pressure vs one box (log scale: full bar = 1000× one box)</h4>
<div class="re-meters" id="re-meters"></div>
<div class="grid-2">
  <div><h4>vs DESIGN.md (<span id="re-cmp-stage">S5</span>)</h4><div id="re-cmp"></div></div>
  <div><h4>What breaks / what it forces</h4><ul class="re-impl" id="re-impl"></ul></div>
</div>
${c.details('Capacity assumptions used by the calculator', `<ul>
<li>One collab server (OT + durable commit + fan-out): <b>${CAP.otBoxMsgs.toLocaleString()} op msgs/s</b> and <b>${CAP.otBoxSockets.toLocaleString()} sockets</b>; 1.3× headroom.</li>
<li>Dedicated edge gateway (S4+): <b>${CAP.gwSockets.toLocaleString()} sockets</b> (500 K–1 M); 1.5× headroom for zone loss + deploys.</li>
<li>One Postgres primary: ~<b>${CAP.pgInserts.toLocaleString()} durable small inserts/s</b> comfortably; ~5 TB before vacuum/backup/restore pain.</li>
<li>Wire: ~${CAP.wireB} B per op message, ~${CAP.presB} B per presence message, ~${CAP.presPerEd} presence msg/s per editor after coalescing.</li></ul>`)}
`)}
`;
  }

  /* ------------------------------------------------------------------ */
  /* HTML part 4: peaks, scale lens, numbers → decisions                 */
  /* ------------------------------------------------------------------ */
  function htmlScale() {
    const rows = Object.keys(CANON).map((k) => {
      const s = CANON[k];
      return [`<b>${k}</b> ${s.name}`, `${fmtN(s.mau)} / ${fmtN(s.dau)}`, fmtN(s.E), k === 'S0' ? '~2 saves/s' : fmtN(s.msgs), fmtN(s.opens), fmtN(s.docs), s.log ? '~' + fmtB(s.log) : '— (overwrite)'];
    });
    return `
<h2>Peaks: where the 0.35 average-to-peak comes from</h2>
<p>Storage is driven by the <b>average</b>; servers by the <b>peak</b>. The ratio comes from office hours, time zones and weekends.
Sum three regional work-day curves and you get it.</p>
${c.lab('Global diurnal curve → average ÷ peak', 'Each region follows an office-hours curve in its own time zone; weekends drop to a fraction. Move the regional mix and weekend level: watch the peak hour and the <b>avg ÷ peak</b> ratio. A single-region product is peakier (≈ 0.3); a perfectly global one flattens out (≈ 0.5).', `
<div class="controls">
  <label>Americas % <input type="range" id="re-am" min="0" max="100" step="1" value="55"/><span class="control-val" id="re-am-v"></span></label>
  <label>EMEA % <input type="range" id="re-em" min="0" max="100" step="1" value="30"/><span class="control-val" id="re-em-v"></span></label>
  <label>APAC % <span class="control-val" id="re-ap-v"></span></label>
  <label>Weekend level % <input type="range" id="re-wk" min="5" max="100" step="1" value="20"/><span class="control-val" id="re-wk-v"></span></label>
  <label>Office-hours width <input type="range" id="re-sh" min="0.5" max="1.6" step="0.05" value="0.8"/><span class="control-val" id="re-sh-v"></span></label>
  <button class="btn btn-sm" id="re-d-one">Single region</button>
  <button class="btn btn-sm" id="re-d-even">Evenly global</button>
  <button class="btn btn-sm btn-primary" id="re-d-def">Default mix</button>
</div>
<canvas id="re-dchart"></canvas>
<div class="small muted">Y axis: op msgs/s, scaled so the weekly peak = 15 M (S5). Yellow = global sum.</div>
<div id="re-dstats"></div>
`)}
${c.table(['Effect', 'Magnitude (assumption)', 'Mitigation'], [
  ['Monday 9 am in the biggest region', 'Peak hour ≈ 2.9× weekly average', 'Provision for it; predictive autoscaling'],
  ['Exam / deadline nights (education domains)', 'One tenant 5–10× its own average', 'Per-cell capacity; shard by doc, not by tenant'],
  ['Reconnect storm after a deploy or outage', 'Millions of sockets reconnect + resync in seconds', 'Jittered backoff, drain gateways slowly, resync from rev'],
  ['One viral doc (10 K+ viewers)', 'Fan-out × 10 K from one owner', 'Broadcast tier, viewers get batched ops (S4)'],
])}
${c.callout('danger', 'The mistake', 'Sizing collab servers from the <b>average</b> (5 M msgs/s at S5) instead of the peak (15 M/s). You would run at 300 % CPU every Monday morning.')}

<h2>Scale lens: the canonical numbers per stage</h2>
${c.table(['Stage', 'MAU / DAU', 'Concurrent editors', 'Op msgs/s (peak)', 'Doc opens/s', 'Docs stored', 'Op log / day'], rows)}
<p class="small muted">Each row is reproduced by the calculator presets above. Op-log growth ≈ peak × 0.35 × 86,400 s × 120 B.</p>

<h2>How the numbers drive the architecture</h2>
${c.table(['Number', 'Value', 'What it rules out', 'What it forces'], [
  ['Editors per doc', '≤ 100 (p99 ≤ 5)', 'Distributed consensus per keystroke', 'One owner per doc; in-memory sequencer; scale by spreading docs'],
  ['Op msgs/s', '30 K (S2) → 15 M (S5)', 'One Postgres primary for op log past S2', 'Bigtable op log keyed <code>doc_id#rev</code>; batched commits'],
  ['Op-log bytes/day', '110 GB (S2) → 55 TB (S5)', 'Keeping every op hot forever', 'Snapshots every 500 ops; 30-day hot tier; history chunks in GCS'],
  ['Doc opens/s', '3 K (S2) → 1 M (S5)', 'Replaying the full op log on open', 'Snapshot + tail; warm owner; snapshot cache'],
  ['Open sockets', '60 K (S2) → 45 M (S5)', 'Sockets on the same boxes as OT', 'Edge gateways (≈ 750 K sockets each) → doc session servers'],
  ['Presence msgs/s', '≈ editors × 1 (coalesced)', 'Storing cursors; per-keystroke cursor fan-out', 'Ephemeral presence, coalesced ≤ 10/s/user, piggybacked on ops'],
  ['Docs', '20 B', 'One metadata DB', 'Sharded SQL by <code>doc_id</code> → Spanner; <code>user_docs</code> by <code>user_id</code>'],
  ['Viewers on a hot doc', '10 K+', 'Owner pushing 10 K sockets per op', 'Broadcast/fan-out tier; batching per 50–100 ms for viewers'],
])}
${c.code(CODE_OPLOG, { lang: 'text', title: 'Op-log and snapshot worksheet' })}
${c.code(CODE_LITTLE, { lang: 'text', title: 'Little\'s law — opens, in-flight ops, sockets' })}
${c.code(CODE_GO, { lang: 'go', title: 'capacity.go — rates → node counts' })}
`;
  }

  /* ------------------------------------------------------------------ */
  /* HTML part 5: failure scenarios, hard questions, quiz, takeaways     */
  /* ------------------------------------------------------------------ */
  function htmlFailures() {
    return `
<h2>When requirements and estimates go wrong</h2>
${c.scenario({
  title: '"Save the whole document" — collaboration silently loses work',
  severity: 'critical',
  context: 'The requirement said "users can edit docs together". The team read it as "many users can open the same doc" and shipped S0: autosave PUTs the whole document every 5 s.',
  symptoms: ['Support tickets: "my paragraph disappeared"', 'No errors anywhere — every request returns 200', 'Worse with more editors; invisible in single-user tests'],
  rootCause: '<code>UPDATE documents SET content=$1</code> is last-writer-wins. Alice\'s save overwrites Bob\'s edits from the last 5 s. The requirement "concurrent edits must merge" was never written down as a number.',
  impact: 'Silent data loss — the worst failure class for a document product.',
  solutions: [
    { name: 'Optimistic version check', how: 'Add <code>WHERE version=$3</code>; on 0 rows, tell the user "someone else edited — reload".', code: { lang: 'sql', title: 'S0 optimistic lock', code: "UPDATE documents\n   SET content = $1, version = version + 1, updated_at = now()\n WHERE id = $2 AND version = $3;   -- 0 rows → conflict, reload" }, pros: ['One-line fix', 'No silent loss'], cons: ['Still not collaboration: the loser must redo work'], when: 'Single-editor products, wiki pages.' },
    { name: 'Ops + central sequencer (S1)', how: 'Send small ops, not documents. One server orders them (revisions) and transforms concurrent ones. Store an append-only op log + snapshots.', pros: ['Real merging', 'Edits from everyone survive'], cons: ['Stateful server; OT complexity'], when: 'Whenever "co-editing" is a P0.' },
  ],
  takeaway: 'Write the requirement as a property: "concurrent edits from N users all survive and converge within 100 ms". It rules out whole-doc saves in minute 2.',
})}
${c.scenario({
  title: 'Sized for keystrokes, not messages — or for the average, not the peak',
  severity: 'high',
  context: 'Capacity plan A: 5 keystrokes/s per user, no batching → 5× too many servers. Plan B (after a cost review): average load × 1.2 headroom → Monday 9 am melts the collab tier.',
  symptoms: ['Plan A: fleet at 15 % CPU, a huge bill', 'Plan B: ack p99 climbs from 80 ms to 4 s every Monday; clients show "Trying to connect…"', 'Op-log write queue grows; acks time out; clients resend → more load'],
  rootCause: 'Wrong unit (keystrokes vs batched messages) and wrong denominator (average vs peak). Retries amplify overload.',
  impact: 'Either wasted money or a weekly brown-out at the busiest hour.',
  solutions: [
    { name: 'Batch on the client', how: 'Coalesce keystrokes for ~100–200 ms into one op message; one op in flight per client (Jupiter).', pros: ['3–5× fewer messages and durable writes'], cons: ['Up to 200 ms extra propagation delay'], when: 'Always.' },
    { name: 'Provision peak × headroom', how: 'Capacity = peak msgs/s ÷ per-box capacity × 1.3; predictive scaling before 9 am per region.', pros: ['Predictable latency'], cons: ['Idle capacity at night (sell it to batch jobs)'], when: 'Stateful tiers that cannot scale in seconds.' },
    { name: 'Shed and degrade', how: 'On overload, widen client batch windows (200 → 500 ms), throttle presence first, then reject new opens before dropping existing sessions.', pros: ['Graceful'], cons: ['Slightly laggier collaboration'], when: 'Spikes beyond the plan.' },
  ],
  takeaway: 'Say "messages per second at peak, after batching" — every time.',
})}
${c.scenario({
  title: 'Forgot presence and fan-out: egress bigger than ingress',
  severity: 'medium',
  context: 'Estimates covered op messages only. In production, cursor moves are sent on every mouse move to every collaborator.',
  symptoms: ['Egress bandwidth 6× the estimate', 'Gateways CPU-bound on JSON encoding of cursor messages', 'Hot docs (lectures with 2 K viewers) cause owner servers to stall'],
  rootCause: 'Presence is the highest-frequency, lowest-value traffic. Fan-out multiplies every message by the number of recipients.',
  impact: 'Overloaded gateways delay real ops; costs blow up.',
  solutions: [
    { name: 'Coalesce presence', how: 'Send cursor at most 10×/s/user, only the latest; piggyback on op messages; drop when backlogged.', pros: ['10–50× less presence traffic'], cons: ['Cursors slightly jumpier'], when: 'Always.' },
    { name: 'Viewer tiers', how: 'Editors get every op; viewers get batched ops every 100 ms via a broadcast tier and no presence from other viewers.', pros: ['Bounded owner fan-out'], cons: ['Viewers ~100 ms behind'], when: 'Docs with &gt; 100 viewers (S4).' },
  ],
  takeaway: 'Estimate egress = messages × recipients, and count presence separately.',
})}
${c.scenario({
  title: 'Op log kept forever in Postgres',
  severity: 'high',
  context: 'At S2 the op log grows ~110 GB/day in one Postgres primary. Nobody wrote down retention.',
  symptoms: ['Table at 30 TB after 9 months', 'Autovacuum never finishes; index bloat; p99 insert latency → seconds', 'Restore from backup would take days → RTO requirement violated'],
  rootCause: 'Storage was estimated per day but never per year, and no retention/compaction requirement existed.',
  impact: 'Ack latency SLO breached; disaster recovery impossible within targets.',
  solutions: [
    { name: 'Snapshots + compaction', how: 'Snapshot every 500 ops or 60 s idle; ops older than the retention window collapse into history chunks.', pros: ['Bounded hot data'], cons: ['Version history becomes coarser past 30 days'], when: 'S2+.' },
    { name: 'Move op log to a wide-column store', how: 'Bigtable row key <code>{doc_id}#{rev:020d}</code>; head row with CheckAndMutate for fencing.', pros: ['Horizontal write scale'], cons: ['No joins; new operational skills'], when: 'S3, past ~10–30 K writes/s.' },
  ],
  takeaway: 'Always convert "per day" to "per year" and ask "what is the retention?"',
})}

<h2>Hard follow-up questions</h2>
${c.details('"Your 6 % concurrency is a guess. What if it is 2 % or 15 %?"', '<p>Say the sensitivity: op msgs/s scales linearly with it, so 2 %–15 % means 5 M–37 M msgs/s at S5. The <b>architecture does not change</b> — per-doc load is bounded by the editor limit, so we only change the number of session servers (~1 K–7 K). What <i>would</i> change the design is per-doc concurrency, not global concurrency. Estimate ranges, then show the design is robust across the range.</p>')}
${c.details('"Why is op-log growth based on 0.35 × peak, not peak?"', '<p>Bytes accumulate over the whole day, so you need the <b>daily average</b> rate. Servers must survive the <b>peak</b>. Using peak for storage overstates it ~3×; using average for servers under-provisions ~3×. The lab above derives 0.35 from three regional office-hour curves plus weekends.</p>')}
${c.details('"Your op is 120 B. A keystroke is 1 byte. Isn\'t that wasteful?"', '<p>Yes — ~40× amplification vs the final text. Metadata (doc_id, rev, author, client_id, client_seq, timestamp) dominates. Mitigations: batch more characters per op, delta-encode in the store, compress blocks (zstd ~3–5×), and <b>compact</b> old ops into snapshots/history chunks. The steady-state cost is the snapshot (~100 KB), not the op history.</p>')}
${c.details('"How many doc session servers at S5? Show me."', '<p>15 M msgs/s ÷ 5 K msgs/s per box × 1.3 ≈ <b>3,900 session servers</b> (spread over cells and regions). Sockets are separate: 45 M ÷ 750 K × 1.5 ≈ <b>90 gateways</b>. Then memory check: hot docs per server = active docs ÷ servers; ~10 M active docs ÷ 3.9 K ≈ 2.6 K docs × ~1 MB in-memory state ≈ 2.6 GB — fits.</p>')}
${c.details('"What is your doc-open budget and where does it go?"', '<p>p50 &lt; 500 ms: TLS + edge ~50 ms, authz check ~5 ms (cached), metadata ~5 ms, owner lookup ~2 ms, snapshot from warm owner memory ~1 ms or cold from GCS ~50–100 ms, tail of op log ~10 ms, transfer 100 KB ~20–80 ms, client render ~100 ms. Cold-owner opens (no one has the doc open) are the p99 case. See <a href="#/high-level-architecture">life of a doc open</a>.</p>')}
${c.details('"Why not just say 99.999 %?"', '<p>Five nines is ~5 min/year — less than one owner failover storm plus a deploy. Docs degrades instead: if the op log is unavailable, the client keeps editing offline and queues ops; if the owner is unreachable, the doc goes read-only briefly. So we promise 99.99 % for <i>editing</i> and much higher for <i>not losing acked work</i>. Different SLOs for different properties.</p>')}
${c.details('"What would make you re-estimate everything?"', '<p>Three answers change the shape: (1) 1 K+ <b>editors</b> per doc (sequencer per doc no longer fits), (2) RPO 0 across regions for everyone (+60–100 ms per ack), (3) "every keystroke must be kept forever at full fidelity" (no compaction → ~20 PB/yr op log). Name them so the interviewer knows you know where the cliffs are.</p>')}
`;
  }

  function htmlEnd() {
    return `
${c.quiz([
  { q: 'At S5 (250 M DAU, 6 % concurrent, 20 % typing, 200 ms batches), peak op messages/s ≈ ?', options: ['250 M/s', '15 M/s', '1.5 M/s', '75 M/s'], answer: 1, explain: '250 M × 6 % = 15 M editors × (0.2 × 5 msgs/s) = 15 M msgs/s.' },
  { q: 'Why does op-log growth use avg ÷ peak ≈ 0.35?', options: ['To add headroom', 'Bytes accumulate at the daily average rate, not the peak rate', 'Because ops are compressed by 65 %', 'Because only 35 % of users edit'], answer: 1, explain: 'Storage integrates the rate over the day; servers must survive the peak.' },
  { q: 'Which clarifying question most changes the core collaboration algorithm?', options: ['Which browsers?', 'Max simultaneous editors per doc', 'Cursor colours', 'PDF fidelity'], answer: 1, explain: '≤ 100 editors lets one server sequence each doc (Jupiter OT); 10 K editors would need a different approach.' },
  { q: 'Doc opens/s by Little\'s law at S4 (3 M editors × 3 sessions, 30 s sessions)?', options: ['3 M/s', '100 K/s', '300 K/s', '9 M/s'], answer: 2, explain: 'λ = L / W = 9 M ÷ 30 s = 300 K opens/s.' },
  { q: 'At S2, why is a single Postgres primary the next thing to break?', options: ['Doc opens', '30 K op inserts/s and ~110 GB/day of op log', 'User table size', 'Presence writes'], answer: 1, explain: 'Durable small inserts at 30 K/s plus ~40 TB/yr growth exceed one primary — the S3 fix is a wide-column op log.' },
  { q: 'Which statement about presence is correct?', options: ['Stored in the op log for history', 'Strongly consistent', 'Ephemeral, coalesced (≤ 10/s/user), never persisted', 'Sent through Kafka'], answer: 2, explain: 'Cursors are high-frequency, low-value, and only the latest matters.' },
  { q: 'When may the server ack an op?', options: ['On receipt', 'After the OT transform', 'After a durable, replicated write', 'After all collaborators received it'], answer: 2, explain: '"An acknowledged op is never lost" ⇒ ack only after a durable quorum write.' },
  { q: 'At S5, why do sockets move to dedicated edge gateways?', options: ['Gateways run OT faster', '45 M sockets at ~50 K/box would need ~900 boxes just for connections', 'WebSockets need Spanner', 'To store snapshots'], answer: 1, explain: 'Connections scale with sessions, compute with msgs/s — split them (S4).' },
])}
${c.takeaways([
  'Ask the questions that fork the design: editors per doc, durability of acks, offline, history, regions, search.',
  'Write NFRs as numbers: 0 ms echo, ack p99 &lt; 200 ms, collaborator p50 &lt; 100 ms, never lose an acked op, open p50 &lt; 500 ms.',
  'Estimate <b>batched messages at peak</b>, not keystrokes or users: editors × duty × (1000 ÷ batch ms).',
  'Storage uses the average (× 0.35), servers use the peak; op log = peak × 0.35 × 86,400 × 120 B.',
  'Little\'s law gives doc opens/s and sockets from sessions.',
  'Per-doc load is bounded (≤ 100 editors) — so we scale by spreading docs, and global numbers only set server counts.',
  'Every number must end in "…so we can\'t X, we must Y".',
])}
`;
  }

  /* ------------------------------------------------------------------ */
  /* Lab wiring                                                          */
  /* ------------------------------------------------------------------ */
  function wireDrill(root) {
    const list = root.querySelector('#re-qlist');
    const score = root.querySelector('#re-qscore');
    const labels = { ask: 'Ask', assume: 'Assume', skip: 'Skip' };
    const picked = {};
    list.innerHTML = QUESTIONS.map((q, i) => `<div class="re-q" data-qi="${i}">
      <div>${i + 1}. ${q.t}</div>
      <div class="re-qbtns">${['ask', 'assume', 'skip'].map((a) => `<button class="btn btn-xs" id="re-q${i}-${a}" data-qi="${i}" data-a="${a}">${labels[a]}</button>`).join('')}</div>
      <div class="re-why"><b>Answer: ${labels[q.a]}.</b> ${q.why}</div></div>`).join('');
    function refresh() {
      const n = Object.keys(picked).length;
      const ok = Object.keys(picked).filter((i) => picked[i] === QUESTIONS[i].a).length;
      score.textContent = `${n} / ${QUESTIONS.length} answered · ${ok} correct` + (n === QUESTIONS.length ? (ok >= 14 ? ' — staff-level scoping ✅' : ok >= 11 ? ' — solid, review the red ones' : ' — re-read the "what it changes" column') : '');
    }
    list.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-a]');
      if (!b) return;
      const i = +b.dataset.qi;
      picked[i] = b.dataset.a;
      const card = list.querySelector(`.re-q[data-qi="${i}"]`);
      card.querySelectorAll('button').forEach((x) => x.classList.toggle('sel', x === b));
      card.classList.remove('shown');
      card.classList.toggle('ok', picked[i] === QUESTIONS[i].a);
      card.classList.toggle('no', picked[i] !== QUESTIONS[i].a);
      refresh();
    });
    root.querySelector('#re-qreveal').addEventListener('click', () => {
      list.querySelectorAll('.re-q').forEach((card) => {
        const i = +card.dataset.qi;
        if (!picked[i]) card.classList.add('shown');
        card.querySelectorAll('button').forEach((x) => x.classList.toggle('sel', x.dataset.a === QUESTIONS[i].a && !picked[i] ? true : x.classList.contains('sel')));
      });
    });
    root.querySelector('#re-qreset').addEventListener('click', () => {
      Object.keys(picked).forEach((k) => delete picked[k]);
      list.querySelectorAll('.re-q').forEach((card) => {
        card.classList.remove('ok', 'no', 'shown');
        card.querySelectorAll('button').forEach((x) => x.classList.remove('sel'));
      });
      refresh();
    });
    refresh();
  }

  function wireCalc(root) {
    const $ = (s) => root.querySelector(s);
    const SL = [
      ['re-mau', 'mau', (v) => Math.pow(10, v), (x) => Math.log10(x), (x) => fmtN(x)],
      ['re-daupct', 'dauPct', Number, Number, (x) => x + ' %'],
      ['re-conc', 'concPct', Number, Number, (x) => x.toFixed(1) + ' %'],
      ['re-duty', 'duty', Number, Number, (x) => x.toFixed(1) + ' %'],
      ['re-batch', 'batch', Number, Number, (x) => x + ' ms'],
      ['re-auto', 'autosave', Number, Number, (x) => x + ' s'],
      ['re-opb', 'opB', Number, Number, (x) => x + ' B'],
      ['re-pa', 'pa', Number, Number, (x) => x.toFixed(2)],
      ['re-sess', 'sess', Number, Number, (x) => x.toFixed(1)],
      ['re-slen', 'slen', Number, Number, (x) => x + ' s'],
      ['re-docs', 'docsPer', Number, Number, (x) => x],
      ['re-snap', 'snapKB', Number, Number, (x) => x + ' KB'],
      ['re-fan', 'fan', Number, Number, (x) => x.toFixed(1)],
    ];
    let p = Object.assign({}, PRESETS.S5);
    let preset = 'S5';
    let modified = false;

    function syncSliders() {
      SL.forEach(([id, key, , toSl]) => { $('#' + id).value = toSl(p[key]); });
      $('#re-rt').checked = p.rt;
    }
    function labelsOnly() {
      SL.forEach(([id, key, , , show]) => { $('#' + id + '-v').textContent = show(p[key]); });
      $('#re-rt-v').textContent = p.rt ? 'ops' : 'saves';
      $('#re-duty').disabled = !p.rt; $('#re-batch').disabled = !p.rt; $('#re-auto').disabled = p.rt;
    }
    function setPreset(k) {
      p = Object.assign({}, PRESETS[k]);
      preset = k; modified = false;
      root.querySelectorAll('#re-presets .btn').forEach((b) => b.classList.toggle('sel', b.dataset.stage === k));
      syncSliders();
      update();
    }
    SL.forEach(([id, key, fromSl]) => {
      $('#' + id).addEventListener('input', (e) => { p[key] = fromSl(+e.target.value); modified = true; update(); });
    });
    $('#re-rt').addEventListener('change', (e) => { p.rt = e.target.checked; modified = true; update(); });
    root.querySelectorAll('#re-presets .btn').forEach((b) => b.addEventListener('click', () => setPreset(b.dataset.stage)));

    function tile(label, value, cls) { return `<div class="re-tile ${cls || ''}"><b>${value}</b><span>${label}</span></div>`; }
    function meter(label, val, cap, unitFmt) {
      const ratio = val / cap;
      const w = Math.max(0, Math.min(100, ((Math.log10(Math.max(ratio, 1e-3)) + 1) / 4) * 100));
      const col = ratio < 0.7 ? 'var(--good)' : ratio < 1 ? 'var(--warn)' : 'var(--bad)';
      return `<div>${label}</div><div class="meter"><div style="width:${w}%;background:${col}"></div></div><div class="mono" style="color:${col}">${ratio < 0.01 ? '&lt;1 %' : ratio < 1 ? Math.round(ratio * 100) + ' %' : '×' + fmtN(ratio)}</div>`;
    }

    function update() {
      labelsOnly();
      const r = compute(p);
      $('#re-stage').textContent = r.stage;
      $('#re-stage-name').textContent = CANON[r.stage].name;
      const unit = p.rt ? 'op msgs/s (peak)' : 'whole-doc saves/s (peak)';
      $('#re-out').innerHTML = [
        tile('DAU', fmtN(r.dau)),
        tile('concurrent editors (peak)', fmtN(r.E)),
        tile(unit, fmtN(r.msgs), r.msgs > CAP.pgInserts ? 'crit' : r.msgs > CAP.otBoxMsgs ? 'hot' : ''),
        tile('op log / day (raw)', p.rt ? fmtB(r.logDay) : '— overwrite', r.logDay * 365 > CAP.pgBytes ? 'hot' : ''),
        tile('op log / year', p.rt ? fmtB(r.logYear) : '—', r.logYear > 20 * CAP.pgBytes ? 'crit' : ''),
        tile('doc opens/s (peak)', fmtN(r.opens)),
        tile('open WebSockets', p.rt ? fmtN(r.sockets) : '0 (HTTP)', r.sockets > 2e6 ? 'crit' : r.sockets > CAP.otBoxSockets ? 'hot' : ''),
        tile('docs stored', fmtN(r.docs)),
        tile('snapshot storage', fmtB(r.snapBytes)),
        tile('ingress', fmtBps(r.ingress)),
        tile('egress (acks + fan-out)', p.rt ? fmtBps(r.egress) : '—'),
        tile(r.sockets > 2e6 ? 'session servers (OT)' : 'collab servers', fmtN(r.sockets > 2e6 ? Math.ceil((r.msgs / CAP.otBoxMsgs) * 1.3) : r.otBoxes)),
        tile('edge gateways (S4+ split)', p.rt ? fmtN(r.gateways) : '—'),
      ].join('');
      const L = [];
      L.push(`<i>DAU</i>       = ${fmtN(p.mau)} MAU × ${p.dauPct} %            = <em>${fmtN(r.dau)}</em>`);
      L.push(`<i>editors</i>   = ${fmtN(r.dau)} × ${p.concPct.toFixed(1)} % at peak         = <em>${fmtN(r.E)}</em>`);
      if (p.rt) {
        L.push(`<i>per editor</i>= ${p.duty.toFixed(1)} % typing × 1000/${p.batch} ms     = <em>${r.perEd.toFixed(2)} msgs/s</em>`);
        L.push(`<i>op msgs/s</i> = ${fmtN(r.E)} × ${r.perEd.toFixed(2)}                = <em>${fmtN(r.msgs)}</em> peak`);
        L.push(`<i>op log/day</i>= ${fmtN(r.msgs)} × ${p.pa} × 86,400 × ${p.opB} B = <em>${fmtB(r.logDay)}</em>`);
        L.push(`<i>sockets</i>   = ${fmtN(r.E)} × ${p.sess} sessions          = <em>${fmtN(r.sockets)}</em>`);
      } else {
        L.push(`<i>saves/s</i>   = ${fmtN(r.E)} editors ÷ autosave ${p.autosave} s     = <em>${fmtN(r.msgs)}</em> (whole doc each!)`);
      }
      L.push(`<i>opens/s</i>   = ${fmtN(r.E)} × ${p.sess} ÷ ${p.slen} s (Little)     = <em>${fmtN(r.opens)}</em>`);
      L.push(`<i>docs</i>      = ${fmtN(p.mau)} × ${p.docsPer} per MAU            = <em>${fmtN(r.docs)}</em> × ${p.snapKB} KB = <em>${fmtB(r.snapBytes)}</em>`);
      $('#re-deriv').innerHTML = L.join('\n');

      $('#re-meters').innerHTML = [
        meter('Op msgs/s vs one collab box', r.msgs, CAP.otBoxMsgs),
        meter('Op inserts vs one Postgres', p.rt ? r.msgs : r.msgs * 0.1, CAP.pgInserts),
        meter('Sockets vs one collab box', Math.max(r.sockets, 1), CAP.otBoxSockets),
        meter('Op log / year vs 5 TB primary', Math.max(r.logYear, 1), CAP.pgBytes),
        meter('Snapshots vs 5 TB primary', r.snapBytes, CAP.pgBytes),
        meter('Cold-open reads vs 10 Gbit NIC', r.snapReadBps, 1.25e9),
      ].join('');

      const cn = CANON[preset];
      const ok = (a, b) => (b === 0 ? a === 0 : Math.abs(a - b) / b <= 0.15);
      const rowsC = [
        ['DAU', r.dau, cn.dau], ['Concurrent editors', r.E, cn.E], [p.rt ? 'Op msgs/s' : 'Saves/s', r.msgs, cn.msgs],
        ['Doc opens/s', r.opens, cn.opens], ['Docs stored', r.docs, cn.docs], ['Op log / day', r.logDay, cn.log],
      ];
      $('#re-cmp-stage').textContent = preset + (modified ? ' · modified' : '');
      $('#re-cmp').innerHTML = `<div class="table-wrap"><table class="table re-cmp"><thead><tr><th>Metric</th><th>Your model</th><th>DESIGN.md</th><th></th></tr></thead><tbody>${rowsC.map(([n, a, b], i) => `<tr><td>${n}</td><td class="mono">${i === 5 ? (a ? fmtB(a) : '—') : fmtN(a)}</td><td class="mono">${i === 5 ? (b ? fmtB(b) : '—') : fmtN(b)}</td><td class="${ok(a, b) ? 'ok' : 'no'}">${ok(a, b) ? '✓' : '≠'}</td></tr>`).join('')}</tbody></table></div>`;

      const imp = [];
      const add = (lvl, t) => imp.push(`<li class="lvl-${lvl}">${t}</li>`);
      if (!p.rt) add(r.E > 1 ? 'crit' : 'warn', '<b>Whole-doc saves = last-writer-wins.</b> With ' + fmtN(r.E) + ' concurrent editors, overlapping saves clobber each other. Fix: ops + central sequencer (S1).');
      else {
        if (r.msgs <= CAP.otBoxMsgs && r.sockets <= CAP.otBoxSockets) add('ok', 'One collab server can sequence all docs (' + fmtN(r.msgs) + ' msgs/s). It is a SPOF though — fine for S1, not for 99.99 %.');
        else add('warn', `Need <b>${fmtN(r.otBoxes)} collab servers</b> → exactly one owner per doc: consistent hashing + owner lease + epoch fencing (S2).`);
        if (r.msgs > 15000) add('crit', `Op inserts ${fmtN(r.msgs)}/s exceed one Postgres primary → op log to Bigtable, row key <code>doc_id#rev</code> (S3).`);
        else if (r.msgs > 5000) add('warn', 'Op inserts approaching one primary\'s limit → partition <code>doc_operations</code> by hash(doc_id), batch commits.');
        if (r.logYear > 20 * CAP.pgBytes) add('crit', `Op log ${fmtB(r.logYear)}/year → snapshots + 30-day hot tier + history chunks in GCS (S4).`);
        else if (r.logYear > CAP.pgBytes) add('warn', `Op log ${fmtB(r.logYear)}/year → retention + snapshot compaction needed.`);
        if (r.sockets > 2e6) add('crit', `${fmtN(r.sockets)} sockets → dedicated edge gateways (~${fmtN(r.gateways)}) separate from doc session servers (S4).`);
        if (r.snapReadBps > 1.25e9) add('warn', `Cold opens would read ${fmtBps(r.snapReadBps)} of snapshots → warm owners + snapshot cache.`);
        if (r.E >= 8e6 || p.mau >= 5e8) add('crit', 'Global user base → home region per doc, edge gateways worldwide, Spanner metadata, cells (S5).');
      }
      if (r.docs > 1e8) add('warn', `${fmtN(r.docs)} docs → metadata sharded by <code>doc_id</code>; "Recent" via <code>user_docs</code> sharded by <code>user_id</code>.`);
      $('#re-impl').innerHTML = imp.join('');
    }
    setPreset('S5');
  }

  function wireDiurnal(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const TZ = [-5, 1, 7];
    const COLORS = ['#60a5fa', '#a78bfa', '#f472b6'];
    function act(h, sharp) {
      const g = (cc, s) => Math.exp(-((h - cc) * (h - cc)) / (2 * s * s));
      return 0.03 + g(10.5, 1.8 * sharp) + 0.9 * g(15, 2 * sharp) + 0.25 * g(21, 1.5);
    }
    function draw() {
      let am = +$('#re-am').value, em = +$('#re-em').value;
      if (am + em > 100) { em = 100 - am; $('#re-em').value = em; }
      const ap = 100 - am - em;
      const wk = +$('#re-wk').value / 100, sh = +$('#re-sh').value;
      $('#re-am-v').textContent = am; $('#re-em-v').textContent = em; $('#re-ap-v').textContent = ap;
      $('#re-wk-v').textContent = Math.round(wk * 100) + ' %'; $('#re-sh-v').textContent = sh.toFixed(2);
      const shares = [am / 100, em / 100, ap / 100];
      const regions = [[], [], []], total = [];
      for (let t = 0; t < 168; t++) {
        let v = 0;
        for (let r = 0; r < 3; r++) {
          const lt = t + TZ[r];
          const day = Math.floor((((lt % 168) + 168) % 168) / 24);
          const h = ((lt % 24) + 24) % 24;
          const x = shares[r] * act(h, sh) * (day >= 5 ? wk : 1);
          regions[r].push(x); v += x;
        }
        total.push(v);
      }
      const pk = Math.max(...total), avg = total.reduce((a, b) => a + b, 0) / total.length;
      const norm = (arr) => arr.map((x) => (x / pk) * 15);
      const pi = total.indexOf(pk);
      const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
      sim.lineChart($('#re-dchart'), {
        series: [
          { name: 'Global (M msgs/s)', color: '#fbbf24', data: norm(total) },
          { name: 'Americas', color: COLORS[0], data: norm(regions[0]) },
          { name: 'EMEA', color: COLORS[1], data: norm(regions[1]) },
          { name: 'APAC', color: COLORS[2], data: norm(regions[2]) },
        ],
        yMax: 16.5, xLabel: 'hour of week (UTC, Mon → Sun)', fmtY: (v) => v.toFixed(0) + 'M',
      });
      const ratio = avg / pk;
      $('#re-dstats').innerHTML = c.stats([
        { label: 'avg ÷ peak', value: ratio.toFixed(2), tone: Math.abs(ratio - 0.35) < 0.03 ? 'good' : 'warn' },
        { label: 'peak ÷ avg', value: (1 / ratio).toFixed(1) + '×' },
        { label: 'peak hour (UTC)', value: days[Math.floor(pi / 24)] + ' ' + String(pi % 24).padStart(2, '0') + ':00' },
        { label: 'S5 average msgs/s', value: (15 * ratio).toFixed(1) + ' M' },
        { label: 'S5 op log / day', value: fmtB(15e6 * ratio * 86400 * 120) },
      ]);
    }
    ['#re-am', '#re-em', '#re-wk', '#re-sh'].forEach((s) => $(s).addEventListener('input', draw));
    const setMix = (a, e, w, s) => { $('#re-am').value = a; $('#re-em').value = e; $('#re-wk').value = w; $('#re-sh').value = s; draw(); };
    $('#re-d-one').addEventListener('click', () => setMix(100, 0, 20, 0.8));
    $('#re-d-even').addEventListener('click', () => setMix(34, 33, 20, 0.8));
    $('#re-d-def').addEventListener('click', () => setMix(55, 30, 20, 0.8));
    draw();
    const onResize = () => draw();
    window.addEventListener('resize', onResize);
    ctx.onCleanup(() => window.removeEventListener('resize', onResize));
  }

  CA.register({
    id: 'requirements-estimation',
    section: 'framing',
    order: 10,
    title: 'Requirements & Back-of-the-Envelope',
    level: 'Intermediate',
    minutes: 40,
    labs: 3,
    tags: ['requirements', 'estimation', 'slo', 'capacity', 'little\'s law', 'clarifying questions', 'interview'],
    summary:
      'How a staff candidate opens "Design Google Docs": the clarifying questions that fork the design, NFRs as numbers, consistency per data type, and the estimation model that derives every stage number — 15 M op msgs/s, 55 TB/day of op log, 1 M doc opens/s.',
    render(root, ctx) {
      root.innerHTML = STYLE + htmlIntro() + htmlReqs() + htmlEstimate() + htmlScale() + htmlFailures() + htmlEnd();
      wireDrill(root);
      wireCalc(root);
      wireDiurnal(root, ctx);
    },
  });
})();
