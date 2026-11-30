/* Module 07 — Scaling the stateful collab tier: owners, consistent hashing, leases, epochs/fencing, failover, gateways */
(function () {
  const { c, sim } = CA;
  const S = {};
  const M = '.m-collab-server-scaling';

  /* murmur3 fmix32 on top of FNV so that "collab-1#0" and "collab-1#1" land far apart */
  function mix(h) {
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16; return h >>> 0;
  }
  const H = (s) => mix(sim.fnv1a(s));
  const srvColor = (id) => `hsl(${(id * 47 + 200) % 360}, 72%, 62%)`;

  /* ------------------------------------------------------------------ */
  /* Styles                                                              */
  /* ------------------------------------------------------------------ */
  S.style = () => `<style>
    ${M} .cs-two { display: grid; grid-template-columns: minmax(300px, 1.05fr) 1fr; gap: 14px; align-items: start; }
    @media (max-width: 980px) { ${M} .cs-two { grid-template-columns: 1fr; } }
    ${M} svg.cs-ring { width: 100%; max-width: 460px; height: auto; display: block; margin: 0 auto; background: var(--bg2); border: 1px solid var(--border); border-radius: 10px; }
    ${M} canvas.cs-chart { width: 100%; height: 170px; display: block; background: var(--bg2); border: 1px solid var(--border); border-radius: 8px; margin-top: 8px; }
    ${M} canvas.cs-tl { width: 100%; height: 190px; display: block; background: var(--bg2); border: 1px solid var(--border); border-radius: 8px; margin-top: 8px; }
    ${M} .cs-nodes { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 8px 0; }
    @media (max-width: 900px) { ${M} .cs-nodes { grid-template-columns: repeat(2, 1fr); } }
    ${M} .cs-card { background: var(--bg2); border: 2px solid var(--border); border-radius: 10px; padding: 8px 10px; font-size: 12.5px; min-height: 92px; transition: border-color .2s, box-shadow .2s; }
    ${M} .cs-card h5 { margin: 0 0 4px; font-size: 13px; display: flex; justify-content: space-between; gap: 6px; }
    ${M} .cs-card .mono { font-size: 12px; }
    ${M} .cs-card.own { border-color: var(--good); }
    ${M} .cs-card.paused { border-color: var(--dim); opacity: .75; background: repeating-linear-gradient(45deg, var(--bg2), var(--bg2) 8px, #141c30 8px, #141c30 16px); }
    ${M} .cs-card.zombie { border-color: var(--bad); box-shadow: 0 0 0 3px #ef444433; }
    ${M} .cs-card.loading { border-color: var(--warn); }
    ${M} .cs-card.store { border-color: var(--accent); }
    ${M} .cs-badge { display: inline-block; font-size: 10.5px; font-weight: 700; padding: 0 6px; border-radius: 8px; border: 1px solid var(--border); background: var(--panel2); }
    ${M} .cs-badge.g { color: #bbf7d0; background: #14532d; border-color: #166534; }
    ${M} .cs-badge.r { color: #fecaca; background: #7f1d1d; border-color: #991b1b; }
    ${M} .cs-badge.y { color: #fef08a; background: #422006; border-color: #854d0e; }
    ${M} .cs-badge.b { color: #bfdbfe; background: #172554; border-color: #1e40af; }
    ${M} .cs-badge.p { color: #e9d5ff; background: #3b0764; border-color: #6b21a8; }
    ${M} table.cs-oplog { width: 100%; border-collapse: collapse; font-family: var(--mono); font-size: 12px; }
    ${M} table.cs-oplog td, ${M} table.cs-oplog th { padding: 2px 6px; border-bottom: 1px solid #1e293b; text-align: left; }
    ${M} table.cs-oplog tr.lost td { color: #fca5a5; text-decoration: line-through; }
    ${M} table.cs-oplog tr.lost td:last-child { text-decoration: none; }
    ${M} table.cs-oplog tr.new td { background: #0b2a1c; }
    ${M} .cs-oplog-wrap { max-height: 230px; overflow-y: auto; border: 1px solid var(--border); border-radius: 8px; background: #050913; }
    ${M} .cs-legend { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12px; color: var(--muted); margin: 6px 0; }
    ${M} .cs-legend i { display: inline-block; width: 12px; height: 12px; border-radius: 3px; vertical-align: -2px; margin-right: 4px; }
    ${M} .cs-srvchips { display: flex; flex-wrap: wrap; gap: 4px; margin: 6px 0; }
    ${M} .cs-srvchips span { font-family: var(--mono); font-size: 11px; padding: 1px 6px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg2); }
    ${M} .cs-kgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 8px 16px; }
    ${M} .cs-kgrid label { font-size: 13px; display: flex; gap: 6px; align-items: center; justify-content: space-between; }
    ${M} .cs-kgrid input[type=range] { width: 120px; }
    ${M} .cs-arch { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 10px; }
    @media (max-width: 900px) { ${M} .cs-arch { grid-template-columns: 1fr; } }
    ${M} .cs-arch > div { background: var(--bg2); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; }
    ${M} .cs-arch h4 { margin: 0 0 6px; }
    ${M} .cs-arch .bn { color: var(--bad); font-weight: 700; }
    ${M} .cs-kv { display: grid; grid-template-columns: 1fr auto; gap: 2px 10px; font-size: 13px; }
    ${M} .cs-kv b { font-family: var(--mono); }
    ${M} .cs-stagebar { display: flex; gap: 4px; flex-wrap: wrap; margin: 8px 0; }
    ${M} .cs-stagebar button.active { background: var(--accent); color: #0b1020; }
  </style>`;

  /* ------------------------------------------------------------------ */
  /* Intro                                                               */
  /* ------------------------------------------------------------------ */
  S.intro = () => `
    <h2>Why the collab tier is the hard part</h2>
    <p>The API tier (list docs, share, metadata) is stateless — any pod can serve any request. The <b>collab tier is not</b>.
    Jupiter OT needs <b>one sequencer per document</b> that assigns gap-free revisions, transforms late ops and broadcasts the result
    (see <a href="#/operational-transformation">Operational Transformation</a>). That sequencer keeps the doc model, the recent op window and every
    connected socket <b>in memory</b>. So the rule from <a href="#/scaling-journey">S2</a> onward is:</p>
    ${c.callout('key', 'The invariant this whole module protects', `<b>At any instant, at most one server may commit ops for a document</b> — and every committed op must be
      durable before it is acked. Routing, leases, epochs, fencing, handoff and failover are all machinery to keep that sentence true while servers
      are added, removed, paused and crashed.`)}
    ${c.stats([
      { label: 'collab servers at S2', value: '8' },
      { label: 'op msgs/s at S2 peak', value: '30 K' },
      { label: 'per server (S2)', value: '~3.8 K ops/s' },
      { label: 'owner lease TTL', value: '10 s' },
      { label: 'renew every', value: '3 s' },
      { label: 'sockets per gateway (S4)', value: '0.5–1 M', tone: 'warn' },
    ])}
    ${c.diagram(`
   browser tabs (editors + viewers)                       S2: one owner per doc
        │  WebSocket  /ws?doc=d123
        ▼
 ┌──────────────┐  route by doc_id   ┌───────────┐ ┌───────────┐ ┌───────────┐
 │ L7 LB (WS)   │ ─────────────────▶ │ collab-1  │ │ collab-3  │ │ collab-8  │   N = 8
 │ consistent   │                    │ owns d7,… │ │ owns d123 │ │ owns d9,… │
 │ hash(doc_id) │                    └─────┬─────┘ └─────┬─────┘ └─────┬─────┘
 └──────────────┘                          │ lease+epoch │             │
                                   ┌───────▼─────────────▼─────────────▼──┐
                                   │ Redis: doc:owner:d123 = collab-3|42  │  (S4: doc_routes in etcd/Spanner)
                                   └──────────────────┬───────────────────┘
                                                      │ fenced commit (owner_epoch = 42)
                                   ┌──────────────────▼───────────────────┐
                                   │ op log: doc_operations / Bigtable    │
                                   └──────────────────────────────────────┘`, 'Placement (hashing) suggests the owner; the lease grants it; the epoch fences it at the storage layer.')}
    ${c.table(['What the owner keeps in memory (per open doc)', 'Size (typical)', 'Rebuild from'], [
      ['Doc model at <code>head_rev</code>', '~100 KB rich model', 'latest snapshot + op tail (<a href="#/storage-oplog-snapshots">module 08</a>)'],
      ['Recent op window (last ~1–2 K ops) for transforming late ops', '~120–240 KB', 'op log range scan'],
      ['Connected sessions: <code>client_id</code>, last acked rev, socket', '~1–2 KB each (+ socket buffers)', 'clients reconnect & resync'],
      ['Idempotency table <code>client_id → last client_seq</code>', 'tiny', '<code>UNIQUE (doc_id, client_id, client_seq)</code> in the log'],
      ['Presence (cursors)', 'tiny, ephemeral', 'not rebuilt — clients re-announce'],
    ])}
    <p class="small muted">Everything in memory is a <b>cache of durable state</b> — that is what makes failover possible at all.
    If you remember one design rule: <b>the owner may be lost at any moment; nothing it acked may be.</b></p>
  `;

  /* ------------------------------------------------------------------ */
  /* Interview dialogue                                                  */
  /* ------------------------------------------------------------------ */
  S.dialogue = () => `
    <h2>The interview: "One box can't hold all the sockets. Now what?"</h2>
    ${c.dialogue([
      { who: 'i', text: `Your S1 design is one server with WebSockets and an in-memory OT engine. You now have 20 K concurrent editors. How do you scale it out?` },
      { who: 'bad', text: `Put 8 servers behind a round-robin load balancer and keep the OT state in Redis so any server can handle any op.` },
      { who: 'good', text: `Round-robin means two editors of the same doc land on different servers, so there is no single sequencer. Redis-as-OT-state turns every keystroke into a distributed read-modify-write with a lock — you've rebuilt a single-threaded sequencer, just slower and across the network.` },
      { who: 'c', text: `OT needs one total order per doc, so I'd keep <b>exactly one owner per document</b> and scale by <b>partitioning docs across collab servers</b>. Routing is <code>hash(doc_id)</code> on a consistent-hash ring with virtual nodes, so adding a 9th server moves only ~1/9 of docs. The ring is just a placement hint; authority comes from an <b>owner lease</b> in Redis — <code>SET doc:owner:d123 collab-3|42 NX PX 10000</code>, renewed every 3 s.` },
      { who: 'i', text: `Why both? If the ring tells everyone the owner, why a lease?` },
      { who: 'c', text: `Because membership views disagree during changes. While a node joins or a health check flaps, the LB on one side may think collab-3 owns d123 and another thinks collab-9 does. The ring makes them <i>usually</i> agree; the lease makes it <i>at most one</i>. A server that receives a socket for a doc whose lease it can't get just redirects the client to the lease holder.` },
      { who: 'i', text: `collab-3 hits a 15-second GC pause. Its lease expires after 10 s, collab-7 takes over. Then collab-3 wakes up. What happens?` },
      { who: 'bad', text: `collab-3 checks whether its lease is still valid before every write, so it'll notice and stop.` },
      { who: 'good', text: `The check and the write aren't atomic. The pause can land <i>between</i> "lease valid?" and "append rev 1009" — that write goes through with stale authority and overwrites what collab-7 already acked. Only the storage layer can reject it.` },
      { who: 'c', text: `Every lease grant gets a monotonically increasing <b>owner epoch</b> — 42, then 43 for collab-7. The epoch is a <b>fencing token</b>: each commit is a conditional write on the doc's head row: <code>head_rev = rev−1 AND owner_epoch = myEpoch</code>. When collab-7 took over it bumped the head row to 43, so collab-3's write matches 0 rows. collab-3 learns it's a zombie, closes its sockets, and those clients reconnect to collab-7 and <b>resend their un-acked ops</b> — safe because <code>(client_id, client_seq)</code> makes retries idempotent.` },
      { who: 'i', text: `Where does the epoch come from? Redis <code>INCR</code>?` },
      { who: 'c', text: `That's the subtle part. Redis replication is async; on a Redis failover the replica can be behind, so a lease can be granted twice and an <code>INCR</code> can hand out 43 twice. The epoch must come from something linearizable — I'd make the <b>op-log head row the source of truth</b>: the new owner does a CAS that bumps <code>owner_epoch</code> from 42 to 43 before serving. Then Redis being wrong only costs availability, never correctness. At S4 I'd move routing to <code>doc_routes</code> in etcd/Spanner anyway.` },
      { who: 'i', text: `How long are editors stuck during that failover?` },
      { who: 'c', text: `Worst case lease TTL (10 s) + acquire + load (snapshot + tail ≈ 100–300 ms) + client reconnect. So ~10–12 s of "Trying to connect…" — but no data loss: typing keeps working locally, ops queue client-side. For a <b>crash</b> (not a pause) I can do better: the gateway sees the TCP connection to the session server drop, and a supervisor can release the lease immediately — failover in ~1 s. TTL only bounds the <i>undetectable</i> case.` },
      { who: 'i', text: `At S4 you have 3 M concurrent editors and more viewers. Same design?` },
      { who: 'c', text: `I'd split <b>connections from compute</b>. Edge gateways hold sockets — 500 K–1 M each, cheap, rarely deployed — and forward ops to <b>doc session servers</b> that only run OT. Then deploying the OT code doesn't drop 50 K sockets per node; a session-server move is invisible to clients because the gateway re-routes. Reconnect storms happen only when a gateway dies, and clients use <b>exponential backoff with full jitter</b> plus server-side admission control.` },
      { who: 'note', text: `Staff signals: separating placement (hash) from authority (lease) from safety (fencing at storage); knowing the check-then-act race; questioning where the epoch comes from; quantifying failover; and splitting connection-holding from OT compute at scale.` },
    ], 'Interviewer ↔ staff candidate — scaling the collab tier')}
  `;

  /* ------------------------------------------------------------------ */
  /* Routing: consistent hashing                                         */
  /* ------------------------------------------------------------------ */
  S.routing = () => `
    <h2>Routing a doc to its owner: consistent hashing + virtual nodes</h2>
    <p>Every socket for <code>d123</code> must reach the same server. The LB (or, at S4, the gateway) computes the owner from the doc id.
    Two ways to do it:</p>
    ${c.table(['Scheme', 'Owner of doc d', 'Docs moved when N=8 → 9', 'Verdict'], [
      ['Modulo', '<code>hash(d) mod N</code>', '<span class="bad">~8/9 ≈ 89 %</span> — almost every open doc reloads, every socket reconnects', 'Never for stateful owners'],
      ['Consistent hashing (1 point / server)', 'first server clockwise of <code>hash(d)</code>', '~1/9 ≈ 11 %', 'Minimal movement, but load skew ±50 % or worse'],
      ['Consistent hashing + virtual nodes (V=100–256)', 'first <i>vnode</i> clockwise', '~11 %, spread evenly from all old servers', '<span class="good">Default</span>'],
      ['Rendezvous (HRW) hashing', '<code>argmax_s hash(d, s)</code>', '~11 %', 'Same quality, O(N) per lookup — fine for N ≤ ~100'],
      ['Bounded-load CH (Google, 2017)', 'clockwise, skipping servers above <code>(1+ε)·avg</code>', '~11 % + a few spills', 'Use when a few huge docs skew load'],
    ])}
    ${c.lab('Consistent-hash ring with virtual nodes',
      'Each tick on the ring is a virtual node; each dot is an open doc, coloured by its owner. Add or remove a collab server and watch which docs move (orange). Switch to <b>hash mod N</b> to see the disaster, and change virtual nodes to see load balance improve.',
      `<div class="controls">
        <label>Placement <select id="cs-rmode"><option value="ring">consistent hash ring</option><option value="mod">hash mod N</option></select></label>
        <label>Virtual nodes / server <select id="cs-rv"><option>1</option><option>8</option><option selected>64</option><option>256</option></select></label>
        <button class="btn btn-primary btn-sm" id="cs-radd">+ Add server</button>
        <button class="btn btn-danger btn-sm" id="cs-rdel">− Remove a server</button>
        <button class="btn btn-ghost btn-sm" id="cs-rreset">Reset to 8</button>
      </div>
      <div class="cs-two">
        <div><svg class="cs-ring" id="cs-rsvg" viewBox="0 0 440 440"></svg>
          <div class="cs-legend"><span><i style="background:#f97316"></i>moved by last change</span><span><i style="background:#64748b"></i>vnode ticks (colour = server)</span></div>
        </div>
        <div>
          ${c.stats([
            { label: 'servers', value: '8', id: 'cs-r-n' },
            { label: 'open docs moved by last change', value: '0', id: 'cs-r-moved' },
            { label: 'ideal (1 ÷ N)', value: '—', id: 'cs-r-ideal' },
            { label: 'busiest server load ÷ average', value: '—', id: 'cs-r-imb' },
          ])}
          <div class="cs-srvchips" id="cs-rchips"></div>
          <canvas class="cs-chart" id="cs-rbars" style="height:150px"></canvas>
          <div id="cs-rlog" style="height:150px"></div>
        </div>
      </div>`)}
    ${c.callout('tip', 'What to notice', `With <b>1 vnode</b> the busiest server often has 2–3× the average — one unlucky arc. With 64–256 vnodes it's within ~10–20 %.
      Removing a server moves <i>only its</i> docs, scattered across all survivors (no single neighbour absorbs everything). With <b>mod N</b>, adding one server moves ~90 % of docs — every one of those is a doc reload + a reconnect for every editor.`)}
    ${c.code(`// Go: ring with virtual nodes. Lookup is a binary search over sorted vnode points.
type Ring struct {
    points []uint32          // sorted vnode hashes
    owner  map[uint32]string // vnode hash -> server
}

func NewRing(servers []string, vnodes int) *Ring {
    r := &Ring{owner: map[uint32]string{}}
    for _, s := range servers {
        for v := 0; v < vnodes; v++ {
            h := xxhash32(fmt.Sprintf("%s#%d", s, v))
            r.points = append(r.points, h)
            r.owner[h] = s
        }
    }
    sort.Slice(r.points, func(i, j int) bool { return r.points[i] < r.points[j] })
    return r
}

func (r *Ring) Owner(docID string) string {
    h := xxhash32(docID)
    i := sort.Search(len(r.points), func(i int) bool { return r.points[i] >= h })
    if i == len(r.points) { i = 0 } // wrap around
    return r.owner[r.points[i]]
}`, { lang: 'go', title: 'ring.go — placement only; authority comes from the lease' })}
    ${c.code(`# Envoy: sticky WebSocket routing by doc id (S2/S3, before gateways exist)
route_config:
  virtual_hosts:
  - name: collab
    domains: ["*"]
    routes:
    - match: { prefix: "/ws" }
      route:
        cluster: collab_servers
        upgrade_configs: [{ upgrade_type: websocket }]
        hash_policy:
        - query_parameter: { name: "doc" }     # /ws?doc=d123  → same server every time
clusters:
- name: collab_servers
  lb_policy: RING_HASH
  ring_hash_lb_config: { minimum_ring_size: 1024 }  # ≈ 128 vnodes × 8 hosts`, { lang: 'yaml', title: 'envoy.yaml — the LB computes the same ring' })}
    ${c.callout('warn', 'Sticky routing is not enough on its own', `LB ring and server ring can briefly disagree (different health-check views, a host draining).
      So every collab server, on <code>open d123</code>, checks the lease: if someone else holds it, reply <code>{"type":"redirect","owner":"collab-7","epoch":43}</code>
      (or, at S4, the gateway re-routes internally). Wrong-server sockets cost one round trip — never a second sequencer.`)}
  `;

  /* ------------------------------------------------------------------ */
  /* Leases, epochs, fencing                                             */
  /* ------------------------------------------------------------------ */
  S.leases = () => `
    <h2>Owner leases, epochs and fencing tokens</h2>
    <p>Three separate jobs, three separate mechanisms — mixing them up is the #1 interview mistake:</p>
    ${c.table(['Job', 'Mechanism', 'Failure if missing'], [
      ['<b>Placement</b> — who <i>should</i> own d123', 'consistent hash ring (membership)', 'docs land randomly; reloads on every change'],
      ['<b>Authority</b> — who <i>currently</i> owns it', 'owner lease, TTL 10 s, renewed every 3 s', 'two servers sequence the same doc concurrently'],
      ['<b>Safety</b> — reject stale owners even if they think they still own it', 'owner epoch checked by the <b>storage</b> on every commit', 'a paused / partitioned zombie overwrites acked ops'],
    ])}
    ${c.steps([
      { title: 'Acquire', html: `collab-7 wants d123: <code>SET doc:owner:d123 "collab-7|43" NX PX 10000</code>. NX = only if nobody holds it.` },
      { title: 'Bump the fence at the source of truth', html: `CAS on the op-log head row: <code>owner_epoch 42 → 43</code>. From this instant, any write carrying epoch 42 matches 0 rows.` },
      { title: 'Load', html: `Read latest snapshot + op tail (rev &gt; snapshot_rev) → doc model at <code>head_rev</code>. ~100–300 ms.` },
      { title: 'Serve', html: `Accept sockets, transform, commit each op with <code>… AND owner_epoch = 43</code>, ack only after the commit returns.` },
      { title: 'Renew', html: `Every 3 s: compare-and-extend (Lua below). If the value isn't mine any more → <b>stop accepting ops, close sockets with "reconnect"</b>.` },
      { title: 'Release', html: `On drain/shutdown: flush, snapshot, <code>DEL</code> the lease only if it's still mine — the next owner starts instantly instead of waiting 10 s.` },
    ])}
    ${c.tabs([
      { label: 'Redis lease (S2)', html: c.code(`# acquire (only if free)
SET doc:owner:d123 "collab-7|43" NX PX 10000

# renew / release must check ownership atomically → Lua
# KEYS[1]=doc:owner:d123  ARGV[1]="collab-7|43"  ARGV[2]=10000
EVAL "if redis.call('GET', KEYS[1]) == ARGV[1] then
        return redis.call('PEXPIRE', KEYS[1], ARGV[2])
      else return 0 end" 1 doc:owner:d123 "collab-7|43" 10000

EVAL "if redis.call('GET', KEYS[1]) == ARGV[1] then
        return redis.call('DEL', KEYS[1])
      else return 0 end" 1 doc:owner:d123 "collab-7|43"`, { lang: 'redis', title: 'lease acquire / renew / release' }) },
      { label: 'Fenced commit (SQL, S2)', html: c.code(`BEGIN;
-- the fence: only the current epoch may advance head_rev, and only by one
UPDATE documents
   SET head_rev = $rev, updated_at = now()
 WHERE id = $doc AND head_rev = $rev - 1 AND owner_epoch = $myEpoch;
-- 0 rows → ROLLBACK and step down (stale epoch) or reload (head moved)
INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op)
VALUES ($doc, $rev, $author, $client, $seq, $op);   -- UNIQUE(doc_id,client_id,client_seq) = idempotent retry
COMMIT;

-- takeover by the new owner (epoch from the lease grant):
UPDATE documents SET owner_epoch = 43 WHERE id = $doc AND owner_epoch < 43;`, { lang: 'sql', title: 'fenced op commit + takeover' }) },
      { label: 'Bigtable CheckAndMutate (S3+)', html: c.code(`// Java: commit rev N for doc d only if head row still says (N-1, myEpoch)
Filter fence = FILTERS.chain()
    .filter(FILTERS.family().exactMatch("h"))
    .filter(FILTERS.qualifier().exactMatch("head"))
    .filter(FILTERS.value().exactMatch(ByteString.copyFromUtf8(pad(rev - 1) + "|" + myEpoch)));

ConditionalRowMutation cm = ConditionalRowMutation.create("doc_ops", docId + "#head")
    .condition(fence)
    .then(Mutation.create().setCell("h", "head", pad(rev) + "|" + myEpoch));

boolean ok = client.checkAndMutateRow(cm);          // atomic per row
if (!ok) { stepDownOrReload(); return; }
client.mutateRow(RowMutation.create("doc_ops", docId + "#" + pad(rev))
    .setCell("o", "op", opBytes).setCell("o", "client_id", clientId)
    .setCell("o", "client_seq", seq).setCell("o", "author", author));
// head row is the commit point; a crash between the two writes leaves a
// "reserved" rev the next owner re-reads and repairs (op is resent by the client).`, { lang: 'java', title: 'Bigtable: fencing via the {doc_id}#head row' }) },
      { label: 'Owner loop (Go)', html: c.code(`func (o *Owner) run(ctx context.Context) {
    t := time.NewTicker(3 * time.Second)
    for {
        select {
        case <-t.C:
            ok, err := o.leases.Renew(ctx, o.docID, o.token, 10*time.Second)
            if err != nil || !ok {         // lost or unknown → assume lost
                o.stepDown("lease lost")   // stop sequencing, close sockets: {type:"reconnect"}
                return
            }
        case op := <-o.inbox:
            rev := o.head + 1
            t2 := o.transform(op)          // against ops since op.baseRev
            err := o.store.FencedCommit(ctx, o.docID, rev, o.epoch, t2)
            if errors.Is(err, ErrFenced) { o.stepDown("fenced"); return }  // storage said: not you
            if err != nil { o.nack(op); continue }                          // client will retry same client_seq
            o.head = rev
            o.ack(op, rev)                 // ONLY after durable commit
            o.broadcast(t2, rev)
        }
    }
}`, { lang: 'go', title: 'owner.go — renew, commit fenced, ack after durable' }) },
    ])}
    ${c.lab('Lease / epoch / fencing simulator: a GC-paused zombie owner',
      'collab-3 owns doc d123 (epoch 42). Press <b>Run scenario</b>: at t≈4.5 s collab-3 freezes in a GC pause <i>mid-commit</i>. Its lease expires, collab-7 takes over with epoch 43, then collab-3 wakes up believing it is still the owner. Compare the three protection modes.',
      `<div class="controls">
        <label>Protection <select id="cs-fmode">
          <option value="none">none — blind append (Put / INSERT)</option>
          <option value="lease">owner checks its own lease before writing</option>
          <option value="fence" selected>epoch fencing at storage (CheckAndMutate)</option></select></label>
        <label>GC pause <input type="range" id="cs-fpause" min="4" max="24" step="1" value="15"> <span class="control-val" id="cs-fpause-v">15 s</span></label>
        <label><input type="checkbox" id="cs-fauto" checked> auto-pause at t=4.5 s</label>
        <button class="btn btn-primary btn-sm" id="cs-frun">▶ Run scenario</button>
        <button class="btn btn-ghost btn-sm" id="cs-fgc">💤 Pause collab-3 now</button>
      </div>
      <div class="cs-nodes">
        <div class="cs-card" id="cs-fc-lease"></div>
        <div class="cs-card" id="cs-fc-a"></div>
        <div class="cs-card" id="cs-fc-b"></div>
        <div class="cs-card store" id="cs-fc-s"></div>
      </div>
      ${c.stats([
        { label: 'sim time', value: '0.0 s', id: 'cs-f-t' },
        { label: 'acked ops LOST', value: '0', id: 'cs-f-lost' },
        { label: 'stale writes rejected', value: '0', id: 'cs-f-rej' },
        { label: 'editing stall (failover gap)', value: '0 s', id: 'cs-f-gap' },
        { label: 'log == what users saw?', value: 'yes', id: 'cs-f-div' },
      ])}
      <canvas class="cs-tl" id="cs-ftl"></canvas>
      <div class="cs-legend"><span><i style="background:#3b82f6"></i>collab-3 owner</span><span><i style="background:#a855f7"></i>collab-7 owner</span><span><i style="background:#475569"></i>paused / standby</span><span><i style="background:#ef4444"></i>zombie (thinks it owns, doesn't)</span><span><i style="background:#eab308"></i>loading</span><span>● commit · ✕ overwrote an acked op · ◆ rejected by fence</span></div>
      <div class="grid-2">
        <div><div class="small muted">Op log (durable) — last revisions</div><div class="cs-oplog-wrap"><table class="cs-oplog" id="cs-foplog"></table></div></div>
        <div><div class="small muted">Event log</div><div id="cs-flog" style="height:230px"></div></div>
      </div>`)}
    ${c.callout('danger', 'Why "check my lease first" is not enough', `The pause (GC, VM steal, swap, a 20 s <code>fsync</code>) can happen <b>after</b> the check and <b>before</b>
      the write reaches storage. Clocks on the paused machine don't help either: the process can't observe time it didn't run. The only party that can say "no" reliably
      is the one that <b>receives</b> the write — hence the token travels <i>with</i> the write.`)}
    ${c.details('Deep dive: choosing the lease TTL (why 10 s, renew every 3 s)', `
      ${c.table(['TTL', 'Undetected-failure stall', 'False expiries (healthy owner loses lease)', 'Renewal load at S2 (≈15 K open docs)'], [
        ['2 s', '≤ 2 s', 'frequent: any GC &gt; ~1.3 s, any Redis blip', '15 K × (1/0.6 s) ≈ 25 K/s'],
        ['<b>10 s</b>', '≤ 10 s (crash detected faster via TCP / supervisor)', 'rare: needs &gt; ~7 s of silence', '15 K / 3 s ≈ <b>5 K/s</b>'],
        ['60 s', '≤ 60 s — unacceptable for editing', 'almost never', '~1 K/s'],
      ])}
      <p>Renew at ~TTL/3 so two consecutive missed renewals still leave headroom. <b>Batch</b> renewals: one server owns thousands of docs, so renew per
      <i>server session</i> (one etcd lease with thousands of keys attached, or one Redis pipeline) rather than per doc — etcd's lease model does exactly this:
      <code>etcdctl lease grant 10</code> then <code>put --lease=&lt;id&gt; /owners/d123 collab-7</code>; one <code>keepalive</code> renews them all.</p>`)}
    ${c.details('Deep dive: where must the epoch come from?', `
      <p>An epoch is only a fence if it is <b>strictly increasing and never handed out twice</b>. Redis with async replication can lose the last writes on failover:
      the new primary may not know about lease epoch 43 and grant 43 again → two "valid" owners with the same token.</p>
      ${c.table(['Epoch source', 'Safe?', 'Notes'], [
        ['Redis <code>INCR</code> (single primary, async replica)', '<span class="bad">No</span> on failover', 'OK as a hint; never as the fence'],
        ['Redlock across 5 Redis nodes', '<span class="warn">Debated</span>', 'Timing assumptions; still needs a fencing token (Kleppmann vs antirez)'],
        ['etcd / ZooKeeper (Raft/ZAB) — revision or zxid', '<span class="good">Yes</span>', 'Linearizable; etcd <code>mod_revision</code> is a ready-made fence'],
        ['CAS on the op-log head row itself', '<span class="good">Yes</span>', 'Fence lives where the write lands — simplest correct answer'],
        ['Spanner <code>doc_routes.epoch</code> (S4/S5)', '<span class="good">Yes</span>', 'Externally consistent; also the routing table'],
      ])}`)}
  `;

  /* ------------------------------------------------------------------ */
  /* Rebalancing & handoff                                               */
  /* ------------------------------------------------------------------ */
  S.handoff = () => `
    <h2>Rebalancing and graceful handoff</h2>
    <p>Docs move for boring reasons far more often than for crashes: <b>deploys</b> (every node restarts weekly or daily), scale-out, hot-server relief.
    A move done by "kill and let the lease expire" costs every editor a 10 s stall. A <b>planned handoff</b> costs ~100–300 ms.</p>
    ${c.diagram(`
 time ─▶     old owner collab-3 (epoch 42)              new owner collab-9                 clients / gateway
   0   drain d123: stop accepting NEW ops ─────────────────────────────────────────▶  ops queue client-side (they're
       finish in-flight commits, ack them                                              already applied locally: no UI stall)
  ~20ms write snapshot @ head_rev (optional)
       DEL lease (compare-value)        ──────────▶  SET NX lease  "collab-9|43"
                                                     CAS head row epoch 42 → 43
                                                     load snapshot + tail  (~100 ms)
 ~150ms send {type:"moved", owner:"collab-9", epoch:43} ────────────────────────▶  reconnect / gateway re-routes
                                                     accept; client resends un-acked op
                                                     (base_rev tells server what to transform against)
 ~250ms                                              serving; broadcast resumes`, 'Planned move: no lease-TTL wait, no lost ops, ~¼ s of queued typing.')}
    ${c.table(['Event', 'Docs moved (S2, 8 servers, ~15 K open docs)', 'Done well', 'Done badly'], [
      ['Add 1 server', '~1/9 ≈ 1.7 K docs', 'handoff in batches of ~100 docs/s', 'all at once → 1.7 K doc loads + ~4 K reconnects in one second'],
      ['Rolling deploy (8 nodes)', '8 × ~1.9 K docs, each moved twice (out and back) unless the ring is stable', 'drain → handoff → restart → ring unchanged so docs return lazily', 'docs bounce A→B→C as successive nodes restart ("rebalance thrash")'],
      ['Node crash', '~1.9 K docs', 'gateway / supervisor releases leases at once → ~1 s', 'wait for TTL → 10 s stall'],
      ['Hot server (one celebrity doc)', '0 (can\'t split a doc)', 'move the <i>other</i> docs off it; bounded-load placement', 'move the hot doc → it just makes another server hot'],
    ])}
    ${c.callout('tip', 'Staff move: make the ring stable across deploys', `If a restarting node keeps the same identity (StatefulSet pod name <code>collab-3</code>), its vnodes don't change.
      Its docs move to neighbours during the restart and come <b>back</b> lazily on next open (or after a hold-down). Combine with <b>max-surge</b>
      (start <code>collab-3'</code> before draining <code>collab-3</code>) and the deploy becomes a sequence of planned handoffs, not crashes.`)}
  `;

  /* ------------------------------------------------------------------ */
  /* Failover & client resync                                            */
  /* ------------------------------------------------------------------ */
  S.failover = () => `
    <h2>Failover and client resync</h2>
    <p>Unplanned owner loss. The client's job is to make it <b>boring</b>: keep typing locally, reconnect, prove where it was, resend what wasn't acked.</p>
    ${c.steps([
      { title: 'Detect (0–10 s)', html: `Crash: TCP RST/FIN reaches the gateway or client instantly. Hang/pause/partition: heartbeat timeout (client pings every 5 s, 2 misses) or lease expiry (10 s).` },
      { title: 'Re-elect (≈ 50 ms)', html: `Next server on the ring (or the routing service at S4) acquires the lease with epoch + 1 and bumps the head row.` },
      { title: 'Load (100–300 ms)', html: `Snapshot (~100 KB from GCS / cache) + op tail (≤ 500 ops at 120 B ≈ 60 KB from Bigtable) → doc at head_rev.` },
      { title: 'Reconnect with jitter', html: `Client: <code>{type:"open", doc:"d123", last_rev: 1007, client_id:"c-9f2", pending:[{seq:58, base_rev:1007, op:…}]}</code>.` },
      { title: 'Resync', html: `Server sends ops 1008…head (catch-up); client transforms its pending op + buffer against them (Jupiter), resends <code>seq 58</code>. If seq 58 was already committed (ack lost in the crash), the <code>UNIQUE(doc_id, client_id, client_seq)</code> hit returns the original rev — <b>no duplicate text</b>.` },
      { title: 'Too far behind?', html: `If <code>head − last_rev</code> &gt; ~2 K ops (or the tail was compacted), skip replay: send a fresh snapshot and let the client rebase its pending ops on it.` },
    ])}
    ${c.code(`// Browser: reconnect with capped exponential backoff + FULL jitter (AWS "Exponential Backoff and Jitter")
function nextDelay(attempt) {
  const base = 500, cap = 30000;
  const exp = Math.min(cap, base * 2 ** attempt);
  return Math.random() * exp;                 // full jitter: uniform in [0, exp)
}
async function reconnectLoop(session) {
  // first attempt is ALSO jittered: a server crash disconnects everyone in the same millisecond
  await sleep(Math.random() * 2000);
  for (let attempt = 0; ; attempt++) {
    try {
      const ws = await connect('/ws?doc=' + session.docId);
      ws.send(JSON.stringify({ type: 'open', doc: session.docId, last_rev: session.lastAckedRev,
                               client_id: session.clientId, pending: session.unacked() }));
      return ws;
    } catch (e) {
      const retryAfter = e.retryAfterMs;      // server admission control may tell us when
      await sleep(retryAfter != null ? retryAfter + Math.random() * 1000 : nextDelay(attempt));
    }
  }
}`, { lang: 'js', title: 'client reconnect — never retry in lock-step' })}
    ${c.lab('Failover + client reconnect storm',
      'A node dies and all its sockets reconnect to the rest of the fleet, which can accept a limited number of (TLS + auth + doc-open) connections per second. Beyond that, servers waste CPU on handshakes that time out — goodput <b>collapses</b>. Compare retry strategies.',
      `<div class="controls">
        <label>Sockets lost <select id="cs-sconn">
          <option value="5000">5 K (one S2 collab server)</option>
          <option value="50000">50 K (S3 collab server)</option>
          <option value="500000" selected>500 K (one S4 gateway)</option>
          <option value="1000000">1 M (big gateway)</option></select></label>
        <label>Client strategy <select id="cs-sstrat">
          <option value="imm">retry immediately</option>
          <option value="fixed">fixed 1 s</option>
          <option value="exp">exponential, no jitter</option>
          <option value="jit" selected>exponential + full jitter</option></select></label>
        <label>Fleet capacity <input type="range" id="cs-scap" min="10000" max="200000" step="10000" value="50000"> <span class="control-val" id="cs-scap-v">50 K/s</span></label>
        <label><input type="checkbox" id="cs-sinit"> jitter the first attempt (0–5 s)</label>
        <label><input type="checkbox" id="cs-sadmit"> server admission control (fast 503 + Retry-After)</label>
        <button class="btn btn-primary btn-sm" id="cs-srun">▶ Kill the node</button>
      </div>
      ${c.stats([
        { label: 'time to 99 % reconnected', value: '—', id: 'cs-s-t99' },
        { label: 'peak attempts / s', value: '—', id: 'cs-s-peak' },
        { label: 'wasted attempts', value: '—', id: 'cs-s-waste' },
        { label: 'fleet CPU on failed handshakes', value: '—', id: 'cs-s-cpu' },
      ])}
      <canvas class="cs-chart" id="cs-schart" style="height:200px"></canvas>
      <canvas class="cs-chart" id="cs-sconnc" style="height:130px"></canvas>
      <div class="small muted" id="cs-snote" style="margin-top:6px"></div>`)}
    ${c.callout('info', 'Reading the charts', `Orange = connection attempts per second, green = accepted per second, grey = fleet capacity. When orange sits far above grey without admission control,
      green drops <b>below</b> capacity: the fleet is busy doing TLS handshakes for clients that will time out anyway. Jitter flattens the orange spike; admission control
      makes rejections cheap so green stays at capacity.`)}
  `;

  /* ------------------------------------------------------------------ */
  /* Gateways vs session servers                                         */
  /* ------------------------------------------------------------------ */
  S.gateways = () => `
    <h2>Connections ≠ compute: edge gateways vs doc session servers (S4)</h2>
    <p>Up to S3 the collab server does both jobs: <b>holds sockets</b> and <b>runs OT</b>. At S4 (3 M concurrent editors, 4 M op msgs/s) those jobs scale on different
    axes and fail differently, so we split them.</p>
    ${c.table(['', 'Edge / connection gateway', 'Doc session server (OT engine)'], [
      ['Holds', 'TLS + WebSocket sockets, auth token, which docs each socket subscribes to', 'doc model, op window, sequencer for its owned docs'],
      ['Bottleneck', 'memory per socket (~20–50 KB incl. kernel + TLS buffers), file descriptors, handshake CPU', 'CPU for transform + commit latency to Bigtable'],
      ['Per node', '500 K–1 M sockets', '~20 K op msgs/s, ~5–10 K open docs'],
      ['Deploy frequency', 'rare (thin, stable code)', 'often (OT/business logic)'],
      ['If it dies', 'its sockets reconnect (storm, but no doc moves)', 'its docs fail over (~1 s); <b>clients don\'t reconnect</b> — gateway re-routes'],
      ['Routing', 'L4/L7 by anything (any gateway can serve any client)', '<code>doc_routes(doc_id → session_server, epoch)</code> lookup, cached in the gateway'],
    ])}
    ${c.diagram(`
 clients ──TLS/WS──▶ edge gateway gw-12 (≈700 K sockets)
                       │  multiplexed gRPC streams, one per (gateway, session-server) pair
                       │  routing cache: d123 → ds-417 @ epoch 43   (miss → doc_routes lookup)
                       ▼
                 doc session server ds-417  (owns ~6 K docs, OT + fenced commits)
                       │                         ▲ on ErrWrongOwner / epoch mismatch:
                       ▼                         │ gateway refreshes route, re-sends un-acked ops
                 Bigtable doc_ops  +  fan-out tier (viewer-heavy docs: 10 K+ subscribers)`, 'S4: clients never notice a session-server move.')}
    ${c.lab('Connection capacity calculator: combined collab servers vs gateways + session servers',
      'Pick a stage, then play with socket memory, viewers per editor and OT capacity. See how many nodes each architecture needs, which resource is the bottleneck, and how many users a single node failure or deploy disturbs.',
      `<div class="cs-stagebar" id="cs-kstages">
        <button class="btn btn-ghost btn-sm" data-st="1">S1</button><button class="btn btn-ghost btn-sm" data-st="2">S2</button>
        <button class="btn btn-ghost btn-sm" data-st="3">S3</button><button class="btn btn-ghost btn-sm active" data-st="4">S4</button>
        <button class="btn btn-ghost btn-sm" data-st="5">S5</button></div>
      <div class="cs-kgrid controls">
        <label>sockets per editor (viewers, idle tabs) <span><input type="range" id="cs-kview" min="1" max="6" step="0.5" value="3"> <span class="control-val" id="cs-kview-v">3</span></span></label>
        <label>memory per socket <span><input type="range" id="cs-kmem" min="10" max="100" step="5" value="40"> <span class="control-val" id="cs-kmem-v">40 KB</span></span></label>
        <label>gateway socket limit <span><input type="range" id="cs-kgw" min="100000" max="1000000" step="50000" value="500000"> <span class="control-val" id="cs-kgw-v">500 K</span></span></label>
        <label>combined server socket limit <span><input type="range" id="cs-kcomb" min="10000" max="200000" step="10000" value="50000"> <span class="control-val" id="cs-kcomb-v">50 K</span></span></label>
        <label>OT capacity per server <span><input type="range" id="cs-kot" min="5000" max="50000" step="5000" value="20000"> <span class="control-val" id="cs-kot-v">20 K ops/s</span></span></label>
        <label>target utilisation <span><input type="range" id="cs-kutil" min="40" max="90" step="5" value="60"> <span class="control-val" id="cs-kutil-v">60 %</span></span></label>
      </div>
      ${c.stats([
        { label: 'concurrent editors', value: '—', id: 'cs-k-ed' },
        { label: 'open sockets', value: '—', id: 'cs-k-sock' },
        { label: 'op msgs / s (peak)', value: '—', id: 'cs-k-ops' },
        { label: 'fan-out msgs / s out', value: '—', id: 'cs-k-fan' },
      ])}
      <div class="cs-arch">
        <div id="cs-k-comb"></div>
        <div id="cs-k-split"></div>
      </div>
      <canvas class="cs-chart" id="cs-kbars" style="height:160px"></canvas>`)}
    ${c.details('Deep dive: why 500 K–1 M sockets per gateway is realistic (and what limits it)', `
      ${c.table(['Resource', 'Per socket', 'At 700 K sockets'], [
        ['Kernel TCP buffers (tuned <code>tcp_rmem/tcp_wmem</code> min 4 KB)', '~8–16 KB', '~6–11 GB'],
        ['TLS session state (BoringSSL, with buffer release when idle)', '~2–10 KB', '~1.5–7 GB'],
        ['App: subscription map, auth claims, write queue', '~2–8 KB', '~1.5–5.5 GB'],
        ['File descriptors', '1', '<code>ulimit -n 2000000</code>, <code>fs.nr_open</code>'],
        ['Ephemeral ports to backends', 'none — multiplexed gRPC streams', '—'],
      ])}
      <p>CPU is dominated by <b>handshakes</b> (full TLS ≈ 1–2 ms CPU with ECDHE-P256; resumption ≈ 0.1 ms) and heartbeats
      (700 K / 25 s ≈ 28 K pings/s — trivial). That is why the dangerous moment for a gateway is a mass reconnect, not steady state.</p>`)}
  `;

  /* ------------------------------------------------------------------ */
  /* Scale lens                                                          */
  /* ------------------------------------------------------------------ */
  S.stages = () => `
    <h2>The collab tier at every stage (S0 → S5)</h2>
    ${c.table(['Stage', 'Concurrent editors · op msgs/s', 'Collab topology', 'Ownership & fencing', 'Failover'], [
      ['S0', '10 · ~2 saves/s', 'none — HTTP PUT of whole doc', 'optimistic <code>version</code> check at best', 'n/a'],
      ['S1', '500 · 1 K', '1 box: sockets + OT', 'trivially one owner', 'box down = editing down (restart, clients resync)'],
      ['S2', '20 K · 30 K', '8 collab servers (~2.5 K editors, ~3.8 K ops/s each) behind a WS-aware L7 LB', 'ring + Redis lease (TTL 10 s) + <code>documents.owner_epoch</code> fence', '≤ 10 s (TTL), ~1 s on detected crash'],
      ['S3', '300 K · 400 K', '~40–60 collab servers; still combined; op log in Bigtable', 'fence moves to <code>{doc_id}#head</code> CheckAndMutate', 'same; bigger reconnect storms (50 K sockets/node)'],
      ['S4', '3 M · 4 M', '~30 edge gateways + ~330 doc session servers + fan-out tier', '<code>doc_routes</code> in etcd/Spanner (epoch = fence); per-server session leases', '~1 s, invisible to clients; gateway loss = jittered reconnects'],
      ['S5', '15 M · 15 M', 'per region / per cell copies of S4; home region holds the OT leader', 'routing table per cell; region failover bumps epoch', 'zone: seconds; region: RPO ≈ seconds (see <a href="#/multi-region-consistency">module 18</a>)'],
    ])}
    <p class="small muted">S4 session-server count: 4 M ops/s ÷ (20 K ops/s × 60 % target) ≈ 333. Gateways: 3 M editors × ~3 sockets ≈ 9 M sockets ÷ (500 K × 60 %) ≈ 30.</p>
  `;

  /* ------------------------------------------------------------------ */
  /* Failure scenarios                                                   */
  /* ------------------------------------------------------------------ */
  S.scenarios = () => `
    <h2>Things that break (and how staff engineers fix them)</h2>
    ${c.scenario({
      title: 'Split brain: a GC-paused owner overwrites acked edits',
      severity: 'critical',
      context: 'S2. collab-3 owns a busy team doc (epoch 42). A full GC pause of 14 s hits during a heap spike; Redis lease TTL is 10 s.',
      symptoms: [
        'Users report "my paragraph vanished after refresh" — the editor showed it, the saved doc doesn\'t have it',
        'Two servers logged commits for the same doc within the same second',
        'Op-log audit finds revisions whose <code>client_id</code> changed between two reads; checksum mismatch on snapshot',
      ],
      rootCause: 'Lease expired, collab-7 took over and acked ops at rev 1009–1010. collab-3 woke up with a commit already past its lease check and blind-appended rev 1009, then accepted one more op. Storage accepted both because it never checked who was writing.',
      impact: 'Silent loss of acknowledged edits (violates the durability target), divergent doc state between clients, trust damage. Rare per doc, but at 15 K open docs per minute of GC trouble it is a weekly incident.',
      solutions: [
        { name: 'Epoch fencing at storage', how: 'Every commit is conditional on <code>owner_epoch = myEpoch AND head_rev = rev−1</code>; takeover bumps the epoch first.', code: { code: `UPDATE documents SET head_rev=$rev WHERE id=$doc AND head_rev=$rev-1 AND owner_epoch=$epoch;  -- 0 rows → step down`, lang: 'sql', title: 'the one line that prevents it' }, pros: ['Correct regardless of pauses, clocks or partitions', 'Cheap: same row the commit already touches'], cons: ['Needs a store with atomic conditional writes', 'Zombie still wastes work until fenced'], when: 'Always. Non-negotiable for any single-writer-by-lease design.' },
        { name: 'Self-checks + shorter pauses', how: 'Check lease with a safety margin (TTL − max drift), tune GC (G1/ZGC, GOMEMLIMIT), keep heaps small per process.', pros: ['Makes zombies rarer', 'Lowers false failovers too'], cons: ['Cannot make them impossible (check-then-act race)'], when: 'In addition to fencing, never instead.' },
        { name: 'Linearizable epoch source', how: 'Take the epoch from etcd revision / Spanner / the head-row CAS, not from async-replicated Redis.', pros: ['No duplicate epochs after a lease-store failover'], cons: ['Extra dependency or one more CAS on takeover'], when: 'S3+ or whenever Redis is replicated asynchronously.' },
      ],
      takeaway: 'Leases give you <i>liveness</i>; only a fencing token checked by the storage gives you <i>safety</i>.',
    })}
    ${c.scenario({
      title: 'Reconnect storm after a gateway crash',
      severity: 'high',
      context: 'S4. Gateway gw-12 holding 600 K sockets is OOM-killed. Clients use "retry every 1 s".',
      symptoms: [
        'Connection attempts jump from ~2 K/s to 600 K/s in one second',
        'TLS handshake CPU pegged on all other gateways; p99 op latency for <i>healthy</i> users rises to seconds',
        'Accepted connections per second fall even though the fleet is at 100 % CPU',
      ],
      rootCause: 'All clients detected the failure at the same instant (TCP RST) and retried in lock-step; failed handshakes cost as much CPU as successful ones, so offered load above capacity caused goodput collapse.',
      impact: '~2–5 minutes of degraded editing for millions of users, from one node failure.',
      solutions: [
        { name: 'Full jitter + capped exponential backoff on clients', how: 'First attempt jittered over 0–2 s, then uniform(0, min(30 s, 0.5 s·2^n)).', pros: ['Spreads load automatically', 'No server change'], cons: ['Old app versions keep the bad behaviour for months'], when: 'Ship on day one; it is client code you can\'t fix quickly later.' },
        { name: 'Admission control at the edge', how: 'Token bucket per gateway for new handshakes; above it, reject <i>before</i> TLS with a cheap 503 + <code>Retry-After</code> spread.', pros: ['Protects healthy users', 'Turns collapse into a queue'], cons: ['Some users wait longer by design'], when: 'Any tier holding &gt; ~50 K connections per node.' },
        { name: 'Smaller blast radius + TLS resumption', how: 'Cap sockets per gateway (e.g. 500 K instead of 1 M), session tickets so reconnects are cheap resumptions.', pros: ['Halves the storm; resumption is ~10× cheaper'], cons: ['More nodes'], when: 'When storms dominate incident reviews.' },
      ],
      takeaway: 'The cost of a stateful connection tier is paid when it fails: design the reconnect path for the worst second, not the average.',
    })}
    ${c.scenario({
      title: 'Hot doc: a 10 K-viewer all-hands doc melts its owner',
      severity: 'high',
      context: 'S3. CEO shares the all-hands notes with the whole company: 40 editors, 12 K viewers, all on one collab server (one owner per doc).',
      symptoms: ['That server at 100 % CPU, egress saturated', 'Other docs on the same server lag (noisy neighbour)', 'Moving the doc just moves the fire'],
      rootCause: 'Sequencing 40 editors is cheap; <b>fanning out</b> every op and every cursor move to 12 K sockets is not: 40 editors × ~1.5 ops/s × 12 K = 720 K msgs/s from one node, plus presence.',
      impact: 'p99 latency for every doc on that server, not just the hot one.',
      solutions: [
        { name: 'Separate sequencing from fan-out', how: 'Owner commits and publishes once per rev; a broadcast tier (or the gateways) fans out to subscribers. Viewers subscribe to the stream, never to the owner.', pros: ['Owner cost independent of viewer count'], cons: ['One more hop (+5–10 ms) for viewers'], when: 'S4; any doc above ~200 subscribers.' },
        { name: 'Batch + coalesce', how: 'Batch ops per doc every 50–100 ms for viewers; coalesce presence to ≤ 10/s/user and drop cursor updates for viewers who aren\'t looking.', pros: ['10–50× fewer messages'], cons: ['Viewers see slightly chunkier updates'], when: 'Always for viewers.' },
        { name: 'Cap editors, isolate hot docs', how: '≤ 100 simultaneous editors (others join as viewers); move hot docs to dedicated session servers using bounded-load placement.', pros: ['Bounded worst case'], cons: ['Product limit visible to users'], when: 'Policy from S2 onwards.' },
      ],
      takeaway: 'One owner per doc bounds <i>sequencing</i>, not <i>fan-out</i> — scale them separately.',
    })}
    ${c.scenario({
      title: 'Rebalance thrash during a rolling deploy',
      severity: 'medium',
      context: 'S3. 48 collab servers, rolling restart one at a time, new pod names each time (Deployment, not StatefulSet).',
      symptoms: ['Docs reload 2–4 times during one deploy', 'Snapshot reads from GCS spike 10×', 'Users see "Reconnecting…" several times in 20 minutes'],
      rootCause: 'Each restart produced a new ring identity, so vnodes changed and docs moved away, then moved again as the next node restarted.',
      impact: 'Deploys feel like incidents; teams deploy less often.',
      solutions: [
        { name: 'Stable identities', how: 'StatefulSet names → the same vnodes after restart; docs return to their old owner.', pros: ['Movement only during the restart window'], cons: ['Ordered rollout'], when: 'Default for stateful tiers.' },
        { name: 'Planned handoff + hold-down', how: 'Drain with explicit handoff (~200 ms per doc), and keep a ring change pending 30–60 s before moving docs back.', pros: ['No TTL stall; no ping-pong'], cons: ['More orchestration code'], when: 'Always for planned events.' },
        { name: 'Split connections from compute (S4)', how: 'Session-server moves are invisible to clients; only gateways hold sockets and they rarely deploy.', pros: ['Deploy OT code freely'], cons: ['Extra tier'], when: 'From S4.' },
      ],
      takeaway: 'For a stateful tier, a deploy is a migration — make it planned, batched and stable.',
    })}
  `;

  /* ------------------------------------------------------------------ */
  /* Hard follow-ups                                                     */
  /* ------------------------------------------------------------------ */
  S.hard = () => `
    <h2>Hard follow-up questions</h2>
    ${c.details('Why not make the collab tier stateless and keep OT state in Redis?', `<p>Every op would need: lock doc → read head + recent ops → transform → write → unlock. That serialises on a network lock anyway
      (you rebuilt a sequencer with 2–4 extra round trips per op), and a lock holder pausing has exactly the zombie problem — but now with no in-memory batching.
      The stateful owner is <b>the</b> optimisation: transforms happen in memory at µs cost and only the commit hits the network. Statelessness belongs in the API tier.</p>`)}
    ${c.details('Could you avoid a single owner entirely with CRDTs?', `<p>Yes — CRDT docs (Yjs/Automerge) don't need a sequencer; any server can merge. You still want a "primary" per doc for
      efficient fan-out, persistence batching and access control, but losing it is harmless (no fencing needed for correctness). Costs: metadata/tombstones, harder
      rich-text intent preservation, interleaving anomalies. Google Docs chose central-server OT. See <a href="#/crdts">CRDTs</a>.</p>`)}
    ${c.details('What exactly is the commit point, and what if the owner crashes between commit and ack?', `<p>The commit point is the durable conditional write. Crash after commit, before ack:
      the client never got the ack, reconnects, resends <code>(client_id, client_seq=58)</code>. The new owner finds the UNIQUE hit and replies with the
      <b>original</b> rev — the op is not applied twice. Crash before commit: the op isn't in the log; the resend commits it fresh. Either way: exactly-once <i>effect</i>.</p>`)}
    ${c.details('How do you pick the TTL, and what is the theoretical lower bound on failover?', `<p>Failover for an <i>undetectable</i> failure (pause, partition) can't be shorter than the lease TTL, and the TTL must exceed
      the worst healthy pause + renewal jitter + clock drift bound, or you get false failovers (each one is a 100–300 ms disruption for every doc on the node).
      10 s with renew-every-3 s is a common middle. Detectable failures (crash, OOM) skip the TTL: the gateway/supervisor observes the death and revokes leases — ~1 s.</p>`)}
    ${c.details('How do 330 session servers learn about ownership without hammering the routing store?', `<p>Gateways cache <code>doc → (server, epoch)</code>. A stale cache is self-correcting: the
      session server rejects ops for docs it doesn't own with <code>WRONG_OWNER(epoch=44)</code>, the gateway refreshes that one entry. Optionally push invalidations
      via a watch (etcd watch / Spanner change stream). Lookups: only on doc open or reroute ≈ 300 K opens/s at S4 → cacheable; the store sees misses only.</p>`)}
    ${c.details('Bounded-load consistent hashing: when and how?', `<p>Plain CH balances <i>docs</i>, not <i>load</i>. A few heavy docs (100 editors, 10 K viewers) can push one server to 3× average.
      Bounded loads (Mirrokni, Thorup, Zadimoghaddam 2017; used in Vimeo's HAProxy and Google Cloud Pub/Sub) caps each server at <code>c·avg</code> (c ≈ 1.25): if the
      clockwise owner is full, keep walking. Ownership becomes slightly history-dependent, so you need the routing table (S4) as the source of truth rather than pure hashing.</p>`)}
    ${c.details('A network partition isolates collab-3 from Redis but not from clients or storage. Walk through it.', `<p>collab-3 can't renew → at TTL it must assume it lost the lease and <b>stop</b> (it can't know).
      Meanwhile collab-7 acquires, bumps epoch to 43 in storage. If collab-3 were sloppy and kept committing, its writes fail the fence. Clients of collab-3 get "reconnect",
      resend un-acked ops to collab-7. Worst case: ~10 s of stall for those docs, zero lost ops. If <i>storage</i> is also partitioned from collab-7 but not collab-3,
      collab-3 still can't commit after the epoch bump — and if the bump itself couldn't happen, collab-7 never starts serving. Safety holds in every combination; only availability varies.</p>`)}
    ${c.details('One WebSocket per tab or one per doc? Multiple docs in one tab?', `<p>One socket per tab, multiplexing channels per doc (<code>{ch:"d123", type:"op", …}</code>). At S2 that complicates
      sticky routing (one socket, docs on different owners) — so S2 typically does one socket per open doc. From S4 the gateway terminates one socket per tab and routes
      each channel to its session server: fewer handshakes, fewer sockets, independent of ownership.</p>`)}
  `;

  /* ------------------------------------------------------------------ */
  /* Quiz & takeaways                                                    */
  /* ------------------------------------------------------------------ */
  S.quiz = () => `
    ${c.quiz([
      { q: 'You go from 8 to 9 collab servers. Roughly what fraction of open docs move with consistent hashing (with vnodes)?', options: ['~89 %', '~50 %', '~11 %', '0 % — docs never move'], answer: 2, explain: 'Only the arcs claimed by the new server move: ≈ 1/9. With hash mod N it would be ≈ 8/9.' },
      { q: 'What do virtual nodes primarily fix?', options: ['Movement on membership change', 'Load imbalance from a few unlucky arcs, and spreading a removed server\'s docs over all survivors', 'Split brain', 'Hot docs'], answer: 1, explain: 'Minimal movement comes from consistent hashing itself; vnodes make arcs many and small so load evens out and movement is spread.' },
      { q: 'collab-3 checks its lease, then GC-pauses 15 s, then writes rev 1009. What stops the write corrupting the log?', options: ['The lease TTL', 'collab-3\'s local clock', 'A conditional write at storage checking owner_epoch (fencing token)', 'Redis keyspace notifications'], answer: 2, explain: 'Only the receiver of the write can reliably reject stale authority. The check-then-write gap is unavoidable on the sender.' },
      { q: 'Why is Redis INCR a risky source of owner epochs?', options: ['It is too slow', 'Async replication can lose the last increment on failover, handing out the same epoch twice', 'It only supports 32-bit integers', 'It can\'t be used with Lua'], answer: 1, explain: 'A fencing token must be strictly increasing and unique. Use etcd/Spanner or CAS the epoch into the op-log head row.' },
      { q: 'A crashed collab server took 5 K sockets. Which client strategy minimises time-to-reconnect under limited capacity?', options: ['Retry immediately', 'Fixed 1 s retry', 'Exponential backoff without jitter', 'Exponential backoff with full jitter (and a jittered first attempt)'], answer: 3, explain: 'Without jitter all clients retry in synchronized waves; jitter spreads them so the fleet runs at capacity instead of collapsing.' },
      { q: 'At S4, what is the main benefit of separating edge gateways from doc session servers?', options: ['Fewer total machines', 'Session-server moves/deploys don\'t drop client sockets; sockets and OT scale on different axes', 'It removes the need for leases', 'It makes OT unnecessary'], answer: 1, explain: 'Gateways (memory/handshake-bound, rarely deployed) hold sockets; session servers (CPU-bound, deployed often) can move docs invisibly.' },
      { q: 'An owner crashes after the durable commit of rev 1009 but before sending the ack. What happens on reconnect?', options: ['The op is lost', 'The op is applied twice', 'The client resends the same client_seq; the UNIQUE(doc_id, client_id, client_seq) hit returns the original rev', 'The doc must be restored from backup'], answer: 2, explain: 'Idempotency keys make "resend everything un-acked" safe: exactly-once effect.' },
      { q: 'Which statement about lease TTL is correct?', options: ['Shorter is always better', 'TTL bounds failover only for undetectable failures; it must exceed worst healthy pauses to avoid false failovers', 'TTL determines durability', 'TTL should equal the snapshot interval'], answer: 1, explain: 'Crashes can be detected faster; TTL is the backstop for pauses and partitions.' },
    ])}
  `;

  S.takeaways = () => `
    ${c.takeaways([
      'OT needs <b>one sequencer per doc</b> → the collab tier is stateful; scale it by <b>partitioning docs</b>, not by adding interchangeable replicas.',
      '<b>Placement ≠ authority ≠ safety</b>: consistent hashing (+vnodes) suggests the owner, a <b>lease</b> grants it, an <b>epoch checked by storage</b> fences zombies.',
      'A paused owner cannot detect its own staleness; the check-then-write race is closed only by a <b>conditional write</b> carrying the fencing token.',
      'Epochs must come from a <b>linearizable</b> source (etcd/Spanner or the op-log head row), not async-replicated Redis.',
      'Failover = TTL (undetected) or ~1 s (detected) + 100–300 ms load; clients resend un-acked ops with <code>client_id/client_seq</code> → <b>no loss, no duplicates</b>.',
      'Planned moves use <b>handoff</b>, stable identities and hold-downs — deploys must not look like crashes.',
      'Reconnect storms are the real cost of stateful connection tiers: <b>full jitter + admission control + bounded sockets per node</b>.',
      'At S4 split <b>connections (gateways, ~500 K–1 M sockets)</b> from <b>compute (session servers, ~20 K ops/s)</b>, and fan-out from sequencing.',
    ])}
  `;

  /* ------------------------------------------------------------------ */
  /* Shared helpers for labs                                             */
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

  /* ------------------------------------------------------------------ */
  /* Lab 1: consistent-hash ring                                         */
  /* ------------------------------------------------------------------ */
  function labRing(root) {
    const $ = (q) => root.querySelector(q);
    const set = statSetter(root);
    const svg = $('#cs-rsvg');
    const log = sim.logger($('#cs-rlog'), { max: 80 });
    const NDOCS = 360;
    const docs = Array.from({ length: NDOCS }, (_, i) => ({ id: 'd' + (1000 + i), h: H('doc-' + i) }));
    const rnd = sim.rng(11);
    let servers, nextId, prev = null, moved = new Set();

    function buildRing(V) {
      const pts = [];
      servers.forEach((s) => { for (let v = 0; v < V; v++) pts.push({ h: H('collab-' + s + '#' + v), s }); });
      pts.sort((a, b) => a.h - b.h);
      return pts;
    }
    function ownerOf(pts, h, mode) {
      if (mode === 'mod') return servers[h % servers.length];
      let lo = 0, hi = pts.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (pts[m].h < h) lo = m + 1; else hi = m; }
      return pts[lo === pts.length ? 0 : lo].s;
    }
    function compute(reason, info) {
      const V = +$('#cs-rv').value, mode = $('#cs-rmode').value;
      const pts = buildRing(V);
      const owners = docs.map((d) => ownerOf(pts, d.h, mode));
      moved = new Set();
      if (prev && reason !== 'init') owners.forEach((o, i) => { if (o !== prev[i]) moved.add(i); });
      const N = servers.length;
      const counts = {};
      servers.forEach((s) => (counts[s] = 0));
      owners.forEach((o) => counts[o]++);
      // load = share of the hash space each server owns (what docs converge to at scale)
      const share = {};
      servers.forEach((sv) => (share[sv] = 0));
      if (mode === 'mod') servers.forEach((sv) => (share[sv] = 1 / N));
      else pts.forEach((p, i) => { const prevH = i ? pts[i - 1].h : pts[pts.length - 1].h - 4294967296; share[p.s] += (p.h - prevH) / 4294967296; });
      const mxShare = Math.max(...Object.values(share));
      set('cs-r-n', String(N));
      if (reason === 'init') { set('cs-r-moved', '0'); set('cs-r-ideal', '—'); }
      else {
        const pct = moved.size / NDOCS;
        let ideal = '—';
        if (reason === 'add') ideal = sim.pct(1 / N, 0);
        if (reason === 'remove') ideal = sim.pct(1 / (N + 1), 0);
        if (reason === 'config') ideal = 'n/a';
        set('cs-r-moved', sim.pct(pct, 0), pct > 0.4 ? 'bad' : pct > 0.2 ? 'warn' : 'good');
        set('cs-r-ideal', ideal);
      }
      const imb = mxShare * N;
      set('cs-r-imb', imb.toFixed(2) + '×', imb > 1.6 ? 'bad' : imb > 1.25 ? 'warn' : 'good');
      draw(pts, owners, V, mode);
      $('#cs-rchips').innerHTML = servers.map((s) => `<span style="border-color:${srvColor(s)};color:${srvColor(s)}">collab-${s}: ${counts[s]}</span>`).join('');
      sim.barChart($('#cs-rbars'), { labels: servers.map((s) => 'c' + s), values: servers.map((s) => counts[s]), colors: servers.map(srvColor), fmt: (v) => Math.round(v) });
      if (reason !== 'init') {
        const lines = [...moved].slice(0, 8).map((i) => `${docs[i].id}: collab-${prev[i]} → collab-${owners[i]}`);
        log.log(`<b>${info}</b> → ${moved.size}/${NDOCS} open docs move (each = doc reload + reconnect of its editors)`, moved.size / NDOCS > 0.4 ? 'err' : 'warn');
        if (lines.length) log.log(lines.join('\n') + (moved.size > 8 ? `\n… +${moved.size - 8} more` : ''), 'dim');
      }
      prev = owners;
      $('#cs-radd').disabled = servers.length >= 16;
      $('#cs-rdel').disabled = servers.length <= 3;
    }
    function draw(pts, owners, V, mode) {
      const cx = 220, cy = 220, R = 186;
      const ang = (h) => (h / 4294967296) * Math.PI * 2 - Math.PI / 2;
      let out = `<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="#22304d" stroke-width="2"/>`;
      const tickLen = V >= 256 ? 5 : V >= 64 ? 7 : 10;
      if (mode === 'ring') {
        pts.forEach((p) => {
          const a = ang(p.h), c1 = Math.cos(a), s1 = Math.sin(a);
          out += `<line x1="${(cx + c1 * (R - tickLen)).toFixed(1)}" y1="${(cy + s1 * (R - tickLen)).toFixed(1)}" x2="${(cx + c1 * (R + tickLen)).toFixed(1)}" y2="${(cy + s1 * (R + tickLen)).toFixed(1)}" stroke="${srvColor(p.s)}" stroke-width="${V >= 256 ? 1 : 2}" opacity="${V >= 256 ? 0.7 : 0.95}"/>`;
        });
      }
      docs.forEach((d, i) => {
        const a = ang(d.h), r = R - 20 - (i % 6) * 10;
        const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
        const mv = moved.has(i);
        out += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${mv ? 4.6 : 2.8}" fill="${srvColor(owners[i])}" ${mv ? 'stroke="#f97316" stroke-width="2.5"' : ''}/>`;
      });
      out += `<text x="${cx}" y="${cy - 8}" text-anchor="middle" fill="#e2e8f0" font-size="15" font-weight="700">${servers.length} collab servers</text>`;
      out += `<text x="${cx}" y="${cy + 12}" text-anchor="middle" fill="#94a3b8" font-size="12">${mode === 'ring' ? V + ' vnodes each · ' + pts.length + ' points' : 'hash(doc) mod ' + servers.length}</text>`;
      out += `<text x="${cx}" y="${cy + 30}" text-anchor="middle" fill="#64748b" font-size="11">${NDOCS} open docs</text>`;
      svg.innerHTML = out;
    }
    function reset() { servers = [1, 2, 3, 4, 5, 6, 7, 8]; nextId = 9; prev = null; log.clear(); compute('init'); log.log('8 collab servers (S2). Each doc is owned by the first vnode clockwise of hash(doc_id).', 'info'); }
    $('#cs-radd').addEventListener('click', () => { const id = nextId++; servers.push(id); compute('add', `+ collab-${id} joined`); });
    $('#cs-rdel').addEventListener('click', () => {
      const idx = Math.floor(rnd() * servers.length); const id = servers[idx];
      servers.splice(idx, 1); compute('remove', `− collab-${id} removed`);
    });
    $('#cs-rreset').addEventListener('click', reset);
    $('#cs-rv').addEventListener('change', () => compute('config', `vnodes → ${$('#cs-rv').value}`));
    $('#cs-rmode').addEventListener('change', () => compute('config', `placement → ${$('#cs-rmode').value === 'mod' ? 'hash mod N' : 'consistent hash ring'}`));
    reset();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 2: lease / epoch / fencing simulator                            */
  /* ------------------------------------------------------------------ */
  function labFence(root, ctx) {
    const $ = (q) => root.querySelector(q);
    const set = statSetter(root);
    const log = sim.logger($('#cs-flog'), { max: 300 });
    const TMAX = 32, NAME = { A: 'collab-3', B: 'collab-7' };
    let s, timer = null;

    function L(msg, kind) { log.log(`t=${s.t.toFixed(1).padStart(4)}  ${msg}`, kind); }
    function init() {
      if (timer) { clearInterval(timer); timer = null; }
      s = {
        step: 0, t: 0, mode: $('#cs-fmode').value, pauseLen: +$('#cs-fpause').value,
        lease: { holder: 'A', epoch: 42, exp: 10 },
        A: { st: 'owner', epoch: 42, head: 1000, leaseLocal: 10, lastRenew: 0, pauseAt: null, pauseUntil: 0, inflight: null, renewAt: null },
        B: { st: 'standby', epoch: 0, head: 0, leaseLocal: 0, readyAt: 0, lastRenew: 0 },
        store: { head: 1000, epoch: 42, rows: [] },
        cl: { a1: { on: 'A', pending: 0, buf: 0, seq: 20 }, a2: { on: 'A', pending: 0, buf: 0, seq: 40 } },
        stats: { lost: 0, rej: 0, gapStart: null, gap: 0, diverged: false },
        hist: [], marks: [], autoDone: false,
      };
      for (let r = 995; r <= 1000; r++) s.store.rows.push({ rev: r, by: 'A', ep: 42, client: r % 2 ? 'a1' : 'a2', seq: 0, st: 'ok' });
      log.clear();
      L(`collab-3 holds <b>doc:owner:d123 = collab-3|42</b> (TTL 10 s, renew every 3 s). head_rev = 1000. Mode: <b>${$('#cs-fmode').selectedOptions[0].text}</b>`, 'info');
      render();
    }
    function put(rev, X, client, seq) {
      s.store.rows.forEach((r) => {
        if (r.rev === rev && r.st === 'ok') {
          r.st = 'lost'; s.stats.lost++; s.stats.diverged = true;
          s.marks.push({ t: s.t, lane: X, kind: 'lost' });
          L(`<b>${NAME[X]}</b> blind-writes rev ${rev} → <b>overwrites ${NAME[r.by]}'s ACKED op</b> from ${r.client} (seq ${r.seq}). Acked edit LOST.`, 'err');
        }
      });
      s.store.rows.push({ rev, by: X, ep: s[X].epoch, client, seq, st: 'ok', fresh: s.t });
      s.store.head = Math.max(s.store.head, rev);
    }
    function stepDown(X, why) {
      const n = s[X];
      n.st = 'standby';
      L(`${NAME[X]} steps down: ${why}. Closes sockets with {type:"reconnect"}.`, 'warn');
      Object.entries(s.cl).forEach(([k, c1]) => { if (c1.on === X) { c1.on = null; L(`${k} reconnecting (keeps ${c1.pending} un-acked + ${c1.buf} buffered locally)`, 'dim'); } });
    }
    function commit(X, client, opts) {
      const n = s[X], c1 = s.cl[client];
      let rev = (opts && opts.rev) || n.head + 1;
      if (s.mode === 'fence') {
        if (s.store.epoch !== n.epoch) {
          s.stats.rej++; s.marks.push({ t: s.t, lane: X, kind: 'rej' });
          L(`${NAME[X]} CheckAndMutate(head=${rev - 1}, epoch=${n.epoch}) → <b>FALSE</b> (head row says epoch ${s.store.epoch}). Stale write rejected.`, 'ok');
          stepDown(X, 'fenced by storage');
          return false;
        }
        if (s.store.head !== rev - 1) { n.head = s.store.head; rev = n.head + 1; }
        put(rev, X, client, c1.seq);
        s.store.head = rev;
      } else {
        if (s.mode === 'lease' && !(opts && opts.prechecked) && s.t >= n.leaseLocal) {
          L(`${NAME[X]} local lease check: my lease (until t=${n.leaseLocal.toFixed(1)}) has expired → refuse op`, 'warn');
          stepDown(X, 'own lease check failed');
          return false;
        }
        put(rev, X, client, c1.seq);
      }
      n.head = rev;
      c1.seq++;
      s.marks.push({ t: s.t, lane: X, kind: 'ok' });
      L(`${NAME[X]} commits rev ${rev} (${client})${s.mode === 'fence' ? ' epoch ' + n.epoch : ''} → ack`, 'db');
      return true;
    }
    function activeOwner() {
      const h = s.lease.holder;
      return h && s[h].st === 'owner' ? h : null;
    }
    function pause() {
      if (s.A.st !== 'owner') return;
      s.A.st = 'paused'; s.A.pauseAt = s.t; s.A.pauseUntil = s.t + s.pauseLen;
      s.A.inflight = { rev: s.A.head + 1 };
      s.cl.a2.pending = 1;
      s.stats.gapStart = s.t;
      L(`💤 collab-3 enters a ${s.pauseLen} s stop-the-world GC pause <b>mid-commit</b>: lease checked ✓, rev ${s.A.inflight.rev} prepared for a2, not yet written`, 'warn');
    }
    function clientTick(name) {
      const c1 = s.cl[name];
      if (c1.on === 'A' && s.A.st === 'paused') {
        if (name === 'a1') {
          if (!c1.pending) c1.pending = 1; else c1.buf++;
          if (s.t - s.A.pauseAt >= 5) { c1.on = null; L(`a1: no ack/heartbeat for 5 s → reconnecting (typing continues locally)`, 'dim'); }
        } else c1.buf++;
        return;
      }
      if (c1.on === null) {
        const o = activeOwner();
        if (!o) { c1.buf++; return; }
        c1.on = o;
        const n = c1.pending + (c1.buf > 0 ? 1 : 0);
        L(`${name} → ${NAME[o]}: open d123 last_rev, resend ${c1.pending} un-acked + ${c1.buf ? 'composed buffer' : 'no buffer'}`, 'info');
        let ok = true;
        for (let i = 0; i < Math.max(1, n) && ok; i++) ok = commit(o, name);
        if (ok) { c1.pending = 0; c1.buf = 0; if (name === 'a1' && s.stats.gapStart != null) { s.stats.gap = s.t - s.stats.gapStart; s.stats.gapStart = null; } }
        return;
      }
      const X = c1.on;
      if (s[X].st !== 'owner') return;
      const n = Math.max(1, c1.pending + (c1.buf > 0 ? 1 : 0));
      let ok = true;
      for (let i = 0; i < n && ok; i++) ok = commit(X, name);
      if (ok) { c1.pending = 0; c1.buf = 0; if (name === 'a1' && s.stats.gapStart != null && s.A.st !== 'paused') { s.stats.gap = s.t - s.stats.gapStart; s.stats.gapStart = null; } }
    }
    function tick() {
      s.step++; s.t = s.step / 2;
      const A = s.A, B = s.B;
      if ($('#cs-fauto').checked && !s.autoDone && s.t >= 4.5) { s.autoDone = true; pause(); }
      // wake-up
      if (A.st === 'paused' && s.t >= A.pauseUntil) {
        A.st = 'owner'; A.renewAt = s.t + 1;
        const zombie = s.lease.holder !== 'A';
        L(`⏰ collab-3 wakes up, still believes it owns d123 (epoch 42)${zombie ? ' — it is a <b>ZOMBIE</b>: lease is ' + NAME[s.lease.holder] + '|' + s.lease.epoch : ''}`, zombie ? 'err' : 'info');
        const inf = A.inflight; A.inflight = null;
        L(`collab-3 resumes the in-flight write of rev ${inf.rev}`, 'dim');
        if (commit('A', 'a2', { rev: inf.rev, prechecked: true })) s.cl.a2.pending = 0;
      }
      // lease expiry & takeover
      if (s.lease.holder && s.t >= s.lease.exp) { L(`lease doc:owner:d123 (${NAME[s.lease.holder]}|${s.lease.epoch}) <b>expired</b>`, 'warn'); s.lease.holder = null; }
      if (!s.lease.holder && B.st === 'standby' && A.st !== 'owner') {
        const ep = s.lease.epoch + 1;
        s.lease = { holder: 'B', epoch: ep, exp: s.t + 10 };
        B.st = 'loading'; B.epoch = ep; B.readyAt = s.t + 1; B.lastRenew = s.t; B.leaseLocal = s.t + 10;
        L(`collab-7: SET doc:owner:d123 "collab-7|${ep}" NX PX 10000 → OK`, 'ok');
        if (s.mode === 'fence') { s.store.epoch = ep; L(`collab-7: CheckAndMutate head row owner_epoch ${ep - 1} → <b>${ep}</b> (fence raised)`, 'ok'); }
        else L(`collab-7: (no fence column — storage has no idea ownership changed)`, 'dim');
      }
      if (B.st === 'loading' && s.t >= B.readyAt) { B.st = 'owner'; B.head = s.store.head; L(`collab-7 loaded snapshot + tail → head_rev ${B.head}; serving d123`, 'ok'); }
      // ops: each client types ~1 op/s
      if (s.step % 2 === 0) { clientTick('a1'); clientTick('a2'); }
      // renewals
      if (A.st === 'owner' && (A.renewAt != null ? s.t >= A.renewAt : s.t - A.lastRenew >= 3)) {
        A.renewAt = null;
        if (s.lease.holder === 'A' && s.lease.epoch === A.epoch) { s.lease.exp = s.t + 10; A.lastRenew = s.t; A.leaseLocal = s.t + 10; }
        else stepDown('A', `renewal failed — value is "${NAME[s.lease.holder] || 'nobody'}|${s.lease.epoch}", not mine`);
      }
      if ((B.st === 'owner' || B.st === 'loading') && s.t - B.lastRenew >= 3 && s.lease.holder === 'B') { s.lease.exp = s.t + 10; B.lastRenew = s.t; B.leaseLocal = s.t + 10; }
      s.hist.push({ t: s.t, lease: s.lease.holder, A: A.st === 'owner' && s.lease.holder !== 'A' ? 'zombie' : A.st, B: B.st });
      if (s.stats.gapStart != null) s.stats.gap = s.t - s.stats.gapStart;
      render();
      if (s.t >= TMAX) {
        clearInterval(timer); timer = null;
        L(s.stats.lost ? `■ End: <b>${s.stats.lost} acknowledged op(s) lost</b>; the durable log no longer matches what users saw.` : `■ End: 0 acked ops lost. ${s.stats.rej ? s.stats.rej + ' stale write(s) fenced off.' : ''}`, s.stats.lost ? 'err' : 'ok');
      }
    }
    function card(id, cls, html) { const el = $('#' + id); el.className = 'cs-card ' + cls; el.innerHTML = html; }
    function stBadge(st) {
      return { owner: '<span class="cs-badge g">owner</span>', paused: '<span class="cs-badge">💤 paused</span>', zombie: '<span class="cs-badge r">ZOMBIE</span>', standby: '<span class="cs-badge">standby</span>', loading: '<span class="cs-badge y">loading</span>' }[st];
    }
    function render() {
      const A = s.A, B = s.B, ls = s.lease;
      const aSt = A.st === 'owner' && ls.holder !== 'A' ? 'zombie' : A.st;
      card('cs-fc-lease', ls.holder ? 'own' : 'loading', `<h5>Lease store (Redis) ${ls.holder ? '<span class="cs-badge b">held</span>' : '<span class="cs-badge y">free</span>'}</h5>
        <div class="mono">doc:owner:d123</div><div class="mono">= ${ls.holder ? NAME[ls.holder] + '|' + ls.epoch : '(nil)'}</div>
        <div class="small muted">${ls.holder ? 'expires in ' + Math.max(0, ls.exp - s.t).toFixed(1) + ' s' : 'last epoch ' + ls.epoch}</div>`);
      card('cs-fc-a', aSt === 'owner' ? 'own' : aSt, `<h5>collab-3 ${stBadge(aSt)}</h5>
        <div class="mono">my epoch: 42 · head ${A.head}</div>
        <div class="small muted">${A.st === 'paused' ? 'frozen until t=' + A.pauseUntil.toFixed(1) + ' (in-flight rev ' + A.inflight.rev + ')' : 'local lease view until t=' + A.leaseLocal.toFixed(1)}</div>`);
      card('cs-fc-b', B.st === 'owner' ? 'own' : B.st, `<h5>collab-7 ${stBadge(B.st)}</h5>
        <div class="mono">my epoch: ${B.epoch || '—'} · head ${B.head || '—'}</div>
        <div class="small muted">${B.st === 'standby' ? 'next on the ring for d123' : 'renews every 3 s'}</div>`);
      card('cs-fc-s', 'store', `<h5>Storage <span class="cs-badge b">${s.mode === 'fence' ? 'fenced' : 'unfenced'}</span></h5>
        <div class="mono">d123#head</div><div class="mono">head_rev = ${s.store.head}</div>
        <div class="mono">owner_epoch = ${s.mode === 'fence' ? '<b>' + s.store.epoch + '</b>' : '— (not checked)'}</div>`);
      set('cs-f-t', s.t.toFixed(1) + ' s');
      set('cs-f-lost', String(s.stats.lost), s.stats.lost ? 'bad' : 'good');
      set('cs-f-rej', String(s.stats.rej), s.stats.rej ? 'good' : null);
      set('cs-f-gap', s.stats.gap ? s.stats.gap.toFixed(1) + ' s' : '0 s', s.stats.gap > 5 ? 'warn' : null);
      set('cs-f-div', s.stats.diverged ? 'NO — diverged' : 'yes', s.stats.diverged ? 'bad' : 'good');
      const lostRevs = new Set(s.store.rows.filter((r) => r.st === 'lost').map((r) => r.rev));
      const pinned = s.store.rows.filter((r) => lostRevs.has(r.rev)).sort((a, b) => a.rev - b.rev || (a.st === 'lost' ? -1 : 1));
      const recent = s.store.rows.filter((r) => !lostRevs.has(r.rev)).sort((a, b) => b.rev - a.rev).slice(0, Math.max(4, 12 - pinned.length));
      const rowHtml = (r) =>
        `<tr class="${r.st === 'lost' ? 'lost' : r.fresh != null && s.t - r.fresh < 1 ? 'new' : ''}"><td>${r.rev}</td><td style="color:${r.by === 'A' ? '#60a5fa' : '#c084fc'}">${NAME[r.by]}</td><td>${r.ep}</td><td>${r.client}</td><td>${r.st === 'lost' ? '<span class="cs-badge r">overwritten — acked op lost</span>' : '<span class="cs-badge g">durable</span>'}</td></tr>`;
      $('#cs-foplog').innerHTML = '<tr><th>rev</th><th>written by</th><th>epoch</th><th>client</th><th>status</th></tr>' +
        (pinned.length ? '<tr><td colspan="5" style="color:#fca5a5">⚠ revisions written by two owners</td></tr>' + pinned.map(rowHtml).join('') + '<tr><td colspan="5" class="muted">latest</td></tr>' : '') +
        recent.map(rowHtml).join('');
      drawTimeline();
    }
    function drawTimeline() {
      const p = sim.prepCanvas($('#cs-ftl'));
      if (!p) return;
      const { ctx: g, w, h } = p;
      const pl = 78, pr = 10, top = 12, lh = 34;
      const X = (t) => pl + (t / TMAX) * (w - pl - pr);
      const lanes = ['lease', 'collab-3', 'collab-7', 'commits'];
      g.font = '11px ui-monospace, monospace';
      lanes.forEach((nm, i) => {
        g.fillStyle = '#94a3b8'; g.fillText(nm, 6, top + i * lh + 20);
        g.fillStyle = '#0b1222'; g.fillRect(pl, top + i * lh + 4, w - pl - pr, lh - 10);
      });
      const col = { A: '#3b82f6', B: '#a855f7', owner: null, paused: '#475569', standby: '#1f2a40', zombie: '#ef4444', loading: '#eab308' };
      s.hist.forEach((hh) => {
        const x0 = X(hh.t - 0.5), x1 = X(hh.t), wd = Math.max(1, x1 - x0 + 0.5);
        g.fillStyle = hh.lease ? col[hh.lease] : '#334155'; g.fillRect(x0, top + 4, wd, lh - 10);
        g.fillStyle = hh.A === 'owner' ? col.A : col[hh.A]; g.fillRect(x0, top + lh + 4, wd, lh - 10);
        g.fillStyle = hh.B === 'owner' ? col.B : col[hh.B]; g.fillRect(x0, top + 2 * lh + 4, wd, lh - 10);
      });
      s.marks.forEach((m) => {
        const x = X(m.t), y = top + 3 * lh + 16;
        if (m.kind === 'ok') { g.fillStyle = m.lane === 'A' ? '#60a5fa' : '#c084fc'; g.beginPath(); g.arc(x, y + (m.lane === 'A' ? -5 : 5), 3, 0, 7); g.fill(); }
        else if (m.kind === 'lost') { g.strokeStyle = '#ef4444'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(x - 6, y - 6); g.lineTo(x + 6, y + 6); g.moveTo(x + 6, y - 6); g.lineTo(x - 6, y + 6); g.stroke(); g.lineWidth = 1; }
        else { g.fillStyle = '#f97316'; g.beginPath(); g.moveTo(x, y - 7); g.lineTo(x + 7, y); g.lineTo(x, y + 7); g.lineTo(x - 7, y); g.fill(); }
      });
      g.fillStyle = '#64748b';
      for (let t = 0; t <= TMAX; t += 5) { const x = X(t); g.fillRect(x, top + 4 * lh - 4, 1, 4); g.fillText(t + 's', x - 8, top + 4 * lh + 9); }
      g.strokeStyle = '#e2e8f0'; g.beginPath(); g.moveTo(X(s.t), top); g.lineTo(X(s.t), top + 4 * lh - 4); g.stroke();
    }
    function start() { if (timer) clearInterval(timer); timer = setInterval(tick, 170); }
    ctx.onCleanup(() => { if (timer) clearInterval(timer); });
    $('#cs-frun').addEventListener('click', () => { init(); start(); });
    $('#cs-fgc').addEventListener('click', () => { if (!timer) { init(); $('#cs-fauto').checked = false; start(); } s.autoDone = true; pause(); render(); });
    $('#cs-fmode').addEventListener('change', init);
    $('#cs-fpause').addEventListener('input', () => { $('#cs-fpause-v').textContent = $('#cs-fpause').value + ' s'; init(); });
    init();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 3: reconnect storm                                              */
  /* ------------------------------------------------------------------ */
  function labStorm(root) {
    const $ = (q) => root.querySelector(q);
    const set = statSetter(root);
    const BIN = 0.25, T = 90, NB = Math.round(T / BIN), K = 16;
    function run() {
      const N = +$('#cs-sconn').value, capS = +$('#cs-scap').value, strat = $('#cs-sstrat').value;
      const initJ = $('#cs-sinit').checked, admit = $('#cs-sadmit').checked;
      $('#cs-scap-v').textContent = sim.fmt(capS) + '/s';
      const cap = capS * BIN;
      const fut = Array.from({ length: K }, () => new Float64Array(NB + 1));
      const r = sim.rng(5);
      const spread = (k, from, width, n) => {
        k = Math.min(K - 1, k);
        const b0 = Math.round(from / BIN);
        const nb = Math.max(1, Math.round(width / BIN));
        for (let i = 0; i < nb; i++) { const b = b0 + i; if (b <= NB) fut[k][b] += n / nb; }
      };
      if (initJ) spread(0, 0, 5, N); else fut[0][0] = N;
      const att = [], acc = [], capL = [], conn = [];
      let connected = 0, total = 0, wasted = 0, peak = 0, t99 = null, cpuWaste = 0;
      for (let b = 0; b < NB; b++) {
        const t = b * BIN;
        let off = 0;
        for (let k = 0; k < K; k++) off += fut[k][b];
        let a;
        if (admit) a = Math.min(off, cap);
        else a = off <= cap ? off : cap * Math.max(0.1, 1 - 0.5 * (off / cap - 1));
        const ratio = off > 0 ? a / off : 0;
        for (let k = 0; k < K; k++) {
          const f = fut[k][b] * (1 - ratio);
          if (f <= 1e-9) continue;
          const wait = admit ? 0 : 1.0; // without admission control a failed attempt hangs until a 1 s handshake timeout
          const n = k + 1;
          if (strat === 'imm') spread(n, t + wait + BIN, 0.5, f);
          else if (strat === 'fixed') spread(n, t + wait + 1, 0.5, f);
          else if (strat === 'exp') spread(n, t + wait + Math.min(30, 0.5 * 2 ** (n - 1)), BIN, f);
          else spread(n, t + wait + BIN, Math.min(30, 0.5 * 2 ** (n - 1)), f);
        }
        connected += a; total += off; wasted += off - a;
        if (!admit && off > cap) cpuWaste += Math.min(off, cap * 3) - a;
        peak = Math.max(peak, off / BIN);
        if (t99 == null && connected >= 0.99 * N) t99 = t + BIN;
        att.push(off / BIN); acc.push(a / BIN); capL.push(capS); conn.push((100 * connected) / N);
      }
      const ideal = (0.99 * N) / capS;
      set('cs-s-t99', t99 == null ? '> 90 s' : t99.toFixed(1) + ' s', t99 == null || t99 > ideal * 2.5 + 3 ? 'bad' : t99 > ideal * 1.4 + 2 ? 'warn' : 'good');
      set('cs-s-peak', sim.fmt(peak) + '/s', peak > capS * 3 ? 'bad' : peak > capS * 1.2 ? 'warn' : 'good');
      set('cs-s-waste', sim.fmt(wasted), wasted > N ? 'bad' : wasted > N * 0.2 ? 'warn' : 'good');
      const cpuPct = total > 0 ? (admit ? 0.03 * wasted / Math.max(1, total) : cpuWaste / Math.max(1, cpuWaste + N)) : 0;
      set('cs-s-cpu', sim.pct(cpuPct, 0), cpuPct > 0.3 ? 'bad' : cpuPct > 0.1 ? 'warn' : 'good');
      sim.lineChart($('#cs-schart'), {
        series: [
          { name: 'attempts/s', color: '#f97316', data: att },
          { name: 'accepted/s', color: '#22c55e', data: acc },
          { name: 'capacity', color: '#64748b', data: capL },
        ],
        yMax: Math.max(capS * 1.6, Math.min(peak, capS * 8) * 1.05), xLabel: '0 → 90 s', fmtY: (v) => sim.fmt(v, 0),
      });
      sim.lineChart($('#cs-sconnc'), { series: [{ name: '% reconnected', color: '#60a5fa', data: conn }], yMax: 100, yMin: 0, xLabel: '0 → 90 s', fmtY: (v) => Math.round(v) + '%' });
      $('#cs-snote').innerHTML = `Ideal (perfectly spread at capacity): <b>${ideal.toFixed(1)} s</b> to reconnect 99 % of ${sim.fmt(N)} sockets. ` +
        (strat === 'exp' ? 'Exponential backoff <i>without</i> jitter keeps everyone in synchronized waves — the spikes just get further apart. ' : '') +
        (strat === 'imm' && !admit ? 'Immediate retries keep offered load far above capacity, so goodput stays collapsed. ' : '') +
        (!initJ ? 'Everyone\'s first attempt lands in the same 250 ms (process crash → RST to all sockets at once). ' : 'First attempts are spread over 5 s. ') +
        (admit ? 'Admission control rejects cheaply before TLS, so accepted stays at capacity.' : '');
    }
    ['#cs-sconn', '#cs-sstrat', '#cs-sinit', '#cs-sadmit'].forEach((q) => $(q).addEventListener('change', run));
    $('#cs-scap').addEventListener('input', run);
    $('#cs-srun').addEventListener('click', run);
    run();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 4: capacity calculator                                          */
  /* ------------------------------------------------------------------ */
  function labCapacity(root) {
    const $ = (q) => root.querySelector(q);
    const set = statSetter(root);
    const STG = { 1: { ed: 500, ops: 1000 }, 2: { ed: 20000, ops: 30000 }, 3: { ed: 300000, ops: 400000 }, 4: { ed: 3e6, ops: 4e6 }, 5: { ed: 15e6, ops: 15e6 } };
    let st = 4;
    const kv = (rows) => `<div class="cs-kv">${rows.map(([k, v, bad]) => `<span>${k}</span><b class="${bad ? 'bn' : ''}">${v}</b>`).join('')}</div>`;
    function calc() {
      const view = +$('#cs-kview').value, mem = +$('#cs-kmem').value, gw = +$('#cs-kgw').value, comb = +$('#cs-kcomb').value;
      const ot = +$('#cs-kot').value, util = +$('#cs-kutil').value / 100;
      $('#cs-kview-v').textContent = view; $('#cs-kmem-v').textContent = mem + ' KB'; $('#cs-kgw-v').textContent = sim.fmt(gw);
      $('#cs-kcomb-v').textContent = sim.fmt(comb); $('#cs-kot-v').textContent = sim.fmt(ot) + ' ops/s'; $('#cs-kutil-v').textContent = Math.round(util * 100) + ' %';
      const { ed, ops } = STG[st];
      const sockets = ed * view;
      const openDocs = ed / 1.3;
      const fan = ops * Math.max(0.3, view * 1.3 - 1);
      set('cs-k-ed', sim.fmt(ed)); set('cs-k-sock', sim.fmt(sockets)); set('cs-k-ops', sim.fmt(ops) + '/s'); set('cs-k-fan', sim.fmt(fan) + '/s', fan > 2e7 ? 'warn' : null);
      // combined: sockets + OT on one box; socket handling eats ~30 % of CPU
      const cSock = Math.ceil(sockets / (comb * util)), cCpu = Math.ceil(ops / (ot * 0.7 * util));
      const cN = Math.max(1, cSock, cCpu);
      const cBn = cSock >= cCpu ? 'sockets' : 'OT CPU';
      const cMem = (sockets / cN) * mem * 1024;
      $('#cs-k-comb').innerHTML = `<h4>Combined collab servers (S1–S3)</h4>` + kv([
        ['nodes needed', sim.fmt(cN)],
        ['bottleneck', cBn, true],
        ['sockets per node', sim.fmt(sockets / cN)],
        ['socket memory per node', sim.fmtBytes(cMem)],
        ['open docs per node', sim.fmt(openDocs / cN)],
        ['one node dies → reconnects', sim.fmt(sockets / cN), sockets / cN > 50000],
        ['one node dies → docs fail over', sim.fmt(openDocs / cN)],
        ['full rolling deploy → reconnects', sim.fmt(sockets), true],
      ]);
      const gN = Math.max(2, Math.ceil(sockets / (gw * util)));
      const sN = Math.max(2, Math.ceil(ops / (ot * util)));
      const gMem = (sockets / gN) * mem * 1024;
      $('#cs-k-split').innerHTML = `<h4>Gateways + doc session servers (S4–S5)</h4>` + kv([
        ['gateways', sim.fmt(gN)],
        ['session servers', sim.fmt(sN)],
        ['sockets per gateway', sim.fmt(sockets / gN)],
        ['socket memory per gateway', sim.fmtBytes(gMem), gMem > 96 * 2 ** 30],
        ['open docs per session server', sim.fmt(openDocs / sN)],
        ['gateway dies → reconnects', sim.fmt(sockets / gN), sockets / gN > 300000],
        ['session server dies → reconnects', '0 (gateway re-routes)'],
        ['session-tier deploy → reconnects', '0'],
      ]);
      sim.barChart($('#cs-kbars'), { labels: ['combined', 'gateways', 'session srv', 'split total'], values: [cN, gN, sN, gN + sN], colors: ['#f97316', '#60a5fa', '#a78bfa', '#22c55e'], fmt: (v) => sim.fmt(v, 0) });
    }
    root.querySelectorAll('#cs-kstages button').forEach((b) => b.addEventListener('click', () => {
      st = +b.dataset.st;
      root.querySelectorAll('#cs-kstages button').forEach((x) => x.classList.toggle('active', x === b));
      calc();
    }));
    ['#cs-kview', '#cs-kmem', '#cs-kgw', '#cs-kcomb', '#cs-kot', '#cs-kutil'].forEach((q) => $(q).addEventListener('input', calc));
    calc();
  }

  /* ------------------------------------------------------------------ */
  /* Register                                                            */
  /* ------------------------------------------------------------------ */
  CA.register({
    id: 'collab-server-scaling',
    section: 'journey',
    order: 70,
    title: 'Scaling the Collab Tier: Owners, Leases & Fencing',
    level: 'Expert',
    minutes: 45,
    labs: 4,
    tags: ['consistent hashing', 'virtual nodes', 'owner lease', 'fencing token', 'epoch', 'split brain', 'failover', 'reconnect storm', 'jitter', 'gateways', 'session servers'],
    summary: 'One owner per doc at millions of editors: consistent hashing, owner leases, epochs as fencing tokens, zombie owners, handoff, reconnect storms, and splitting connections from compute.',
    render(root, ctx) {
      root.innerHTML = [
        S.style(), S.intro(), S.dialogue(), S.routing(), S.leases(), S.handoff(), S.failover(), S.gateways(), S.stages(), S.scenarios(), S.hard(), S.quiz(), S.takeaways(),
      ].join('\n');
      labRing(root, ctx);
      labFence(root, ctx);
      labStorm(root, ctx);
      labCapacity(root, ctx);
    },
  });
})();
