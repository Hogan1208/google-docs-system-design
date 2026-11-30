/* Module 05 — From 1 user to 1 billion: the Google Docs scaling journey (S0 → S5) */
(function () {
  const { c, sim } = CA;
  const S = {}; // section builders, assembled in render()

  /* ------------------------------------------------------------------ */
  /* Styles                                                              */
  /* ------------------------------------------------------------------ */
  S.style = () => `<style>
    .m-scaling-journey .sj-stage { border-left: 4px solid var(--accent2); padding: 2px 0 2px 14px; margin: 18px 0; }
    .m-scaling-journey .sj-stage-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 8px; }
    .m-scaling-journey .sj-chip { font-family: var(--mono); font-size: 0.78em; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); background: var(--bg2); }
    .m-scaling-journey .sj-chip.t { color: #93c5fd; } .m-scaling-journey .sj-chip.b { color: #fca5a5; }
    .m-scaling-journey .sj-chip.f { color: #86efac; } .m-scaling-journey .sj-chip.d { color: #fde68a; }
    .m-scaling-journey .sj-ladder { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; margin: 14px 0; }
    .m-scaling-journey .sj-rung { background: var(--bg2); border: 1px solid var(--border); border-radius: 10px; padding: 8px 10px; position: relative; }
    .m-scaling-journey .sj-rung b { display: block; color: #c4b5fd; font-size: 0.82em; font-family: var(--mono); }
    .m-scaling-journey .sj-rung .big { font-size: 1.25em; font-weight: 700; color: var(--text); }
    .m-scaling-journey .sj-rung .lbl { font-size: 0.78em; color: var(--muted); line-height: 1.35; }
    .m-scaling-journey .sj-rung .bar { height: 5px; border-radius: 3px; background: linear-gradient(90deg, #22c55e, #eab308, #ef4444); margin-top: 6px; }
    .m-scaling-journey .sj-svg { width: 100%; height: auto; display: block; background: #0a1122; border: 1px solid var(--border); border-radius: 10px; }
    .m-scaling-journey .sj-svg text { font-family: var(--mono); }
    .m-scaling-journey .sj-db { border: 1px solid #a16207; background: linear-gradient(180deg, #1c1606, #0f172a 60%); border-radius: 12px; padding: 10px 14px; margin: 14px 0; }
    .m-scaling-journey .sj-db-head { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
    .m-scaling-journey .sj-db-head h4 { margin: 0; color: #fde68a; }
    .m-scaling-journey .sj-stores { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
    .m-scaling-journey .sj-store { font-size: 0.8em; font-family: var(--mono); border-radius: 6px; padding: 2px 8px; border: 1px solid; }
    .m-scaling-journey .sj-store.sql { color: #fde68a; border-color: #a16207; } .m-scaling-journey .sj-store.kv { color: #5eead4; border-color: #0f766e; }
    .m-scaling-journey .sj-store.obj { color: #93c5fd; border-color: #1d4ed8; } .m-scaling-journey .sj-store.mem { color: #fca5a5; border-color: #b91c1c; }
    .m-scaling-journey .sj-store.q { color: #fdba74; border-color: #c2410c; } .m-scaling-journey .sj-store.new { box-shadow: 0 0 0 2px #16a34a inset; }
    .m-scaling-journey .sj-db table td:first-child { white-space: nowrap; }
    .m-scaling-journey .sj-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 6px 14px; padding: 10px 12px; background: var(--bg2); border: 1px solid var(--border); border-radius: 8px; margin: 10px 0; }
    .m-scaling-journey .sj-grid label { display: flex; gap: 6px; align-items: center; font-size: 0.88em; }
    .m-scaling-journey .sj-grid input[type=range] { width: 110px; }
    .m-scaling-journey #sj-arch { height: 400px; }
    .m-scaling-journey .sj-chal { padding: 10px 12px; border: 1px dashed #7c3aed; border-radius: 10px; background: #150d2b; margin: 10px 0; }
    .m-scaling-journey .sj-chal h4 { margin: 0 0 6px; }
    .m-scaling-journey .sj-pass { color: var(--good); font-weight: 700; } .m-scaling-journey .sj-fail { color: var(--bad); font-weight: 700; }
    .m-scaling-journey .sj-dbmini { font-size: 0.84em; margin-top: 8px; padding: 8px 10px; border: 1px solid #a16207; border-radius: 8px; background: #17130a; }
    .m-scaling-journey #sj-risk .stat-value, .m-scaling-journey #sj-bn .stat-value, .m-scaling-journey #sj-n1 .stat-value { font-size: 15px; line-height: 1.35; }
    .m-scaling-journey .sj-step-bar { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin: 6px 0 10px; }
    .m-scaling-journey .sj-step-bar .btn.on { border-color: var(--accent2); background: #241a46; }
    .m-scaling-journey .sj-phase { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin: 8px 0; }
    .m-scaling-journey .sj-phase div { text-align: center; font-size: 0.8em; padding: 4px; border-radius: 6px; border: 1px solid var(--border); color: var(--muted); }
    .m-scaling-journey .sj-phase div.on { color: #fff; border-color: var(--accent2); background: #241a46; }
    .m-scaling-journey .sj-phase div.done { color: #a7f3d0; }
    .m-scaling-journey .sj-gauge { height: 16px; background: #1e293b; border-radius: 8px; overflow: hidden; position: relative; margin: 4px 0; }
    .m-scaling-journey .sj-gauge > i { display: block; height: 100%; width: 0; background: var(--good); transition: width .25s linear, background .25s; }
    .m-scaling-journey .sj-gauge > span { position: absolute; right: 8px; top: -1px; font-size: 0.78em; font-family: var(--mono); }
    .m-scaling-journey .sj-narr { min-height: 92px; padding: 8px 12px; border-radius: 8px; background: var(--bg2); border: 1px solid var(--border); font-size: 0.92em; }
    .m-scaling-journey .sj-hot-row { display: grid; grid-template-columns: 1.1fr 1fr; gap: 14px; }
    .m-scaling-journey #sj3-canvas { height: 260px; }
    .m-scaling-journey #sj3-bars { height: 200px; }
    @media (max-width: 900px) { .m-scaling-journey .sj-ladder { grid-template-columns: repeat(3, 1fr); } .m-scaling-journey .sj-hot-row { grid-template-columns: 1fr; } }
  </style>`;

  const stageHead = (n, name, traffic, breaks, fix, cost) => `
    <div class="sj-stage-head">
      <span class="sj-chip">S${n}</span><b>${name}</b>
      <span class="sj-chip t">⚡ ${traffic}</span>
      <span class="sj-chip b">💥 ${breaks}</span>
      <span class="sj-chip f">🔧 ${fix}</span>
      <span class="sj-chip d">💰 ${cost}</span>
    </div>`;

  /* ------------------------------------------------------------------ */
  /* Compact SVG architecture diagrams (shared by stage sections + lab 2) */
  /* ------------------------------------------------------------------ */
  const KIND = {
    client: ['#1e293b', '#64748b'],
    edge: ['#0c1f3d', '#38bdf8'],
    svc: ['#0f1d3a', '#3b82f6'],
    state: ['#1d1440', '#a78bfa'],
    sql: ['#241b05', '#eab308'],
    kv: ['#052420', '#14b8a6'],
    obj: ['#0b1a33', '#60a5fa'],
    mem: ['#2a0d0d', '#f87171'],
    q: ['#2a1405', '#f97316'],
    zone: ['transparent', '#334155'],
  };
  // box: [id, x, y, w, h, label, sub, kind, isNew]
  const DIAG = [
    {
      boxes: [
        ['cli', 20, 95, 120, 60, '🌐 Browsers', '10 editors', 'client'],
        ['vm', 200, 40, 380, 170, '1 VM (2 vCPU, 4 GB)', '', 'zone'],
        ['app', 225, 95, 140, 60, 'Web app', 'PUT /docs/:id', 'svc'],
        ['pg', 415, 95, 145, 60, 'Postgres', 'documents.content', 'sql'],
        ['bk', 630, 95, 140, 60, 'pg_dump nightly', '→ object storage', 'obj'],
      ],
      edges: [['cli', 'app', 'whole doc'], ['app', 'pg', 'UPDATE'], ['pg', 'bk', '']],
    },
    {
      boxes: [
        ['cli', 20, 95, 120, 60, '🌐 Browsers', 'WebSocket', 'client'],
        ['app', 205, 70, 200, 110, 'App + collab server', 'WS · OT engine per open doc', 'state', 1],
        ['pg', 470, 60, 170, 130, 'Postgres', 'doc_operations · doc_snapshots', 'sql', 1],
        ['bk', 670, 95, 110, 60, 'WAL archive', 'PITR', 'obj', 1],
      ],
      edges: [['cli', 'app', 'ops ⇄ acks'], ['app', 'pg', 'INSERT op'], ['pg', 'bk', '']],
    },
    {
      boxes: [
        ['cli', 10, 95, 95, 60, '🌐 Clients', '60K sockets', 'client'],
        ['lb', 125, 95, 90, 60, 'L7 LB', 'WS-aware', 'edge', 1],
        ['api', 240, 25, 130, 55, 'API tier ×8', 'stateless', 'svc', 1],
        ['col', 240, 120, 130, 80, 'Collab ×8', '1 owner / doc', 'state', 1],
        ['red', 400, 175, 140, 55, 'Redis', 'leases · presence', 'mem', 1],
        ['pg', 420, 50, 140, 80, 'PG primary', 'ops (16 parts)', 'sql'],
        ['rep', 600, 25, 120, 50, 'Replicas ×2', 'list / meta reads', 'sql', 1],
        ['obj', 600, 160, 120, 50, 'Object store', 'images (blobs)', 'obj', 1],
      ],
      edges: [['cli', 'lb'], ['lb', 'api'], ['lb', 'col'], ['col', 'pg', 'fenced commit'], ['api', 'rep'], ['col', 'red'], ['pg', 'rep', 'WAL'], ['api', 'obj']],
    },
    {
      boxes: [
        ['cli', 10, 100, 85, 55, '🌐 Clients', '1.2M sockets', 'client'],
        ['lb', 110, 100, 70, 55, 'LB', '', 'edge'],
        ['api', 200, 30, 115, 50, 'API tier', '', 'svc'],
        ['col', 200, 160, 115, 60, 'Collab ×120', 'owner / doc', 'state'],
        ['az', 340, 10, 120, 45, 'Authz', 'Zanzibar tuples', 'svc', 1],
        ['sql', 345, 75, 135, 60, 'Sharded SQL', '64 × doc_id', 'sql', 1],
        ['bt', 345, 170, 135, 60, 'Bigtable', 'doc_ops doc#rev', 'kv', 1],
        ['gcs', 510, 170, 120, 60, 'GCS', 'snapshots/*.pb.zst', 'obj', 1],
        ['kaf', 510, 70, 110, 55, 'Kafka', 'outbox → topics', 'q', 1],
        ['es', 650, 20, 120, 45, 'Search (ES)', '', 'svc', 1],
        ['ud', 650, 80, 120, 45, 'user_docs', 'by user_id', 'sql', 1],
        ['cmp', 650, 180, 120, 45, 'Compaction', 'workers', 'svc', 1],
      ],
      edges: [['cli', 'lb'], ['lb', 'api'], ['lb', 'col'], ['api', 'az'], ['api', 'sql'], ['col', 'bt', 'CheckAndMutate'], ['col', 'gcs'], ['sql', 'kaf', 'outbox'], ['kaf', 'es'], ['kaf', 'ud'], ['kaf', 'cmp'], ['cmp', 'gcs']],
    },
    {
      boxes: [
        ['cli', 10, 100, 85, 55, '🌐 Clients', '24M sockets', 'client'],
        ['gw', 115, 85, 105, 85, 'Edge gateways', '~750K sockets/node', 'edge', 1],
        ['rt', 245, 10, 125, 45, 'doc_routes', 'doc → server+epoch', 'sql', 1],
        ['ss', 245, 85, 125, 85, 'Doc session srv', 'OT · batching', 'state'],
        ['fan', 245, 190, 125, 50, 'Fan-out tier', 'hot-doc viewers', 'edge', 1],
        ['cache', 400, 10, 120, 45, 'Caches', 'ACL · meta · snap', 'mem', 1],
        ['bt', 400, 85, 120, 55, 'Bigtable (30 d)', 'hot ops', 'kv'],
        ['gcs', 400, 165, 120, 55, 'GCS', 'snaps + history', 'obj'],
        ['sql', 550, 85, 110, 55, 'Sharded SQL', 'metadata', 'sql'],
        ['kaf', 550, 165, 110, 55, 'Kafka', 'change stream', 'q'],
        ['q', 680, 85, 100, 55, 'Quotas', 'rate limits', 'mem', 1],
      ],
      edges: [['cli', 'gw'], ['gw', 'ss', 'by doc_id'], ['gw', 'rt'], ['ss', 'fan'], ['fan', 'gw'], ['ss', 'bt'], ['bt', 'gcs', 'tier ≥30d'], ['ss', 'cache'], ['ss', 'sql'], ['sql', 'kaf'], ['gw', 'q']],
    },
    {
      boxes: [
        ['eu', 10, 25, 90, 45, '🇪🇺 users', '', 'client'],
        ['us', 10, 105, 90, 45, '🇺🇸 users', '', 'client'],
        ['ap', 10, 185, 90, 45, '🌏 users', '', 'client'],
        ['ge', 125, 25, 95, 205, 'Global edge', 'gateways (nearest PoP)', 'edge', 1],
        ['r1', 245, 15, 200, 105, 'Home region A (cells)', '', 'zone', 1],
        ['c1', 255, 40, 85, 70, 'Cell 1..k', 'S4 stack', 'state', 1],
        ['o1', 350, 40, 85, 70, 'Op log', '3 zones sync', 'kv', 1],
        ['r2', 245, 135, 200, 105, 'Home region B (cells)', '', 'zone', 1],
        ['c2', 255, 160, 85, 70, 'Cell 1..k', 'S4 stack', 'state', 1],
        ['o2', 350, 160, 85, 70, 'Op log', '3 zones sync', 'kv', 1],
        ['sp', 480, 85, 140, 70, 'Spanner (global)', 'docs · ACL · user_docs', 'sql', 1],
        ['bk', 650, 85, 125, 70, 'Paired region', 'async op-log replica', 'kv', 1],
      ],
      edges: [['eu', 'ge'], ['us', 'ge'], ['ap', 'ge'], ['ge', 'c1', 'home=A'], ['ge', 'c2', 'home=B'], ['c1', 'o1'], ['c2', 'o2'], ['c1', 'sp'], ['c2', 'sp'], ['o1', 'bk', 'async'], ['o2', 'bk']],
    },
  ];

  function boxOf(st, id) {
    return DIAG[st].boxes.find((b) => b[0] === id);
  }
  function anchor(b, toward) {
    const cx = b[1] + b[3] / 2, cy = b[2] + b[4] / 2;
    const tx = toward[1] + toward[3] / 2, ty = toward[2] + toward[4] / 2;
    const dx = tx - cx, dy = ty - cy;
    const sx = Math.abs(dx) / (b[3] / 2 || 1), sy = Math.abs(dy) / (b[4] / 2 || 1);
    const s = Math.max(sx, sy) || 1;
    return [cx + dx / s, cy + dy / s];
  }
  function edgePts(st, e) {
    const a = boxOf(st, e[0]), b = boxOf(st, e[1]);
    return [anchor(a, b), anchor(b, a)];
  }
  // returns an SVG string for stage st. opts: {id, hot: boxId, showNew}
  function svgArch(st, opts) {
    const o = opts || {};
    const D = DIAG[st];
    const edges = D.edges
      .map((e) => {
        const [[x1, y1], [x2, y2]] = edgePts(st, e);
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#2b4a7a" stroke-width="1.6" marker-end="url(#${o.id || 'sj'}-arr)"/>` +
          (e[2] ? `<text x="${mx.toFixed(0)}" y="${(my - 4).toFixed(0)}" fill="#7dd3fc" font-size="9.5" text-anchor="middle">${c.esc(e[2])}</text>` : '');
      })
      .join('');
    const boxes = D.boxes
      .map((b) => {
        const [id, x, y, w, h, label, sub, kind, isNew] = b;
        const [fill, stroke] = KIND[kind];
        const hot = o.hot === id;
        const nw = o.showNew !== false && isNew;
        if (kind === 'zone')
          return `<g data-box="${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="none" stroke="${nw ? '#16a34a' : stroke}" stroke-dasharray="5 4"/><text x="${x + 8}" y="${y + 14}" fill="#94a3b8" font-size="10">${c.esc(label)}</text></g>`;
        return `<g data-box="${id}" class="${hot ? 'sj-hotbox' : ''}">
          <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${fill}" stroke="${hot ? '#ef4444' : nw ? '#22c55e' : stroke}" stroke-width="${hot || nw ? 2.4 : 1.4}"/>
          <text x="${x + w / 2}" y="${y + h / 2 - (sub ? 3 : -4)}" fill="#e2e8f0" font-size="11.5" font-weight="700" text-anchor="middle">${c.esc(label)}</text>
          ${sub ? `<text x="${x + w / 2}" y="${y + h / 2 + 12}" fill="#94a3b8" font-size="9.5" text-anchor="middle">${c.esc(sub)}</text>` : ''}
          ${nw ? `<text x="${x + w - 4}" y="${y - 3}" fill="#4ade80" font-size="9" font-weight="700" text-anchor="end">NEW</text>` : ''}
          ${hot ? `<text x="${x + 4}" y="${y - 3}" fill="#f87171" font-size="10" font-weight="700">💥 breaks next</text>` : ''}
        </g>`;
      })
      .join('');
    return `<svg class="sj-svg" ${o.id ? `id="${o.id}"` : ''} viewBox="0 0 790 250" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Stage S${st} architecture">
      <defs><marker id="${o.id || 'sj'}-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#3b6aa8"/></marker></defs>
      ${edges}${boxes}<g class="sj-dots"></g></svg>`;
  }
  // per-stage "what breaks next" box (static diagrams)
  const HOT = ['pg', 'app', 'pg', 'col', 'cli', null];

  /* ------------------------------------------------------------------ */
  /* "Database at this stage" panel                                      */
  /* ------------------------------------------------------------------ */
  function dbPanel(p) {
    return `<div class="sj-db">
      <div class="sj-db-head"><h4>🗄️ Database at this stage — ${p.title}</h4>
        <a class="small" href="#/database-at-every-stage">Full schema, sample rows &amp; migrations → Database at every stage</a></div>
      <div class="sj-stores">${p.stores.map((s) => `<span class="sj-store ${s[1]}${s[2] ? ' new' : ''}">${s[0]}${s[2] ? ' · NEW' : ''}</span>`).join('')}</div>
      ${c.table(['Table / keyspace', 'Key columns', 'Key · partitioning', 'Size at this stage'], p.tables)}
      ${p.queries ? c.code(p.queries, { lang: p.lang || 'sql', title: p.qtitle || 'The queries that matter at this stage' }) : ''}
      ${p.note ? `<p class="small muted" style="margin:6px 0 0">${p.note}</p>` : ''}
    </div>`;
  }

  /* ------------------------------------------------------------------ */
  /* Intro + traffic model                                               */
  /* ------------------------------------------------------------------ */
  S.intro = () => `
    <h2>How to read this page</h2>
    <p>This is the spine of the course. We grow one Google-Docs-like system from <b>one user pressing "Save"</b> to
    <b>a billion users editing live</b>, in six stages <b>S0 → S5</b>. Every stage answers the same questions — and every
    stage shows <b>what the database looks like</b> at that point.</p>
    <div class="sj-ladder">
      ${[
        ['S0', '10', 'editors · "Save" button', '1 VM + Postgres'],
        ['S1', '500', 'editors · real-time', '1 box · OT · op log'],
        ['S2', '20K', 'editors · 30K op/s', '8 collab servers · leases'],
        ['S3', '300K', 'editors · 400K op/s', 'split storage by shape'],
        ['S4', '3M', 'editors · 4M op/s', 'gateways · fan-out · tiering'],
        ['S5', '15M', 'editors · 1B users', 'home regions · cells · Spanner'],
      ]
        .map((r, i) => `<div class="sj-rung"><b>${r[0]}</b><span class="big">${r[1]}</span><div class="lbl">${r[2]}<br><span class="dim">${r[3]}</span></div><div class="bar" style="width:${18 + i * 16}%"></div></div>`)
        .join('')}
    </div>
    ${c.callout('key', 'Seven questions per stage — always in this order', `<ol style="margin:4px 0 0">
      <li><b>Traffic</b> — the numbers, and how we derived them.</li>
      <li><b>Architecture</b> — a compact diagram (green = new at this stage).</li>
      <li><b>What breaks</b> — and the <i>metric</i> on the dashboard that shows it.</li>
      <li><b>The fix</b> — the smallest change that buys ~10×.</li>
      <li><b>Trade-offs</b> — what the fix makes possible that was impossible before (new failure modes).</li>
      <li><b>Cost</b> — a ballpark from this page's toy model.</li>
      <li><b>🗄️ Database at this stage</b> — stores, tables, keys, sizes and the queries that matter.</li></ol>`)}
    ${c.callout('tip', 'Neighbours', `Whiteboard versions of every stage live in <a href="#/hld-whiteboard">HLD whiteboard</a>; the full schema evolution with
      migrations in <a href="#/database-at-every-stage">Database at every stage</a>; the stateful tier in <a href="#/collab-server-scaling">Collab server scaling</a>;
      op log &amp; snapshots in <a href="#/storage-oplog-snapshots">Storage: op log &amp; snapshots</a>.`)}

    <h2>The traffic model (derive it out loud)</h2>
    <p>For a collaborative editor, "requests per second" is the wrong unit. Three numbers drive everything:
    <b>concurrent editors</b> (→ op messages/s and sockets), <b>doc opens/s</b> (→ snapshot reads), and <b>op-log bytes/day</b> (→ storage).</p>
    ${c.steps([
      { title: 'Op messages per editor', html: `Typing ≈ 5 chars/s, but clients <b>batch every 100–200 ms</b> and people type only ~30 % of the time →
        <b>≈ 1–1.5 op msgs/s</b> average per active editor, <b>~3/s</b> peak bursts. So <code>op msgs/s ≈ concurrent editors × 1–2</code>.` },
      { title: 'Op-log growth', html: `<code>peak op/s × 0.35 (avg/peak) × 86,400 s × 120 B</code>. At S2: 30K × 0.35 × 86,400 × 120 B ≈ <b>110 GB/day</b>.
        At S5: 15M → <b>≈ 55 TB/day</b> before compaction.` },
      { title: 'Sockets', html: `Every editor plus every viewer plus idle tabs holds a socket: <b>~2× editors at S1, ~8–10× at S4/S5</b>
        (company-wide docs, meeting notes with 500 readers, forgotten tabs). Sockets — not ops — decide when you need gateways.` },
      { title: 'Doc opens', html: `Each open = ACL check + metadata + <b>snapshot (~100 KB rich model)</b> + tail of op log. S4 peak 300K opens/s ×
        100 KB = <b>30 GB/s</b> of snapshot reads if nothing is cached. That's why snapshots leave the SQL database at S3.` },
    ])}
    ${c.table(
      ['Stage', 'MAU / DAU', 'Peak editors', 'Op msgs/s', 'Opens/s', 'Docs stored', 'Op log / day', 'Sockets (est.)'],
      [
        ['S0', '100 / 50', '10', '~2 saves/s', '~1', '1 K', '— (overwrite)', '—'],
        ['S1', '10 K / 3 K', '500', '1 K', '50', '100 K', '~3.6 GB', '~1 K'],
        ['S2', '1 M / 200 K', '20 K', '30 K', '3 K', '20 M', '~110 GB', '~60 K'],
        ['S3', '20 M / 5 M', '300 K', '400 K', '40 K', '500 M', '~1.5 TB', '~1.2 M'],
        ['S4', '200 M / 50 M', '3 M', '4 M', '300 K', '5 B', '~15 TB', '~24 M'],
        ['S5', '1 B / 250 M', '15 M', '15 M', '1 M', '20 B+', '~55 TB', '~150 M'],
      ]
    )}
    ${c.callout('info', 'Two facts that shape everything', `<b>90 %</b> of sessions have a single editor and the p99 doc has ≤ 5 concurrent editors — so per-doc
      concurrency is tiny and <b>one owner per doc</b> is easy. But the <b>hottest</b> doc can have 100 editors and 10 K+ viewers — so the <i>tail</i> doc,
      not the average, breaks S3. Average-case maths sizes the fleet; tail-case maths sizes one box.`)}
  `;

  /* ------------------------------------------------------------------ */
  /* Interview dialogue                                                  */
  /* ------------------------------------------------------------------ */
  S.dialogue = () => `
    <h2>The interview: "Take Google Docs from one user to a billion"</h2>
    ${c.dialogue(
      [
        { who: 'i', text: `Start small. You're building a doc editor for your 50-person company. What's v1?` },
        { who: 'bad', text: `I'd use CRDTs with Yjs, Kafka for ops, Cassandra for the op log and a Kubernetes cluster of collab servers so it scales.` },
        { who: 'good', text: `Weak: five distributed systems for 10 editors, and no reason given for any of them. Staff candidates size the next 10× and keep the path to 100× cheap.` },
        { who: 'c', text: `One VM, a web app and Postgres. The client PUTs the whole document on save — ~2 saves/s at peak. I'll ship that knowing it's <b>last-writer-wins</b>: two people in the same doc silently clobber each other. I'd add an optimistic <code>version</code> column so the clobber becomes a "reload" error — but that's still not collaboration. That's the first thing that will break, and it's a <i>product</i> break, not a capacity one.` },
        { who: 'i', text: `Users want to edit together, live. 3K DAU, 500 concurrent editors.` },
        { who: 'c', text: `Then the unit of storage changes from "the document" to "the <b>operation</b>". One app server holds WebSockets and an in-memory OT engine per open doc — Jupiter-style: the server is the sequencer, it assigns gap-free <code>rev</code>s, transforms late ops against what the client missed, appends to an op log, acks, broadcasts. Postgres gets <code>doc_operations</code> keyed <code>(doc_id, rev)</code> plus snapshots every 500 ops. 500 editors × ~2 = 1K op msgs/s, 3.6 GB/day — one box is ~25 % busy.` },
        { who: 'i', text: `Why OT and a central server rather than a CRDT and peer-to-peer?` },
        { who: 'c', text: `Because I need a server anyway — for permissions on every op, durability before ack, and history. Once a server orders ops, OT's hard part (TP2) disappears and the doc model stays compact: no tombstones, no per-character IDs. That's also what Google Docs does. CRDTs win when offline-first or serverless sync is the product; I'd revisit if offline editing became the main use case.` },
        { who: 'i', text: `1M users, 20K concurrent editors. What breaks?` },
        { who: 'c', text: `The single box: ~30K op msgs/s and ~60K sockets is ~9× its capacity, and it's a SPOF — every deploy disconnects everyone. I add a WebSocket-aware L7 LB, a stateless API tier, and a <b>collab tier of ~8 servers with exactly one owner per doc</b>: consistent hashing picks the server, an <b>owner lease</b> in Redis (TTL 10 s) makes it exclusive, and a monotonically increasing <b>owner epoch</b> is a fencing token checked on every op write.` },
        { who: 'i', text: `If you have a lease, why do you need the epoch?` },
        { who: 'c', text: `Leases expire on the lease server's clock, not the holder's. A 12-second GC pause on collab-3 means its lease expired, collab-5 took over with epoch 43, and then collab-3 wakes up still believing it's owner. Without fencing it commits <code>rev 1001</code> on top of collab-5's <code>rev 1001</code> — a fork. With fencing, its write is <code>… WHERE head_rev = 1000 AND owner_epoch = 42</code> → 0 rows → it knows it lost ownership and drops the doc.` },
        { who: 'i', text: `Now 20M users. Still one Postgres?` },
        { who: 'c', text: `No — and not because of CPU first. 400K op inserts/s and 1.5 TB/day of op log turn the primary into a vacuum-and-WAL machine; the table is 45 TB after a month. I <b>split storage by access pattern</b>: the op log is append-only, keyed by <code>doc_id#rev</code>, read as a range — that's Bigtable. Snapshots are immutable blobs — GCS with pointer rows. Metadata stays relational but sharded by <code>doc_id</code> into 64 shards, with a separate <code>user_docs</code> index sharded by <code>user_id</code> for "Recent" and "Shared with me". ACLs go to a Zanzibar-style service. An outbox feeds Kafka for search, notifications and compaction.` },
        { who: 'i', text: `200M users. Your collab servers are fine on CPU. What breaks?` },
        { who: 'c', text: `The <b>tail doc</b> and the <b>sockets</b>. An all-hands doc with 100 editors and 20K viewers needs ~6M messages/s from <i>one</i> owner — no amount of horizontal scaling helps because the doc can't be split. And 24M sockets on the boxes that run OT means every deploy drops millions of connections. So: <b>edge gateways</b> hold sockets and route by doc; a <b>fan-out tier</b> broadcasts hot docs; the session server batches ops per doc into ~20 ticks/s and coalesces presence; ops older than 30 days tier from Bigtable to history chunks in GCS.` },
        { who: 'i', text: `And to a billion users?` },
        { who: 'c', text: `One region is both a capacity ceiling and a blast radius, and Sydney-to-Iowa round trips blow the 300 ms cross-continent budget. Every doc gets a <b>home region</b> — its OT leader lives there; edge gateways worldwide forward to it. Metadata and ACLs move to Spanner for global consistency. The op log commits synchronously across 3 zones in-region and replicates async to a paired region — RPO of seconds for a full region loss; enterprise docs can pay ~60–100 ms more for sync cross-region commit. And I cut the region into <b>cells</b>, each an S4 stack, so a bad deploy hurts a slice, not everyone.` },
        { who: 'good', text: `Every step: a <b>number</b>, the <b>resource that saturates</b>, the <b>smallest fix</b>, and the <b>new failure mode</b> (fencing, hot docs, RPO). The candidate also explains <i>why</i> each store matches the data's shape.` },
        { who: 'note', text: `Compressed version for a 45-minute interview: "save button → op log + OT on one box → owner-per-doc collab tier with leases + epochs → storage split by shape → gateways + fan-out + tiering → home regions + cells + Spanner." Then let the interviewer pick the deep dive.` },
      ],
      'Staff interview transcript — the whole journey in 12 minutes'
    )}
  `;

  /* ------------------------------------------------------------------ */
  /* Stages                                                              */
  /* ------------------------------------------------------------------ */
  S.s0 = () => `
    <h2>S0 — One server and a "Save" button</h2>
    <div class="sj-stage">
    ${stageHead(0, 'The single box', '100 MAU · 10 editors · ~2 saves/s', 'collaboration itself (lost updates)', 'switch from documents to operations', '≈ $120/mo')}
    ${svgArch(0, { hot: HOT[0] })}
    <p><b>Traffic.</b> 50 DAU, 10 editing at peak, autosave every ~5 s → <b>10 × 0.2 = 2 saves/s</b>, each a whole-doc PUT of ~30 KB.
    1 K docs × 30 KB = 30 MB. Postgres on a laptop would be 99 % idle.</p>
    <h3>What breaks — and the metric that shows it</h3>
    ${c.table(
      ['Metric', 'Value', 'What it means'],
      [
        ['Lost-update rate (two editors in one doc)', '<b class="bad">~3 % of saves</b>', 'second save overwrites the first — silently'],
        ['<code>409 version conflict</code> responses (with optimistic lock)', '~3 % of saves', 'the clobber becomes a "reload" dialog — still no co-editing'],
        ['Support tickets "my paragraph vanished"', 'rising', 'the only signal without the version check'],
        ['CPU / disk', '&lt; 2 %', 'capacity is not the problem'],
      ]
    )}
    ${c.code(`-- the whole doc, every save: last writer wins
UPDATE documents
   SET content = $1, version = version + 1, updated_at = now()
 WHERE id = $2
   AND version = $3;          -- optional optimistic lock: 0 rows → 409 "someone else edited, reload"`, { lang: 'sql', title: 'save.sql — correct for one editor, wrong for two' })}
    <h3>The fix</h3>
    <p>Stop storing <i>the document</i> as the unit of change; store <b>operations</b> (insert "hello" at 120, delete 3 at 40), give them a
    total order on a server, and transform concurrent ones. That's S1.</p>
    ${c.proscons(['Trivial to build, test and back up', 'One process, one DB: nothing distributed to debug', '$120/month'],
      ['Concurrent edits clobber (LWW) — the product is broken for teams', 'Every save rewrites ~30–100 KB: write amplification grows with doc size', 'Reboot = outage; nightly dump = up to 24 h RPO'])}
    ${dbPanel({
      title: 'S0 · one Postgres, one table that matters',
      stores: [['Postgres 16 (same VM)', 'sql']],
      tables: [
        ['<code>users</code>', 'id, email UNIQUE, name', 'PK id (BIGSERIAL)', '100 rows'],
        ['<code>documents</code>', 'id, owner_id, title, <b>content</b>, version, updated_at', 'PK id · idx (owner_id, updated_at DESC)', '1 K rows · ~30 MB (TOAST)'],
      ],
      queries: `-- open
SELECT title, content, version FROM documents WHERE id = $1;
-- "My docs"
SELECT id, title, updated_at FROM documents WHERE owner_id = $1 ORDER BY updated_at DESC LIMIT 50;
-- save (see above): UPDATE ... SET content = $1 ... WHERE id = $2 [AND version = $3]`,
      note: 'Cheap insurance now: UUIDs instead of BIGSERIAL for documents (shardable later), WAL archiving for PITR, and an API that already sends a client_id.',
    })}
    </div>
  `;

  S.s1 = () => `
    <h2>S1 — Real-time collaboration on one box</h2>
    <div class="sj-stage">
    ${stageHead(1, 'Op log + OT on one server', '10 K MAU · 500 editors · 1 K op/s', 'single box: CPU, sockets, SPOF', 'collab tier with one owner per doc', '≈ $1.3K/mo')}
    ${svgArch(1, { hot: HOT[1] })}
    <p><b>Traffic.</b> 3 K DAU, 500 concurrent editors × ~2 op msgs/s (bursty) = <b>1 K op msgs/s</b>; op log 1 K × 0.35 × 86,400 × 120 B ≈ <b>3.6 GB/day</b>;
    50 opens/s; ~1 K sockets. One 16-core box runs this at ~25 % CPU.</p>
    ${c.steps([
      { title: 'Client sends an op', html: `<code>{doc, client_id, client_seq: 17, base_rev: 1000, op: [{"r":120},{"i":"hello"}]}</code> — applied locally first (0 ms echo).` },
      { title: 'Server transforms', html: 'Ops 1001–1003 arrived since base 1000 → transform the incoming op against them (Jupiter OT, one sequencer per doc).' },
      { title: 'Durable append, then ack', html: '<code>INSERT … rev = 1004</code> + <code>UPDATE documents SET head_rev = 1004 WHERE head_rev = 1003</code> in one transaction → ack <code>{rev:1004}</code>.' },
      { title: 'Broadcast', html: 'Send the transformed op to every other socket on the doc; they transform against their pending ops.' },
    ])}
    ${c.code(`// One goroutine per open doc = a single sequencer, no locks on the hot path.
func (d *Doc) loop() {
    for in := range d.inbox {
        if d.seen(in.ClientID, in.ClientSeq) { in.reply(Ack{Rev: d.revOf(in)}); continue } // idempotent retry
        op := in.Op
        for _, past := range d.opsSince(in.BaseRev) {          // ops the client hadn't seen
            op = ot.Transform(op, past.Op, ot.Right)            // server-wins tie-break
        }
        rev := d.head + 1
        if err := d.store.Append(d.id, rev, in.ClientID, in.ClientSeq, op); err != nil {
            in.reply(Nack{Retry: true}); continue               // never ack before durable
        }
        d.head = rev
        d.apply(op)
        in.reply(Ack{Rev: rev})
        d.broadcast(in.Session, Op{Rev: rev, Op: op})
        if rev-d.snapRev >= 500 { d.snapshotAsync(rev) }
    }
}`, { lang: 'go', title: 'collab/doc.go — the per-doc sequencer' })}
    <h3>What breaks — and the metric that shows it</h3>
    ${c.table(
      ['Metric', 'S1 value', 'Around 2–4 K editors'],
      [
        ['Box CPU (OT + WS framing + TLS + JSON)', '~25 %', '<b class="bad">&gt; 90 %</b> — event-loop lag'],
        ['Open sockets / box', '~1 K', '10 K+ — memory (TLS buffers, send queues)'],
        ['Op ack p99', '~50 ms', '<b class="bad">&gt; 500 ms</b> (queueing)'],
        ['Deploy impact', 'everyone reconnects', 'everyone reconnects — <b>SPOF</b>'],
      ]
    )}
    ${c.proscons(['Real-time co-editing with a simple, provable model (one sequencer)', 'Op log gives history, undo, audit and replay for free', 'Ack only after a durable write → acked ops never lost'],
      ['One box = SPOF and a hard ceiling', 'Op log grows forever → need snapshots + compaction', 'Stateful server: deploys drop every socket; clients must resync from <code>rev</code>'])}
    ${dbPanel({
      title: 'S1 · op log + snapshots (still one Postgres)',
      stores: [['Postgres (own host)', 'sql'], ['WAL archive → PITR', 'obj', 1]],
      tables: [
        ['<code>documents</code>', 'id UUID, owner_id, title, <b>head_rev</b>, <b>snapshot_rev</b>, deleted_at', 'PK id', '100 K rows · ~20 MB'],
        ['<code>doc_operations</code> <span class="pill">NEW</span>', 'doc_id, rev, author_id, client_id, client_seq, op JSONB', 'PK (doc_id, rev) · UNIQUE (doc_id, client_id, client_seq)', '<b>+3.6 GB/day</b> (~30 M rows/day)'],
        ['<code>doc_snapshots</code> <span class="pill">NEW</span>', 'doc_id, rev, content JSONB', 'PK (doc_id, rev) · every 500 ops / 60 s idle', '~10 GB (keep last few per doc)'],
        ['<code>doc_acl</code> <span class="pill">NEW</span>', 'doc_id, principal_type, principal_id, role', 'PK (doc_id, principal_type, principal_id)', '~300 K rows'],
      ],
      queries: `-- open: latest snapshot + tail
SELECT rev, content FROM doc_snapshots WHERE doc_id = $1 ORDER BY rev DESC LIMIT 1;
SELECT rev, op FROM doc_operations WHERE doc_id = $1 AND rev > $2 ORDER BY rev;
-- commit (one transaction): gap-free rev, idempotent on (client_id, client_seq)
INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op) VALUES ($1, $2, $3, $4, $5, $6);
UPDATE documents SET head_rev = $2, updated_at = now() WHERE id = $1 AND head_rev = $2 - 1;   -- 0 rows → rollback`,
    })}
    </div>
  `;

  S.s2 = () => `
    <h2>S2 — Many collab servers, one owner per doc</h2>
    <div class="sj-stage">
    ${stageHead(2, 'Collab tier + owner leases + epochs', '1 M MAU · 20 K editors · 30 K op/s', 'op-log writes &amp; table size on one Postgres', 'split storage by shape', '≈ $18–22K/mo')}
    ${svgArch(2, { hot: HOT[2] })}
    <p><b>Traffic.</b> 200 K DAU; 20 K concurrent editors × 1.5 = <b>30 K op msgs/s</b>; <b>~110 GB/day</b> of op log; 3 K opens/s; ~60 K sockets.
    The single S1 box would be at ~9× capacity. 30 K ÷ ~6 K op/s per collab server (OT + fan-out + durable-write wait) at ~65 % → <b>8 collab servers</b>.</p>
    <h3>The fix: exactly one owner per doc</h3>
    ${c.steps([
      { title: 'Route', html: 'The LB hashes <code>doc_id</code> on the WebSocket upgrade (<code>/ws?doc=…</code>) onto a consistent-hash ring → preferred collab server.' },
      { title: 'Acquire the owner lease', html: '<code>SET doc:owner:{doc} "collab-3|epoch=42" NX PX 10000</code>, renewed every 3 s. The epoch comes from <code>INCR doc:epoch:{doc}</code> and is also written to <code>documents.owner_epoch</code>.' },
      { title: 'Load', html: 'Snapshot + tail from Postgres → in-memory doc → serve ops. Non-owners that receive a socket forward to (or redirect to) the owner.' },
      { title: 'Fenced commit', html: 'Every op write carries the epoch; a stale owner\'s write matches 0 rows and it steps down.' },
    ])}
    ${c.code(`-- fenced commit: the epoch is a fencing token, checked by the storage, not by the lease holder
BEGIN;
UPDATE documents
   SET head_rev = $rev, updated_at = now()
 WHERE id = $doc AND head_rev = $rev - 1 AND owner_epoch = $myEpoch;   -- 0 rows → I am no longer owner: ROLLBACK, drop doc
INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op)
VALUES ($doc, $rev, $author, $cid, $cseq, $op);
COMMIT;`, { lang: 'sql', title: 'commit_op.sql (S2)' })}
    ${c.code(`# owner lease (Redis)                                   # presence (ephemeral, never in the op log)
SET doc:owner:d123 "collab-3|epoch=42" NX PX 10000     HSET presence:d123 sess-9 '{"u":42,"cur":[120,125],"c":"#f59e0b"}'
# renew only if still mine (Lua CAS)                    EXPIRE presence:d123 30
EVAL "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('PEXPIRE',KEYS[1],10000) else return 0 end" 1 doc:owner:d123 "collab-3|epoch=42"`, { lang: 'redis', title: 'redis-cli' })}
    <h3>What breaks next — and the metric that shows it</h3>
    ${c.table(
      ['Metric (Postgres primary)', 'S2 value', 'Heading to S3 (20× users)'],
      [
        ['<code>doc_operations</code> inserts/s', '30 K', '<b class="bad">400 K</b>'],
        ['WAL generated', '~40 MB/s', '~0.5 GB/s — replicas lag, archive falls behind'],
        ['Table size (30 days of ops)', '~3.3 TB', '<b class="bad">~45 TB</b>'],
        ['<code>n_dead_tup</code> / autovacuum', 'keeping up (16 hash partitions)', 'vacuum never finishes; index bloat'],
        ['Snapshot reads on open', '3 K/s × 100 KB = 300 MB/s', '40 K/s × 100 KB = 4 GB/s'],
        ['"Shared with me" query', 'join doc_acl ⋈ documents, ~20 ms', 'seconds — scans ACL rows for groups/domains'],
      ]
    )}
    ${c.proscons(['Horizontal OT capacity; deploys move a fraction of docs', 'Correctness under GC pauses/partitions via fencing', 'Replicas take list/metadata reads off the primary'],
      ['Stateful routing: rebalancing moves docs → clients resync', 'Two owners possible for ~TTL → <b>fencing is mandatory</b>', 'Redis is now in the critical path for ownership', 'Postgres primary still takes every op write'])}
    ${dbPanel({
      title: 'S2 · fencing, history, comments, blobs; partitioned op log; Redis',
      stores: [['Postgres primary', 'sql'], ['2 read replicas', 'sql', 1], ['Redis (leases · presence · sessions)', 'mem', 1], ['Object storage (images)', 'obj', 1]],
      tables: [
        ['<code>documents</code>', '+ <b>owner_epoch</b>', 'PK id', '20 M rows · ~8 GB'],
        ['<code>doc_operations</code>', 'unchanged columns', '<b>PARTITION BY HASH (doc_id)</b> × 16', '+110 GB/day → ~3.3 TB hot (30 d)'],
        ['<code>doc_snapshots</code>', 'doc_id, rev, content', 'PK (doc_id, rev)', '~600 GB (compressed)'],
        ['<code>comments</code> <span class="pill">NEW</span>', 'id, doc_id, parent_id, anchor JSONB, body, resolved', 'idx (doc_id, created_at)', '~100 M rows'],
        ['<code>doc_revisions</code> <span class="pill">NEW</span>', 'doc_id, rev, name, created_by', 'PK (doc_id, rev)', 'named versions + auto groups'],
        ['<code>blobs</code> <span class="pill">NEW</span>', 'id, doc_id, object_key, sha256, bytes, mime', 'PK id', 'rows only; bytes in object storage'],
        ['<code>user_recent_docs</code> <span class="pill">NEW</span>', 'user_id, doc_id, last_opened_at', 'PK (user_id, doc_id) · idx (user_id, last_opened_at DESC)', '~200 M rows'],
        ['Redis keys', '<code>doc:owner:{doc}</code>, <code>presence:{doc}</code>, <code>session:{sid}</code>', 'TTL 10 s / 30 s', '&lt; 1 GB'],
      ],
      queries: `-- "Recent" (served by a replica)
SELECT d.id, d.title, r.last_opened_at
  FROM user_recent_docs r JOIN documents d ON d.id = r.doc_id
 WHERE r.user_id = $1 AND d.deleted_at IS NULL
 ORDER BY r.last_opened_at DESC LIMIT 50;
-- watch it break: dead tuples and size of the op log partitions
SELECT relname, n_live_tup, n_dead_tup, pg_size_pretty(pg_total_relation_size(relid))
  FROM pg_stat_user_tables WHERE relname LIKE 'doc_operations_p%' ORDER BY n_dead_tup DESC;`,
    })}
    </div>
  `;

  S.s3 = () => `
    <h2>S3 — Split storage by shape</h2>
    <div class="sj-stage">
    ${stageHead(3, 'Sharded SQL + Bigtable op log + GCS snapshots + Zanzibar + Kafka', '20 M MAU · 300 K editors · 400 K op/s', 'hot docs · sockets on OT boxes · region', 'edge gateways + fan-out tier + tiering', '≈ $550K/mo')}
    ${svgArch(3, { hot: HOT[3] })}
    <p><b>Traffic.</b> 5 M DAU; 300 K editors → <b>400 K op msgs/s</b>; <b>1.5 TB/day</b> of ops (45 TB hot for 30 days); 40 K opens/s; ~1.2 M sockets;
    500 M docs. Collab tier ≈ 400 K ÷ (6 K × 0.6) ≈ <b>~110–120 servers</b>.</p>
    ${c.table(
      ['Data', 'Access pattern', 'Store', 'Why'],
      [
        ['Op log', 'append-only, per-doc range scan by rev, 400 K writes/s', '<b>Bigtable</b> <code>doc_ops</code>, row <code>{doc_id}#{rev:020}</code>', 'linear write scale; rows for a doc are contiguous; no vacuum'],
        ['Snapshots', 'immutable blobs, 100 KB, read on open', '<b>GCS</b> <code>gs://snapshots/{doc}/{rev}.pb.zst</code> + pointer row', 'cheap bytes; CDN/cache-friendly; 11 nines'],
        ['Metadata, comments, revisions', 'relational, transactional per doc', '<b>Vitess/Citus</b>, 64 shards by <code>doc_id</code>', 'keeps SQL semantics; per-doc transactions stay single-shard'],
        ['"Recent" / "Shared with me"', 'by user, sorted by time', '<code>user_docs</code> sharded by <code>user_id</code> (async from stream)', 'the other access path — a second keyspace'],
        ['ACLs', 'check(user, doc, perm) on every op', '<b>Zanzibar-style</b> tuples + cache', 'groups/domains/folders inheritance; zookies'],
        ['Side effects', 'search, notifications, thumbnails, audit', '<b>Kafka</b> via outbox', 'decoupled, replayable, ordered per doc'],
      ]
    )}
    ${c.code(`// Fenced append in Bigtable: CheckAndMutate on the {doc}#head row is the "WHERE head_rev=? AND epoch=?"
func (s *OpStore) Append(ctx context.Context, doc string, rev, epoch int64, op []byte) error {
    head := doc + "#head"
    cond := bigtable.ChainFilters(
        bigtable.FamilyFilter("h"), bigtable.ColumnFilter("rev_epoch"),
        bigtable.ValueFilter(regexp.QuoteMeta(fmt.Sprintf("%020d|%020d", rev-1, epoch))),
    )
    // 1) write the op row first (idempotent: same key, same value on retry)
    m := bigtable.NewMutation()
    m.Set("o", "op", bigtable.Now(), op)
    if err := s.tbl.Apply(ctx, fmt.Sprintf("%s#%020d", doc, rev), m); err != nil { return err }
    // 2) advance head only if (rev-1, epoch) still matches -> fencing
    adv := bigtable.NewMutation()
    adv.Set("h", "rev_epoch", bigtable.Now(), []byte(fmt.Sprintf("%020d|%020d", rev, epoch)))
    var matched bool
    cm := bigtable.NewCondMutation(cond, adv, nil)
    if err := s.tbl.Apply(ctx, head, cm, bigtable.GetCondMutationResult(&matched)); err != nil { return err }
    if !matched { return ErrNotOwner } // readers only trust rows <= head; orphan row is overwritten/ignored
    return nil
}`, { lang: 'go', title: 'opstore/bigtable.go — fenced append (S3)' })}
    <h3>What breaks next — and the metric that shows it</h3>
    ${c.table(
      ['Metric', 'S3 value', 'Heading to S4 (10×)'],
      [
        ['Hottest doc owner: outbound msgs/s', '~230 K (50 editors × 1.5 K recipients)', '<b class="bad">~6 M</b> (100 editors, 20 K viewers) on <i>one</i> box'],
        ['Sockets on OT boxes', '~10 K per collab server', '~24 M total; every deploy drops millions'],
        ['Reconnects/s after a collab deploy', '~1 K/s', 'storms of 100 K+/s (TLS + auth + resync)'],
        ['Cross-continent "see keystroke" p99', '~400 ms', 'users abroad now 35 % of traffic'],
      ]
    )}
    ${c.proscons(['Each store matches its data shape → linear scaling per store', 'Postgres freed from op log & snapshot bytes', 'Change stream enables search, notifications, compaction without touching the hot path'],
      ['Many more systems to operate and migrate (dual-write, backfill)', 'Cross-store consistency: outbox, idempotent consumers, async <code>user_docs</code> lag', 'Two keyspaces (doc vs user) must be kept in sync'])}
    ${dbPanel({
      title: 'S3 · split by shape',
      stores: [['Vitess/Citus · 64 shards by doc_id', 'sql', 1], ['user_docs · sharded by user_id', 'sql', 1], ['Bigtable doc_ops', 'kv', 1], ['GCS snapshots', 'obj', 1], ['Zanzibar tuples', 'kv', 1], ['Elasticsearch docs', 'kv', 1], ['Kafka topics', 'q', 1], ['Redis (leases, presence)', 'mem']],
      tables: [
        ['<code>documents</code>, <code>doc_acl</code>, <code>comments</code>, <code>doc_revisions</code>, <code>blobs</code>', 'as S2', 'shard key <b>doc_id</b> · 64 shards', '500 M docs → ~7.8 M docs/shard · ~1 TB total'],
        ['<code>snapshots</code> (pointer rows)', 'doc_id, rev, object_key, bytes', 'PK (doc_id, rev) · on doc shard', '~15 TB of bytes live in GCS'],
        ['<code>outbox</code>', 'id, aggregate_id, type, payload', 'per shard, drained to Kafka', 'minutes of backlog at most'],
        ['<code>user_docs</code>', 'user_id, doc_id, role, title, owner_name, last_opened_at', 'PK (user_id, doc_id) · shard <b>user_id</b>', '~2 B rows'],
        ['Bigtable <code>doc_ops</code>', 'cf <code>o</code>: author, client_id, client_seq, op, ts', 'row <code>{doc_id}#{rev:020}</code> + <code>{doc_id}#head</code>', '+1.5 TB/day · 45 TB hot'],
        ['Relation tuples', '(namespace, object_id, relation, subject)', 'e.g. <code>(doc, d123, editor, user:42)</code>', '~3 B tuples'],
        ['ES index <code>docs</code>', 'doc_id, title, body, acl_principals[], owner, updated_at', 'debounced ~30 s/doc', '~50 TB'],
      ],
      queries: `-- open (doc shard): pointer to newest snapshot, then Bigtable tail scan
SELECT rev, object_key FROM snapshots WHERE doc_id = $1 ORDER BY rev DESC LIMIT 1;
-- Bigtable: ReadRows(prefix "d123#", start "d123#00000000000000004500")   -- ops after the snapshot
-- "Shared with me" (user_docs shard for user 42) — one shard, one index range
SELECT doc_id, title, owner_name, last_opened_at FROM user_docs
 WHERE user_id = 42 AND role <> 'owner' ORDER BY last_opened_at DESC LIMIT 50;`,
      note: 'Never prefix Bigtable row keys with a timestamp — that hot-spots the newest tablet. doc_id first spreads writes; rev zero-padded keeps a doc\'s ops in order.',
    })}
    </div>
  `;

  S.s4 = () => `
    <h2>S4 — Connections ≠ compute, hot docs, tiering</h2>
    <div class="sj-stage">
    ${stageHead(4, 'Edge gateways + doc session servers + fan-out', '200 M MAU · 3 M editors · 4 M op/s', 'global latency · region failure', 'home regions, cells, Spanner', '≈ $2.1M/mo')}
    ${svgArch(4, { hot: HOT[4] })}
    <p><b>Traffic.</b> 50 M DAU; 3 M editors → <b>4 M op msgs/s</b>; <b>~15 TB/day</b> of ops; 300 K opens/s; <b>~24 M sockets</b>
    → 24 M ÷ (750 K × 0.6) ≈ <b>~55 gateway nodes</b>; ~780 doc session servers (they no longer terminate sockets: ~30 % cheaper per op).</p>
    ${c.table(
      ['Change', 'What it fixes', 'Number'],
      [
        ['<b>Edge gateways</b> hold sockets; forward frames to the owner by <code>doc_routes</code>', 'deploying/rebalancing OT servers no longer drops client sockets', '500 K–1 M sockets/node'],
        ['<b>Fan-out tier</b> for viewer-heavy docs', 'one owner no longer sends 6 M msgs/s', 'owner → k fan-out nodes → viewers'],
        ['<b>Per-doc batching</b> (~50 ms ticks) + <b>presence coalescing</b> (≤ 10/s/user)', 'messages scale with ticks, not keystrokes', '≤ 20 frames/s per doc'],
        ['<b>Tiered op storage</b>: 30 days hot in Bigtable → history chunks in GCS', 'hot store stops growing linearly with time', '15 TB/day × 30 d ≈ 450 TB hot'],
        ['<b>Routing table</b> <code>doc_routes</code> in a strongly consistent store', 'replaces Redis leases; one source of truth for owner + epoch', '~3 M open docs'],
        ['<b>Quotas &amp; load shedding</b>', 'abusive scripts and reconnect storms', 'per user/doc/IP'],
      ]
    )}
    ${c.code(`// Presence coalescing in the session server: one frame per doc per tick, last cursor wins.
const pending = new Map();                 // docId -> Map(sessionId -> cursor)
function onCursor(docId, sessionId, cursor) {
  if (!pending.has(docId)) pending.set(docId, new Map());
  pending.get(docId).set(sessionId, cursor);   // overwrite: only the latest position matters
}
setInterval(function tick() {              // 50 ms tick => <= 20 frames/s per doc, any number of typists
  for (const [docId, cursors] of pending) {
    const ops = drainOps(docId);           // ops committed since last tick, already in rev order
    fanout.publish(docId, { ops: ops, presence: Object.fromEntries(cursors) });
  }
  pending.clear();
}, 50);`, { lang: 'js', title: 'session/presence.js — batching ops + presence into ticks' })}
    <h3>What breaks next — and the metric that shows it</h3>
    ${c.table(
      ['Metric', 'Value at S4 (one region)', 'Target'],
      [
        ['"Collaborator sees keystroke" p99, cross-continent', '<b class="bad">~340 ms</b>', '&lt; 300 ms'],
        ['Region capacity used at peak', '~30 % → heading to 150 % at S5', '≤ 67 % (survive N-1)'],
        ['Region outage', '<b class="bad">global editing outage</b>; RPO = last backup', 'degrade to offline queue; RPO seconds'],
        ['Data residency (EU)', 'all docs in one US region', 'EU docs must stay in EU'],
      ]
    )}
    ${c.proscons(['Sockets scale independently of OT CPU; deploys are invisible to clients', 'Hot docs bounded by fan-out tree, not one NIC', 'Hot storage bounded by tiering'],
      ['Extra hop (+1–3 ms) and a routing table to keep consistent', 'Batching adds up to one tick (50 ms) of latency', 'Older history becomes coarser ("author × 5 min" groups)'])}
    ${dbPanel({
      title: 'S4 · same stores, bigger + tiering, routing, caches',
      stores: [['Sharded SQL (metadata)', 'sql'], ['doc_routes (Spanner/etcd-class)', 'sql', 1], ['Bigtable doc_ops (30 d hot)', 'kv'], ['GCS history_chunks', 'obj', 1], ['quotas', 'mem', 1], ['Caches: ACL · meta · snapshot', 'mem', 1], ['Kafka', 'q']],
      tables: [
        ['<code>doc_routes</code>', 'doc_id, session_server, epoch, lease_expires_at', 'PK doc_id · strongly consistent', '~3 M rows (open docs)'],
        ['<code>history_chunks</code>', 'doc_id, from_rev, to_rev, object_key', 'PK (doc_id, from_rev)', 'pointer rows; bytes in GCS'],
        ['Bigtable <code>doc_ops</code>', 'as S3 · GC rule: age &gt; 30 d after compaction', 'row <code>{doc_id}#{rev:020}</code>', '~450 TB hot'],
        ['<code>quotas</code>', 'principal, resource, window_start, used', 'PK (principal, resource, window_start)', 'TTL windows'],
        ['Metadata shards', 'documents etc.', '64 shards by doc_id (re-split as needed)', '5 B docs · ~10 TB'],
      ],
      queries: `-- gateway: who owns this doc? (cached; invalidated by epoch bump)
SELECT session_server, epoch FROM doc_routes WHERE doc_id = $1;
-- take over a doc (failover / rebalance): new epoch fences the old owner everywhere
UPDATE doc_routes SET session_server = $me, epoch = epoch + 1, lease_expires_at = now() + interval '10 seconds'
 WHERE doc_id = $1 AND (lease_expires_at < now() OR session_server = $me) RETURNING epoch;
-- version history older than 30 days
SELECT from_rev, to_rev, object_key FROM history_chunks WHERE doc_id = $1 AND from_rev <= $rev ORDER BY from_rev DESC LIMIT 1;`,
    })}
    </div>
  `;

  S.s5 = () => `
    <h2>S5 — Global: home regions, cells, Spanner</h2>
    <div class="sj-stage">
    ${stageHead(5, 'Home region per doc · cells · Spanner', '1 B MAU · 15 M editors · 15 M op/s', 'cost, cell balance, migrations', 'compaction, cell rebalancing, per-doc region moves', '≈ $9–10M/mo')}
    ${svgArch(5)}
    <p><b>Traffic.</b> 250 M DAU; 15 M editors → <b>15 M op msgs/s</b>; <b>~55 TB/day</b> of ops before compaction; 1 M opens/s; ~150 M sockets.
    One region tops out around 10 M concurrent editors in our model, so 3+ regions are needed for capacity <i>and</i> N-1: each region ≤ ~67 % at peak.</p>
    ${c.table(
      ['Path', 'Single region (S4)', 'Home regions (S5)'],
      [
        ['Sydney user → doc homed in Sydney region', 'Sydney → Iowa ~180 ms RTT', 'edge PoP → local region ~15 ms'],
        ['Sydney ↔ London collaborators (same doc)', '~340 ms p99 via Iowa', '~260 ms p99 (one leg on Google backbone)'],
        ['Region loss', 'global outage', 'docs homed there fail over (new epoch) to the paired region; RPO ≈ seconds'],
        ['Enterprise "RPO 0" docs', 'n/a', 'sync cross-region commit: +60–100 ms per op ack'],
      ]
    )}
    ${c.code(`-- Spanner: co-locate a doc's metadata with interleaving; home_region drives placement
CREATE TABLE documents (
  doc_id       STRING(36) NOT NULL,
  owner_id     INT64 NOT NULL,
  title        STRING(MAX),
  head_rev     INT64 NOT NULL,
  home_region  STRING(16) NOT NULL,     -- e.g. 'europe-west4' (org policy / data residency)
  cell_id      INT64 NOT NULL,
  owner_epoch  INT64 NOT NULL,
  updated_at   TIMESTAMP OPTIONS (allow_commit_timestamp = true),
) PRIMARY KEY (doc_id);

CREATE TABLE comments (
  doc_id STRING(36) NOT NULL, comment_id STRING(36) NOT NULL,
  anchor JSON, body STRING(MAX), resolved BOOL,
) PRIMARY KEY (doc_id, comment_id), INTERLEAVE IN PARENT documents ON DELETE CASCADE;

CREATE TABLE user_docs (
  user_id INT64 NOT NULL, doc_id STRING(36) NOT NULL, role STRING(16), title STRING(MAX), last_opened_at TIMESTAMP,
) PRIMARY KEY (user_id, doc_id);`, { lang: 'sql', title: 'spanner_ddl.sql (S5)' })}
    <h3>What still hurts at S5</h3>
    ${c.table(
      ['Metric', 'Why it matters', 'Lever'],
      [
        ['Op-log bytes/day (~55 TB)', 'storage is the #1 cost line', 'compaction into snapshots + coarse history; zstd; 30-day hot tier'],
        ['Cell load skew', 'one big tenant can fill a cell', 'cell rebalancing by moving docs (epoch bump), tenant-aware placement'],
        ['% docs with collaborators far from home', 'cross-continent latency', 'migrate home region when the collaborator centroid moves'],
        ['Cross-region replication lag', 'RPO for a region loss', 'alert on lag &gt; 5 s; opt-in sync for RPO 0'],
      ]
    )}
    ${c.proscons(['Latency follows the users; blast radius = one cell', 'Survives a region loss with RPO of seconds', 'Data residency by construction'],
      ['Spanner commit latency (~10 ms regional, more multi-region) on metadata writes', 'Doc migration between regions is a delicate, epoch-fenced handoff', 'N+1 capacity: ~33 % of the fleet idles by design'])}
    ${dbPanel({
      title: 'S5 · global',
      stores: [['Spanner (global): documents, ACL tuples, user_docs', 'sql', 1], ['Regional multi-zone op log (per home region)', 'kv', 1], ['Async replica in paired region', 'kv', 1], ['GCS (regional buckets) snapshots + history', 'obj'], ['Kafka per region', 'q']],
      tables: [
        ['<code>documents</code>', '+ <b>home_region</b>, <b>cell_id</b>', 'PK doc_id; comments/revisions/snapshots/blobs <b>INTERLEAVE IN PARENT</b>', '20 B+ rows'],
        ['Relation tuples (Zanzibar on Spanner)', '(namespace, object_id, relation, subject)', 'zookies = Spanner timestamps', '~100 B tuples'],
        ['<code>user_docs</code>', 'user_id, doc_id, role, title, last_opened_at', 'PK (user_id, doc_id)', '~80 B rows'],
        ['Op log (home region)', '<code>{doc_id}#{rev}</code>', 'sync quorum across 3 zones; async to paired region', '~55 TB/day raw, ~30 d hot'],
      ],
      queries: `-- route an op: where does this doc live?
SELECT home_region, cell_id, owner_epoch FROM documents WHERE doc_id = @doc;   -- cached at the edge
-- move a doc's home region (EU org policy changed): fence, copy tail, flip, bump epoch
UPDATE documents SET home_region = 'europe-west4', owner_epoch = owner_epoch + 1 WHERE doc_id = @doc AND owner_epoch = @e;`,
      note: 'Residency: an org policy constraint (e.g. EU) restricts which home_region values a doc may take; the op log and snapshots stay in that region\'s buckets.',
    })}
    </div>
  `;

  S.summary = () => `
    <h2>The whole journey on one page</h2>
    ${c.table(
      ['Stage', 'Peak load', 'What breaks (metric)', 'Fix', 'New failure mode', 'DB shape'],
      [
        ['S0', '10 editors · 2 saves/s', 'lost-update rate ~3 %', 'ops + OT on a server', '—', 'Postgres <code>documents.content</code>'],
        ['S1', '500 · 1 K op/s', 'box CPU, sockets, SPOF', 'collab tier, owner per doc', 'split brain (→ epochs)', '+ <code>doc_operations</code>, <code>doc_snapshots</code>'],
        ['S2', '20 K · 30 K op/s', 'PG inserts, WAL, 3.3 TB table, vacuum', 'split storage by shape', 'cross-store consistency', '+ owner_epoch, partitions, replicas, Redis'],
        ['S3', '300 K · 400 K op/s', 'hot-doc egress, sockets on OT boxes', 'gateways, fan-out, batching, tiering', 'routing staleness, batching latency', 'Vitess + Bigtable + GCS + Zanzibar + Kafka'],
        ['S4', '3 M · 4 M op/s', 'cross-continent p99, region = SPOF', 'home regions, cells, Spanner', 'region migration, RPO trade-off', '+ doc_routes, history_chunks, quotas'],
        ['S5', '15 M · 15 M op/s', 'cost, cell skew', 'compaction, rebalancing', '—', 'Spanner (interleaved) + regional op logs'],
      ]
    )}
  `;

  /* ------------------------------------------------------------------ */
  /* Scenarios                                                           */
  /* ------------------------------------------------------------------ */
  S.scenarios = () => `
    <h2>Things that break on the way up</h2>
    ${c.scenario({
      title: 'S0: "My whole section disappeared" — last writer wins',
      severity: 'critical',
      context: 'Two teammates edit the launch plan at the same time. Each browser autosaves the whole document every 5 s.',
      symptoms: ['Support tickets: "my paragraph vanished", no errors in logs', '<code>documents.version</code> increments normally; nothing looks wrong server-side', 'After adding the version check: ~3 % of saves return 409 and users get "reload" dialogs mid-sentence'],
      rootCause: 'The unit of write is the whole document. A save carries <i>state</i>, not <i>intent</i>, so the server cannot merge two concurrent changes — it can only pick one.',
      impact: 'Silent data loss for exactly the users who collaborate most — the core use case.',
      solutions: [
        { name: 'Optimistic lock (version)', how: 'Reject saves whose base version is stale; client must reload and re-apply manually.', code: { lang: 'sql', code: 'UPDATE documents SET content=$1, version=version+1 WHERE id=$2 AND version=$3;  -- 0 rows → 409', title: 'turns loss into an error' }, pros: ['One line', 'No silent loss'], cons: ['Still no co-editing', 'Annoying under contention'], when: 'Single-editor docs; a stopgap.' },
        { name: 'Section/paragraph locking', how: 'Lock a paragraph while someone edits it (Confluence-style).', pros: ['Simple mental model'], cons: ['Locks leak (closed tabs)', 'Not real-time; collisions on headings/lists'], when: 'Wikis with rare concurrency.' },
        { name: 'Operations + central OT (S1)', how: 'Send ops with a base revision; a per-doc server sequencer assigns revs and transforms concurrent ops.', pros: ['True real-time co-editing', 'Op log = history, undo, audit'], cons: ['Stateful server; OT correctness work'], when: 'Any product promising "edit together".' },
      ],
      takeaway: 'At S0 the first thing that breaks is not capacity — it\'s the data model. Saves carry state; collaboration needs intent (operations).',
    })}
    ${c.scenario({
      title: 'S2: Two owners for one doc after a 12-second GC pause',
      severity: 'critical',
      context: 'collab-3 owns doc d123 (lease TTL 10 s, epoch 42). A full GC freezes it for 12 s. collab-5 acquires the lease (epoch 43), loads the doc, accepts ops. collab-3 wakes up and keeps committing from its in-memory state.',
      symptoms: ['Two different ops with <code>rev = 1001</code> in clients\' views', 'Clients oscillate between two versions; checksums mismatch on resync', '<code>doc_operations</code> PK violations (if lucky) — or silent divergence if storage has no unique rev constraint'],
      rootCause: 'A lease is a promise made by the lease server\'s clock. The holder cannot know it expired while it was paused. Without a fencing token checked by <b>the storage</b>, a stale owner can still write.',
      impact: 'Forked document history — the worst bug class in a collaborative editor; repair needs manual op-log surgery.',
      solutions: [
        { name: 'Fencing token (owner epoch)', how: 'Every commit carries the epoch; storage rejects writes whose epoch ≠ current. Stale owner gets 0 rows and steps down.', code: { lang: 'sql', code: "UPDATE documents SET head_rev=$rev WHERE id=$doc AND head_rev=$rev-1 AND owner_epoch=$myEpoch;", title: 'fenced commit' }, pros: ['Correct regardless of clocks and pauses', 'Cheap: one predicate'], cons: ['Epoch must be durable and monotonically increasing'], when: 'Always, from S2 onward.' },
        { name: 'Shorter TTL / tuned GC', how: 'Reduce pause risk with smaller heaps, ZGC, lease TTL ≥ 3× renewal interval.', pros: ['Fewer takeovers'], cons: ['Does not remove the race — only makes it rarer'], when: 'In addition to fencing, never instead.' },
        { name: 'Consensus-owned routing (S4)', how: '<code>doc_routes</code> in a strongly consistent store; takeover = CAS that bumps epoch.', pros: ['Single source of truth for owner + epoch'], cons: ['Another critical dependency'], when: 'Large fleets with frequent rebalancing.' },
      ],
      takeaway: 'Leases give liveness; fencing tokens give safety. Check the epoch where the data is written, not where the lease is held.',
    })}
    ${c.scenario({
      title: 'S2→S3: The op-log table eats Postgres',
      severity: 'high',
      context: '30 K op inserts/s, growing 15 % a month. <code>doc_operations</code> is 3.3 TB and partitioned 16 ways.',
      symptoms: ['WAL 40 MB/s; replicas lag 30 s during peaks → stale "Recent" lists', 'autovacuum running permanently on 16 partitions; <code>n_dead_tup</code> from compaction deletes', 'Op ack p99 climbs from 40 → 400 ms on fsync contention', 'Base backup and restore take &gt; 10 h (RTO blown)'],
      rootCause: 'An append-only, range-read, never-updated log is stored in a B-tree row store tuned for updates and transactions. The primary does serial WAL writes for every op and has to vacuum deletes from compaction.',
      impact: 'Ack latency SLO missed; disaster recovery time unacceptable; next 10× impossible on one primary.',
      solutions: [
        { name: 'Op log → Bigtable/Cassandra', how: 'Row <code>{doc_id}#{rev:020}</code>; head row with CheckAndMutate (or Cassandra LWT) for fencing. Dual-write, backfill per doc, cut over per doc with an epoch bump.', pros: ['Linear write scale; no vacuum', 'Range scan per doc is a single contiguous read'], cons: ['New store to operate', 'Cross-store consistency with metadata'], when: '≥ ~50 K op/s or multi-TB logs.' },
        { name: 'Snapshots → GCS', how: 'Write snapshot bytes to object storage; keep a pointer row. Cache recent snapshots.', pros: ['Removes 100 KB reads from the DB on every open'], cons: ['Two-step write (blob then pointer)'], when: 'Opens ≥ 1 K/s.' },
        { name: 'Bigger Postgres + more partitions', how: 'Vertical scale, 64 partitions, aggressive compaction.', pros: ['No new system'], cons: ['Buys ~2× at most; one WAL stream remains the ceiling'], when: 'Buying 3–6 months while migrating.' },
      ],
      takeaway: 'Split storage by access pattern: append-only logs, immutable blobs and transactional metadata want three different stores.',
    })}
    ${c.scenario({
      title: 'S3: The company all-hands doc melts one collab server',
      severity: 'high',
      context: 'CEO shares the all-hands notes with the whole company: 60 editors, 15 K viewers. All of them hash to collab-17, which owns the doc.',
      symptoms: ['collab-17 CPU 100 %, NIC egress saturated; other servers at 40 %', 'Viewer lag climbs to 10–30 s; editors get ack timeouts and retry (more load)', 'GC pauses → owner lease expires → doc flaps between servers'],
      rootCause: 'Broadcast cost is <code>ops/s × recipients</code>: (60 ops + 120 presence)/s × 15 K = 2.7 M msgs/s from one owner. A doc cannot be split across owners, so adding servers does nothing.',
      impact: 'The most visible doc in the company is unusable; everything else on collab-17 is collateral damage.',
      solutions: [
        { name: 'Fan-out tier', how: 'Owner sends each batched frame once to k fan-out nodes; they deliver to viewers.', pros: ['Owner egress ∝ k, not viewers'], cons: ['Extra hop; another tier'], when: 'Docs with &gt; ~1 K viewers.' },
        { name: 'Batching + presence coalescing', how: '50 ms ticks: one frame per tick carrying all ops + latest cursors.', pros: ['Messages ∝ 20/s per doc, not per keystroke'], cons: ['≤ 50 ms extra latency'], when: 'Always at S4.' },
        { name: 'Viewer degradation', how: 'Viewers past N get snapshots every 1–2 s and no cursors; editors past 100 become viewers.', pros: ['Hard cap on cost'], cons: ['Slightly worse viewer UX'], when: 'Load shedding for extreme docs.' },
      ],
      takeaway: 'Size the fleet for the average doc but size one box for the hottest doc — and make the hottest doc\'s cost independent of its audience.',
    })}
    ${c.scenario({
      title: 'S5: A region goes down — what happens to acknowledged ops?',
      severity: 'critical',
      context: 'us-central loses power. 40 % of docs are homed there. The op log commits synchronously across 3 zones in-region and replicates asynchronously to us-east (lag p99 ~2 s).',
      symptoms: ['Edge gateways see owner timeouts for docs homed in us-central', 'Clients keep typing (local echo) and queue ops (offline mode)', 'Replication lag dashboard: last applied position in us-east is 1.8 s behind'],
      rootCause: 'Async cross-region replication trades RPO for latency: ops acked in the last ~2 s before the failure may not exist in the paired region.',
      impact: 'Up to a few seconds of acked ops could be lost for affected docs — unless clients still hold them.',
      solutions: [
        { name: 'Epoch-fenced failover + client resubmit', how: 'Promote us-east as home (epoch+1). Clients resync from the new head and <b>resubmit</b> ops after it, deduped by <code>(client_id, client_seq)</code>.', pros: ['Most "lost" ops recovered from clients', 'Old region fenced if it returns'], cons: ['Ops from clients that closed tabs are lost (RPO seconds)'], when: 'Default for consumer docs.' },
        { name: 'Sync cross-region commit (RPO 0)', how: 'Quorum includes a second region (Spanner multi-region / Paxos).', pros: ['No acked op lost'], cons: ['+60–100 ms per ack'], when: 'Enterprise/regulated docs that opt in.' },
        { name: 'Degrade, don\'t fail', how: 'Read-only from snapshots in the paired region + offline queue while failover runs.', pros: ['Docs stay readable'], cons: ['Editing paused for the failover window (~30–60 s)'], when: 'Always as the fallback.' },
      ],
      takeaway: 'At S5 durability is a per-doc product decision: RPO seconds at ~0 ms cost, or RPO 0 at ~+80 ms per ack. Make the epoch the arbiter on the way back.',
    })}
  `;

  /* ------------------------------------------------------------------ */
  /* Capacity model (shared by lab 1 and lab 2)                          */
  /* ------------------------------------------------------------------ */
  const ANCH = {
    E: [10, 500, 20e3, 300e3, 3e6, 15e6],
    ops: [2, 1e3, 30e3, 400e3, 4e6, 15e6],
    opens: [1, 50, 3e3, 40e3, 300e3, 1e6],
    docs: [1e3, 1e5, 2e7, 5e8, 5e9, 2e10],
    sockPer: [1.5, 2, 3, 4, 8, 10],
    hotV: [2, 20, 300, 1500, 20000, 60000],
    hotE: [3, 10, 30, 50, 100, 100],
    remote: [0, 0.03, 0.15, 0.25, 0.35, 0.45],
  };
  function interp(key, E) {
    const xs = ANCH.E.map(Math.log10), ys = ANCH[key];
    const lin = key === 'sockPer' || key === 'remote';
    const x = Math.log10(Math.max(1, E));
    let i = 0;
    if (x >= xs[xs.length - 1]) i = xs.length - 2;
    else if (x > xs[0]) while (x > xs[i + 1]) i++;
    const t = (x - xs[i]) / (xs[i + 1] - xs[i]);
    if (lin) return Math.max(Math.min(...ys), Math.min(Math.max(...ys), ys[i] + (ys[i + 1] - ys[i]) * t));
    const a = Math.log10(ys[i]), b = Math.log10(ys[i + 1]);
    return Math.pow(10, a + (b - a) * t);
  }
  const K = { boxApi: 4000, boxOps: 6000, sockMem: 60000, apiNode: 2000, collabOps: 6000, sockCost: 0.1, pg: 55000, pgDisk: 6e12, hotCap: 400000, fanNode: 1e6, bt: 10000, region: 10e6, gwSock: 750000 };
  const qlat = (cp, S) => (!cp ? 0 : cp.rho >= 1 ? 3000 : Math.min(3000, S * (1 + (1.5 * cp.rho) / (1 - cp.rho))));
  const shed = (cp) => (cp && cp.rho > 1 ? 1 - 1 / cp.rho : 0);

  function model(s) {
    const E = s.E;
    const ops = s.ot ? interp('ops', E) : 0, opens = interp('opens', E), docs = interp('docs', E), sockets = s.ot ? E * interp('sockPer', E) : 0;
    const hotE = Math.min(100, interp('hotE', E)), hotV = interp('hotV', E), remote = interp('remote', E);
    const saves = s.ot ? 0 : E * 0.2;
    const apiReq = opens * 3 + saves;
    const R = s.multi ? 3 : 1;
    const comps = {};
    const add = (id, name, load, cap, unit, extra) => (comps[id] = Object.assign({ id, name, load, cap, unit, rho: cap > 0 ? load / cap : 0 }, extra || {}));
    const growth = interp('ops', E) * 0.35 * 86400 * 120;
    const collabUnits = ops * (s.gw ? 0.7 : 1) + (s.gw ? 0 : sockets * K.sockCost);
    if (!s.tier) {
      const rho = apiReq / K.boxApi + (s.ot ? collabUnits / K.boxOps + sockets / K.sockMem : 0);
      add('box', s.ot ? 'App + collab server (1 box)' : 'App server (1 VM)', rho * 100, 100, '% CPU');
    } else {
      const apiN = Math.max(2, Math.ceil(apiReq / (K.apiNode * 0.6)));
      add('api', 'API tier (stateless)', apiReq, apiN * K.apiNode, 'req/s', { nodes: apiN });
      const N = s.collabN;
      const cpu = collabUnits / (N * K.collabOps);
      const mem = s.gw ? 0 : sockets / (N * K.sockMem);
      add('collab', s.gw ? 'Doc session servers' : 'Collab tier', collabUnits, N * K.collabOps, 'units/s', { nodes: N, perNodeSock: s.gw ? 0 : sockets / N });
      if (mem > cpu) comps.collab.rho = mem;
    }
    let fanN = 0;
    if (s.ot) {
      const recip = hotE + hotV;
      const hotOps = hotE;
      let ownerLoad;
      if (s.fan) {
        fanN = Math.max(1, Math.ceil((20 * recip) / (K.fanNode * 0.6)));
        ownerLoad = 20 * (fanN + hotE) + hotOps * 2;
      } else ownerLoad = (hotOps + hotE * 2) * recip;
      add('hot', 'Hottest doc owner', ownerLoad, K.hotCap, 'msgs/s', { recip, hotE, hotV });
      if (s.fan) add('fan', 'Fan-out tier', 20 * recip, fanN * K.fanNode, 'msgs/s', { nodes: fanN });
    }
    if (s.gw) {
      const n = Math.max(2, Math.ceil(sockets / (K.gwSock * 0.6)));
      add('gw', 'Edge gateways', sockets, n * K.gwSock, 'sockets', { nodes: n });
    }
    const shards = s.shard ? s.shards : 1;
    const skew = shards > 1 ? 1.2 : 1;
    let pg = 0;
    const reads = opens * 3;
    if (!s.ot) pg += saves * 2 + opens * 4;
    else {
      if (!s.bt) pg += ops;
      pg += s.gcs ? opens * 0.05 : (ops / 500) * 20 + opens * 0.5 * 4;
      pg += opens + ops * 0.02;
    }
    if (!s.replicas) pg += reads;
    add('pg', shards > 1 ? 'SQL primary (busiest shard)' : 'Postgres primary', (pg * skew) / shards / R, K.pg, 'units/s', { shards, total: pg });
    if (s.replicas) add('rep', 'Read replicas', (reads * skew) / (shards * s.replicas) / R, K.pg, 'units/s', { count: s.replicas * shards * R });
    let bytes = docs * (s.ot ? 2000 : 30000);
    if (s.ot && !s.bt) bytes += growth * 30;
    if (s.ot) bytes += s.gcs ? docs * 100 : docs * 30000;
    add('disk', 'SQL storage (busiest shard)', (bytes * skew) / shards, K.pgDisk, 'bytes', { total: bytes });
    if (s.bt) {
      const l = ops + opens * 0.5;
      const n = Math.max(3, Math.ceil(l / (K.bt * 0.6)));
      add('bt', 'Op log (Bigtable)', l, n * K.bt, 'rows/s', { nodes: n, hot: growth * 30 });
    }
    add('region', s.multi ? 'Region (each of 3)' : 'Single region', E / R, K.region, 'editors');

    const front = 30 + (s.gw ? 3 : 0) + (comps.box ? qlat(comps.box, 8) : qlat(comps.collab, 8)) + qlat(comps.region, 1);
    const ack = !s.ot ? front + qlat(comps.pg, 15) : front + (s.bt ? qlat(comps.bt, 8) : qlat(comps.pg, 6));
    const remoteAdd = remote > 0.01 ? (s.multi ? 110 : s.gw ? 240 : 290) : 0;
    const see = ack + 20 + (s.fan ? 25 : 0) + remoteAdd;
    const e = {};
    for (const k in comps) e[k] = shed(comps[k]);
    const comb = (...xs) => 1 - xs.reduce((a, x) => a * (1 - (x || 0)), 1);
    const err = comb(e.box, e.api, e.collab, e.pg, e.bt, e.region, e.gw, e.disk);
    const clobber = s.ot ? 0 : 0.03;
    let cost = 0;
    if (!s.tier) cost += s.ot ? 900 : 120;
    else cost += comps.api.nodes * 300 + s.collabN * 1200 + 500 + Math.ceil(ops / 50000) * 400;
    if (s.tier) cost += shards * 2000;
    else if (s.ot) cost += 400;
    cost += shards * s.replicas * 1500;
    if (s.bt) cost += comps.bt.nodes * 500 + ((growth * 30) / 1e9) * 0.17 + (ops / 1000) * 30;
    if (s.gcs) cost += ((docs * 30000) / 1e9) * 0.06 + opens * 0.02;
    if (s.gw) cost += comps.gw.nodes * 700;
    if (s.fan) cost += comps.fan.nodes * 900;
    if (s.multi) cost *= 1.35;
    let n1 = null;
    if (s.multi) n1 = ['region', 'api', 'collab', 'gw'].filter((k) => comps[k]).every((k) => comps[k].rho * 1.5 <= 1);
    let bn = null;
    for (const k in comps) if (!bn || comps[k].rho > bn.rho) bn = comps[k];
    let risk;
    const storeOver = (comps.pg && comps.pg.rho > 1) || (comps.bt && comps.bt.rho > 1) || comps.disk.rho > 1;
    if (!s.ot) risk = ['HIGH — last-writer-wins clobbers ~3 % of saves', 'bad'];
    else if (storeOver) risk = ['Durable write saturated: acks time out, clients retry', 'bad'];
    else if (!s.tier) risk = ['Acked ops safe · 1 box = SPOF', 'warn'];
    else if (!s.multi) risk = ['Region loss = outage; RPO = backup lag', 'warn'];
    else risk = ['Region loss: RPO ≈ seconds (epoch failover)', 'good'];
    const blast = s.ot && !s.gw ? (s.tier ? sockets / s.collabN : sockets) : 0;
    return { E, ops, opens, docs, sockets, saves, apiReq, hotE, hotV, remote, growth, comps, ack, see, err, clobber, cost, n1, bn, risk, blast, R, shards, fanN };
  }
  function autoCollab(s) {
    const m = model(Object.assign({}, s, { tier: 1, collabN: 1 }));
    const cpu = m.comps.collab.load / (K.collabOps * 0.6);
    const mem = s.gw ? 0 : m.sockets / (K.sockMem * 0.6);
    return Math.min(9999, Math.max(2, Math.ceil(Math.max(cpu, mem))));
  }
  const PRESETS = {
    off: { ot: 0, tier: 0, collabN: 1, replicas: 0, bt: 0, gcs: 0, shard: 0, shards: 1, gw: 0, fan: 0, multi: 0 },
    0: { E: 10 },
    1: { E: 500, ot: 1 },
    2: { E: 20e3, ot: 1, tier: 1, collabN: 8, replicas: 2 },
    3: { E: 300e3, ot: 1, tier: 1, collabN: 'auto', replicas: 2, bt: 1, gcs: 1, shard: 1, shards: 64 },
    4: { E: 3e6, ot: 1, tier: 1, collabN: 'auto', replicas: 2, bt: 1, gcs: 1, shard: 1, shards: 64, gw: 1, fan: 1 },
    5: { E: 15e6, ot: 1, tier: 1, collabN: 'auto', replicas: 2, bt: 1, gcs: 1, shard: 1, shards: 64, gw: 1, fan: 1, multi: 1 },
  };
  function presetState(i, E) {
    const s = Object.assign({ E: 10 }, PRESETS.off, PRESETS[i]);
    if (E) s.E = E;
    if (s.collabN === 'auto') s.collabN = autoCollab(s);
    return s;
  }
  const SHARDS = [1, 2, 4, 8, 16, 32, 64, 128, 256];
  const CSTAGES = [
    { E: 10, ack: 500, name: 'S0 — 10 editors, "Save" button', why: 'One VM is &gt; 99 % idle. Nothing to add — but look at the clobber rate: that\'s S0\'s real break, and it is a data-model problem, not a capacity one.' },
    { E: 500, ack: 200, noClobber: true, name: 'S1 — 500 editors, must be real-time', why: 'Capacity was never the issue: saves carrying whole-doc state clobber each other. Turning on the OT collab server (ops + op log) drops the clobber rate to 0 at ~25 % CPU.' },
    { E: 20e3, ack: 200, noClobber: true, name: 'S2 — 20 K editors', why: 'The single box is ~9× over. A collab tier (~8 servers, one owner per doc via leases + epochs) fixes CPU and sockets; Postgres then needs replicas to take list/metadata reads.' },
    { E: 300e3, ack: 200, noClobber: true, name: 'S3 — 300 K editors', why: '400 K op inserts/s, 45 TB of op log and 4 GB/s of snapshot reads can\'t live on one primary. Op log → Bigtable, snapshots → GCS, metadata → 64 shards. Each store now matches its data shape.' },
    { E: 3e6, ack: 200, noClobber: true, budget: 2.6e6, name: 'S4 — 3 M editors (budget ≤ $2.6M/mo)', why: 'The hottest doc needs a fan-out tier (no autoscaling can split one doc). Gateways take 24 M sockets off the OT boxes: session servers get ~2× cheaper and deploys stop dropping connections — that\'s how you hit the budget.' },
    { E: 15e6, ack: 200, see: 300, n1: true, noClobber: true, budget: 11e6, name: 'S5 — 15 M editors, global (cross-continent p99 ≤ 300 ms, survive a region)', why: 'One region caps at ~10 M editors and is a global blast radius. Home regions put the OT leader near its collaborators; N-1 sizing keeps every region ≤ 67 %.' },
  ];

  S.lab1 = () => `
    <h2>LIVE LAB — Scale it up: 10 editors → 15 million</h2>
    <p>Drag traffic (peak <b>concurrent editors</b>; everything else is derived from <a href="#/requirements-estimation">the estimates</a>) until something turns red.
    Each box shows utilisation ρ = load ÷ capacity (green &lt; 60 %, yellow &lt; 85 %, red beyond); the bottleneck pulses; red dots are shed requests.
    Toggle the fixes in stage order. Then try <b>Challenge mode</b>.</p>
    ${c.lab(
      'Capacity simulator — the S0 → S5 journey',
      'Traffic slider + one toggle per fix. Presets load each stage\'s reference architecture. Watch p99 ack, clobber rate, data-loss risk, cost and the 🗄️ database panel.',
      `<div class="controls">
         <label>Concurrent editors <input type="range" id="sj-t" min="100" max="725" step="1" value="100" style="width:300px"> <b class="control-val mono" id="sj-tv"></b></label>
         <span class="pill" id="sj-mix"></span>
       </div>
       <div class="row small" id="sj-presets">Presets:
         ${[0, 1, 2, 3, 4, 5].map((i) => `<button class="btn btn-xs" data-preset="${i}">S${i}</button>`).join('')}
         <button class="btn btn-xs btn-ghost" data-preset="off">All fixes off</button></div>
       <div class="sj-grid" id="sj-tg">
         <label><input type="checkbox" data-k="ot"> ① OT collab server (ops + op log)</label>
         <label><input type="checkbox" data-k="tier"> ② Collab tier + owner leases</label>
         <label>② Collab servers <input type="range" id="sj-n" min="0" max="400" value="0"> <b class="mono" id="sj-nv">1</b> <button class="btn btn-xs" id="sj-auto" title="autoscale to ~60 %">auto</button></label>
         <label>② Read replicas / shard <input type="range" id="sj-rep" min="0" max="3" value="0"> <b class="mono" id="sj-repv">0</b></label>
         <label><input type="checkbox" data-k="bt"> ③ Op log → Bigtable</label>
         <label><input type="checkbox" data-k="gcs"> ③ Snapshots → GCS</label>
         <label><input type="checkbox" data-k="shard"> ③ Sharded metadata</label>
         <label>③ Shards <input type="range" id="sj-sh" min="0" max="${SHARDS.length - 1}" value="0"> <b class="mono" id="sj-shv">1</b></label>
         <label><input type="checkbox" data-k="gw"> ④ Edge gateways</label>
         <label><input type="checkbox" data-k="fan"> ④ Fan-out tier + batching</label>
         <label><input type="checkbox" data-k="multi"> ⑤ Multi-region (home regions)</label>
       </div>
       <canvas id="sj-arch"></canvas>
       ${c.stats([
         { label: 'p99 op ack (in-region)', value: '–', id: 'sj-p99' },
         { label: 'p99 "collaborator sees it" (cross-continent)', value: '–', id: 'sj-see' },
         { label: 'Error / clobber rate', value: '–', id: 'sj-err' },
         { label: 'Data-loss risk', value: '–', id: 'sj-risk' },
         { label: 'Toy cost / month', value: '–', id: 'sj-cost' },
         { label: 'Bottleneck', value: '–', id: 'sj-bn' },
         { label: 'Survives losing a region?', value: '–', id: 'sj-n1' },
         { label: 'Sockets dropped per OT-server deploy', value: '–', id: 'sj-blast' },
       ])}
       <div class="grid-2"><div id="sj-loads"></div><div><div id="sj-dbnow" class="sj-dbmini"></div></div></div>
       <div class="sj-chal" id="sj-chal">
         <h4>🎯 Challenge mode — make each stage green before traffic grows</h4>
         <div id="sj-chal-body" class="small">Starts with every fix off. Each stage locks traffic; pass = every component ≤ 80 %, error &lt; 0.1 %, p99 ack within SLO,
           no clobbering from S1, a cost budget at S4–S5, and at S5 cross-continent p99 ≤ 300 ms and surviving a region loss.</div>
         <div class="row" style="margin-top:8px">
           <button class="btn btn-primary btn-sm" id="sj-cstart">Start challenge</button>
           <button class="btn btn-sm" id="sj-chint" disabled>Hint</button>
           <button class="btn btn-good btn-sm" id="sj-cnext" disabled>Next stage →</button>
           <button class="btn btn-ghost btn-sm" id="sj-cexit" disabled>Exit</button>
         </div>
       </div>
       <div id="sj-log"></div>`
    )}
    ${c.details('The capacity model — every constant, so you can argue with it', c.table(
      ['Component', 'Capacity', 'Load formula', 'Assumption'],
      [
        ['Single box (S0/S1)', '100 % CPU', 'API req/4 K + OT units/6 K + sockets/60 K', 'one 16-core VM does everything'],
        ['Collab / session server', `${sim.fmt(K.collabOps)} units/s, ${sim.fmt(K.sockMem)} sockets`, 'op msgs × (0.7 with gateways) + sockets × 0.1 (heartbeats, TLS, presence fan-in)', 'OT + fan-out + durable-write wait'],
        ['Hottest doc owner', `${sim.fmt(K.hotCap)} msgs/s`, '(ops + 2 presence)/s per editor × (editors + viewers); with fan-out: 20 ticks × (fan nodes + editors)', 'one doc = one owner, cannot be split'],
        ['Postgres primary / replica', `${sim.fmt(K.pg)} units/s`, 'op insert 1 · snapshot write 20 · cold open read 4 · open metadata write 1 · list read 1 (→ replicas)', '1 unit ≈ one small indexed write'],
        ['SQL storage per primary', '6 TB comfortable', 'docs × 2 KB + 30 d of op log (if in PG) + 30 KB snapshot/doc (if in PG)', 'backup/restore, vacuum and replica rebuild time'],
        ['Bigtable', `${sim.fmt(K.bt)} rows/s per node (auto-sized)`, 'ops + tail reads', 'managed, linear'],
        ['Edge gateway', `${sim.fmt(K.gwSock)} sockets/node (auto-sized)`, 'sockets = editors × 1.5–10 (viewers, idle tabs)', 'epoll, small per-conn buffers'],
        ['Fan-out node', `${sim.fmt(K.fanNode)} msgs/s (auto-sized)`, '20 ticks × recipients', 'batched frames'],
        ['Region', `${sim.fmt(K.region)} concurrent editors`, 'editors ÷ regions; N-1 check × 1.5', 'quota, power, blast-radius policy'],
        ['Latency', 'p99 ≈ S·(1 + 1.5ρ/(1−ρ)) per hop', 'ack = 30 ms network + OT queue + durable write; cross-continent + 290 / 240 (gateways) / 110 (home regions) ms', 'pooled many-core servers'],
      ]
    ))}
  `;

  const DBNOW = (s) => {
    if (!s.ot) return ['S0-shape', 'Postgres <code>documents.content</code> (whole doc, overwritten)'];
    const rows = [];
    rows.push(s.shard ? `<b>Sharded SQL</b> ×${s.shards} by <code>doc_id</code> (documents, doc_acl, comments, snapshots ptrs) + <code>user_docs</code> by <code>user_id</code>` : 'Postgres: <code>documents</code> (+head_rev' + (s.tier ? ', owner_epoch' : '') + '), <code>doc_acl</code>' + (s.tier ? ', comments, doc_revisions, user_recent_docs' : ''));
    rows.push(s.bt ? 'Op log: <b>Bigtable</b> <code>doc_ops</code> row <code>{doc_id}#{rev:020}</code> + <code>#head</code>' : 'Op log: Postgres <code>doc_operations</code> PK (doc_id, rev)' + (s.tier ? ' · HASH ×16' : ''));
    rows.push(s.gcs ? 'Snapshots: <b>GCS</b> <code>snapshots/{doc}/{rev}.pb.zst</code> + pointer rows' : 'Snapshots: Postgres <code>doc_snapshots</code> (JSONB)');
    if (s.replicas) rows.push(`Read replicas: ${s.replicas} per primary`);
    if (s.tier && !s.gw) rows.push('Redis: <code>doc:owner:{doc}</code> lease + epoch, <code>presence:{doc}</code>');
    if (s.gw) rows.push('<code>doc_routes</code> (doc → session server + epoch) · <code>history_chunks</code> · caches · quotas');
    if (s.multi) rows.push('<b>Spanner</b> global metadata/ACL (+home_region, cell_id) · op log per home region, async to paired region');
    return ['', rows.map((r) => '• ' + r).join('<br>')];
  };

  function wireLab1(root, ctx) {
    const $ = (sel) => root.querySelector(sel);
    const log = sim.logger($('#sj-log'));
    const st = presetState(0);
    let M = model(st);
    let chal = null;
    let lastBn = '';
    const tFromV = (v) => Math.max(1, Math.round(Math.pow(10, v / 100)));
    const vFromT = (t) => Math.round(Math.log10(Math.max(1, t)) * 100);
    const nFromV = (v) => Math.max(1, Math.round(Math.pow(10, v / 100)));
    const util = (r) => (r < 0.6 ? 'good' : r < 0.85 ? 'warn' : 'bad');
    const setStat = (id, html, tone) => {
      const el = $('#' + id);
      if (!el) return;
      el.querySelector('.stat-value').innerHTML = html;
      el.className = 'stat' + (tone ? ' stat-' + tone : '');
    };
    function fmtLoad(x) {
      if (x.unit === 'bytes') return sim.fmtBytes(x.load) + ' / ' + sim.fmtBytes(x.cap);
      if (x.unit === '% CPU') return Math.round(x.load) + '% / 100%';
      return sim.fmt(x.load) + ' / ' + sim.fmt(x.cap) + ' ' + x.unit;
    }
    function syncInputs() {
      $('#sj-t').value = vFromT(st.E);
      $('#sj-n').value = Math.round(Math.log10(Math.max(1, st.collabN)) * 100);
      $('#sj-rep').value = st.replicas;
      $('#sj-sh').value = Math.max(0, SHARDS.indexOf(st.shards));
      root.querySelectorAll('#sj-tg input[type=checkbox]').forEach((cb) => (cb.checked = !!st[cb.dataset.k]));
      $('#sj-t').disabled = !!chal;
    }
    function update() {
      M = model(st);
      $('#sj-tv').textContent = sim.fmt(st.E) + ' editors';
      $('#sj-nv').textContent = st.tier ? st.collabN : '1 (no tier)';
      $('#sj-repv').textContent = st.replicas;
      $('#sj-shv').textContent = st.shard ? st.shards : '1 (off)';
      $('#sj-mix').innerHTML = st.ot
        ? `ops ${sim.fmt(M.ops)}/s · opens ${sim.fmt(M.opens)}/s · sockets ${sim.fmt(M.sockets)} · op log ${sim.fmtBytes(M.growth)}/day · hottest doc ${Math.round(M.hotE)} editors + ${sim.fmt(M.hotV)} viewers`
        : `saves ${sim.fmt(M.saves)}/s (whole doc) · opens ${sim.fmt(M.opens)}/s · ${sim.fmt(M.docs)} docs`;
      setStat('sj-p99', sim.fmtMs(M.ack), M.ack > 500 ? 'bad' : M.ack > 200 ? 'warn' : 'good');
      setStat('sj-see', sim.fmtMs(M.see), M.see > 400 ? 'bad' : M.see > 300 ? 'warn' : 'good');
      const er = M.err + M.clobber;
      setStat('sj-err', sim.pct(er, 2) + (M.clobber ? ' <span class="small">clobber</span>' : ''), er > 0.01 ? 'bad' : er > 0.001 ? 'warn' : 'good');
      setStat('sj-risk', `<span class="small">${M.risk[0]}</span>`, M.risk[1]);
      setStat('sj-cost', '$' + sim.fmt(M.cost), null);
      setStat('sj-bn', M.bn ? `${c.esc(M.bn.name)} <span class="small">${Math.round(M.bn.rho * 100)}%</span>` : '–', M.bn ? util(M.bn.rho) : null);
      setStat('sj-n1', M.n1 === null ? 'n/a (1 region)' : M.n1 ? 'yes ✓' : 'no ✗', M.n1 === null ? null : M.n1 ? 'good' : 'bad');
      setStat('sj-blast', st.ot ? (M.blast ? sim.fmt(M.blast) : '0 (gateways)') : 'n/a', !st.ot ? null : M.blast > 20000 ? 'bad' : M.blast > 5000 ? 'warn' : 'good');
      $('#sj-loads').innerHTML = c.table(
        ['Component', 'Load / capacity', 'ρ'],
        Object.values(M.comps).map((x) => [
          c.esc(x.name) + (x.nodes > 1 ? ` <span class="dim">×${sim.fmt(x.nodes)}</span>` : '') + (x.count ? ` <span class="dim">(${x.count} total)</span>` : ''),
          `<span class="mono small">${fmtLoad(x)}</span>`,
          `<b class="${util(x.rho)}">${Math.round(x.rho * 100)}%</b>`,
        ])
      );
      const d = DBNOW(st);
      $('#sj-dbnow').innerHTML = `<b style="color:#fde68a">🗄️ Database right now</b><br>${d[1]}<br><span class="dim">op log ${sim.fmtBytes(M.growth)}/day · ${sim.fmt(M.docs)} docs · <a href="#/database-at-every-stage">details</a></span>`;
      const key = M.bn && M.bn.rho >= 0.85 ? M.bn.id : '';
      if (key && key !== lastBn) log.log(`💥 <b>${c.esc(M.bn.name)}</b> at ${Math.round(M.bn.rho * 100)}% with ${sim.fmt(st.E)} editors — ${hintFor(M.bn.id)}`, 'err');
      else if (!key && lastBn) log.log(`✅ Nothing above 85 % at ${sim.fmt(st.E)} editors (ack p99 ${sim.fmtMs(M.ack)}, ~$${sim.fmt(M.cost)}/mo)`, 'ok');
      lastBn = key;
      if (chal) evalChallenge();
    }
    function hintFor(id) {
      if (id === 'box') return st.ot ? 'one box can\'t hold the sockets + OT: enable the collab tier with owner leases.' : 'enable the OT collab server first.';
      if (id === 'collab') return st.gw ? 'add session servers (press auto).' : 'add collab servers (auto) — or move sockets to edge gateways to make each op cheaper.';
      if (id === 'pg') {
        if (!st.replicas) return 'list/metadata reads are on the primary: add read replicas.';
        if (!st.bt) return 'every op is a Postgres insert: move the op log to Bigtable.';
        if (!st.gcs) return '100 KB snapshot reads/writes in Postgres: move snapshots to GCS.';
        return 'metadata writes outgrow one primary: shard metadata by doc_id (more shards).';
      }
      if (id === 'disk') return !st.bt ? '30 days of op log is TBs: move it to Bigtable.' : !st.gcs ? 'snapshots in SQL: move them to GCS.' : 'too many docs per primary: shard metadata.';
      if (id === 'rep') return 'add replicas per shard, or shard.';
      if (id === 'hot') return 'one doc\'s broadcast can\'t be split: enable the fan-out tier + batching.';
      if (id === 'region') return 'one region can\'t (and shouldn\'t) hold this: go multi-region with home regions.';
      if (id === 'api') return 'API tier is autoscaled — something else is wrong.';
      return '';
    }
    function evalChallenge() {
      const sg = CSTAGES[chal.i];
      const maxRho = M.bn ? M.bn.rho : 0;
      const checks = [
        [`All components ≤ 80 % (max ${Math.round(maxRho * 100)}%${M.bn ? ' — ' + c.esc(M.bn.name) : ''})`, maxRho <= 0.8],
        [`Error rate &lt; 0.1 % (now ${sim.pct(M.err, 2)})`, M.err < 0.001],
        [`p99 op ack ≤ ${sg.ack} ms (now ${sim.fmtMs(M.ack)})`, M.ack <= sg.ack],
      ];
      if (sg.noClobber) checks.push([`No lost updates (clobber ${sim.pct(M.clobber, 1)})`, M.clobber === 0]);
      if (sg.budget) checks.push([`Cost ≤ $${sim.fmt(sg.budget)}/mo (now $${sim.fmt(M.cost)})`, M.cost <= sg.budget]);
      if (sg.see) checks.push([`Cross-continent p99 ≤ ${sg.see} ms (now ${sim.fmtMs(M.see)})`, M.see <= sg.see]);
      if (sg.n1) checks.push(['Survives losing one region (N-1)', M.n1 === true]);
      const pass = checks.every((x) => x[1]);
      $('#sj-chal-body').innerHTML = `<b>${sg.name}</b> — traffic locked at ${sim.fmt(sg.E)} editors<br>${checks
        .map((x) => `<span class="${x[1] ? 'sj-pass' : 'sj-fail'}">${x[1] ? '✓' : '✗'}</span> ${x[0]}`)
        .join('<br>')}${pass ? `<div style="margin-top:6px">🎉 <b class="good">Stage passed.</b> ${sg.why}</div>` : ''}`;
      $('#sj-cnext').disabled = !pass;
      if (pass && !chal.passed) log.log(`🎉 ${sg.name} passed at ~$${sim.fmt(M.cost)}/mo`, 'ok');
      chal.passed = pass;
    }
    function startStage(i) {
      chal = { i, passed: false };
      st.E = CSTAGES[i].E;
      syncInputs();
      log.log(`▶ ${CSTAGES[i].name}. Fix whatever is red.`, 'info');
      update();
    }
    const deps = (k) => {
      if (['tier', 'bt', 'gcs'].includes(k) && st[k] && !st.ot) { st.ot = 1; log.log('Turned on ① OT collab server first — there is no op log without it.', 'warn'); }
      if (['gw', 'fan', 'multi'].includes(k) && st[k] && !st.tier) { st.tier = 1; st.ot = 1; st.collabN = Math.max(st.collabN, 2); log.log('Turned on ② collab tier first — gateways/fan-out route to owners.', 'warn'); }
      if (k === 'ot' && !st.ot) Object.assign(st, { tier: 0, bt: 0, gcs: 0, gw: 0, fan: 0, multi: 0 });
      if (k === 'tier' && !st.tier) Object.assign(st, { gw: 0, fan: 0, multi: 0 });
      if (k === 'tier' && st.tier && st.collabN < 2) st.collabN = 2;
      if (k === 'shard' && st.shard && st.shards === 1) st.shards = 64;
      if (k === 'shard' && !st.shard) st.shards = 1;
    };
    root.querySelectorAll('#sj-tg input[type=checkbox]').forEach((cb) =>
      cb.addEventListener('change', () => {
        st[cb.dataset.k] = cb.checked ? 1 : 0;
        deps(cb.dataset.k);
        syncInputs();
        update();
      })
    );
    $('#sj-t').addEventListener('input', (e) => { st.E = tFromV(+e.target.value); update(); });
    $('#sj-n').addEventListener('input', (e) => {
      st.collabN = nFromV(+e.target.value);
      if (!st.tier && st.collabN > 1) { st.tier = 1; st.ot = 1; syncInputs(); }
      update();
    });
    $('#sj-rep').addEventListener('input', (e) => { st.replicas = +e.target.value; update(); });
    $('#sj-sh').addEventListener('input', (e) => {
      st.shards = SHARDS[+e.target.value];
      st.shard = st.shards > 1 ? 1 : 0;
      syncInputs();
      update();
    });
    $('#sj-auto').addEventListener('click', () => {
      if (!st.ot) { log.log('Nothing to autoscale: turn on the OT collab server first.', 'warn'); return; }
      st.tier = 1;
      st.collabN = autoCollab(st);
      log.log(`Autoscaled the ${st.gw ? 'session' : 'collab'} tier to ${st.collabN} servers (~60 % target — headroom for spikes, N-1 and rebalancing).`, 'info');
      syncInputs();
      update();
    });
    root.querySelectorAll('#sj-presets [data-preset]').forEach((b) =>
      b.addEventListener('click', () => {
        if (chal) { log.log('Presets are disabled in challenge mode 🙂', 'warn'); return; }
        const p = b.dataset.preset;
        Object.assign(st, p === 'off' ? PRESETS.off : presetState(p));
        syncInputs();
        log.log(p === 'off' ? 'All fixes off.' : `Loaded the S${p} reference architecture at ${sim.fmt(st.E)} editors.`, 'info');
        update();
      })
    );
    $('#sj-cstart').addEventListener('click', () => {
      Object.assign(st, PRESETS.off);
      $('#sj-chint').disabled = false;
      $('#sj-cexit').disabled = false;
      log.clear();
      startStage(0);
    });
    $('#sj-cnext').addEventListener('click', () => {
      if (!chal) return;
      if (chal.i + 1 >= CSTAGES.length) {
        $('#sj-chal-body').innerHTML = `🏆 <b>Journey complete.</b> 10 → 15 M concurrent editors at ~$${sim.fmt(M.cost)}/month. Every box was earned by a number.`;
        log.log('🏆 Challenge complete!', 'ok');
        chal = null;
        $('#sj-cnext').disabled = true;
        $('#sj-chint').disabled = true;
        syncInputs();
        return;
      }
      startStage(chal.i + 1);
    });
    $('#sj-chint').addEventListener('click', () => {
      if (!chal) return;
      const sg = CSTAGES[chal.i];
      let h;
      if (sg.noClobber && M.clobber) h = 'Saves carry whole-doc state and clobber each other. Turn on ① OT collab server.';
      else if (M.bn && M.bn.rho > 0.8) h = `${c.esc(M.bn.name)} is at ${Math.round(M.bn.rho * 100)}%: ${hintFor(M.bn.id)}`;
      else if (M.ack > sg.ack) h = 'Ack latency is queueing: lower utilisation on the op path (auto).';
      else if (sg.budget && M.cost > sg.budget) h = 'Over budget: sockets on OT servers are expensive. Edge gateways make each op ~30 % cheaper and remove socket memory — then press auto.';
      else if (sg.see && M.see > sg.see) h = 'Cross-continent users pay ~240–290 ms to a single region. Home regions (multi-region) put the OT leader near the collaborators.';
      else if (sg.n1 && !M.n1) h = !st.multi ? 'Enable multi-region.' : 'Each region must absorb 1.5× when one dies: press auto to bring session servers to ~60 %.';
      else h = 'You are passing — press Next.';
      log.log('💡 Hint: ' + h, 'warn');
    });
    $('#sj-cexit').addEventListener('click', () => {
      chal = null;
      $('#sj-cnext').disabled = true;
      $('#sj-chint').disabled = true;
      $('#sj-cexit').disabled = true;
      $('#sj-chal-body').textContent = 'Challenge exited. Free play: the traffic slider is unlocked.';
      syncInputs();
    });

    /* ---------- canvas architecture view ---------- */
    const cv = $('#sj-arch');
    const BOX = {
      cli: { x: 0.01, y: 0.4, w: 0.1, h: 0.2, label: 'Browsers' },
      gw: { x: 0.135, y: 0.38, w: 0.12, h: 0.24, label: 'LB / gateways' },
      api: { x: 0.29, y: 0.04, w: 0.19, h: 0.22, label: 'API tier' },
      collab: { x: 0.29, y: 0.36, w: 0.19, h: 0.28, label: 'Collab' },
      hot: { x: 0.29, y: 0.74, w: 0.19, h: 0.22, label: 'Hottest doc owner' },
      rep: { x: 0.53, y: 0.04, w: 0.2, h: 0.2, label: 'Read replicas' },
      pg: { x: 0.53, y: 0.3, w: 0.2, h: 0.2, label: 'SQL primary' },
      disk: { x: 0.53, y: 0.54, w: 0.2, h: 0.16, label: 'SQL storage' },
      fan: { x: 0.53, y: 0.76, w: 0.2, h: 0.2, label: 'Fan-out tier' },
      bt: { x: 0.78, y: 0.3, w: 0.2, h: 0.2, label: 'Bigtable op log' },
      gcs: { x: 0.78, y: 0.54, w: 0.2, h: 0.16, label: 'GCS snapshots' },
      region: { x: 0.78, y: 0.04, w: 0.2, h: 0.2, label: 'Region' },
    };
    const parts = [];
    function on(id) {
      return {
        cli: 1, gw: st.tier || st.gw, api: st.tier, collab: 1, hot: st.ot, rep: st.replicas > 0, pg: 1, disk: 1, fan: st.fan, bt: st.bt, gcs: st.gcs, region: 1,
      }[id];
    }
    function edges() {
      const E = [];
      const first = st.tier || st.gw ? 'gw' : 'collab';
      if (!st.ot) { E.push(['cli', 'collab', 1, 'box']); E.push(['collab', 'pg', 0.8, 'pg']); }
      else {
        E.push(['cli', first, 1, st.gw ? 'gw' : 'box']);
        if (first === 'gw') { E.push(['gw', 'collab', 0.7, 'collab']); if (st.tier) E.push(['gw', 'api', 0.3, 'api']); }
        E.push(['collab', st.bt ? 'bt' : 'pg', 0.6, st.bt ? 'bt' : 'pg']);
        E.push(['collab', st.gcs ? 'gcs' : 'pg', 0.1, st.gcs ? null : 'pg']);
        E.push(['collab', 'hot', 0.15, 'hot']);
        if (st.fan) { E.push(['hot', 'fan', 0.15, 'fan']); }
        if (st.tier) E.push(['api', st.replicas ? 'rep' : 'pg', 0.2, st.replicas ? 'rep' : 'pg']);
      }
      return E;
    }
    const center = (b, w, h) => [(b.x + b.w / 2) * w, (b.y + b.h / 2) * h];
    function drawBox(g, w, h, id, comp, isOn, t) {
      const b = BOX[id];
      const x = b.x * w, y = b.y * h, bw = b.w * w, bh = b.h * h;
      if (id === 'collab' && !st.tier) comp = M.comps.box;
      g.save();
      g.fillStyle = isOn ? '#0f172a' : '#0b1020';
      g.fillRect(x, y, bw, bh);
      let col = '#334155';
      if (isOn && comp) col = comp.rho < 0.6 ? '#22c55e' : comp.rho < 0.85 ? '#eab308' : '#ef4444';
      else if (isOn) col = '#3b82f6';
      const isBn = comp && M.bn && M.bn.id === comp.id && comp.rho >= 0.8;
      g.lineWidth = isBn ? 2 + 2 * Math.abs(Math.sin(t / 150)) : 1.5;
      if (!isOn) g.setLineDash([4, 4]);
      g.strokeStyle = isBn && Math.sin(t / 150) > 0 ? '#fca5a5' : col;
      g.strokeRect(x, y, bw, bh);
      g.setLineDash([]);
      g.fillStyle = isOn ? '#e2e8f0' : '#475569';
      g.font = 'bold 11px ui-monospace, monospace';
      let label = comp ? comp.name : b.label;
      if (id === 'gw' && !st.gw) label = st.tier ? 'L7 LB (WS-aware)' : 'LB';
      if (id === 'collab' && !st.tier) label = st.ot ? 'App + collab (1 box)' : 'App server (1 VM)';
      g.fillText(label.slice(0, 27), x + 5, y + 14);
      g.font = '10px ui-monospace, monospace';
      const shown = comp;
      if (!isOn) g.fillText('off', x + 5, y + 28);
      else if (shown) {
        const c2 = shown.rho < 0.6 ? '#22c55e' : shown.rho < 0.85 ? '#eab308' : '#ef4444';
        g.fillStyle = c2;
        g.fillText(Math.round(shown.rho * 100) + '%  ' + (shown.unit === 'bytes' ? sim.fmtBytes(shown.load) : shown.unit === '% CPU' ? 'CPU' : sim.fmt(shown.load) + ' ' + shown.unit), x + 5, y + 28);
        g.fillStyle = '#94a3b8';
        let sub = '';
        if (id === 'collab') sub = st.tier ? '×' + st.collabN + (st.gw ? ' (no sockets)' : ' · ' + sim.fmt(M.blast) + ' sockets/srv') : st.ot ? 'WS + OT + API' : 'PUT whole doc';
        if (id === 'pg') sub = st.shard ? '×' + st.shards + ' shards (Vitess)' : st.ot ? (st.bt ? 'metadata only' : 'ops + metadata') : 'documents.content';
        if (id === 'rep') sub = '×' + (comp ? comp.count : 0) + ' total';
        if (id === 'bt' || id === 'gw' || id === 'fan' || id === 'api') sub = comp && comp.nodes ? '×' + sim.fmt(comp.nodes) + ' nodes (auto)' : '';
        if (id === 'hot') sub = Math.round(M.hotE) + ' editors + ' + sim.fmt(M.hotV) + ' viewers';
        if (id === 'region') sub = st.multi ? '3 home regions · cells' : '1 region';
        if (id === 'disk') sub = st.bt ? 'no op log here' : 'incl. 30 d op log';
        g.fillText(sub.slice(0, 34), x + 5, y + 41);
        g.fillStyle = '#1e293b';
        g.fillRect(x + 5, y + bh - 9, bw - 10, 5);
        g.fillStyle = c2;
        g.fillRect(x + 5, y + bh - 9, (bw - 10) * Math.min(1, shown.rho), 5);
      } else {
        g.fillStyle = '#94a3b8';
        const sub = id === 'cli' ? sim.fmt(st.E) + ' editors' : id === 'gcs' ? 'snapshots + history' : '';
        g.fillText(sub, x + 5, y + 28);
      }
      g.restore();
    }
    ctx.raf((t) => {
      const P = sim.prepCanvas(cv);
      if (!P) return;
      const { ctx: g, w, h } = P;
      const E = edges();
      E.forEach(([a, b]) => {
        const [x1, y1] = center(BOX[a], w, h), [x2, y2] = center(BOX[b], w, h);
        g.strokeStyle = '#1e3a5f';
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(x1, y1);
        g.lineTo(x2, y2);
        g.stroke();
      });
      Object.keys(BOX).forEach((id) => drawBox(g, w, h, id, M.comps[id], on(id), t));
      g.font = 'bold 11px ui-monospace, monospace';
      g.fillStyle = st.multi ? '#a78bfa' : '#64748b';
      g.fillText(st.multi ? '🌍 3 home regions · per-region boxes show one region' : chal ? '🎯 challenge: ' + CSTAGES[chal.i].name.split('—')[0] : 'single region', 6, h - 6);
      const rate = Math.min(5, 0.3 + Math.log10(st.E + 1) * 0.7);
      E.forEach((e, i) => {
        if (Math.random() < rate * e[2] * 0.35 && parts.length < 400) {
          const comp = e[3] ? (e[3] === 'box' ? M.comps.box : M.comps[e[3]]) : null;
          const drop = comp && comp.rho > 1 && Math.random() < 1 - 1 / comp.rho;
          parts.push({ a: e[0], b: e[1], t: 0, drop, v: 0.012 + Math.random() * 0.01 });
        }
      });
      for (let i = parts.length - 1; i >= 0; i--) {
        const q = parts[i];
        q.t += q.v;
        const [x1, y1] = center(BOX[q.a], w, h), [x2, y2] = center(BOX[q.b], w, h);
        const x = x1 + (x2 - x1) * Math.min(q.t, 1);
        let y = y1 + (y2 - y1) * Math.min(q.t, 1);
        let col = '#60a5fa';
        if (q.drop && q.t > 0.6) { col = '#ef4444'; y += (q.t - 0.6) * 120; }
        g.fillStyle = col;
        g.globalAlpha = q.drop && q.t > 0.6 ? Math.max(0, 1.4 - q.t) : 1;
        g.beginPath();
        g.arc(x, y, 2.4, 0, Math.PI * 2);
        g.fill();
        g.globalAlpha = 1;
        if (q.t >= (q.drop ? 1.3 : 1)) parts.splice(i, 1);
      }
    });
    syncInputs();
    update();
    log.log('S0: 10 editors on one VM. Drag the slider right and watch what turns red first — and keep an eye on the clobber rate.', 'info');
  }

  /* ------------------------------------------------------------------ */
  /* LIVE LAB 2 — "What breaks next" stage stepper                       */
  /* ------------------------------------------------------------------ */
  const TRANS = [
    { E: [10, 500], comp: null, label: 'Saves that silently overwrite a co-editor (per hour)', v: [36, 10800, 0], limit: 1000, fmt: (v) => sim.fmt(v) + '/h',
      steady: 'S0: 10 editors, one VM, a "Save" button. 2 whole-doc saves/s; CPU &lt; 2 %.',
      grow: 'The team grows and starts writing docs <i>together</i>. More pairs of people are in the same doc at the same time…',
      brk: 'Lost updates. Each save carries whole-doc <b>state</b>, so the later save wins and the earlier edit vanishes.', sym: ['~3 % of saves clobber a co-editor', '409 "reload" dialogs if you add a version check', 'CPU still &lt; 2 % — capacity is not the problem'],
      fix: 'Send <b>operations</b> with a base revision. One collab server sequences them per doc (Jupiter OT) and appends to an op log.', db: '+ <code>doc_operations (doc_id, rev)</code>, <code>doc_snapshots</code>, <code>documents.head_rev</code>' },
    { E: [500, 20e3], comp: 'box', label: 'Single box CPU (OT + sockets + API)',
      steady: 'S1: 500 editors, 1 K op/s, ~1 K sockets on one box at ~25 % CPU. Op log grows 3.6 GB/day.',
      grow: 'Usage ×40: 30 K op msgs/s and ~60 K sockets now hit the one server…',
      brk: 'The box saturates and it is a <b>single point of failure</b> — every deploy disconnects every user.', sym: ['CPU ~900 % of capacity → ops shed', 'ack p99 &gt; 3 s', 'deploy = global reconnect'],
      fix: 'L7 LB → stateless API tier + <b>8 collab servers, exactly one owner per doc</b> (consistent hashing + owner lease in Redis + owner epoch fencing). 2 read replicas.', db: '+ <code>owner_epoch</code>, op log <code>PARTITION BY HASH ×16</code>, comments, revisions, Redis leases &amp; presence' },
    { E: [20e3, 300e3], comp: 'pg', label: 'Postgres primary load',
      steady: 'S2: 20 K editors, 30 K op/s across 8 collab servers. Postgres primary ~75 %, op log 110 GB/day (3.3 TB hot).',
      grow: '20× more users: 400 K op inserts/s, 40 K opens/s each reading a 100 KB snapshot…',
      brk: 'Postgres becomes a WAL-and-vacuum machine: <b>45 TB</b> of op log, 4 GB/s of snapshot reads, replicas lagging.', sym: ['primary &gt; 1000 % of capacity', 'WAL ~0.5 GB/s, replica lag 30 s+', 'restore time &gt; 10 h'],
      fix: '<b>Split storage by shape</b>: op log → Bigtable (<code>doc#rev</code>), snapshots → GCS, metadata → 64 shards by doc_id, <code>user_docs</code> by user_id, ACLs → Zanzibar, outbox → Kafka.', db: 'Vitess ×64 · Bigtable <code>doc_ops</code> · GCS · relation tuples · ES · Kafka' },
    { E: [300e3, 3e6], comp: 'hot', label: 'Hottest-doc owner egress (msgs/s vs one box)',
      steady: 'S3: 300 K editors, ~120 collab servers, every store linear. The hottest doc (50 editors, 1.5 K viewers) uses ~60 % of its owner.',
      grow: 'Company-wide docs appear: 100 editors and 20 K viewers on one doc; 24 M sockets on OT boxes…',
      brk: 'One doc = one owner. Broadcast = ops × recipients ≈ <b>6 M msgs/s</b> from one box; autoscaling cannot split a doc.', sym: ['owner at ~1500 %', 'viewer lag 10–30 s, lease flapping', 'deploys drop millions of sockets'],
      fix: '<b>Edge gateways</b> hold sockets; <b>doc session servers</b> do OT; a <b>fan-out tier</b> broadcasts batched ticks (≤ 20/s/doc, presence coalesced). Ops &gt; 30 d tier to GCS.', db: '+ <code>doc_routes</code> (doc → server + epoch), <code>history_chunks</code>, quotas, caches' },
    { E: [3e6, 15e6], comp: 'region', label: 'Single-region capacity used',
      steady: 'S4: 3 M editors in one region at ~30 % of its capacity. Gateways, fan-out and tiering all green.',
      grow: 'Global growth to 1 B users: 15 M concurrent editors, 45 % of them on other continents…',
      brk: 'One region is a capacity ceiling <i>and</i> a global blast radius; cross-continent p99 &gt; 300 ms.', sym: ['region at ~150 %', 'Sydney ↔ Iowa ~340 ms p99', 'region outage = everyone down'],
      fix: 'Every doc gets a <b>home region</b> (OT leader there); global edge gateways; <b>Spanner</b> for metadata/ACLs; op log sync across zones, async to a paired region; <b>cells</b>.', db: 'Spanner (home_region, cell_id, INTERLEAVE) · regional op logs + async replica' },
    { E: [15e6, 15e6], comp: null, label: 'Op log written per day (TB, before compaction)', v: [55, 55, 20], limit: 60, fmt: (v) => Math.round(v) + ' TB',
      steady: 'S5: 1 B users, 15 M editors across home regions and cells. Survives a region with RPO ≈ seconds.',
      grow: 'Nothing is red — but the bill is. 55 TB/day of op log, cell skew from giant tenants, docs whose collaborators moved continents…',
      brk: 'What hurts now is <b>cost and operations</b>, not capacity.', sym: ['op log is the #1 cost line', 'a few tenants fill a cell', 'some docs homed far from their editors'],
      fix: 'Aggressive compaction into snapshots + coarse history, cell rebalancing by epoch-fenced doc moves, home-region migration when the collaborator centroid moves.', db: 'same stores — fewer bytes: compaction, zstd, 30-day hot tier' },
  ];
  const HOT2 = ['pg', 'app', 'pg', 'col', 'cli', null];
  const PHASES = ['1 · Steady', '2 · Load grows', '3 · 💥 Breaks', '4 · 🔧 Fix'];

  S.lab2 = () => `
    <h2>LIVE LAB — "What breaks next?" stage stepper</h2>
    <p>Watch each stage play out in four beats: steady state → traffic grows → <b>the metric that crosses the line</b> → the fix (new boxes in green).
    Press ▶ Play to run the whole journey, or step through it.</p>
    ${c.lab(
      'What breaks next — S0 → S5 animated',
      'Stage buttons jump; Next/Prev step one beat; Play auto-advances. The gauge is the metric an on-call engineer would see.',
      `<div class="sj-step-bar" id="sj2-stages">${[0, 1, 2, 3, 4, 5].map((i) => `<button class="btn btn-sm" data-st="${i}">S${i}</button>`).join('')}
         <span style="flex:1"></span>
         <button class="btn btn-sm" id="sj2-prev">◀ Prev</button>
         <button class="btn btn-primary btn-sm" id="sj2-play">▶ Play</button>
         <button class="btn btn-sm" id="sj2-next">Next ▶</button></div>
       <div class="sj-phase" id="sj2-phase">${PHASES.map((p, i) => `<div data-ph="${i}">${p}</div>`).join('')}</div>
       <div id="sj2-svgwrap"></div>
       <div class="grid-2" style="margin-top:10px">
         <div><div class="small muted" id="sj2-glabel"></div>
           <div class="sj-gauge"><i id="sj2-gi"></i><span id="sj2-gv"></span></div>
           <div class="small"><span class="pill" id="sj2-ed"></span></div>
           <div class="sj-dbmini" id="sj2-db"></div></div>
         <div class="sj-narr" id="sj2-narr"></div>
       </div>`
    )}
  `;

  function wireLab2(root, ctx) {
    const $ = (s) => root.querySelector(s);
    let i = 0, p = 0, playing = false, phaseAt = performance.now();
    const V = TRANS.map((T, k) => {
      if (!T.comp) return { v0: T.v[0], v1: T.v[1], after: T.v[2], limit: T.limit, fmt: T.fmt };
      const a = model(presetState(k)).comps[T.comp];
      const b = model(presetState(k, T.E[1])).comps[T.comp];
      const nxt = model(presetState(k + 1));
      const after = (T.comp === 'box' ? nxt.comps.collab : nxt.comps[T.comp]) || {};
      return { v0: a ? a.rho : 0, v1: b ? b.rho : 0, after: after.rho || 0, limit: 1, fmt: (v) => Math.round(v * 100) + '%' };
    });
    let dots = [], edgesNow = [];
    function setGauge(val, E) {
      const v = V[i];
      const r = val / v.limit;
      const gi = $('#sj2-gi');
      gi.style.width = Math.min(100, r * 100) + '%';
      gi.style.background = r < 0.6 ? 'var(--good)' : r < 0.85 ? 'var(--warn)' : 'var(--bad)';
      $('#sj2-gv').textContent = v.fmt(val);
      $('#sj2-ed').textContent = sim.fmt(E) + ' concurrent editors';
    }
    function render() {
      const T = TRANS[i];
      const st = p === 3 && i < 5 ? i + 1 : i;
      $('#sj2-svgwrap').innerHTML = svgArch(st, { id: 'sj2-svg', hot: p === 2 ? HOT2[i] : null, showNew: p === 3 });
      edgesNow = DIAG[st].edges.map((e) => edgePts(st, e));
      dots = [];
      root.querySelectorAll('#sj2-stages [data-st]').forEach((b) => b.classList.toggle('on', +b.dataset.st === i));
      root.querySelectorAll('#sj2-phase [data-ph]').forEach((d) => {
        d.classList.toggle('on', +d.dataset.ph === p);
        d.classList.toggle('done', +d.dataset.ph < p);
      });
      $('#sj2-glabel').innerHTML = `📈 ${T.label}`;
      const v = V[i];
      if (p === 0) setGauge(v.v0, T.E[0]);
      if (p === 2) setGauge(v.v1, T.E[1]);
      if (p === 3) setGauge(v.after, T.E[1]);
      const d = DBNOW(presetState(p === 3 && i < 5 ? i + 1 : i));
      $('#sj2-db').innerHTML = `<b style="color:#fde68a">🗄️ Database ${p === 3 ? 'after the fix' : 'at S' + i}</b><br>${d[1]}`;
      const narr = [
        `<b>S${i} — steady.</b> ${T.steady}`,
        `<b>Load grows.</b> ${T.grow}`,
        `<b class="bad">💥 What breaks:</b> ${T.brk}<ul style="margin:4px 0 0">${T.sym.map((x) => `<li>${x}</li>`).join('')}</ul>`,
        `<b class="good">🔧 The fix${i < 5 ? ' → S' + (i + 1) : ''}:</b> ${T.fix}<br><span class="small">🗄️ ${T.db}</span>`,
      ][p];
      $('#sj2-narr').innerHTML = narr;
      phaseAt = performance.now();
    }
    function step(d) {
      p += d;
      if (p > 3) { if (i < 5) { i++; p = 0; } else { p = 3; playing = false; syncPlay(); } }
      if (p < 0) { if (i > 0) { i--; p = 3; } else p = 0; }
      render();
    }
    function syncPlay() { $('#sj2-play').textContent = playing ? '⏸ Pause' : '▶ Play'; }
    root.querySelectorAll('#sj2-stages [data-st]').forEach((b) => b.addEventListener('click', () => { i = +b.dataset.st; p = 0; render(); }));
    $('#sj2-next').addEventListener('click', () => step(1));
    $('#sj2-prev').addEventListener('click', () => step(-1));
    $('#sj2-play').addEventListener('click', () => {
      playing = !playing;
      if (playing && i === 5 && p === 3) { i = 0; p = 0; render(); }
      syncPlay();
    });
    const DUR = [2600, 3800, 3600, 3600];
    ctx.raf((now) => {
      const el = now - phaseAt;
      if (p === 1) {
        const f = Math.min(1, el / 3200);
        const T = TRANS[i], v = V[i];
        const E = T.E[0] * Math.pow(T.E[1] / T.E[0], f);
        const val = v.v0 > 0 && v.v1 > 0 ? v.v0 * Math.pow(v.v1 / v.v0, f) : v.v0 + (v.v1 - v.v0) * f;
        setGauge(val, E);
      }
      if (playing && el > DUR[p]) step(1);
      const svg = root.querySelector('#sj2-svg .sj-dots');
      if (!svg) return;
      const rate = p === 0 ? 0.12 : p === 1 ? 0.15 + 0.5 * Math.min(1, el / 3200) : p === 2 ? 0.7 : 0.25;
      if (Math.random() < rate && edgesNow.length && dots.length < 90) {
        const k = Math.floor(Math.random() * edgesNow.length);
        const el2 = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        el2.setAttribute('r', '3');
        svg.appendChild(el2);
        dots.push({ k, t: 0, el: el2, v: 0.012 + Math.random() * 0.012 });
      }
      for (let j = dots.length - 1; j >= 0; j--) {
        const q = dots[j];
        q.t += q.v;
        const [[x1, y1], [x2, y2]] = edgesNow[q.k];
        q.el.setAttribute('cx', (x1 + (x2 - x1) * q.t).toFixed(1));
        q.el.setAttribute('cy', (y1 + (y2 - y1) * q.t).toFixed(1));
        q.el.setAttribute('fill', p === 2 ? (q.t > 0.5 ? '#ef4444' : '#fb923c') : p === 3 ? '#4ade80' : '#60a5fa');
        if (q.t >= 1) { q.el.remove(); dots.splice(j, 1); }
      }
      const hot = root.querySelector('#sj2-svg .sj-hotbox rect');
      if (hot) hot.setAttribute('stroke-width', (2 + 2 * Math.abs(Math.sin(now / 180))).toFixed(2));
    });
    render();
  }

  /* ------------------------------------------------------------------ */
  /* LIVE LAB 3 — hot-doc explorer                                       */
  /* ------------------------------------------------------------------ */
  S.lab3 = () => `
    <h2>LIVE LAB — One hot doc: why the tail doc breaks S3</h2>
    <p>The fleet is sized for the average doc (1–5 editors). This lab is about the <b>one</b> doc everyone opens. Its owner is a single
    sequencer — one thread for OT — and a single NIC for broadcast. Find the knob that actually matters.</p>
    ${c.lab(
      'Hot-doc explorer — per-doc concurrency and fan-out',
      'Push viewers to 20 K and editors to 100. Then turn on batching, coalescing and the fan-out tier one at a time.',
      `<div class="sj-grid">
         <label>Editors <input type="range" id="sj3-ed" min="1" max="200" value="20"> <b class="mono" id="sj3-edv"></b></label>
         <label>Viewers <input type="range" id="sj3-vw" min="0" max="500" value="230"> <b class="mono" id="sj3-vwv"></b></label>
         <label>Ops / editor / s <input type="range" id="sj3-op" min="2" max="30" value="10"> <b class="mono" id="sj3-opv"></b></label>
         <label>Cursor updates / editor / s <input type="range" id="sj3-pr" min="0" max="20" value="4"> <b class="mono" id="sj3-prv"></b></label>
         <label>Client RTT <input type="range" id="sj3-rtt" min="20" max="400" value="80"> <b class="mono" id="sj3-rttv"></b></label>
         <label><input type="checkbox" id="sj3-batch"> Per-doc batching (50 ms ticks)</label>
         <label><input type="checkbox" id="sj3-coal"> Presence coalescing (≤ 10/s, merged)</label>
         <label><input type="checkbox" id="sj3-fan"> Fan-out tier</label>
         <label><input type="checkbox" id="sj3-deg"> Degrade viewers (1 update/s, no cursors)</label>
       </div>
       <div class="row small"><button class="btn btn-xs" id="sj3-allhands">Preset: all-hands doc (100 editors, 20 K viewers)</button>
         <button class="btn btn-xs" id="sj3-normal">Preset: normal doc (3 editors)</button>
         <button class="btn btn-xs btn-good" id="sj3-fixall">Apply S4 fixes</button></div>
       <div class="sj-hot-row">
         <canvas id="sj3-canvas"></canvas>
         <div id="sj3-bars"></div>
       </div>
       ${c.stats([
         { label: 'Owner outbound msgs/s', value: '–', id: 'sj3-msgs' },
         { label: 'Owner utilisation', value: '–', id: 'sj3-rho' },
         { label: 'Owner egress', value: '–', id: 'sj3-bw' },
         { label: 'OT transforms/s (1 thread)', value: '–', id: 'sj3-tr' },
         { label: 'Fan-out nodes', value: '–', id: 'sj3-fn' },
         { label: 'Viewer lag p99', value: '–', id: 'sj3-lag' },
         { label: 'Editor ack p99', value: '–', id: 'sj3-ack' },
       ])}
       <div class="small muted" id="sj3-note"></div>`
    )}
  `;
  function hotModel(s) {
    const Ee = Math.min(100, s.ed), Vv = s.vw + Math.max(0, s.ed - 100);
    const ops = Ee * s.op;
    const transforms = ops * ops * (s.rtt / 1000);
    const otCore = transforms * 2e-6 + ops * 25e-6;
    const tick = s.batch ? Math.min(ops, 20) : ops;
    const presU = s.coal ? Math.min(s.pr, 10) : s.pr;
    const presFrames = s.batch && s.coal ? 0 : Ee * presU;
    const edFrames = tick + presFrames;
    const vwFrames = s.deg ? 1 : edFrames;
    const fanN = s.fan && Vv > 0 ? Math.max(1, Math.ceil((Vv * vwFrames) / (1e6 * 0.6))) : 0;
    const toEditors = edFrames * Ee;
    const toViewers = s.fan ? vwFrames * fanN : vwFrames * Vv;
    const msgs = toEditors + toViewers;
    const netRho = msgs / 4e5;
    const rho = Math.max(netRho, otCore);
    const q = (S0) => (rho >= 1 ? Infinity : S0 * (1 + (1.5 * rho) / (1 - rho)));
    const lag = s.rtt / 2 + (s.batch ? 50 : 0) + q(4) + (s.fan ? 8 : 0) + (s.deg ? 1000 : 0);
    const ack = s.rtt + q(5);
    return { Ee, Vv, ops, transforms, otCore, edFrames, vwFrames, fanN, toEditors, toViewers, msgs, netRho, rho, lag, ack, bytes: msgs * 180 };
  }
  function wireLab3(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const s = { ed: 20, vw: 200, op: 1, pr: 4, rtt: 80, batch: 0, coal: 0, fan: 0, deg: 0 };
    let H = hotModel(s);
    const vwFromV = (v) => (v <= 0 ? 0 : Math.round(Math.pow(10, v / 100)));
    const vFromVw = (n) => (n <= 0 ? 0 : Math.round(Math.log10(n) * 100));
    const setStat = (id, html, tone) => {
      const el = $('#' + id);
      el.querySelector('.stat-value').innerHTML = html;
      el.className = 'stat' + (tone ? ' stat-' + tone : '');
    };
    const tone = (r) => (r < 0.6 ? 'good' : r < 0.85 ? 'warn' : 'bad');
    function sync() {
      $('#sj3-ed').value = s.ed; $('#sj3-vw').value = vFromVw(s.vw); $('#sj3-op').value = Math.round(s.op * 10);
      $('#sj3-pr').value = s.pr; $('#sj3-rtt').value = s.rtt;
      ['batch', 'coal', 'fan', 'deg'].forEach((k) => ($('#sj3-' + k).checked = !!s[k]));
    }
    function update() {
      H = hotModel(s);
      $('#sj3-edv').textContent = s.ed; $('#sj3-vwv').textContent = sim.fmt(s.vw); $('#sj3-opv').textContent = s.op.toFixed(1);
      $('#sj3-prv').textContent = s.pr; $('#sj3-rttv').textContent = s.rtt + ' ms';
      setStat('sj3-msgs', sim.fmt(H.msgs), tone(H.netRho));
      setStat('sj3-rho', Math.round(H.rho * 100) + '%', tone(H.rho));
      setStat('sj3-bw', sim.fmtBytes(H.bytes) + '/s', tone(H.netRho));
      setStat('sj3-tr', sim.fmt(H.transforms), tone(H.otCore));
      setStat('sj3-fn', s.fan ? String(H.fanN) : 'off', null);
      setStat('sj3-lag', isFinite(H.lag) ? sim.fmtMs(H.lag) : '∞ backlog', !isFinite(H.lag) || H.lag > 2000 ? 'bad' : H.lag > 300 ? 'warn' : 'good');
      setStat('sj3-ack', isFinite(H.ack) ? sim.fmtMs(H.ack) : '∞ timeouts', !isFinite(H.ack) || H.ack > 300 ? 'bad' : H.ack > 200 ? 'warn' : 'good');
      const bars = [
        ['OT on the doc thread', H.otCore],
        ['Frames to editors', H.toEditors / 4e5],
        ['Frames to viewers' + (s.fan ? ' (→ fan-out nodes)' : ''), H.toViewers / 4e5],
      ];
      $('#sj3-bars').innerHTML = `<div class="small muted" style="margin-bottom:6px">Owner budget used (100 % = one box)</div>` + bars
        .map(([n, r]) => `<div class="small">${n} — <b class="${tone(r)}">${Math.round(r * 100)}%</b></div><div class="meter" style="height:12px;background:#1e293b;border-radius:6px;overflow:hidden;margin:2px 0 8px"><div style="height:100%;width:${Math.min(100, r * 100)}%;background:${r < 0.6 ? '#22c55e' : r < 0.85 ? '#eab308' : '#ef4444'}"></div></div>`)
        .join('') + `<div class="small dim">Per recipient: ${H.edFrames.toFixed(0)} frames/s to editors, ${H.vwFrames.toFixed(0)} to viewers.</div>`;
      const notes = [];
      if (s.ed > 100) notes.push(`${s.ed - 100} editors over the 100-editor cap joined as viewers.`);
      if (H.otCore < 0.2 && H.netRho > 1) notes.push('Notice: OT itself is cheap — the <b>broadcast</b> is what melts the owner.');
      if (s.fan && !s.batch) notes.push('Fan-out helps viewers, but without batching each keystroke is still a separate frame.');
      $('#sj3-note').innerHTML = notes.join(' ');
    }
    const bindR = (id, f) => $(id).addEventListener('input', (e) => { f(+e.target.value); update(); });
    bindR('#sj3-ed', (v) => (s.ed = v));
    bindR('#sj3-vw', (v) => (s.vw = vwFromV(v)));
    bindR('#sj3-op', (v) => (s.op = v / 10));
    bindR('#sj3-pr', (v) => (s.pr = v));
    bindR('#sj3-rtt', (v) => (s.rtt = v));
    ['batch', 'coal', 'fan', 'deg'].forEach((k) => $('#sj3-' + k).addEventListener('change', (e) => { s[k] = e.target.checked ? 1 : 0; update(); }));
    $('#sj3-allhands').addEventListener('click', () => { Object.assign(s, { ed: 100, vw: 20000, op: 1, pr: 4, batch: 0, coal: 0, fan: 0, deg: 0 }); sync(); update(); });
    $('#sj3-normal').addEventListener('click', () => { Object.assign(s, { ed: 3, vw: 2, op: 1.5, pr: 4, batch: 0, coal: 0, fan: 0, deg: 0 }); sync(); update(); });
    $('#sj3-fixall').addEventListener('click', () => { Object.assign(s, { batch: 1, coal: 1, fan: 1 }); sync(); update(); });

    const cv = $('#sj3-canvas');
    const parts = [];
    ctx.raf((t) => {
      const P = sim.prepCanvas(cv);
      if (!P) return;
      const { ctx: g, w, h } = P;
      const ox = w * 0.2, oy = h * 0.5;
      const col = H.rho < 0.6 ? '#22c55e' : H.rho < 0.85 ? '#eab308' : '#ef4444';
      // editors
      const nE = Math.min(24, H.Ee);
      const ePts = [];
      for (let k = 0; k < nE; k++) {
        const a = Math.PI * 0.6 + (k / Math.max(1, nE - 1)) * Math.PI * 0.8;
        ePts.push([ox + Math.cos(a) * 70, oy + Math.sin(a) * 90]);
      }
      // fan nodes + viewer cloud
      const fx = w * 0.52;
      const nF = s.fan ? Math.min(6, H.fanN) : 0;
      const fPts = [];
      for (let k = 0; k < nF; k++) fPts.push([fx, h * ((k + 1) / (nF + 1))]);
      const rnd = sim.rng(7);
      const nV = Math.min(260, Math.round(Math.sqrt(H.Vv) * 2));
      const vPts = [];
      for (let k = 0; k < nV; k++) vPts.push([w * 0.68 + rnd() * w * 0.3, 14 + rnd() * (h - 28)]);
      g.fillStyle = '#334155';
      vPts.forEach(([x, y]) => g.fillRect(x, y, 2, 2));
      g.fillStyle = '#94a3b8';
      g.font = '11px ui-monospace, monospace';
      g.fillText(sim.fmt(H.Vv) + ' viewers', w * 0.72, h - 4);
      g.fillText(H.Ee + ' editors', 6, 14);
      // spawn particles
      const rate = Math.min(4, Math.log10(H.msgs + 1) * 0.6);
      for (let r = 0; r < rate; r++) {
        if (parts.length > 500) break;
        if (Math.random() < 0.5 && ePts.length) {
          const e = ePts[Math.floor(Math.random() * ePts.length)];
          parts.push({ x1: ox, y1: oy, x2: e[0], y2: e[1], t: 0, v: 0.03 });
        } else if (vPts.length) {
          const v = vPts[Math.floor(Math.random() * vPts.length)];
          if (fPts.length) {
            const f = fPts[Math.floor(Math.random() * fPts.length)];
            parts.push({ x1: ox, y1: oy, x2: f[0], y2: f[1], t: 0, v: 0.025, nx: v });
          } else parts.push({ x1: ox, y1: oy, x2: v[0], y2: v[1], t: 0, v: 0.015, drop: H.netRho > 1 && Math.random() < 1 - 1 / H.netRho });
        }
      }
      for (let k = parts.length - 1; k >= 0; k--) {
        const q = parts[k];
        q.t += q.v;
        const x = q.x1 + (q.x2 - q.x1) * Math.min(1, q.t), y = q.y1 + (q.y2 - q.y1) * Math.min(1, q.t);
        g.fillStyle = q.drop && q.t > 0.4 ? '#ef4444' : q.nx ? '#a78bfa' : '#60a5fa';
        g.beginPath();
        g.arc(x, y + (q.drop && q.t > 0.4 ? (q.t - 0.4) * 60 : 0), 2, 0, Math.PI * 2);
        g.fill();
        if (q.t >= 1) {
          if (q.nx) parts.push({ x1: q.x2, y1: q.y2, x2: q.nx[0], y2: q.nx[1], t: 0, v: 0.03 });
          parts.splice(k, 1);
        } else if (q.drop && q.t > 0.8) parts.splice(k, 1);
      }
      g.fillStyle = '#60a5fa';
      ePts.forEach(([x, y]) => { g.beginPath(); g.arc(x, y, 4, 0, Math.PI * 2); g.fill(); });
      fPts.forEach(([x, y]) => {
        g.fillStyle = '#1d1440'; g.strokeStyle = '#a78bfa'; g.lineWidth = 1.5;
        g.fillRect(x - 34, y - 11, 68, 22); g.strokeRect(x - 34, y - 11, 68, 22);
        g.fillStyle = '#e2e8f0'; g.fillText('fan-out', x - 25, y + 4);
      });
      const pulse = H.rho >= 0.85 ? 3 * Math.abs(Math.sin(t / 150)) : 0;
      g.fillStyle = '#0f172a'; g.strokeStyle = col; g.lineWidth = 2 + pulse;
      g.beginPath(); g.arc(ox, oy, 34, 0, Math.PI * 2); g.fill(); g.stroke();
      g.fillStyle = '#e2e8f0'; g.font = 'bold 11px ui-monospace, monospace';
      g.fillText('owner', ox - 19, oy - 2);
      g.fillStyle = col; g.fillText(Math.round(H.rho * 100) + '%', ox - 14, oy + 13);
    });
    sync();
    update();
  }

  /* ------------------------------------------------------------------ */
  /* Hard follow-ups                                                     */
  /* ------------------------------------------------------------------ */
  S.hard = () => `
    <h2>Hard follow-up questions (staff level)</h2>
    <p>Answer out loud before opening each one.</p>
    ${c.details('Q1. "Why one owner per doc? Make collab servers stateless, put ops in Redis Pub/Sub and let the DB assign revs."', `
      <p>You can — but you've moved the sequencer into the database and paid for it on every keystroke:</p>
      <ul><li>Rev assignment becomes a <b>contended row</b> (<code>head_rev</code>) — every op is a CAS that retries under concurrency; OT must be redone on every retry, in whichever server got the op.</li>
      <li>Every server must load the doc model to transform → N copies, N caches to invalidate.</li>
      <li>Pub/Sub ordering vs DB ordering can disagree → clients see ops out of order and must buffer by rev.</li></ul>
      <p>One owner gives a <b>single in-memory sequencer</b>: transform once, append once, broadcast once. The cost is routing + leases + fencing — paid per doc open, not per keystroke. That trade is why Google Docs, Figma and most production editors use a central owner.</p>`)}
    ${c.details('Q2. "How do you migrate the op log from Postgres to Bigtable without downtime?"', `
      ${c.steps([
        { title: 'Dual write', html: 'Owner writes to Postgres (still the source of truth, fenced) and then Bigtable (idempotent row keys). Alarm on divergence.' },
        { title: 'Backfill', html: 'Copy history per doc, oldest first, with checksums of <code>(doc_id, rev, op)</code> ranges.' },
        { title: 'Per-doc cutover', html: 'For each doc: bump the owner epoch, flip a <code>oplog_store</code> flag on the doc row, the new owner reads/writes Bigtable only. Rollback = flip the flag back + epoch bump.' },
        { title: 'Read path', html: 'Opens read snapshot + tail from whichever store the flag says; verify a sample by replaying both.' },
        { title: 'Stop dual write', html: 'After 100 % of docs flipped and a soak period; drop old partitions one by one.' },
      ])}
      <p>The epoch bump is the trick: it fences any owner still using the old path.</p>`)}
    ${c.details('Q3. "Bigtable row key <code>doc_id#rev</code> — won\'t a hot doc hot-spot one tablet?"', `
      <p>Yes, all ops of one doc land in one tablet — and that's fine: the hottest doc writes ≤ ~100–200 ops/s (100 editors, batched), far below a tablet's ~10 K writes/s.
      What you must avoid is a key that hot-spots <i>across</i> docs: a timestamp or a sequential global id prefix would send <b>every</b> write to the newest tablet.
      <code>doc_id</code> first (random UUID) spreads 4 M writes/s over thousands of tablets; zero-padded <code>rev</code> keeps each doc's range scan contiguous for opens.</p>`)}
    ${c.details('Q4. "Shard metadata by doc_id — then how do you serve "Shared with me" without scatter-gather?"', `
      <p>With a second, <b>denormalised</b> keyspace sharded by <code>user_id</code>: <code>user_docs(user_id, doc_id, role, title, owner_name, last_opened_at)</code>,
      maintained asynchronously from the change stream (ACL changes, renames, opens). "Shared with me" becomes a single-shard index range scan.</p>
      <p>Cost: it's eventually consistent (seconds). Group/domain shares can't be expanded to every member eagerly for 100 K-person domains — store them as
      group rows and merge at read time, or expand lazily on first open. And it must never be the <i>authorisation</i> source — the authz service is.</p>`)}
    ${c.details('Q5. "Why do you need edge gateways? Just add more collab servers."', `
      <p>Three reasons more servers don't solve: (1) <b>deploys and rebalancing</b>: if the OT box holds the socket, moving a doc or restarting a server disconnects every client on it — at 24 M sockets that's a permanent reconnect storm;
      (2) <b>different resource shapes</b>: sockets are memory + file descriptors (cheap, numerous), OT is CPU + doc memory — one box sized for both wastes one;
      (3) <b>edge termination</b>: TLS near the user and backbone transit to the home region cut cross-continent tail latency. The price is one extra hop (~1–3 ms) and a routing table that must be fenced by epoch.</p>`)}
    ${c.details('Q6. "A doc has 100 K viewers. Walk me through the broadcast path."', `
      <p>Editors (≤ 100) stay on the owner. The owner emits one batched frame per 50 ms tick (ops + coalesced cursors) to a <b>fan-out tree</b>: owner → ~2–4 fan-out nodes → gateways → viewers.
      With 20 frames/s × 100 K viewers = 2 M deliveries/s spread over fan-out nodes; owner egress is ~20 × (k + 100) msgs/s. Under pressure, viewers degrade to 1 update/s snapshots with no cursors, and joins beyond a cap get a read-only snapshot with polling.
      A viewer that falls behind (slow client) is dropped to "resync from rev" instead of buffering forever — backpressure belongs at the edge, not the owner.</p>`)}
    ${c.details('Q7. "Async cross-region replication loses acked ops. Isn\'t that a violation of your durability target?"', `
      <p>The target is "an acked op is never lost" <b>in-region</b>: it's synchronously replicated across 3 zones before ack, so any single zone loss is RPO 0.
      A <b>full region</b> loss is a different SLO: RPO ≈ replication lag (seconds), and most of that window is recoverable because clients still hold unacked-in-new-region ops and resubmit them, deduped by <code>(client_id, client_seq)</code>.
      For docs that need RPO 0 against a region loss, commit through a multi-region quorum and pay ~60–100 ms per ack. Make it a per-tenant policy, not a global one.</p>`)}
    ${c.details('Q8. "How would the scaling story change if you used CRDTs instead of OT?"', `
      <p>The sequencer disappears, so <b>ownership/leases/epochs become optional</b> — any server can merge, peers can sync directly, offline is natural. But:
      doc size grows with metadata (per-character ids, tombstones) → snapshots and opens get heavier; GC of tombstones needs coordination anyway;
      you still want a server for auth on every op, durability before ack and history. In practice CRDT systems at scale (e.g. Yjs-based servers) still route a doc to one server for efficiency — so the S2–S4 shape survives, the S1 correctness story changes.
      See <a href="#/crdts">CRDTs</a>.</p>`)}
    ${c.details('Q9. "What is the single most expensive line item at S5 and how do you cut it?"', `
      <p>Op-log storage and its replication: ~55 TB/day raw. Levers, in order of payoff: (1) <b>compaction</b> — after 30 days keep snapshots + "author × 5 min" history groups instead of every op (~10–20× fewer bytes);
      (2) <b>batching at the source</b> — one stored op per 100–200 ms of typing, not per keystroke; (3) <b>compression</b> (zstd with per-doc dictionaries); (4) tiering to cold object storage.
      Each lever degrades something (history granularity, undo depth beyond 30 days) — say which product requirement you're trading.</p>`)}
  `;

  /* ------------------------------------------------------------------ */
  /* Quiz + takeaways                                                    */
  /* ------------------------------------------------------------------ */
  const QUIZ = [
    { q: 'At S0, two editors save the same doc and one paragraph vanishes. CPU is 2 %. What is the real fix?',
      options: ['Bigger VM', 'Add an optimistic version column', 'Send operations with a base revision to a per-doc sequencer (OT) and store an op log', 'Save more often'],
      answer: 2, explain: 'The version column only turns silent loss into a reload error. Collaboration needs intent (ops), not state (whole doc).' },
    { q: 'Why does every op commit at S2 include <code>owner_epoch = $myEpoch</code>?',
      options: ['To speed up the index', 'It is a fencing token: a paused, stale owner whose lease expired writes 0 rows and steps down', 'To order ops across docs', 'For audit logs'],
      answer: 1, explain: 'Leases expire on the lease server\'s clock. Only a check at the storage layer prevents a stale owner from forking history.' },
    { q: 'Op-log growth at S2 (30 K op msgs/s peak, 120 B per op, avg/peak 0.35) is about…',
      options: ['~11 GB/day', '~110 GB/day', '~1.1 TB/day', '~3.6 GB/day'],
      answer: 1, explain: '30,000 × 0.35 × 86,400 × 120 B ≈ 109 GB/day.' },
    { q: 'Which access pattern best explains moving the op log to Bigtable at S3?',
      options: ['Ad-hoc joins with ACLs', 'Append-only writes, range reads per doc by rev, never updated', 'Full-text search', 'Small hot set that fits in RAM'],
      answer: 1, explain: 'A wide-column store with row key doc_id#rev gives linear write scale and contiguous per-doc scans, with no vacuum.' },
    { q: 'An all-hands doc (100 editors, 20 K viewers) melts its owner. Adding 200 collab servers will…',
      options: ['Fix it via consistent hashing', 'Do nothing — one doc has one owner; reduce messages (batching, coalescing) and fan out through a separate tier', 'Fix it if leases are shorter', 'Make OT faster'],
      answer: 1, explain: 'Partition granularity is the doc. Hot-doc cost must be made independent of audience size.' },
    { q: 'In the hot-doc lab, what dominates the owner\'s cost at 20 K viewers?',
      options: ['OT transforms', 'Broadcast frames: (ops + presence) × recipients', 'Disk writes', 'TLS handshakes'],
      answer: 1, explain: 'OT is a few µs per transform on one thread; broadcast multiplies every keystroke by every recipient.' },
    { q: 'Main reason for edge gateways at S4?',
      options: ['To run OT closer to users', 'Decouple sockets (memory, deploy churn) from OT compute so session servers can deploy/rebalance without dropping clients', 'Replace the load balancer for HTTP', 'Encrypt ops'],
      answer: 1, explain: 'Connections ≠ compute. Gateways also terminate TLS near the user, but the key win is independent scaling and invisible deploys.' },
    { q: 'At S5 a region dies. Ops acked in the last ~2 s may be missing in the paired region. What recovers most of them?',
      options: ['Nothing — they are lost', 'Clients resync to the new home and resubmit pending ops, deduped by (client_id, client_seq)', 'Kafka replay', 'Restore from last night\'s backup'],
      answer: 1, explain: 'The client is a replica of its own recent ops. Idempotency keys make resubmission safe; the epoch bump fences the old region.' },
    { q: '"Shared with me" at S3 with metadata sharded by doc_id is best served by…',
      options: ['Scatter-gather over 64 shards', 'A user_docs index sharded by user_id, maintained from the change stream', 'Elasticsearch only', 'Caching per user in Redis forever'],
      answer: 1, explain: 'Second access path → second keyspace. It is eventually consistent and never the authorisation source.' },
  ];
  const TAKEAWAYS = [
    'S0\'s first break is the <b>data model</b> (whole-doc saves = last writer wins), not capacity. Collaboration needs <b>operations</b> with a server-assigned order.',
    'Size the fleet with average maths (editors × 1–1.5 op/s, × 120 B, × 0.35 × 86,400) — but size <b>one box</b> for the hottest doc.',
    '<b>One owner per doc</b> (consistent hashing + lease) gives a single sequencer; the <b>owner epoch</b> is the fencing token that keeps a stale owner from forking history.',
    'Split storage by <b>shape</b>: op log → wide-column (<code>doc_id#rev</code>), snapshots → object storage, metadata → sharded SQL, user lists → a second keyspace, ACLs → Zanzibar.',
    '<b>Connections ≠ compute</b>: gateways hold sockets, session servers do OT, a fan-out tier serves hot docs; batch ops and coalesce presence into ticks.',
    'Global: a <b>home region</b> per doc, cells for blast radius, Spanner for metadata/ACL, op log sync in-region and async cross-region (RPO seconds, or pay ~80 ms for RPO 0).',
    'At every stage say: number → resource that saturates → smallest fix → <b>new failure mode</b> → cost → what the database looks like now.',
    'Cost at the top is dominated by <b>op-log bytes</b>: compaction, batching at the source and tiering are the levers.',
  ];

  CA.register({
    id: 'scaling-journey',
    section: 'journey',
    order: 50,
    title: 'From 1 User to 1 Billion: The Scaling Journey',
    level: 'Advanced',
    minutes: 80,
    labs: 3,
    tags: ['scaling', 'capacity planning', 'owner leases', 'fencing', 'bigtable', 'sharding', 'gateways', 'fan-out', 'multi-region', 'database per stage'],
    summary: 'S0 → S5: one VM with a Save button to a billion users across home regions — traffic maths, what breaks (with the metric), the fix, trade-offs, cost and the database at every stage, plus a capacity simulator, a "what breaks next" stepper and a hot-doc explorer.',
    render(root, ctx) {
      root.classList.add('m-scaling-journey');
      root.innerHTML =
        S.style() + S.intro() + S.dialogue() + S.s0() + S.s1() + S.s2() + S.s3() + S.s4() + S.s5() + S.summary() +
        S.lab1() + S.lab2() + S.lab3() + S.scenarios() + S.hard() + c.quiz(QUIZ) + c.takeaways(TAKEAWAYS);
      wireLab1(root, ctx);
      wireLab2(root, ctx);
      wireLab3(root, ctx);
    },
  });
})();
