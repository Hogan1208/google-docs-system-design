/* Module 19 — Reliability & Observability: SLOs, burn rates, failure modes, incident simulator, degradation ladder, corruption recovery */
(function () {
  const { c, sim } = CA;

  const CODE = {
    alerts: `# Multi-window, multi-burn-rate alerts (Google SRE Workbook, ch. 5) for the edit SLO.
# SLI: fraction of op submissions acked successfully within 1 s.   SLO: 99.99 % over 30 days.
# Error budget = 0.01 % => burn rate 1 = budget lasts exactly 30 days.
groups:
- name: docs-edit-slo
  rules:
  - record: sli:op_ack_errors:ratio_rate5m
    expr: |
      1 - ( sum(rate(op_ack_latency_seconds_bucket{result="ok", le="1"}[5m]))
            / sum(rate(op_submit_total[5m])) )
  # (same recording rule repeated for 30m, 1h, 6h, 3d windows)
  - alert: EditSLOFastBurn            # 2 % of the 30-day budget in 1 h => page
    expr: sli:op_ack_errors:ratio_rate1h > (14.4 * 0.0001) and sli:op_ack_errors:ratio_rate5m > (14.4 * 0.0001)
    labels: { severity: page }
  - alert: EditSLOSlowBurn            # 5 % of budget in 6 h => page (or ticket, team choice)
    expr: sli:op_ack_errors:ratio_rate6h > (6 * 0.0001) and sli:op_ack_errors:ratio_rate30m > (6 * 0.0001)
    labels: { severity: page }
  - alert: EditSLOTicket              # 10 % of budget in 3 days => ticket
    expr: sli:op_ack_errors:ratio_rate3d > (1 * 0.0001) and sli:op_ack_errors:ratio_rate6h > (1 * 0.0001)
    labels: { severity: ticket }
  - alert: ConvergenceChecksumMismatch  # integrity: never averaged, any non-zero is a page
    expr: sum(increase(doc_checksum_mismatch_total[10m])) > 0
    labels: { severity: page }`,
    trace: `// One op, end to end. The same op_id is on every span and log line.
trace 7f3a…  op_id=c_91f2:4471  doc=d_8KQ…  epoch=42
├─ client.local_apply              0.3 ms
├─ client.ws_send (batched 3 ops)  0.1 ms
├─ edge.gw.forward                 1.2 ms   gw=edge-fra-17  (warm link → eu-west1)
├─ session.queue_wait              0.8 ms   ← rises first when an owner is hot
├─ session.transform (vs 2 ops)    0.05 ms
├─ oplog.append (CAS head 1031)    6.9 ms   ← rises first when storage is slow
├─ session.ack → client           11.4 ms   total server time
├─ fanout.broadcast (4 sockets)    0.9 ms
└─ client.remote_apply (Bob)      38 ms after Alice's keystroke ("see" latency)`,
    checksum: `// Every op row stores a checksum of the document *after* applying it.
// Writers compute it; the scrubber and every replay verify it.
type OpRow = { doc_id, rev, epoch, client_id, client_seq, op_bytes, post_ck /* fnv1a/CRC32C of doc text */ }

function replay(snapshot, ops) {
  if (crc(snapshot.content) !== snapshot.ck) throw new SnapshotCorrupt(snapshot.rev)   // fall back to older snapshot
  let doc = snapshot.content, rev = snapshot.rev
  for (const op of ops) {
    if (op.rev !== rev + 1) op = fetchFromReplica(doc_id, rev + 1)                      // gap
    doc = apply(doc, decode(op.op_bytes))
    if (crc(doc) !== op.post_ck) throw new OpCorrupt(op.rev)                            // bad op: stop & repair
    rev = op.rev
  }
  return { doc, rev }
}`,
  };

  const STYLE = `<style>
  .m-reliability-observability canvas.ro-chart { width: 100%; height: 170px; display: block; background: #070b16; border: 1px solid var(--border); border-radius: 8px; }
  .m-reliability-observability .ro-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 8px; }
  @media (max-width: 900px) { .m-reliability-observability .ro-grid2 { grid-template-columns: 1fr; } }
  .m-reliability-observability .ro-cap { font-size: 0.78em; color: var(--muted); margin: 2px 0 4px; }
  .m-reliability-observability .ro-inj { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; }
  .m-reliability-observability .ro-inj .btn.ro-live { box-shadow: 0 0 0 2px var(--bad); }
  .m-reliability-observability .ro-mit { display: flex; flex-wrap: wrap; gap: 4px 14px; padding: 8px 10px; border: 1px dashed var(--border); border-radius: 8px; margin: 6px 0; font-size: 0.88em; }
  .m-reliability-observability .ro-alert { display: inline-block; padding: 2px 10px; border-radius: 999px; font-weight: 700; font-size: 0.85em; }
  .m-reliability-observability .ro-alert.ok { background: rgba(34,197,94,.15); color: var(--good); }
  .m-reliability-observability .ro-alert.tk { background: rgba(234,179,8,.15); color: var(--warn); }
  .m-reliability-observability .ro-alert.pg { background: rgba(239,68,68,.2); color: var(--bad); animation: roPulse 1s infinite; }
  @keyframes roPulse { 50% { opacity: .55; } }
  .m-reliability-observability .ro-log { max-height: 170px; overflow: auto; font: 12px var(--mono); background: #070b16; border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; margin-top: 8px; }
  .m-reliability-observability .ro-ladder { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; margin: 8px 0; }
  .m-reliability-observability .ro-rung { border: 1px solid var(--border); border-radius: 8px; padding: 8px; font-size: 0.8em; background: var(--panel2); opacity: .55; transition: all .25s; }
  .m-reliability-observability .ro-rung b { display: block; font-size: 1.05em; margin-bottom: 2px; }
  .m-reliability-observability .ro-rung.on { opacity: 1; border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent) inset; }
  .m-reliability-observability .ro-rung.l3.on, .m-reliability-observability .ro-rung.l4.on { border-color: var(--bad); box-shadow: 0 0 0 2px var(--bad) inset; }
  .m-reliability-observability .ro-bar { position: relative; height: 34px; display: flex; border-radius: 6px; overflow: hidden; background: #070b16; border: 1px solid var(--border); }
  .m-reliability-observability .ro-bar > div { height: 100%; font: 10px var(--mono); color: #0b1020; display: flex; align-items: center; justify-content: center; overflow: hidden; white-space: nowrap; transition: width .25s; }
  .m-reliability-observability .ro-cap100 { position: absolute; top: -4px; bottom: -4px; width: 2px; background: var(--bad); }
  .m-reliability-observability .ro-legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 0.78em; color: var(--muted); margin-top: 4px; }
  .m-reliability-observability .ro-legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 4px; vertical-align: -1px; }
  .m-reliability-observability .ro-strip { display: grid; grid-template-columns: repeat(40, 1fr); gap: 2px; margin: 8px 0; }
  .m-reliability-observability .ro-cell { height: 16px; border-radius: 2px; background: #1e293b; font: 8px var(--mono); color: #0b1020; display: flex; align-items: center; justify-content: center; }
  .m-reliability-observability .ro-cell.ok { background: #1f6f4a; }
  .m-reliability-observability .ro-cell.snap { background: #3b82f6; color: #fff; }
  .m-reliability-observability .ro-cell.rot { background: #f97316; color: #fff; }
  .m-reliability-observability .ro-cell.bad { background: var(--bad); color: #fff; }
  .m-reliability-observability .ro-cell.gap { background: transparent; border: 1px dashed #94a3b8; }
  .m-reliability-observability .ro-cell.cur { outline: 2px solid #fde68a; }
  .m-reliability-observability .ro-cell.fixed { background: #a78bfa; color: #fff; }
  .m-reliability-observability .ro-cell.lost { background: #475569; opacity: .5; }
  .m-reliability-observability .ro-doc { font: 13px var(--mono); background: #070b16; border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; white-space: pre-wrap; word-break: break-word; min-height: 52px; }
  .m-reliability-observability .ro-doc del { color: var(--bad); } .m-reliability-observability .ro-doc ins { color: var(--good); text-decoration: none; background: rgba(34,197,94,.15); }
  .m-reliability-observability .ro-verdict { margin-top: 8px; padding: 8px 10px; border-radius: 8px; font-weight: 600; }
  .m-reliability-observability .ro-verdict.good { background: rgba(34,197,94,.12); color: var(--good); border: 1px solid rgba(34,197,94,.4); }
  .m-reliability-observability .ro-verdict.bad { background: rgba(239,68,68,.12); color: var(--bad); border: 1px solid rgba(239,68,68,.4); }
  .m-reliability-observability .ro-verdict.warn { background: rgba(234,179,8,.12); color: var(--warn); border: 1px solid rgba(234,179,8,.4); }
  .m-reliability-observability .ro-kpi td:first-child { white-space: nowrap; }
  </style>`;

  /* ------------------------------------------------------------------ */
  /* Sections                                                             */
  /* ------------------------------------------------------------------ */
  function sIntro() {
    return `
    <p>Every earlier module made the happy path fast. This one is about the other 0.01 %. At <b>S5</b>
    (15 M concurrent editors, ~15 M op msgs/s, ~55 TB/day of op log) something is always broken: a session server
    OOMs every few minutes, a Bigtable tablet is splitting, an edge deploy is draining a million sockets, a viral doc is pulling 80 K viewers.
    Reliability is not "nothing fails". It means <b>failures stay small, users barely notice, data is never wrong, and humans are paged only when the error budget is really at risk</b>.</p>
    ${c.callout('key', 'Three promises, in priority order', `<ol style="margin:4px 0 0 18px">
      <li><b>Integrity:</b> an acked op is never lost and never applied wrongly. Replicas converge (checksums match). <i>Never traded away.</i></li>
      <li><b>Availability of editing:</b> 99.99 % of op submissions acked within 1 s, measured per cell over 30 days.</li>
      <li><b>Latency:</b> p99 ack &lt; 200 ms in-region; others see edits &lt; 100 ms same-region, &lt; 300 ms cross-continent; open p50 &lt; 500 ms.</li></ol>
      When the system is overloaded we give up (3) before (2), and (2) before (1). Degradation (read-only, offline queue) protects integrity.`)}
    ${c.diagram(`
              ┌──────────── detect ────────────┐   ┌──── limit blast radius ────┐   ┌──── recover ────┐
 client RUM ─▶│ SLIs: ack p99, see p99, errors │──▶│ cells · per-doc owners      │──▶│ lease failover  │
 edge  ─────▶ │ burn-rate alerts (5m / 1h)     │   │ fencing epochs · quarantine │   │ snapshot+replay │
 session ───▶ │ integrity: checksum mismatches │   │ shedding ladder · breakers  │   │ client replay   │
 storage ───▶ │ traces keyed by op_id          │   │ jittered reconnect · admit  │   │ rollback/flags  │
              └────────────────────────────────┘   └─────────────────────────────┘   └─────────────────┘`, 'Reliability loop: measure what users feel, keep blast radius per doc and per cell, recover with fenced, verifiable state.')}`;
  }

  function sSLO() {
    return `
    <h2>SLIs, SLOs and the error budget</h2>
    <p>Pick SLIs a user would recognise, measure them where the user is (client RUM, cross-checked against the edge), and keep <b>integrity</b> separate. Integrity is never averaged into a percentage.</p>
    ${c.table(['SLI', 'Measured at', 'SLO (30 d, per cell)', 'Why this one'], [
      ['<b>Edit availability</b>: op submissions acked OK within 1 s / all submissions', 'edge + client', '99.99 %', 'The thing users feel: "my typing is saved". Slow acks over 1 s count as failures.'],
      ['<b>Ack latency</b> p99 (in-region)', 'edge', '&lt; 200 ms', 'Drives the "Saving…" indicator and pending-op queue depth'],
      ['<b>See latency</b> p99 (A types → B renders)', 'client pairs (sampled)', '&lt; 100 ms same region / &lt; 300 ms cross-continent', 'Collaboration feels live or it doesn\'t'],
      ['<b>Open latency</b> p50 / p99', 'client', '&lt; 500 ms / &lt; 2 s', 'Snapshot + tail load path'],
      ['<b>Convergence</b>: checksum mismatches between replicas/clients', 'clients + scrubber', '<b>0</b> (page on any)', 'Silent divergence is the worst failure; percentages hide it'],
      ['<b>Durability</b>: acked ops missing after failover', 'synthetic writers', '0 for sync docs; ≤ RPO for async', 'Makes "Saved" an honest promise'],
    ])}
    <div class="grid-2">
      <div>${c.stats([
        { label: '30-day error budget (99.99 %)', value: '4.32 min', tone: 'warn' },
        { label: 'failed ops allowed / s at S5', value: '≈ 1,500' },
        { label: 'burn rate 1 = budget lasts', value: '30 days' },
        { label: 'burn 14.4 for 1 h spends', value: '2 %', tone: 'bad' },
      ])}</div>
      <div>${c.table(['Alert', 'Long window', 'Short window', 'Burn rate', 'Budget spent'], [
        ['Page (fast)', '1 h', '5 m', '14.4×', '2 %'],
        ['Page (slow)', '6 h', '30 m', '6×', '5 %'],
        ['Ticket', '3 d', '6 h', '1×', '10 %'],
      ])}</div>
    </div>
    ${c.callout('tip', 'Why two windows?', 'The long window gives significance: one bad minute does not page. The short window gives fast <i>reset</i>: when the incident is over, the alert clears within minutes instead of staying red for the rest of the hour. You will see both lines in the incident simulator below.')}
    ${c.code(CODE.alerts, { lang: 'yaml', title: 'prometheus rules — edit SLO burn-rate alerts' })}`;
  }

  function sFailureModes() {
    return `
    <h2>Failure modes of a collaborative editor</h2>
    <p>Most failures are scoped to <b>one doc owner</b> (one session server), <b>one cell</b> (~40 session servers, a few hundred K active docs), or <b>one dependency</b>. Design every mitigation to keep it that way.</p>
    ${c.table(['Failure', 'Blast radius', 'First signal', 'Mitigation (the toggle in the lab)'], [
      ['<b>Owner crash</b> (OOM, kernel panic)', 'docs on that server (~2.5 % of a cell) for ~lease TTL', 'lease not renewed; ack errors for those docs', 'Lease 10 s / renew 3 s; fast reassignment; clients resend pending ops (idempotent client_seq)'],
      ['<b>Split brain</b> (GC pause, partition)', 'every doc on the paused owner; <i>silent</i> divergence', 'two owners report the same doc; checksum mismatch', '<b>Fencing</b>: epoch on every append (CAS); zombie writes rejected'],
      ['<b>Poison op</b> (op that crashes apply)', 'cascades: crash → reassign → crash next owner', 'crash-loop: same doc_id in N crash dumps', '<b>Quarantine</b>: after 2 owner crashes on one doc, pin it read-only and drop the op'],
      ['<b>Hot doc</b> (80 K viewers, 300 editors)', 'all docs sharing that owner', 'owner CPU / queue_wait; fan-out time', '<b>Fan-out tier + viewer mode</b>: viewers via relay/CDN-ish tier, cap editors at 100'],
      ['<b>Reconnect storm</b> (edge deploy, network blip)', 'auth, snapshot reads, the whole cell', 'connects/s 10–100× normal; retries in waves', '<b>Jittered exponential backoff + admission control</b> at the edge'],
      ['<b>Storage latency</b> (tablet split, hot node)', 'every doc whose op log is on it', 'oplog.append p99; queue depth', '<b>Adaptive group commit, circuit breaker, hedged reads</b>'],
      ['<b>Overload</b> (any of the above)', 'whole cell if unchecked: congestion collapse', 'utilisation &gt; 90 %, rising retries', '<b>Load shedding ladder</b>: drop presence → defer background → read-only → offline queue'],
    ])}`;
  }

  function sLabIncident() {
    const inj = [['crash', '💥 Owner crash'], ['split', '🧠 Split brain (GC pause)'], ['poison', '☠️ Poison op'], ['hot', '🔥 Hot doc'], ['storm', '🌊 Reconnect storm'], ['db', '🐢 DB latency']];
    const mit = [['fence', 'Fencing (epoch CAS)'], ['quar', 'Poison quarantine / crash-loop detect'], ['fan', 'Fan-out tier + viewer mode'], ['jit', 'Jittered backoff + admission'], ['db', 'Group commit + breaker + hedging'], ['shed', 'Load shedding']];
    return `
    ${c.lab('Incident simulator — inject failures, toggle mitigations, watch the burn rate',
      'One cell (40 session servers, ~200 K active docs). Each tick is <b>1 simulated minute</b>. Inject a failure, then see the SLI, p99 ack, burn rate (5 m and 1 h windows) and the 30-day error budget. Integrity counters are kept separate: some failures never move the SLI. Turn mitigations on and inject the same failure again.',
      `<div class="ro-inj">${inj.map(([k, l]) => `<button class="btn btn-sm" id="ro-inj-${k}">${l}</button>`).join('')}</div>
      <div class="ro-mit">${mit.map(([k, l]) => `<label><input type="checkbox" id="ro-m-${k}"> ${l}</label>`).join('')}</div>
      <div class="controls">
        <button class="btn btn-sm" id="ro-i-all">✅ All mitigations (production)</button>
        <button class="btn btn-sm" id="ro-i-none">⬜ No mitigations</button>
        <button class="btn btn-sm" id="ro-i-pause">⏸ Pause</button>
        <label>Speed <select id="ro-i-speed"><option value="400">slow</option><option value="200" selected>normal</option><option value="80">fast</option></select></label>
        <button class="btn btn-sm" id="ro-i-reset">↺ Reset</button>
        <span>Alert: <span class="ro-alert ok" id="ro-i-alert">OK</span></span>
      </div>
      <div id="ro-i-stats"></div>
      <div class="ro-grid2">
        <div><div class="ro-cap">Burn rate (× budget) — page when 1 h <b>and</b> 5 m &gt; 14.4</div><canvas class="ro-chart" id="ro-i-burn"></canvas></div>
        <div><div class="ro-cap">p99 ack latency (ms) vs the 200 ms SLO</div><canvas class="ro-chart" id="ro-i-lat"></canvas></div>
      </div>
      <div id="ro-i-integ" style="margin-top:8px"></div>
      <div class="ro-log" id="ro-i-log"></div>`)}`;
  }

  function sObservability() {
    return `
    <h2>Observability: see one op, see a million docs</h2>
    <p>Two zoom levels. <b>Fleet</b>: RED metrics per hop (rate, errors, duration) with labels for cell, region and server, but <i>never</i> doc_id (cardinality). <b>Doc</b>: traces and structured logs keyed by <span class="mono">doc_id</span>, <span class="mono">op_id = client_id:client_seq</span> and <span class="mono">epoch</span>, so one complaint ("my paragraph vanished at 10:42") can be replayed exactly.</p>
    <div class="grid-2">
      <div>${c.table(['Signal', 'Moves first when…'], [
        ['<span class="mono">session.queue_wait</span> p99', 'an owner is hot (hot doc, noisy neighbour)'],
        ['<span class="mono">oplog.append</span> p99', 'storage is slow (tablet split, compaction)'],
        ['<span class="mono">lease_churn</span> / min', 'owners crash, GC pauses, network flaps'],
        ['<span class="mono">ws_connects</span> / s', 'reconnect storm (deploy, LB change, ISP blip)'],
        ['<span class="mono">transform_errors</span>, <span class="mono">apply_panics</span>', 'poison op, bad deploy'],
        ['<span class="mono">replication_lag</span> s', 'cross-region RPO growing'],
        ['<span class="mono">doc_checksum_mismatch</span>', 'divergence: any non-zero is a page'],
        ['client <span class="mono">pending_ops</span> age', 'users typing into a black hole'],
      ])}</div>
      <div>${c.code(CODE.trace, { lang: 'text', title: 'a trace for one keystroke batch' })}</div>
    </div>
    ${c.callout('info', 'Convergence checksums', 'Each ack carries <span class="mono">(rev, crc32c(doc))</span> every N revs (e.g. every 50). The client compares with its own state at that rev. On mismatch it reports, drops local state and reloads from snapshot. This turns silent divergence (OT bug, split brain, corrupted op) into a measurable, pageable SLI. The cost is about one hash of the doc text every 50 revs.')}
    ${c.callout('warn', 'Cardinality trap', '1 B docs × labels = a dead metrics system. Use doc_id in traces, logs and exemplars, not in metric labels. For "top hot docs", run a heavy-hitters sketch (count-min / top-K) on each owner and export only the top 20.')}`;
  }

  function sDegradation() {
    return `
    <h2>Graceful degradation: a ladder, not a cliff</h2>
    <p>An overloaded server that tries to serve everything serves nothing: queues grow, timeouts fire, clients retry, offered load doubles. That is <b>congestion collapse</b>. Instead, classify work by value and drop the cheapest-to-lose classes first. Every rung keeps <b>integrity</b>. Read-only and offline-queue modes keep users' keystrokes safe on the device until the server can take them.</p>
    ${c.table(['Rung', 'What changes', 'What the user sees', 'Saves'], [
      ['0 · Full', 'everything on', 'nothing', '—'],
      ['1 · Presence throttled', 'cursor/selection updates 10/s → 2/s, coalesced', 'cursors a bit jumpy', '~20 % of messages'],
      ['2 · Presence off + background deferred', 'no cursors; indexing, thumbnails, exports, suggestions queued', '"Some features are temporarily unavailable"', '~35–40 %'],
      ['3 · Read-only', 'reject new ops quickly (cheap 503); viewers still served', '"Editing paused, your changes are kept on this device"', 'most of the edit path'],
      ['4 · Offline queue', 'refuse new sessions; clients keep local ops + IndexedDB and retry with jitter', 'offline banner; typing still works locally', 'nearly everything'],
    ])}
    ${sLabLadder()}`;
  }

  function sLabLadder() {
    const rungs = [['Full', 'all features'], ['Presence throttled', 'cursors 2/s'], ['Presence off', '+ background deferred'], ['Read-only', 'edits queued on device'], ['Offline queue', 'no new sessions']];
    return c.lab('Load-shedding ladder — keep the cell alive under a surge',
      'Drag the offered load (100 % = what the cell can serve at full features). Without the ladder, utilisation passes 100 %, retries amplify, and <i>everything</i> fails. With <b>auto-ladder</b>, the controller steps up a rung when utilisation is over 90 % and steps down only after it has stayed under 70 % for a while (hysteresis). Hit <b>Spike</b> to simulate a sudden storm.',
      `<div class="controls">
        <label>Offered load <input type="range" id="ro-l-load" min="20" max="260" value="70"><span class="control-val" id="ro-l-load-v">70 %</span></label>
        <button class="btn btn-sm" id="ro-l-spike">⚡ Spike (+120 %)</button>
        <label><input type="checkbox" id="ro-l-auto" checked> auto-ladder (90 % up / 70 % down)</label>
        <label>Manual rung <select id="ro-l-level">${rungs.map((r, i) => `<option value="${i}">${i} · ${r[0]}</option>`).join('')}</select></label>
        <button class="btn btn-sm" id="ro-l-reset">↺ Reset</button>
      </div>
      <div class="ro-ladder" id="ro-l-rungs">${rungs.map((r, i) => `<div class="ro-rung l${i}" data-l="${i}"><b>${i} · ${r[0]}</b>${r[1]}</div>`).join('')}</div>
      <div class="ro-cap">Served work by class vs cell capacity (red line = 100 %)</div>
      <div style="position:relative;padding-right:0"><div class="ro-bar" id="ro-l-bar"></div></div>
      <div class="ro-legend" id="ro-l-legend"></div>
      <div id="ro-l-stats" style="margin-top:8px"></div>
      <div class="ro-cap" style="margin-top:6px">Offered load %, utilisation %, and rung × 20 over time</div>
      <canvas class="ro-chart" id="ro-l-chart"></canvas>
      <div class="ro-verdict good" id="ro-l-msg">Healthy.</div>`);
  }

  function sCorruption() {
    return `
    <h2>Corruption recovery: snapshots + op replay + checksums</h2>
    <p>A doc is <span class="mono">snapshot@rev</span> plus the ops after it. Snapshots are taken every 500 ops or 60 s, and ops stay hot in Bigtable for 30 days. Corruption shows up in three ways, and each has its own repair:</p>
    ${c.steps([
      { title: 'Snapshot bit-rot / bad snapshot writer', html: 'Snapshot checksum mismatch → <b>fall back to the previous snapshot</b> and replay more ops. Then re-materialise a fresh snapshot.' },
      { title: 'Bad ops (buggy deploy wrote wrong bytes or wrong transforms)', html: 'Replay hits <span class="mono">post_ck</span> mismatch at rev r. Choice: <b>roll back</b> to r−1 (fast, loses later work) or <b>re-transform</b> from the raw client ops (kept in an audit log for 7 days with client_id + client_seq + base_rev) using fixed code.' },
      { title: 'Missing rev (gap)', html: 'Replay needs rev r and it isn\'t there → <b>fetch from the replica</b> (paired region / other cluster). Never "skip" a rev: every later op was transformed against it.' },
    ])}
    ${c.code(CODE.checksum, { lang: 'ts', title: 'replay with verification' })}
    ${sLabCorrupt()}`;
  }

  function sLabCorrupt() {
    return c.lab('Corruption recovery lab — 120 revs, snapshots every 25, checksums on everything',
      'The strip below is one doc\'s history (blue = snapshot, green = op). Inject corruption, then press <b>Recover / open doc</b> and watch the replay verify each checksum. Compare <b>rollback</b> with <b>re-transform from raw client ops</b>, and try turning checksum verification <b>off</b> to see silent corruption reach users.',
      `<div class="controls">
        <button class="btn btn-sm" id="ro-c-rot">🧱 Bit-rot snapshot@100</button>
        <button class="btn btn-sm" id="ro-c-bad">🐛 Buggy deploy: bad ops 106–110</button>
        <button class="btn btn-sm" id="ro-c-gap">🕳 Missing rev 113</button>
        <label><input type="checkbox" id="ro-c-verify" checked> verify checksums</label>
        <label><input type="checkbox" id="ro-c-scrub"> background scrubber</label>
        <label>Bad-op repair <select id="ro-c-strat"><option value="retransform">re-transform from raw client ops</option><option value="rollback">roll back to last good rev</option></select></label>
        <button class="btn btn-sm btn-primary" id="ro-c-recover">▶ Recover / open doc</button>
        <button class="btn btn-sm" id="ro-c-reset">↺ Reset</button>
      </div>
      <div class="ro-strip" id="ro-c-strip"></div>
      <div class="ro-legend"><span><i style="background:#3b82f6"></i>snapshot</span><span><i style="background:#1f6f4a"></i>op (ck ok)</span><span><i style="background:#f97316"></i>rotted snapshot</span><span><i style="background:#ef4444"></i>bad op</span><span><i style="border:1px dashed #94a3b8"></i>missing</span><span><i style="background:#a78bfa"></i>repaired</span><span><i style="background:#475569"></i>lost (rolled back)</span></div>
      <div id="ro-c-stats" style="margin-top:8px"></div>
      <div class="ro-cap" style="margin-top:6px">Recovered document vs the truth (what users actually typed)</div>
      <div class="ro-doc" id="ro-c-doc"></div>
      <div class="ro-verdict warn" id="ro-c-verdict" style="display:none"></div>
      <div class="ro-log" id="ro-c-log"></div>`);
  }

  function sChaos() {
    return `
    <h2>Proving it: chaos, game days and safe deploys</h2>
    <div class="grid-2">
      <div>${c.table(['Experiment', 'Pass criteria'], [
        ['Kill -9 a random session server every 10 min (prod canary cell)', 'no acked-op loss; affected docs writable again in &lt; 15 s'],
        ['SIGSTOP an owner for 20 s, then SIGCONT', 'zombie appends rejected (fenced counter &gt; 0); <b>0</b> checksum mismatches'],
        ['Inject +300 ms on oplog.append for one tablet', 'breaker opens; hedged reads; p99 ack &lt; 400 ms elsewhere in cell'],
        ['Drop 100 % of edge sockets in a cell', 'reconnect spread over ≥ 30 s; auth QPS &lt; 3× normal'],
        ['Replay a corpus of fuzzed ops at the transform function', 'no panics; invalid ops rejected with 4xx, never stored'],
        ['Restore 1,000 random docs from backups weekly', 'checksums match live; restore p99 &lt; 5 min'],
      ])}</div>
      <div>${c.steps([
        { title: 'Deploys go cell by cell', html: '1 canary cell → 1 % → 10 % → region → global, with automatic rollback on SLO burn or <i>any</i> checksum mismatch.' },
        { title: 'Op format changes are two-phase', html: 'Readers learn v2 first (deploy everywhere), then writers start emitting v2 behind a flag. A rollback never meets bytes it cannot read.' },
        { title: 'Feature flags with kill switches', html: 'Presence, suggestions, smart chips and spell-check run behind flags the ladder can turn off.' },
        { title: 'Blameless postmortems', html: 'Each one adds a test, an alert, or a chaos experiment.' },
      ])}</div>
    </div>`;
  }

  function sDialogue() {
    return `
    <h2>Deep dive: the reliability interview</h2>
    ${c.dialogue([
      { who: 'i', text: 'What SLOs would you set for the editor, and how do you know when to wake someone up?' },
      { who: 'bad', text: '99.999 % uptime on every service, and alert when CPU is over 80 % or any error is logged.' },
      { who: 'note', text: 'That is a per-service uptime number nobody can measure from the user side, and cause-based alerts that page all night. It also says nothing about lost or corrupted edits.' },
      { who: 'c', text: 'User-facing SLIs, measured at the edge and in the client: edit availability, where an op acked OK within 1 s counts as good, at <b>99.99 %</b> per cell over 30 days. That is a 4.32-minute budget. Latency SLOs on top: p99 ack under 200 ms, see latency under 100 ms in-region. I page on <b>multi-window burn rate</b>: 1 h and 5 m both above 14.4×, which means 2 % of the month\'s budget gone in an hour. Everything else is a ticket or a dashboard.' },
      { who: 'i', text: 'And integrity? A percentage of "successful" acks won\'t tell you the doc diverged.' },
      { who: 'c', text: 'Right. Integrity is its own SLI with a target of zero. Clients periodically compare <span class="mono">(rev, crc32c)</span> with the server, and the scrubber verifies snapshots and op checksums. Any mismatch pages, because a split brain or a bad transform can look perfectly healthy on availability.' },
      { who: 'i', text: 'An owner pauses for 20 s in GC. Walk me through it.' },
      { who: 'c', text: 'Its lease (10 s TTL, renewed every 3 s) expires. The control plane assigns the doc to a new owner with epoch+1, which loads snapshot plus tail. Clients get <span class="mono">RETRY_ELSEWHERE</span> and resend pending ops. Those are idempotent by client_id + client_seq. When the old owner wakes, it may still believe it is the owner, but every append is a CAS that includes the epoch, so its writes fail and it shuts down that doc. Users see about 10–12 s of "Saving…" on those docs and lose nothing.' },
      { who: 'i', text: 'Black Friday-style surge: a celebrity shares a doc, and an edge deploy rolls out at the same time.' },
      { who: 'c', text: 'Three layers. Viewers beyond the editor cap go to <b>viewer mode</b> on a fan-out tier, so the owner only talks to editors and relays. Reconnects use <b>full-jitter exponential backoff</b> and the edge does <b>admission control</b> with token buckets per cell. If utilisation still passes 90 %, the <b>shedding ladder</b> drops presence, then background work, then goes read-only with clients queueing locally. Edits are the last thing we shed, and we never shed integrity.' },
      { who: 'i', text: 'Someone deployed a transform bug. Ten thousand docs have bad ops. Now what?' },
      { who: 'c', text: 'First stop the bleeding: automatic rollback fires on checksum mismatches in the canary cell. Then repair: find affected docs from the deploy window and the mismatch reports, and for each, replay from the last good snapshot. Where a stored op fails its post-checksum, re-transform from the raw client ops in the audit log with the fixed code, or roll back that doc and tell users if the raw ops are gone. Then write fresh snapshots and invalidate client caches.' },
      { who: 'good', text: 'User-centric SLIs, burn-rate paging, integrity as a separate zero-tolerance SLI, fencing, a degradation ladder that protects edits, and a concrete, verifiable repair path.' },
    ], 'Reliability for a real-time editor')}`;
  }

  function sScenarios() {
    return `
    <h2>Failure scenarios</h2>
    ${c.scenario({
      title: 'Poison op crash-loops a whole cell',
      severity: 'critical',
      context: 'A client sends a malformed table-merge op (row span past the end of the table). The transform code throws an unhandled exception and the session server process crashes. The doc is reassigned, the client resends the op, and the next owner crashes too.',
      symptoms: ['Session server restarts climb from ~2/h to 40/min in one cell', 'Every crash dump has the same doc_id in the last log line', 'Thousands of unrelated docs see 10–15 s "Saving…" stalls as their owners die alongside'],
      rootCause: 'Unvalidated input reached a code path that crashes the process, and the retry path faithfully redelivered it. Per-doc isolation existed for state but not for faults.',
      impact: 'Cell-wide availability drop (SLI under 97 % for 20 min), about 30 % of the monthly budget burned.',
      solutions: [
        { name: 'Validate, then isolate', how: 'Schema-validate every op at the edge. Run apply inside a try/catch boundary per doc. Exceptions fail that doc\'s op, not the process.', pros: ['Stops the cascade at the source'], cons: ['Validation must track every op type'], when: 'Always.' },
        { name: 'Crash-loop quarantine', how: 'The control plane counts owner crashes per doc_id. After 2 in 10 min, it pins the doc to a sandbox owner in read-only mode, parks the offending op in a dead-letter table, and pages the owning team.', pros: ['Bounded blast radius even for unknown bugs'], cons: ['One doc becomes read-only until fixed'], when: 'Always (defence in depth).' },
        { name: 'Fuzz the transform functions', how: 'Property tests + fuzzing of (op, op) pairs for TP1 and no-panic; run on every deploy.', pros: ['Finds poison ops before users do'], cons: ['CI time'], when: 'Any OT/CRDT codebase.' },
      ],
      takeaway: 'Any input that can crash a shared process will eventually be retried into every process. Quarantine by key.',
    })}
    ${c.scenario({
      title: 'Reconnect storm after an edge deploy',
      severity: 'high',
      context: 'A config push restarts all edge gateways in a region within 2 minutes. 4 M sockets drop. Clients reconnect with a fixed 1 s retry.',
      symptoms: ['ws_connects/s up 80× in synchronized waves every second', 'Auth service and snapshot reads saturate; connects time out and retry', 'Healthy session servers show low CPU but users can\'t reach them'],
      rootCause: 'No jitter, no admission control, and a deploy that restarted too much capacity at once. The retries were synchronized, so the waves fed themselves.',
      impact: '18 min of degraded opens and edits region-wide; it looked like an outage, but nothing was actually broken.',
      solutions: [
        { name: 'Full-jitter exponential backoff', how: '<span class="mono">sleep = random(0, min(cap, base·2^n))</span>, base 500 ms, cap 30 s, plus a server-sent <span class="mono">retry_after</span>.', pros: ['Spreads load over time automatically'], cons: ['Some users wait longer to reconnect'], when: 'Every client.' },
        { name: 'Admission control + resume tokens', how: 'Token bucket per edge for new sessions. Resuming clients present (doc, rev, epoch), so they skip the snapshot read and only fetch ops since rev.', pros: ['Cheap reconnects', 'Protects auth and storage'], cons: ['Token-bucket tuning'], when: 'At S3+ scale.' },
        { name: 'Drain, don\'t kill', how: 'Gateways send GOAWAY with a staggered reconnect hint, and only ~5 % of the fleet restarts at once.', pros: ['Avoids the storm entirely'], cons: ['Slower rollouts'], when: 'All planned restarts.' },
      ],
      takeaway: 'Retries are load. Without jitter and admission control, recovery itself causes the outage.',
    })}
    ${c.scenario({
      title: 'Silent divergence from a split brain',
      severity: 'critical',
      context: 'A session server hits a 25 s stop-the-world GC pause. Its lease expires, a new owner takes over, and then the old process resumes and flushes its buffered appends.',
      symptoms: ['Availability SLI stays green (99.995 %)', 'Days later: users report "the doc looks different on my laptop and my phone"', 'Two op rows with the same rev for some docs in the log'],
      rootCause: 'Appends were plain puts keyed by (doc, rev), with no epoch check. The paused owner overwrote revs the new owner had already written.',
      impact: 'Hundreds of docs with divergent histories; manual repair from client caches and audit logs.',
      solutions: [
        { name: 'Fencing tokens', how: 'Every append is <span class="mono">CheckAndMutate(head.epoch == my_epoch AND head.rev == r-1)</span>. Stale epochs are rejected and the zombie drops its sessions.', pros: ['Makes split brain harmless'], cons: ['One conditional write per batch (already needed for rev)'], when: 'Always.' },
        { name: 'Convergence SLI', how: 'Ack every 50 revs with crc32c. Clients report mismatches, and any non-zero rate pages.', pros: ['Detects the unknown unknowns'], cons: ['Small CPU cost'], when: 'Always.' },
      ],
      takeaway: 'An availability SLI cannot see integrity failures. Fence every write and measure convergence directly.',
    })}
    ${c.scenario({
      title: 'Hot doc melts a shared owner',
      severity: 'high',
      context: 'A company all-hands agenda doc is opened by 60 K employees in 3 minutes. 250 try to edit.',
      symptoms: ['That owner: queue_wait p99 4 s, fan-out 60 K messages per op', 'The 4,000 other docs on the same owner see p99 ack 2–5 s', 'Presence traffic alone is ~600 K msgs/s'],
      rootCause: 'Fan-out cost was O(viewers) on the owner, with no editor cap and no separation of hot docs.',
      impact: 'Collateral damage to thousands of unrelated docs; the all-hands doc unusable.',
      solutions: [
        { name: 'Viewer mode + fan-out tier', how: 'Cap editors at 100. Everyone else becomes a viewer served by relay nodes that subscribe once to the owner (tree fan-out), with presence summarised ("+59,812 viewing").', pros: ['Owner cost O(editors + relays)'], cons: ['Viewers see edits ~100–300 ms later'], when: 'Any doc over a few hundred sessions.' },
        { name: 'Hot-doc isolation', how: 'A heavy-hitters detector moves the hot doc to a dedicated owner. A planned handoff costs a ~300 ms freeze.', pros: ['Protects neighbours'], cons: ['Brief freeze for the hot doc'], when: 'Automated at S3+.' },
      ],
      takeaway: 'Bound per-owner cost by editors, not audience. Isolate the outlier, not the fleet.',
    })}`;
  }

  function sHard() {
    const qa = [
      ['Why 99.99 % and not 99.999 % for editing?', '99.999 % is 26 s of budget a month per cell, less than one lease-expiry failover of a single owner (10–15 s) plus a reconnect wave. It would freeze all deploys. Clients already hide short outages (local echo plus a pending queue), so users feel 99.99 % as near-perfect. Spend reliability on integrity (zero loss) instead.'],
      ['How do you measure "see latency" without trusting client clocks?', 'Use pairs of synthetic clients in the same host or region with a shared monotonic clock. For real users, measure each leg: the sender\'s client→ack plus the receiver\'s broadcast→render, using server timestamps on both sides of the owner. The sum is an upper bound that needs no clock sync.'],
      ['What is your RPO/RTO for a single-region loss, and what is the integrity guarantee?', 'RTO ~25–30 s write unavailability for affected docs: detection 15 s, then lease wait, epoch CAS and load. RPO = replication lag × rate for async docs, typically a few ops, and clients replay their recently acked ops. For sync-replicated docs, RPO 0. Integrity: never two writers (fencing), and checksums verified on load.'],
      ['How does load shedding avoid starving the same users every time?', 'Shed by class first (presence, background), then by priority (enterprise or paying, active editors over idle tabs), and within a class at random with a per-user fairness token. Read-only is cell-wide and announced in the UI, so it is predictable rather than random failures.'],
      ['How long do you keep raw client ops, and why?', '7 days in a separate audit table (client_id, client_seq, base_rev, op bytes), about 120 B each. At S5 that is ~15 M/s × 86,400 × 7 ≈ 9 × 10¹² rows ≈ 1 PB. That is large, so in practice keep it for a sampled or recent window (24–72 h), or only for docs touched by risky deploys. It turns "rollback and lose work" into "re-transform with fixed code".'],
      ['Why not just alert on error rate above 1 %?', 'Static thresholds ignore the budget. 1 % for 1 minute is noise, while 0.05 % for 3 days blows the month. Burn rate normalises errors to the SLO, and the two windows trade detection time against precision. A 14.4× burn pages in about 5 minutes and resets about 5 minutes after recovery.'],
      ['What do you do when the error budget is exhausted?', 'Policy agreed in advance: freeze risky launches for that service and spend the next sprint on the top postmortem actions. Deploys of reliability fixes continue. The budget is a negotiation tool between product velocity and reliability, not a punishment.'],
      ['How do you test that snapshot + replay recovery actually works?', 'Continuously: the scrubber recomputes checksums of snapshots and op chains in the background. A weekly job restores a random sample of docs from backup into a sandbox and diffs them against live, and game days delete a snapshot or tablet in a canary cell on purpose.'],
    ];
    return `<h2>Hard follow-up questions</h2>${qa.map(([q, a]) => c.details(q, `<p>${a}</p>`)).join('')}`;
  }

  function sQuiz() {
    return c.quiz([
      { q: 'Edit SLO is 99.99 % over 30 days. How much full-outage time is that budget?', options: ['26 s', '4.32 min', '43 min', '7.2 h'], answer: 1, explain: '30 × 24 × 60 × 0.0001 = 4.32 minutes.' },
      { q: 'A fast-burn page fires when 1 h and 5 m burn rates both exceed 14.4. What does 14.4× for one hour cost?', options: ['0.1 % of the monthly budget', '2 % of the monthly budget', '14.4 % of the monthly budget', 'The whole budget'], answer: 1, explain: '14.4 × 1 h / 720 h = 2 %.' },
      { q: 'An owner GC-pauses for 25 s and wakes up still believing it is the owner. What prevents corruption?', options: ['The availability SLI', 'Its lease renewal timer', 'Appends are CAS with the epoch, so the stale owner\'s writes are rejected', 'Clients ignore it'], answer: 2, explain: 'Fencing tokens (epochs) on every storage write make a zombie harmless even if it never notices it lost the lease.' },
      { q: 'Which failure can leave the availability SLI green while users are harmed?', options: ['DB latency spike', 'Reconnect storm', 'Split brain without fencing', 'Hot doc'], answer: 2, explain: 'Divergent writes are acked "successfully". Only a convergence/checksum SLI catches it.' },
      { q: 'A poison op crashes every owner it lands on. Best mitigation?', options: ['Add more servers', 'Crash-loop detection per doc_id → quarantine the doc read-only and dead-letter the op', 'Retry faster', 'Increase the lease TTL'], answer: 1, explain: 'Isolate by key. More capacity just gives the poison more servers to kill.' },
      { q: 'In the degradation ladder, what do you shed first?', options: ['Edits', 'Opens', 'Presence / cursor updates', 'Auth'], answer: 2, explain: 'Presence is the highest-volume, lowest-value traffic. Edits are shed last, and even then clients queue them locally.' },
      { q: 'Replay from snapshot@100 finds snapshot checksum mismatch. Correct action?', options: ['Serve it anyway', 'Fall back to snapshot@75 and replay 76→head, then write a fresh snapshot', 'Delete the doc', 'Roll back to rev 75'], answer: 1, explain: 'Older snapshot + verified ops reconstructs the same state; nothing is lost.' },
      { q: 'Why use full-jitter exponential backoff for reconnects?', options: ['Lower average latency', 'It desynchronises clients so retries don\'t arrive in waves that re-trigger overload', 'It is required by WebSocket', 'It reduces battery use'], answer: 1, explain: 'Synchronized retries turn a blip into a self-sustaining storm.' },
    ]);
  }

  function sTakeaways() {
    return c.takeaways([
      '<b>User-centric SLIs</b> (edit availability within 1 s, ack/see/open latency), per cell, over 30 days. 99.99 % = 4.32 min of budget.',
      '<b>Page on burn rate</b>, multi-window (1 h & 5 m > 14.4×; 6 h & 30 m > 6×), not on CPU or single errors.',
      '<b>Integrity is a separate SLI with target 0</b>: convergence checksums from clients and the scrubber; any mismatch pages.',
      'Keep blast radius small: per-doc owners, cells, <b>fencing epochs</b>, <b>quarantine</b> for poison ops, hot-doc isolation and viewer mode.',
      'Retries are load: <b>jittered backoff + admission control + resume tokens</b> stop reconnect storms.',
      'Degrade in steps: presence → background → read-only → offline queue. Never shed integrity, and shed edits last.',
      'Recovery = snapshot + verified replay. Fall back on bad snapshots, fetch gaps from replicas, re-transform bad ops from raw client ops.',
    ]);
  }

  /* ------------------------------------------------------------------ */
  /* Lab 1: incident simulator                                            */
  /* ------------------------------------------------------------------ */
  function wireIncident(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const BUDGET = 0.0001; // 99.99 %
    const BUDGET_MIN = 30 * 24 * 60 * BUDGET; // 4.32 min
    const KINDS = ['crash', 'split', 'poison', 'hot', 'storm', 'db'];
    const MITS = ['fence', 'quar', 'fan', 'jit', 'db', 'shed'];
    const log = sim.logger($('#ro-i-log'), { max: 120 });
    let st, rng, handle = null, paused = false;
    const m = (k) => $('#ro-m-' + k).checked;

    function reset() {
      rng = sim.rng(1919);
      st = { t: 0, err: [], p99: [], b5: [], b60: [], used: 0, inc: [], div: 0, lost: 0, fenced: 0, crashes: 0, quar: 0, pages: 0, lastAlert: 'OK' };
      for (let i = 0; i < 60; i++) step(true);
      log.clear();
      log.log('Cell us-east1/c07 healthy: ~200 K active docs on 40 session servers, SLI 99.998 %, p99 ack ~120 ms. Inject a failure ↑', 'info');
      KINDS.forEach((k) => $('#ro-inj-' + k).classList.remove('ro-live'));
      draw();
    }

    function inject(kind) {
      if (st.inc.some((x) => x.kind === kind)) { log.log(`A ${kind} incident is already running.`, 'dim'); return; }
      const inc = { kind, start: st.t, end: st.t + ({ crash: 3, split: 3, poison: 18, hot: 20, storm: 10, db: 15 })[kind] };
      st.inc.push(inc);
      $('#ro-inj-' + kind).classList.add('ro-live');
      const T = 't=' + st.t + 'm ';
      const msgs = {
        crash: `${T}💥 session server s-17 OOM-killed. 5,000 docs lose their owner; leases expire within 10 s and docs are reassigned to the 39 survivors.` + (m('jit') ? ' Its clients reconnect with jitter.' : ' Its 30 K clients all retry every 1 s.'),
        split: `${T}🧠 session server s-23 freezes in a 25 s GC pause. Its lease expires; s-31 takes its docs with <b>epoch+1</b>. Then s-23 wakes up and flushes buffered appends…`,
        poison: `${T}☠️ a client sends a malformed table op to doc d_7Hq. Applying it throws, and the owner process crashes.`,
        hot: `${T}🔥 all-hands agenda doc shared company-wide: 60 K viewers, 250 would-be editors, on owner s-04 (shared with 4,000 other docs).`,
        storm: `${T}🌊 edge config push restarts every gateway in the cell within 2 min. 1 M sockets drop.`,
        db: `${T}🐢 Bigtable tablet split + compaction: oplog.append p99 8 ms → 400 ms for ~30 % of docs.`,
      };
      log.log(msgs[kind], 'warn');
    }

    function effects(inc, age) {
      const e = { err: 0, p99: 0 };
      const shed = m('shed');
      if (inc.kind === 'crash') {
        if (age === 0) { e.err = 0.0046; e.p99 = 150; st.crashes++; }
        if (!m('jit')) { if (age === 0) e.err += 0.003; if (age === 1) { e.err += 0.002; e.p99 = 300; } }
        if (age === 1) log.log(`t=${st.t}m crash: docs re-owned in ~11 s (lease 10 s + load). Clients resent pending ops, idempotent by client_seq. <b>0 acked ops lost.</b> 5 m burn spiked, 1 h stayed low → no page (correct).`, 'ok');
      } else if (inc.kind === 'split') {
        if (age === 0) { e.err = 0.0015; e.p99 = 200; }
        if (age === 1) {
          if (m('fence')) { st.fenced += 140; log.log(`t=${st.t}m split brain: s-23's 140 stale appends carry epoch 41; head is at epoch 42 → <b>CAS rejected</b>. s-23 drops the docs. 0 mismatches.`, 'ok'); }
          else { st.div += 37; st.lost += 260; log.log(`t=${st.t}m split brain: s-23 overwrote 260 revs the new owner had already written → <b>37 docs diverged</b>. Note the SLI barely moved: availability cannot see integrity failures.`, 'err'); }
        }
      } else if (inc.kind === 'poison') {
        if (m('quar')) {
          if (!inc.q) {
            inc.q = true; st.quar++; st.crashes += 2; inc.end = st.t + 2;
            log.log(`t=${st.t}m crash-loop detector: doc d_7Hq crashed 2 owners in 10 min → <b>quarantined</b> (read-only on a sandbox owner, op dead-lettered, team paged).`, 'ok');
            e.err = 0.003; e.p99 = 250;
          } else e.err = 0.0004;
        } else {
          st.crashes += 2 + Math.floor(age / 2);
          e.err = Math.min(0.2, 0.008 * (age + 1)); e.p99 = 400 + age * 60;
          if (age % 4 === 1) log.log(`t=${st.t}m crash loop: the client resends the op, the doc lands on the next owner, which crashes too. ${st.crashes} crashes so far, and neighbours' docs stall with each one.`, 'err');
          if (age === 17) log.log(`t=${st.t}m on-call finds d_7Hq in every crash dump and blocks it by hand. 18 min of cell-wide pain.`, 'warn');
        }
      } else if (inc.kind === 'hot') {
        if (m('fan')) { e.err = 0.00005; e.p99 = 15; if (age === 0) log.log(`t=${st.t}m viewer mode: 100 editors stay on s-04; 59,900 viewers move to the fan-out tier (6 relays). s-04 CPU 38 %.`, 'ok'); }
        else { e.err = 0.01 * (shed ? 0.5 : 1); e.p99 = shed ? 700 : 1800; if (age === 0) log.log(`t=${st.t}m s-04 CPU 100 %: fan-out 60 K msgs per op, and the 4,000 neighbour docs see 2 s acks.` + (shed ? ' Shedding drops presence for this owner, which helps a bit.' : ''), 'err'); }
      } else if (inc.kind === 'storm') {
        if (m('jit')) { const k = Math.max(0, 1 - age / 4); e.err = 0.002 * k; e.p99 = 80 * k; if (age === 0) log.log(`t=${st.t}m reconnects spread over ~40 s by full jitter; edge admits 25 K new sessions/s per cell; resume tokens skip snapshot reads.`, 'ok'); }
        else {
          const w = 0.07 * Math.pow(0.72, age) * (0.6 + 0.4 * Math.cos(age * 1.7));
          e.err = w * (shed ? 0.5 : 1); e.p99 = 900 * Math.pow(0.8, age) * (shed ? 0.7 : 1);
          if (age === 0 || age === 3) log.log(`t=${st.t}m synchronized retries: connect waves at 80× normal; auth + snapshot reads time out → more retries.`, 'err');
        }
      } else if (inc.kind === 'db') {
        if (m('db')) { e.err = 0.0004; e.p99 = 140; if (age === 0) log.log(`t=${st.t}m adaptive group commit batches appends (fewer round trips); the breaker sheds the slowest tablet's background writes; hedged snapshot reads go to a replica after p95.`, 'ok'); }
        else { e.err = 0.025 * (shed ? 0.6 : 1); e.p99 = 1100 * (shed ? 0.7 : 1); if (age === 0) log.log(`t=${st.t}m append queue grows; acks over 1 s count as failures; clients' pending queues back up.`, 'err'); }
      }
      return e;
    }

    const fb = (v) => (v >= 100 ? v.toFixed(0) : v.toFixed(1));
    function avg(a, n) { const s = a.slice(-n); return s.reduce((x, y) => x + y, 0) / Math.max(1, s.length); }

    function step(silent) {
      let err = 0.00002 * (0.5 + rng()), p99 = 110 + rng() * 20;
      const adds = [];
      st.inc.forEach((inc) => { const e = effects(inc, st.t - inc.start); err += e.err; adds.push(e.p99); });
      if (adds.length) { adds.sort((a, b) => b - a); p99 += adds[0] + 0.3 * adds.slice(1).reduce((a, b) => a + b, 0); }
      err = Math.min(0.5, err);
      st.err.push(err); st.p99.push(p99);
      st.b5.push(avg(st.err, 5) / BUDGET); st.b60.push(avg(st.err, 60) / BUDGET);
      if (!silent) st.used += err;
      st.inc.filter((x) => st.t >= x.end - 1).forEach((x) => { $('#ro-inj-' + x.kind).classList.remove('ro-live'); if (!silent) log.log(`t=${st.t}m ${x.kind} incident over.`, 'dim'); });
      st.inc = st.inc.filter((x) => st.t < x.end - 1);
      ['err', 'p99', 'b5', 'b60'].forEach((k) => { if (st[k].length > 120) st[k].shift(); });
      st.t++;
    }

    function draw() {
      const b5 = st.b5[st.b5.length - 1], b60 = st.b60[st.b60.length - 1];
      const alert = b60 > 14.4 && b5 > 14.4 ? 'PAGE' : b60 > 6 && b5 > 6 ? 'TICKET' : 'OK';
      const integ = st.div > 0 ? 'PAGE' : alert;
      const a = $('#ro-i-alert');
      a.textContent = integ === 'PAGE' && st.div > 0 && alert !== 'PAGE' ? 'PAGE (checksum mismatch)' : integ === 'PAGE' ? 'PAGE (fast burn)' : integ === 'TICKET' ? 'TICKET (slow burn)' : 'OK';
      a.className = 'ro-alert ' + (integ === 'PAGE' ? 'pg' : integ === 'TICKET' ? 'tk' : 'ok');
      if (alert === 'PAGE' && st.lastAlert !== 'PAGE') { st.pages++; log.log(`t=${st.t}m 📟 <b>PAGE</b>: burn 1 h ${b60.toFixed(1)}× and 5 m ${b5.toFixed(1)}× both over 14.4.`, 'err'); }
      if (alert !== 'PAGE' && st.lastAlert === 'PAGE') log.log(`t=${st.t}m alert resolved: the 5 m window dropped under 14.4 (the reason for the short window).`, 'info');
      st.lastAlert = alert;
      const left = Math.max(0, 1 - st.used / BUDGET_MIN);
      const sli = 1 - avg(st.err, 5);
      $('#ro-i-stats').innerHTML = c.stats([
        { label: 'SLI, last 5 m', value: (sli * 100).toFixed(sli > 0.9999 ? 4 : 3) + ' %', tone: sli < 0.9999 ? 'bad' : 'good' },
        { label: 'p99 ack now', value: Math.round(st.p99[st.p99.length - 1]) + ' ms', tone: st.p99[st.p99.length - 1] > 200 ? 'bad' : 'good' },
        { label: 'burn 5 m / 1 h', value: fb(b5) + '× / ' + fb(b60) + '×', tone: b5 > 14.4 ? 'bad' : undefined },
        { label: '30-day budget left', value: (left * 100).toFixed(1) + ' %', tone: left < 0.5 ? 'bad' : left < 0.85 ? 'warn' : 'good' },
        { label: 'pages', value: st.pages },
      ]);
      $('#ro-i-integ').innerHTML = c.stats([
        { label: 'checksum mismatches (docs)', value: st.div, tone: st.div ? 'bad' : 'good' },
        { label: 'acked ops lost/overwritten', value: st.lost, tone: st.lost ? 'bad' : 'good' },
        { label: 'stale writes fenced', value: st.fenced, tone: st.fenced ? 'good' : undefined },
        { label: 'owner crashes', value: st.crashes, tone: st.crashes > 5 ? 'bad' : undefined },
        { label: 'docs quarantined', value: st.quar },
      ]);
      const bmax = Math.min(300, Math.max(30, Math.max(...st.b5, ...st.b60) * 1.1));
      const clip = (a, mx) => a.map((v) => Math.min(v, mx));
      sim.lineChart($('#ro-i-burn'), { series: [
        { name: '5 m', color: '#f97316', data: clip(st.b5, bmax) },
        { name: '1 h', color: '#ef4444', data: clip(st.b60, bmax) },
        { name: '14.4× page', color: '#64748b', data: st.b5.map(() => 14.4) },
      ], yMax: bmax, fmtY: (v) => v.toFixed(0) + '×' });
      const lmax = Math.min(2500, Math.max(400, Math.max(...st.p99) * 1.1));
      sim.lineChart($('#ro-i-lat'), { series: [
        { name: 'p99 ack', color: '#60a5fa', data: clip(st.p99, lmax) },
        { name: '200 ms SLO', color: '#64748b', data: st.p99.map(() => 200) },
      ], yMax: lmax, fmtY: (v) => Math.round(v) + '' });
    }

    function run() {
      if (handle) clearInterval(handle);
      handle = ctx.interval(() => { if (!paused) { step(false); draw(); } }, Number($('#ro-i-speed').value));
    }
    KINDS.forEach((k) => $('#ro-inj-' + k).addEventListener('click', () => inject(k)));
    MITS.forEach((k) => $('#ro-m-' + k).addEventListener('change', () => log.log(`t=${st.t}m mitigation <b>${k}</b> ${m(k) ? 'ON' : 'OFF'}`, 'info')));
    $('#ro-i-all').addEventListener('click', () => { MITS.forEach((k) => ($('#ro-m-' + k).checked = true)); log.log(`t=${st.t}m all production mitigations ON`, 'ok'); });
    $('#ro-i-none').addEventListener('click', () => { MITS.forEach((k) => ($('#ro-m-' + k).checked = false)); log.log(`t=${st.t}m all mitigations OFF`, 'warn'); });
    $('#ro-i-pause').addEventListener('click', () => { paused = !paused; $('#ro-i-pause').textContent = paused ? '▶ Resume' : '⏸ Pause'; });
    $('#ro-i-speed').addEventListener('change', run);
    $('#ro-i-reset').addEventListener('click', reset);
    reset();
    run();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 2: load-shedding ladder                                          */
  /* ------------------------------------------------------------------ */
  function wireLadder(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const CLASSES = [
      { k: 'edits', name: 'edits + acks', share: 35, col: '#22c55e' },
      { k: 'reads', name: 'opens / resumes', share: 15, col: '#3b82f6' },
      { k: 'pres', name: 'presence / cursors', share: 30, col: '#a78bfa' },
      { k: 'view', name: 'viewer fan-out', share: 12, col: '#22d3ee' },
      { k: 'bg', name: 'background (index, thumbs, export)', share: 8, col: '#f59e0b' },
    ];
    const MULT = [
      { edits: 1, reads: 1, pres: 1, view: 1, bg: 1 },
      { edits: 1, reads: 1, pres: 0.25, view: 1, bg: 1 },
      { edits: 1, reads: 1, pres: 0, view: 0.8, bg: 0 },
      { edits: 0.1, reads: 1, pres: 0, view: 0.8, bg: 0 },
      { edits: 0.05, reads: 0.3, pres: 0, view: 0.5, bg: 0 },
    ];
    const MSG = [
      'Full features.',
      'Presence throttled to 2/s: cursors look a little jumpy. Nobody files a ticket.',
      'Presence off, background work queued: "Some features are temporarily unavailable". Edits fully served.',
      'Read-only: "Editing is paused, your changes are kept on this device." Ops are rejected cheaply and queued client-side.',
      'Offline queue: no new sessions; open tabs keep typing locally (IndexedDB) and retry with jitter. Nothing is lost.',
    ];
    $('#ro-l-legend').innerHTML = CLASSES.map((x) => `<span><i style="background:${x.col}"></i>${x.name}</span>`).join('');
    let st;
    function reset() {
      st = { level: 0, spike: 0, util: 0.7, prevUtil: 0.7, cool: 0, calm: 0, hist: { load: [], util: [], lvl: [] } };
      $('#ro-l-load').value = 70; $('#ro-l-load-v').textContent = '70 %';
      $('#ro-l-auto').checked = true; $('#ro-l-level').value = 0;
    }
    function cost(level, offered, retry) {
      const parts = CLASSES.map((x) => (x.share * offered / 100) * MULT[level][x.k] * retry);
      return { parts, total: parts.reduce((a, b) => a + b, 0) };
    }
    function tick() {
      const base = Number($('#ro-l-load').value);
      st.spike *= 0.93; if (st.spike < 1) st.spike = 0;
      const offered = base + st.spike;
      const retry = st.prevUtil > 1 ? 1 + Math.min(1.5, (st.prevUtil - 1) * 2) : 1;
      let cur = cost(st.level, offered, retry);
      const auto = $('#ro-l-auto').checked;
      if (auto) {
        st.cool = Math.max(0, st.cool - 1);
        if (cur.total > 90 && st.level < 4 && st.cool === 0) { st.level++; st.cool = 2; st.calm = 0; cur = cost(st.level, offered, retry); }
        else if (st.level > 0) {
          const lower = cost(st.level - 1, offered, 1).total;
          st.calm = lower < 70 ? st.calm + 1 : 0;
          if (st.calm >= 6) { st.level--; st.calm = 0; st.cool = 2; cur = cost(st.level, offered, retry); }
        }
        $('#ro-l-level').value = st.level;
      } else st.level = Number($('#ro-l-level').value);
      const util = cur.total / 100;
      st.prevUtil = util; st.util = util;
      const success = util <= 1 ? 1 : Math.pow(1 / util, 2);
      const editsOk = MULT[st.level].edits >= 1 ? success : 0;
      const p99 = util < 0.7 ? 120 : util < 1 ? 120 + (util - 0.7) * 1500 : Math.min(8000, 570 + (util - 1) * 4000);
      ['load', 'util', 'lvl'].forEach((k) => { if (st.hist[k].length > 90) st.hist[k].shift(); });
      st.hist.load.push(offered); st.hist.util.push(util * 100); st.hist.lvl.push(st.level * 20);
      const scale = Math.max(cur.total, 100) * 1.08;
      $('#ro-l-bar').innerHTML = cur.parts.map((p, i) => `<div style="width:${(p / scale) * 100}%;background:${CLASSES[i].col}" title="${CLASSES[i].name}">${p / scale > 0.07 ? Math.round(p) + '%' : ''}</div>`).join('') + `<span class="ro-cap100" style="left:${(100 / scale) * 100}%"></span>`;
      root.querySelectorAll('#ro-l-rungs .ro-rung').forEach((el) => el.classList.toggle('on', Number(el.dataset.l) === st.level));
      $('#ro-l-stats').innerHTML = c.stats([
        { label: 'offered load', value: Math.round(offered) + ' %' + (retry > 1 ? ` (+${Math.round((retry - 1) * 100)} % retries)` : '') },
        { label: 'utilisation', value: Math.round(util * 100) + ' %', tone: util > 1 ? 'bad' : util > 0.9 ? 'warn' : 'good' },
        { label: 'rung', value: st.level, tone: st.level >= 3 ? 'bad' : st.level ? 'warn' : 'good' },
        { label: 'requests succeeding', value: Math.round(success * 100) + ' %', tone: success < 0.99 ? 'bad' : 'good' },
        { label: 'edits accepted by server', value: MULT[st.level].edits < 1 ? 'queued on device' : Math.round(editsOk * 100) + ' %', tone: editsOk < 0.99 ? 'bad' : 'good' },
        { label: 'p99 ack', value: MULT[st.level].edits < 1 ? '—' : Math.round(p99) + ' ms', tone: p99 > 200 ? 'bad' : 'good' },
      ]);
      const v = $('#ro-l-msg');
      if (util > 1) { v.className = 'ro-verdict bad'; v.innerHTML = `💥 Congestion collapse: utilisation ${Math.round(util * 100)} %. Only ${Math.round(success * 100)} % of requests succeed; timeouts trigger retries that add ${Math.round((retry - 1) * 100)} % more load. ${auto ? 'The ladder is catching up…' : 'Turn on auto-ladder.'}`; }
      else { v.className = 'ro-verdict ' + (st.level >= 3 ? 'warn' : 'good'); v.innerHTML = `Rung ${st.level}: ${MSG[st.level]}`; }
      sim.lineChart($('#ro-l-chart'), { series: [
        { name: 'offered %', color: '#94a3b8', data: st.hist.load },
        { name: 'utilisation %', color: '#ef4444', data: st.hist.util },
        { name: 'rung × 20', color: '#a78bfa', data: st.hist.lvl },
      ], yMin: 0, yMax: Math.max(150, ...st.hist.load, ...st.hist.util) * 1.05, fmtY: (x) => Math.round(x) + '' });
    }
    $('#ro-l-load').addEventListener('input', () => { $('#ro-l-load-v').textContent = $('#ro-l-load').value + ' %'; });
    $('#ro-l-spike').addEventListener('click', () => { st.spike += 120; });
    $('#ro-l-level').addEventListener('change', () => { $('#ro-l-auto').checked = false; st.level = Number($('#ro-l-level').value); });
    $('#ro-l-reset').addEventListener('click', () => { reset(); tick(); });
    reset();
    tick();
    ctx.interval(tick, 400);
  }

  /* ------------------------------------------------------------------ */
  /* Lab 3: corruption recovery                                           */
  /* ------------------------------------------------------------------ */
  function wireCorrupt(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const N = 120, SNAP = 25, ROT = 100, BAD = [106, 110], GAP = 113;
    const WORDS = ['launch', 'offline', 'mode', 'Q3', 'owners', 'risks', 'beta', 'metrics', 'latency', 'Ana', 'Raj', 'Mei', 'cells', 'budget', 'review', 'docs', 'ship', 'fix', 'search', 'export'];
    const ck = (s) => sim.fnv1a(s);
    const apply = (s, op) => {
      const pos = Math.max(0, Math.min(s.length, op.pos));
      return op.t === 'ins' ? s.slice(0, pos) + op.text + s.slice(pos) : s.slice(0, pos) + s.slice(Math.min(s.length, pos + op.len));
    };
    // deterministic history
    const rng = sim.rng(1907);
    const truth = ['Plan: ship offline mode. '];
    const ops = [null];
    for (let r = 1; r <= N; r++) {
      const s = truth[r - 1];
      const spaces = [0]; for (let i = 0; i < s.length; i++) if (s[i] === ' ') spaces.push(i + 1);
      let op;
      if (s.length > 60 && rng() < 0.35) {
        const p = spaces[Math.floor(rng() * spaces.length)];
        const nextSp = s.indexOf(' ', p); op = { t: 'del', pos: p, len: nextSp > p ? nextSp - p + 1 : 1 };
      } else op = { t: 'ins', pos: spaces[Math.floor(rng() * spaces.length)], text: WORDS[Math.floor(rng() * WORDS.length)] + ' ' };
      op.ck = 0; ops.push(op);
      truth.push(apply(s, op)); op.ck = ck(truth[r]);
    }
    const snaps = {}; for (let r = 0; r <= N; r += SNAP) snaps[r] = { rev: r, content: truth[r], ck: ck(truth[r]) };
    const mutate = (op) => (op.t === 'ins' ? Object.assign({}, op, { text: op.text.replace(/^(.)/, (x) => x.toUpperCase()).replace(/ $/, '_ '), pos: op.pos + 1 }) : Object.assign({}, op, { len: op.len + 2 }));
    const log = sim.logger($('#ro-c-log'), { max: 150 });
    let st, anim = null;

    function reset() {
      if (anim) { clearInterval(anim); anim = null; }
      st = { rot: false, bad: false, gap: false, cls: {}, cur: -1, result: null, scrubbed: { rot: false, gap: false, bad: false } };
      log.clear();
      log.log(`Doc d_Plan: ${N} revs, snapshots at ${Object.keys(snaps).filter((r) => r > 0).join(', ')}. Each op row stores <span class="mono">post_ck = fnv1a(doc after op)</span>.`, 'info');
      $('#ro-c-verdict').style.display = 'none';
      paint(); stats(); showDoc(null);
    }
    function baseCls(r) {
      if (st.cls[r]) return st.cls[r];
      if (r === GAP && st.gap) return 'gap';
      if (r === ROT && st.rot) return 'rot';
      if (st.bad && r >= BAD[0] && r <= BAD[1]) return 'bad';
      if (r % SNAP === 0) return 'snap';
      return 'ok';
    }
    function paint() {
      let h = '';
      for (let r = 1; r <= N; r++) {
        const cl = baseCls(r);
        const lab = cl === 'snap' || (r % SNAP === 0 && cl !== 'gap') ? 'S' : cl === 'bad' ? '✗' : cl === 'gap' ? '' : '';
        h += `<div class="ro-cell ${cl}${st.cur === r ? ' cur' : ''}" title="rev ${r}">${lab}</div>`;
      }
      $('#ro-c-strip').innerHTML = h;
    }
    function stats(x) {
      x = x || {};
      $('#ro-c-stats').innerHTML = c.stats([
        { label: 'started from', value: x.from != null ? 'snapshot@' + x.from : '—' },
        { label: 'ops replayed', value: x.replayed || 0 },
        { label: 'checksums verified', value: x.verified || 0 },
        { label: 'repaired / fetched', value: x.fixed || 0, tone: x.fixed ? 'good' : undefined },
        { label: 'revs lost', value: x.lost || 0, tone: x.lost ? 'bad' : undefined },
      ]);
    }
    function showDoc(final) {
      const t = truth[N];
      if (final == null) { $('#ro-c-doc').textContent = t; return; }
      if (final === t) { $('#ro-c-doc').textContent = final; return; }
      let a = 0; while (a < t.length && a < final.length && t[a] === final[a]) a++;
      let b = 0; while (b < t.length - a && b < final.length - a && t[t.length - 1 - b] === final[final.length - 1 - b]) b++;
      const esc = c.esc;
      $('#ro-c-doc').innerHTML = esc(final.slice(0, a)) + `<del>${esc(t.slice(a, t.length - b))}</del><ins>${esc(final.slice(a, final.length - b))}</ins>` + esc(final.slice(final.length - b));
      return Math.max(t.length - a - b, final.length - a - b);
    }
    function scrub() {
      if (!$('#ro-c-scrub').checked) return;
      if (st.rot && !st.scrubbed.rot) { st.scrubbed.rot = true; st.rot = false; st.cls[ROT] = 'fixed'; log.log(`🧹 scrubber: snapshot@${ROT} ck mismatch → re-materialised from snapshot@${ROT - SNAP} + ops ${ROT - SNAP + 1}–${ROT} (all verified). Fixed before any user opened the doc.`, 'ok'); }
      if (st.gap && !st.scrubbed.gap) { st.scrubbed.gap = true; st.gap = false; st.cls[GAP] = 'fixed'; log.log(`🧹 scrubber: rev ${GAP} missing in primary → copied from replica cluster, chain re-verified.`, 'ok'); }
      if (st.bad && !st.scrubbed.bad) { st.scrubbed.bad = true; log.log(`🧹 scrubber: post_ck mismatch at revs ${BAD[0]}–${BAD[1]} (deploy v2025.10.3) → doc pinned read-only, deploy auto-rolled back, owner paged. Repair needs a decision: press Recover.`, 'warn'); }
      paint();
    }
    function inject(kind) {
      if (anim) return;
      st.cls = Object.fromEntries(Object.entries(st.cls).filter(([, v]) => v === 'fixed' && false));
      st.cur = -1; $('#ro-c-verdict').style.display = 'none';
      if (kind === 'rot') { st.rot = true; st.scrubbed.rot = false; log.log(`🧱 bit-rot: a byte flipped in snapshot@${ROT}'s blob. Its stored ck no longer matches its content.`, 'warn'); }
      if (kind === 'bad') { st.bad = true; st.scrubbed.bad = false; log.log(`🐛 buggy deploy stored revs ${BAD[0]}–${BAD[1]} with off-by-one positions. The <i>raw client ops</i> are still in the audit log.`, 'warn'); }
      if (kind === 'gap') { st.gap = true; st.scrubbed.gap = false; log.log(`🕳 rev ${GAP} missing from the primary op log (lost write during a tablet move).`, 'warn'); }
      if (!$('#ro-c-scrub').checked) log.log('No scrubber running: nobody notices until someone opens the doc.', 'dim');
      scrub(); paint(); showDoc(null);
    }

    function plan() {
      const verify = $('#ro-c-verify').checked, strat = $('#ro-c-strat').value;
      const steps = []; const x = { from: null, replayed: 0, verified: 0, fixed: 0, lost: 0 };
      let from = ROT;
      const snapBad = st.rot;
      if (snapBad && verify) {
        steps.push({ r: ROT, cls: 'rot', msg: `load snapshot@${ROT} → crc mismatch ✗ → fall back`, kind: 'err' });
        from = ROT - SNAP;
        steps.push({ r: from, cls: 'snap', msg: `load snapshot@${from} → crc ok ✓`, kind: 'ok' });
      } else steps.push({ r: from, cls: snapBad ? 'rot' : 'snap', msg: `load snapshot@${from}` + (verify ? ' → crc ok ✓' : ' (no verification)'), kind: snapBad ? 'warn' : 'ok' });
      x.from = from;
      let doc = snapBad && !verify ? snaps[ROT].content.replace('offline', 'offl1ne') : snaps[from].content;
      let rev = from;
      for (let r = from + 1; r <= N; r++) {
        let op = ops[r]; let cls = 'ok'; let msg = null; let kind = 'info';
        if (r === GAP && st.gap) {
          msg = `rev ${r} missing → fetched from replica (+38 ms), its ck matches ✓`; kind = 'ok'; cls = 'fixed'; x.fixed++;
        }
        const isBad = st.bad && r >= BAD[0] && r <= BAD[1];
        const stored = isBad ? mutate(op) : op;
        const next = apply(doc, stored);
        x.replayed++;
        if (verify && ck(next) !== op.ck) {
          if (isBad && strat === 'retransform') {
            doc = apply(doc, op); x.verified++; x.fixed++;
            steps.push({ r, cls: 'fixed', msg: `rev ${r}: post_ck mismatch ✗ → re-transformed raw client op (client_seq from audit log) with fixed code → ck ok ✓`, kind: 'ok' });
            rev = r; continue;
          }
          steps.push({ r, cls: 'bad', msg: `rev ${r}: post_ck mismatch ✗ → <b>roll back</b> to rev ${r - 1}; revs ${r}–${N} discarded`, kind: 'err' });
          for (let k = r; k <= N; k++) { steps.push({ r: k, cls: 'lost' }); x.lost++; }
          break;
        }
        if (verify) x.verified++;
        doc = next; rev = r;
        steps.push({ r, cls: isBad ? 'bad' : cls, msg, kind });
      }
      return { steps, x, doc, verify, strat };
    }

    function recover() {
      if (anim) return;
      st.cls = {}; if (st.scrubbed.rot) st.cls[ROT] = 'fixed'; if (st.scrubbed.gap) st.cls[GAP] = 'fixed';
      const p = plan();
      log.log(`▶ open doc → recover (verify ${p.verify ? 'ON' : 'OFF'}, bad-op repair: ${p.strat})`, 'info');
      let i = 0; const live = { from: p.x.from, replayed: 0, verified: 0, fixed: 0, lost: 0 };
      $('#ro-c-verdict').style.display = 'none';
      anim = ctx.interval(() => {
        for (let k = 0; k < 2 && i < p.steps.length; k++, i++) {
          const s = p.steps[i];
          st.cls[s.r] = s.cls; st.cur = s.r;
          if (s.msg) log.log(s.msg, s.kind);
          if (s.cls === 'lost') live.lost++; else if (s.r > p.x.from) { live.replayed++; if (p.verify && s.cls !== 'bad') live.verified++; if (s.cls === 'fixed') live.fixed++; }
        }
        paint(); stats(live);
        if (i >= p.steps.length) {
          clearInterval(anim); anim = null; st.cur = -1; paint(); stats(p.x);
          const diff = showDoc(p.doc);
          const v = $('#ro-c-verdict'); v.style.display = '';
          if (p.doc === truth[N]) { v.className = 'ro-verdict good'; v.innerHTML = `✓ Recovered exactly: final crc ${ck(p.doc).toString(16)} matches the truth. A fresh snapshot@${N} is written so the next open is fast.`; }
          else if (p.x.lost) { v.className = 'ro-verdict warn'; v.innerHTML = `⚠ Consistent but lossy: rolled back to rev ${N - p.x.lost}; ${p.x.lost} revs of real user work gone. Users must be told, and this is why we keep raw client ops.`; }
          else { v.className = 'ro-verdict bad'; v.innerHTML = `✗ Silent corruption: the served doc differs from what users typed (${diff} chars), and nothing was paged. This is what checksum verification prevents.`; }
          log.log('done.', 'dim');
        }
      }, 40);
    }
    $('#ro-c-rot').addEventListener('click', () => inject('rot'));
    $('#ro-c-bad').addEventListener('click', () => inject('bad'));
    $('#ro-c-gap').addEventListener('click', () => inject('gap'));
    $('#ro-c-scrub').addEventListener('change', () => { log.log(`background scrubber ${$('#ro-c-scrub').checked ? 'ON (verifies every snapshot + op chain daily)' : 'OFF'}`, 'info'); scrub(); });
    $('#ro-c-recover').addEventListener('click', recover);
    $('#ro-c-reset').addEventListener('click', reset);
    reset();
  }

  CA.register({
    id: 'reliability-observability',
    section: 'global',
    order: 190,
    title: 'Reliability & Observability',
    level: 'Expert',
    minutes: 40,
    labs: 3,
    tags: ['slo', 'sli', 'error budget', 'burn rate', 'fencing', 'poison op', 'hot doc', 'reconnect storm', 'load shedding', 'degradation', 'checksums', 'snapshot', 'replay', 'chaos'],
    summary: 'User-centric SLOs and burn-rate alerts, integrity as a zero-tolerance SLI, the failure modes of a real-time editor and their mitigations, a load-shedding ladder, and corruption recovery via snapshot + verified replay.',
    render(root, ctx) {
      root.innerHTML = STYLE + sIntro() + sSLO() + sFailureModes() + sLabIncident() + sObservability() + sDegradation() + sCorruption() + sChaos() + sDialogue() + sScenarios() + sHard() + sQuiz() + sTakeaways();
      wireIncident(root, ctx);
      wireLadder(root, ctx);
      wireCorrupt(root, ctx);
    },
  });
})();
