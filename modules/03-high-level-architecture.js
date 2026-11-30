(function () {
  const { c, sim } = CA;

  const STYLE = `<style>
    .m-high-level-architecture .ha-map { position: relative; width: 100%; padding-top: 54%; background: radial-gradient(ellipse at 40% 40%, #0f1b33, #070b16); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
    .m-high-level-architecture .ha-map svg { position: absolute; inset: 0; width: 100%; height: 100%; }
    .m-high-level-architecture .ha-node { position: absolute; transform: translate(-50%, -50%); width: 14.2%; min-height: 34px; padding: 3px 4px; border-radius: 8px; border: 1.5px solid #334155; background: #0f172a; color: #e2e8f0; font-size: 0.68em; line-height: 1.2; text-align: center; cursor: pointer; transition: opacity .25s, box-shadow .25s, border-color .25s; }
    .m-high-level-architecture .ha-node .st { display: block; font-size: 0.85em; color: #64748b; }
    .m-high-level-architecture .ha-node:hover { border-color: var(--accent); }
    .m-high-level-architecture .ha-node.sel { border-color: #fbbf24; box-shadow: 0 0 0 3px #fbbf2455; }
    .m-high-level-architecture .ha-node.dim { opacity: 0.18; }
    .m-high-level-architecture .ha-node.hot { border-color: #22c55e; box-shadow: 0 0 12px #22c55e88; }
    .m-high-level-architecture .ha-node.t-client { background: #10243f; } .m-high-level-architecture .ha-node.t-edge { background: #1c1836; }
    .m-high-level-architecture .ha-node.t-core { background: #2a1d0b; border-color: #b45309; } .m-high-level-architecture .ha-node.t-store { background: #2a0f22; }
    .m-high-level-architecture .ha-node.t-async { background: #0f2a1d; border-style: dashed; }
    .m-high-level-architecture .ha-info { background: var(--bg2); border: 1px solid var(--border); border-radius: 10px; padding: 10px 14px; margin-top: 10px; font-size: 0.88em; min-height: 120px; }
    .m-high-level-architecture .ha-info h4 { margin: 0 0 6px; }
    .m-high-level-architecture .ha-kv { display: grid; grid-template-columns: 150px 1fr; gap: 3px 10px; }
    .m-high-level-architecture .ha-kv div:nth-child(odd) { color: var(--muted); }
    .m-high-level-architecture .ha-pipe { width: 100%; display: block; background: #070b16; border: 1px solid var(--border); border-radius: 8px; }
    .m-high-level-architecture .ha-wf { width: 100%; display: block; margin-top: 8px; }
    .m-high-level-architecture .ha-verdict { display: flex; gap: 10px; flex-wrap: wrap; margin: 8px 0; }
    .m-high-level-architecture .ha-verdict .v { padding: 6px 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg2); font-size: 0.86em; }
    .m-high-level-architecture .ha-verdict .v.ok { border-color: #166534; } .m-high-level-architecture .ha-verdict .v.bad { border-color: #b91c1c; background: #2a0f12; }
    .m-high-level-architecture .ha-verdict .v b { font-size: 1.2em; }
    .m-high-level-architecture .ha-sl { display: grid; grid-template-columns: 175px 1fr 70px; gap: 8px; align-items: center; font-size: 0.84em; margin: 2px 0; }
    .m-high-level-architecture .ha-sl input[type=range] { width: 100%; }
    .m-high-level-architecture .ha-ctl { display: grid; grid-template-columns: 1fr 1fr; gap: 0 22px; }
    @media (max-width: 900px) { .m-high-level-architecture .ha-ctl { grid-template-columns: 1fr; } }
    .m-high-level-architecture .btn.sel { outline: 2px solid var(--accent); background: #1e3a8a; }
    .m-high-level-architecture .ha-hopnote { font-size: 0.84em; min-height: 2.6em; padding: 6px 10px; border-left: 3px solid var(--accent); background: var(--bg2); border-radius: 6px; margin-top: 6px; }
  </style>`;

  /* ------------------------------------------------------------------ */
  /* Component catalogue (reference = S4/S5 picture; stage = introduced) */
  /* x,y in a 960×520 coordinate space                                    */
  /* ------------------------------------------------------------------ */
  const COMP = [
    { id: 'client', name: 'Browser editor', t: 'client', x: 75, y: 250, stage: 'S0',
      resp: 'Renders the doc, applies every keystroke locally (0 ms echo), runs the client half of OT (in-flight op + buffer), coalesces keystrokes into ops, persists pending ops to IndexedDB, reconnects with <code>last_rev</code>.',
      state: 'Local doc model, rev, in-flight op, buffer, client_id (per tab)', store: 'IndexedDB (pending ops, offline cache)', unit: 'One per tab', key: '—',
      fail: 'Tab crash: pending ops survive in IndexedDB. Network loss: keeps editing locally, resends with the same client_seq.', lat: '0 ms local echo; ~2–5 ms to apply a remote op' },
    { id: 'cdn', name: 'CDN', t: 'edge', x: 75, y: 70, stage: 'S2',
      resp: 'Serves the editor JS/CSS bundle and fonts. Never serves doc content (private, per-user ACL).',
      state: 'Stateless cache', store: 'Edge caches', unit: 'PoPs', key: 'URL',
      fail: 'Falls back to origin; app keeps working for already-loaded tabs.', lat: 'Only on first load (bundle ~2 MB, cached)' },
    { id: 'lb', name: 'Global L7 LB', t: 'edge', x: 225, y: 250, stage: 'S2',
      resp: 'Anycast / GeoDNS to the nearest region, TLS termination, WebSocket-aware routing (S2: straight to the collab tier; S4: to edge gateways), health checks.',
      state: 'Stateless', store: '—', unit: 'Managed fleet', key: 'Client IP / geo',
      fail: 'Region drained → traffic shifts to the next region; sockets reconnect.', lat: '~1 ms in-path' },
    { id: 'edge', name: 'Edge gateway', t: 'edge', x: 385, y: 180, stage: 'S4',
      resp: 'Holds the client WebSockets (≈ 500 K–1 M per node), authenticates once, looks up the doc owner in <code>doc_routes</code> (cached with epoch), multiplexes many client sockets onto a few streams to each session server, fans broadcasts out to local clients, enforces per-user rate limits.',
      state: 'Socket table, routing cache (doc → server, epoch)', store: '—', unit: 'Sockets (45 M ÷ 750 K ≈ 60 + headroom ≈ 90 at S5)', key: 'Connection (any gateway can take any socket)',
      fail: 'Gateway dies → its clients reconnect to another gateway; docs are unaffected (no doc state here).', lat: '~1 ms; separates "many sockets" from "OT CPU"' },
    { id: 'api', name: 'API tier (REST)', t: 'edge', x: 385, y: 345, stage: 'S2',
      resp: 'Stateless REST: create/list/rename/share/history/export, <code>GET /session</code> (where to connect). Talks to metadata, ACL, export jobs.',
      state: 'Stateless', store: 'Metadata DB, user_docs index', unit: 'QPS (autoscaled pods)', key: '—',
      fail: 'Pods replaced freely; live editing does not depend on it.', lat: '5–30 ms per call' },
    { id: 'router', name: 'Doc router', t: 'core', x: 560, y: 70, stage: 'S2',
      resp: 'Maps doc → owning session server + epoch. S2: consistent hashing + Redis lease <code>doc:owner:{doc_id}</code> (SET NX PX 10000). S4: <code>doc_routes(doc_id, session_server, epoch, lease_expires_at)</code> in a strongly consistent store.',
      state: 'Leases with epochs', store: 'Redis (S2) → etcd/Spanner-class (S4)', unit: 'Lookups/s (cached at edges)', key: 'doc_id',
      fail: 'If unavailable, existing sessions continue (routes cached); new opens of cold docs wait. Must never hand out two owners with the same epoch.', lat: '1–2 ms (cached), 10–15 ms to acquire a lease' },
    { id: 'session', name: 'Doc session server (owner, OT)', t: 'core', x: 560, y: 220, stage: 'S1',
      resp: '<b>The heart.</b> Exactly one per doc at a time. Holds the doc in memory, dedupes <code>(client_id, client_seq)</code>, transforms ops to head, assigns the gap-free rev, commits durably with the owner epoch (fencing), acks, broadcasts, relays presence, triggers snapshots.',
      state: 'Doc model at head, recent ops window, connected sessions, seen-map', store: 'Op log + snapshots (writes), presence (memory/Redis)', unit: 'Op msgs/s (≈ 5 K/s per box) and open docs in RAM', key: 'doc_id (one owner per doc)',
      fail: 'Crash → lease expires (≤ 10 s) → new owner with epoch+1 reloads snapshot + tail; clients reconnect and resend with the same seq. Zombie old owner is fenced by the epoch check.', lat: '~1 ms CPU + the durable write' },
    { id: 'presence', name: 'Presence', t: 'core', x: 730, y: 70, stage: 'S2',
      resp: 'Cursors, selections, "who is here". Relayed from the owner\'s memory, coalesced to ≤ 10 updates/s/user; mirrored to Redis <code>presence:{doc_id}</code> (TTL 30 s) for viewers on other servers.',
      state: 'Ephemeral', store: 'Memory + Redis TTL', unit: 'Presence msgs/s (≈ 1/s/editor)', key: 'doc_id',
      fail: 'Lossy by design: cursors vanish and reappear; never blocks typing.', lat: 'Same hops as an op, minus the durable write' },
    { id: 'oplog', name: 'Op log store', t: 'store', x: 730, y: 200, stage: 'S1',
      resp: 'Append-only, durable record of every op, keyed <code>(doc_id, rev)</code>. S1–S2 Postgres <code>doc_operations</code>; S3 Bigtable <code>{doc_id}#{rev:020}</code> + head row CheckAndMutate; S5 regional multi-zone quorum.',
      state: 'Durable', store: 'Postgres → Bigtable → regional Bigtable/Spanner', unit: 'Writes/s and TB (55 TB/day raw at S5 before compaction)', key: 'doc_id (then rev)',
      fail: 'Unavailable → owner cannot ack → clients buffer locally and retry (no data loss, typing continues).', lat: '5–10 ms quorum write in-region' },
    { id: 'snap', name: 'Snapshots + cache', t: 'store', x: 730, y: 310, stage: 'S1',
      resp: 'Full doc model at a rev, every 500 ops or 60 s idle. Makes opens O(snapshot + ≤ 500 ops) instead of O(all history). S3+: objects in GCS with pointer rows; S4 adds a recent-snapshot cache.',
      state: 'Durable (derivable from the op log)', store: 'Postgres → GCS + cache', unit: 'Bytes (~100 KB/doc)', key: 'doc_id',
      fail: 'Missing/corrupt snapshot → rebuild from older snapshot + ops. Slower open, never wrong.', lat: '5 ms cache hit, 40–80 ms GCS' },
    { id: 'meta', name: 'Metadata + ACL', t: 'store', x: 560, y: 420, stage: 'S0',
      resp: 'documents rows (title, owner, head_rev, home_region), doc_acl → Zanzibar relation tuples (S3), user_docs index for "Recent / Shared with me".',
      state: 'Durable', store: 'Postgres → sharded SQL (64 shards) → Spanner (S5)', unit: 'Rows / QPS', key: 'doc_id (user_docs by user_id)',
      fail: 'ACL check unavailable → fail closed for new opens; live sessions keep cached roles for a bounded TTL.', lat: '1 ms cached check, ~10 ms Zanzibar' },
    { id: 'stream', name: 'Outbox → Kafka', t: 'async', x: 885, y: 200, stage: 'S3',
      resp: 'Change stream of committed ops/ACL/comment events (key doc_id). Decouples everything that is NOT needed to ack a keystroke.',
      state: 'Durable log (retention days)', store: 'Kafka topics doc-changes, acl-changes, …', unit: 'Partitions', key: 'doc_id',
      fail: 'Lag grows; editing unaffected. Consumers catch up idempotently by (doc_id, rev).', lat: 'Async (tens of ms to seconds)' },
    { id: 'snapper', name: 'Snapshotter / compaction', t: 'async', x: 885, y: 310, stage: 'S2',
      resp: 'Builds snapshots off the hot path; S4 compacts ops older than 30 days into history_chunks in GCS.', state: 'Stateless workers', store: 'GCS', unit: 'Docs needing snapshots', key: 'doc_id',
      fail: 'Behind → longer tails on open (slower, still correct).', lat: 'Async' },
    { id: 'search', name: 'Indexer → search', t: 'async', x: 885, y: 420, stage: 'S3',
      resp: 'Debounced (~30 s/doc) re-index into Elasticsearch with acl_principals[]; also updates user_docs, notifications, thumbnails.', state: 'Stateless consumers', store: 'Elasticsearch, user_docs', unit: 'Docs changed/s', key: 'doc_id',
      fail: 'Search staleness grows; nothing else.', lat: 'Async (seconds)' },
  ];
  const EDGES = [
    ['client', 'cdn', 'read'], ['client', 'lb', 'both'], ['lb', 'edge', 'both'], ['lb', 'api', 'read'],
    ['edge', 'router', 'both'], ['edge', 'session', 'both'], ['session', 'router', 'both'], ['session', 'presence', 'both'],
    ['session', 'oplog', 'write'], ['session', 'snap', 'read'], ['session', 'meta', 'both'], ['api', 'meta', 'read'],
    ['oplog', 'stream', 'async'], ['stream', 'snapper', 'async'], ['stream', 'search', 'async'], ['snapper', 'snap', 'async'], ['edge', 'meta', 'read'],
  ];
  const STAGE_ORDER = ['S0', 'S1', 'S2', 'S3', 'S4', 'S5'];
  const PATHS = {
    write: ['client', 'lb', 'edge', 'session', 'oplog', 'router'],
    read: ['client', 'lb', 'api', 'meta', 'edge', 'router', 'session', 'snap', 'oplog', 'cdn'],
    async: ['oplog', 'stream', 'snapper', 'search', 'snap'],
  };

  /* ------------------------------------------------------------------ */
  /* Latency models                                                      */
  /* hop: {n: name, f: fromLane, t: toLane, ms, k: kind, s: start, note, async} */
  /* ------------------------------------------------------------------ */
  const KCOL = { client: '#60a5fa', net: '#a78bfa', cpu: '#fbbf24', store: '#f472b6', async: '#22c55e' };
  const KEY_LANES = {
    S1: [['alice', 'Alice'], ['own', 'App server (OT)'], ['db', 'Postgres'], ['bob', 'Bob'], ['bus', 'In-process jobs']],
    S2: [['alice', 'Alice'], ['mid', 'L7 LB'], ['own', 'Collab server (owner)'], ['db', 'Postgres primary'], ['bob', 'Bob'], ['bus', 'Snapshot worker']],
    S4: [['alice', 'Alice'], ['mid', 'Edge gateway'], ['own', 'Doc session server'], ['db', 'Bigtable (quorum)'], ['bob', 'Bob'], ['bus', 'Outbox → Kafka']],
    S5: [['alice', 'Alice'], ['mid', 'Local edge'], ['own', 'Session srv (home region)'], ['db', 'Regional multi-zone log'], ['bob', 'Bob'], ['bus', 'Outbox → Kafka']],
  };
  function keystroke(p) {
    const st = p.stage, far = p.far ? p.wan : 0, bobFar = p.bobFar ? p.wan : 0;
    const H = [];
    let t = 0;
    const add = (n, f, to, ms, k, note, path) => { const h = { n, f, t: to, ms, k, s: t, note, path }; H.push(h); t += ms; return h; };
    add('Apply locally + render (Alice sees it: 0 ms perceived)', 'alice', 'alice', 1, 'client', 'Local echo: the editor applies the keystroke before any network. This is why typing never feels slow.', 'both');
    if (p.batch) add(`Wait in client buffer (${p.batch} ms)`, 'alice', 'alice', p.batch, 'client', 'Jupiter clients only buffer while an op is in flight. A fixed timer adds its full value to every hop budget below.', 'both');
    if (st === 'S1') add(`Client → app server (½ RTT${far ? ' + WAN' : ''})`, 'alice', 'own', p.rtt / 2 + far, 'net', 'S1: one box terminates the socket and runs OT. Simple and fast, but a SPOF.', 'both');
    else {
      add(`Client → ${st === 'S2' ? 'L7 LB' : 'edge gateway'} (½ RTT${far && st !== 'S5' ? ' + WAN' : ''})`, 'alice', 'mid', p.rtt / 2 + (st !== 'S5' ? far : 0), 'net', st === 'S2' ? 'WebSocket-aware LB pins the socket to the doc owner (consistent hash + lease).' : 'The socket ends at a nearby edge gateway, which holds ~750 K sockets and no doc state.', 'both');
      add(st === 'S5' && far ? 'Edge → home region (WAN one-way)' : `${st === 'S2' ? 'LB' : 'Edge'} → owner (route cache, in-region)`, 'mid', 'own', 1 + (st === 'S5' ? far : 0), 'net', st === 'S5' ? 'S5: every doc has a home region; far users cross the WAN once per direction. Local echo hides it from the typist.' : 'The route (doc → server, epoch) is cached at the edge; a stale route gets NOT_OWNER and is refreshed.', 'both');
    }
    add('Owner: dedupe + transform + validate', 'own', 'own', 1, 'cpu', 'In memory: check (client_id, client_seq), transform over ops since base_rev, validate length. ~1 ms.', 'both');
    const store = st === 'S1' ? 3 : st === 'S2' ? 5 : st === 'S4' ? p.q : p.q + 2;
    add(st === 'S1' || st === 'S2' ? 'INSERT op + fenced UPDATE head (commit)' : 'Durable quorum write (CheckAndMutate head row)', 'own', 'db', store, 'store', st === 'S2' ? 'Postgres commit with WHERE owner_epoch = $e. 0 rows → no longer owner.' : st === 'S1' ? 'Single Postgres: INSERT doc_operations + UPDATE head_rev in one transaction.' : 'Majority of replicas in the region (3 zones at S5) must persist before we ack.', 'both');
    if (p.rpo0 && st === 'S5') add('Sync commit to backup region (RPO 0 opt-in)', 'db', 'db', 2 * p.wan, 'store', 'Enterprise docs can pay one cross-region round trip per op for RPO = 0. Default is async replication (RPO ≈ seconds).', 'both');
    const commitEnd = t;
    t = commitEnd;
    add('Ack → Alice', 'own', 'alice', 1 + p.rtt / 2 + far, 'net', 'Ack {client_seq, rev} releases Alice\'s next buffered op.', 'ack');
    const ackEnd = t;
    t = commitEnd;
    add('Broadcast → Bob\'s edge → Bob', 'own', 'bob', 1 + p.rtt / 2 + bobFar, 'net', 'Fan-out of the already-transformed op. At S4 a broadcast tier handles viewer-heavy docs.', 'bcast');
    add('Bob: transform vs pending + render', 'bob', 'bob', 3, 'client', 'Bob transforms the incoming op against his own unacked ops, then renders.', 'bcast');
    const bobEnd = t;
    t = commitEnd;
    if (st === 'S1' || st === 'S2') {
      const h = add('Snapshot every 500 ops (async)', 'own', 'bus', 40, 'async', 'Off the critical path: a background job writes doc_snapshots.', 'async'); h.async = true;
    } else {
      let h = add('Outbox → Kafka doc-changes (async)', 'db', 'bus', 30, 'async', 'Committed ops flow to Kafka keyed by doc_id. Nothing here delays the ack.', 'async'); h.async = true;
      h = add('Indexer / snapshotter / notifications (async, debounced ~30 s)', 'bus', 'bus', 60, 'async', 'Search is debounced ~30 s/doc; snapshots every 500 ops. Doing these synchronously would put seconds on the keystroke path.', 'async'); h.async = true; h.more = true;
    }
    return { hops: H, ack: ackEnd, bob: bobEnd, commit: commitEnd, far: !!(p.far || p.bobFar) };
  }

  const OPEN_LANES = [['cli', 'Client'], ['api', 'API tier'], ['meta', 'Metadata / ACL'], ['route', 'doc_routes'], ['edge', 'Edge gateway'], ['own', 'Session server'], ['snap', 'Snapshot store'], ['log', 'Op log']];
  function docOpen(p) {
    const H = [];
    let t = 0;
    const add = (n, f, to, ms, k, note) => { const h = { n, f, t: to, ms: Math.round(ms * 10) / 10, k, s: t, note }; H.push(h); t += h.ms; return h; };
    if (p.tls) add('New TCP + TLS 1.3 handshake (2 RTT)', 'cli', 'api', 2 * p.rtt, 'net', 'Cold connection. Browsers reuse HTTP/2 connections, so returning users usually skip this.');
    if (!p.par) {
      add('GET /v1/documents/{id}/session (1 RTT)', 'cli', 'api', p.rtt, 'net', 'REST call: "where do I connect, and am I allowed?"');
      add(`Metadata lookup (${p.mc ? 'cache hit' : 'DB'})`, 'api', 'meta', p.mc ? 1 : 6, 'store', 'documents row: title, head_rev, home_region. Metadata cache at S4.');
    }
    add(`Authz check (${p.ac ? 'ACL cache' : 'Zanzibar'})`, p.par ? 'edge' : 'api', 'meta', p.ac ? 1 : 12, 'store', 'Can this user view/edit? Zanzibar check with zookie; cached per (user, doc).');
    add('Route lookup doc → owner, epoch', p.par ? 'edge' : 'api', 'route', 2, 'store', 'doc_routes (S4) or the Redis lease (S2).');
    if (p.cold) add('No owner: acquire lease, epoch + 1', 'route', 'own', 15, 'store', 'Cold doc: pick a server (consistent hash/least-loaded), CAS the route with a new epoch.');
    add(p.par ? 'WebSocket open to edge (auth + route done here, 1 RTT)' : 'WebSocket upgrade to edge (1 RTT)', 'cli', 'edge', p.rtt, 'net', p.par ? 'Optimisation: the edge does auth + routing during the upgrade, saving a whole REST round trip.' : 'The socket that will carry ops for the rest of the session.');
    add('Edge → owner: open {doc_id, last_rev}', 'edge', 'own', 1, 'net', 'Multiplexed stream from the edge to the session server.');
    if (p.cold) {
      add(`Load snapshot (${p.sc ? 'recent-snapshot cache' : 'GCS'})`, 'own', 'snap', (p.sc ? 5 : 60) + p.size / 1000, 'store', 'Newest snapshot ≤ head. GCS first-byte ~60 ms; a warm cache ~5 ms.');
      add(`Read tail: ${p.tail} ops since snapshot`, 'own', 'log', 8 + p.tail * 0.01, 'store', 'Range scan (doc_id, rev > snapshot_rev). Bounded because snapshots happen every 500 ops.');
      add(`Replay ${p.tail} ops in memory`, 'own', 'own', p.tail * 0.02, 'cpu', 'Apply ops to the snapshot → doc at head. Now the doc is warm for everyone else.');
    } else add('Serialize doc from memory (warm owner)', 'own', 'own', 1 + p.size * 0.01, 'cpu', 'Warm: someone already has the doc open, so no storage read at all.');
    add(`Send ${p.size} KB snapshot (½ RTT + transfer @ 20 Mbit/s)`, 'own', 'cli', p.rtt / 2 + (p.size * 8) / 20, 'net', 'Compressed rich-text model. Big docs dominate here — lazy-load beyond the first screens.');
    add('Client: parse + layout + first paint', 'cli', 'cli', 30 + p.size * 0.25, 'client', 'JS parses the model and lays out the visible pages first.');
    return { hops: H, total: t };
  }

  /* ------------------------------------------------------------------ */
  /* Code samples                                                        */
  /* ------------------------------------------------------------------ */
  const EDGE_GO = `// Edge gateway: forward a client's op to the doc owner, follow NOT_OWNER redirects (S4)
func (g *Gateway) forward(ctx context.Context, sess *ClientSession, msg []byte) error {
    for attempt := 0; attempt < 3; attempt++ {
        rt, ok := g.routes.Get(sess.DocID)                  // cached: doc → {server, epoch}
        if !ok {
            r, err := g.routeStore.Lookup(ctx, sess.DocID)   // doc_routes (strongly consistent)
            if err != nil { return err }
            rt = r; g.routes.Put(sess.DocID, rt, 30*time.Second)
        }
        stream := g.pool.Stream(rt.Server)                  // one multiplexed stream per session server
        resp, err := stream.Send(ctx, sess.ID, msg)
        var moved *NotOwnerError
        if errors.As(err, &moved) && moved.Epoch > rt.Epoch { // newer owner exists
            g.routes.Put(sess.DocID, Route{Server: moved.Owner, Epoch: moved.Epoch}, 30*time.Second)
            continue                                          // same bytes, same client_seq → safe to resend
        }
        if err != nil { return err }
        return sess.Write(resp)
    }
    return ErrRoutingUnstable
}`;

  const OUTBOX_SQL = `-- Keep side effects OFF the keystroke path: write the event in the same transaction
-- (S2/S3 SQL flavour; with Bigtable the change stream is fed from the op log itself)
BEGIN;
  INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op) VALUES ($1, $2, $3, $4, $5, $6);
  UPDATE documents SET head_rev = $2 WHERE id = $1 AND head_rev = $2 - 1 AND owner_epoch = $7;
  INSERT INTO outbox (aggregate_id, type, payload) VALUES ($1, 'op_committed', jsonb_build_object('rev', $2));
COMMIT;
-- a relay tails outbox → Kafka topic doc-changes (key = doc_id); consumers are idempotent on (doc_id, rev):
--   indexer (debounced ~30 s/doc) · snapshotter (every 500 ops) · notifications · user_docs "Recent" · audit`;

  /* ------------------------------------------------------------------ */
  /* HTML                                                                */
  /* ------------------------------------------------------------------ */
  function slider(id, label, min, max, step, val) {
    return `<div class="ha-sl"><label for="${id}">${label}</label><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}"><span class="control-val" id="${id}-v"></span></div>`;
  }

  function htmlIntro() {
    return `
<p class="lead">The high-level architecture of Google Docs is easiest to understand as <b>two journeys</b>: the <b>life of a keystroke</b> (write path: must be acked in &lt; 200 ms p99 and visible to collaborators in &lt; 100 ms p50) and the <b>life of a doc open</b> (read path: p50 &lt; 500 ms, p99 &lt; 1.5 s). Every box on the diagram exists because one of those two journeys, or a number from the estimation, needs it. Everything else — search, snapshots, notifications — is pushed <b>off</b> the critical path.</p>
${c.callout('key', 'The architecture in one breath', 'Sockets end at <b>edge gateways</b>. Each doc has exactly <b>one owner</b> — a <b>doc session server</b> that sequences its ops (found through a <b>router</b> with leases + epochs). The owner writes each op to a durable <b>op log</b> before acking, keeps <b>snapshots</b> so opens are cheap, and emits a <b>change stream</b> that feeds everything asynchronous.')}
${c.stats([
  { label: 'Ack p99', value: '< 200 ms', tone: 'warn' },
  { label: 'Collaborator p50', value: '< 100 ms', tone: 'good' },
  { label: 'Cross-continent p99', value: '< 300 ms' },
  { label: 'Doc open p50 / p99', value: '500 ms / 1.5 s' },
  { label: 'Peak op msgs/s (S5)', value: '15 M' },
  { label: 'Peak sockets (S5)', value: '45 M' },
])}`;
  }

  function htmlMap() {
    return `
<h2>The reference architecture (S4/S5 picture)</h2>
${c.diagram(`
                     ┌──────────┐
  Browser ──static──►│   CDN    │                ┌────────────┐   ┌──────────────┐
  editor             └──────────┘                │ Doc router │   │  Presence    │
  (local echo,                                   │ doc_routes │   │ (mem+Redis)  │
   OT client)        ┌──────────┐  ┌──────────┐  └─────▲──────┘   └──────▲───────┘
     │   WebSocket   │ Global   │  │  Edge    │        │ owner,epoch     │
     └──────────────►│ L7 LB    │─►│ gateway  │───────►┌───────────────────────┐   ┌───────────┐  async  ┌──────────────┐
         REST        │ (anycast)│  │ (sockets)│  ops   │ Doc session server    │──►│ Op log    │───────►│ Outbox→Kafka │
     ┌──────────────►│          │  └──────────┘◄───────│ (owner: seq, OT, ack) │   │ (quorum)  │        └──┬────────┬──┘
     │               │          │  ┌──────────┐  acks, └──────────┬────────────┘   └───────────┘           │        │
     │               │          │─►│ API tier │  bcast            │ snapshot + tail ┌───────────┐  ┌───────▼──┐ ┌───▼──────┐
     │               └──────────┘  │ (REST)   │──► Metadata + ACL └────────────────►│ Snapshots │◄─│Snapshotter│ │ Indexer  │
                                   └──────────┘    (SQL / Zanzibar / Spanner)       │ GCS+cache │  └──────────┘ │ → search │
                                                                                    └───────────┘               └──────────┘`, 'Solid = on a user-facing path. Arrows into Outbox→Kafka and beyond = asynchronous; never block an ack.')}
${c.lab('Component responsibility explorer', 'Click any box to see what it owns, what state it keeps, how it scales, its partition key and what happens when it fails. Use the stage buttons to see when each component appears, and the path buttons to light up the write, read and async paths.', `
<div class="controls">
  <span class="small muted">Stage:</span>
  ${STAGE_ORDER.map((s) => `<button class="btn btn-xs" id="ha-x-st-${s}" data-st="${s}">${s}</button>`).join('')}
  <span class="small muted" style="margin-left:10px">Path:</span>
  <button class="btn btn-xs" id="ha-x-path-write">✍️ write</button>
  <button class="btn btn-xs" id="ha-x-path-read">📂 read/open</button>
  <button class="btn btn-xs" id="ha-x-path-async">⏳ async</button>
  <button class="btn btn-xs btn-ghost" id="ha-x-path-none">clear</button>
</div>
<div class="ha-map" id="ha-map">
  <svg id="ha-map-svg" viewBox="0 0 960 520" preserveAspectRatio="none"></svg>
  ${COMP.map((n) => `<button class="ha-node t-${n.t}" id="ha-x-node-${n.id}" data-id="${n.id}" style="left:${(n.x / 960) * 100}%;top:${(n.y / 520) * 100}%">${n.name}<span class="st">${n.stage}+</span></button>`).join('')}
</div>
<div class="ha-info" id="ha-info"><span class="muted">Click a component…</span></div>`)}

<h2>Components cheat sheet</h2>
${c.table(['Component', 'Owns', 'Stateful?', 'Scales by', 'Partition key', 'From'], COMP.map((n) => [
  `<b>${n.name}</b>`, n.resp.replace(/<b>The heart\.<\/b> /, '').split('. ')[0] + '.', n.state, n.unit, n.key, n.stage,
]))}`;
  }

  function htmlPaths() {
    return `
<h2>Write path vs read path</h2>
${c.table(['', 'Write path (keystroke)', 'Read path (doc open)'], [
  ['Entry', 'Existing WebSocket → edge → owner', 'REST <code>GET /session</code> (or edge on upgrade) → socket → owner'],
  ['Critical work', 'dedupe → transform → <b>durable quorum write</b> → ack → broadcast', 'authz → route → snapshot + tail → send → render'],
  ['Dominant cost', 'Network RTT + quorum write (5–10 ms)', 'Snapshot size (transfer + parse) and cold owner load'],
  ['Budget', 'Ack p99 &lt; 200 ms; collaborator p50 &lt; 100 ms', 'p50 &lt; 500 ms, p99 &lt; 1.5 s'],
  ['Rate at S5', '15 M op msgs/s', '1 M opens/s'],
  ['Scales with', 'Concurrent editors × typing duty', 'Sessions ÷ session length (Little\'s law)'],
  ['Key trick', 'Local echo hides latency; one owner per doc removes coordination', 'Warm owners serve from memory; snapshots bound replay to ≤ 500 ops'],
])}
<h2>Synchronous vs asynchronous — what may sit on the keystroke path</h2>
${c.table(['Work', 'Where', 'Why'], [
  ['Dedupe, transform, validate', '<span class="pill pill-hit">sync</span>', 'Needed to assign a correct rev'],
  ['Durable op write (quorum)', '<span class="pill pill-hit">sync</span>', 'An ack is a durability promise'],
  ['Authorization', '<span class="pill pill-hit">sync, cached</span>', 'Checked on open; role cached per session, invalidated by push'],
  ['Broadcast to collaborators', '<span class="pill pill-hit">sync after commit</span>', 'Never show text that might be lost on failover'],
  ['Presence relay', '<span class="pill pill-miss">best effort</span>', 'Lossy, coalesced, never persisted durably'],
  ['Snapshot', '<span class="pill pill-db">async</span>', 'Every 500 ops / 60 s idle; derived data'],
  ['Search indexing', '<span class="pill pill-db">async</span>', 'Debounced ~30 s/doc; seconds of work'],
  ['Recent list, notifications, thumbnails, audit', '<span class="pill pill-db">async</span>', 'Consumers of the change stream, idempotent on (doc_id, rev)'],
])}
${c.code(OUTBOX_SQL, { lang: 'sql', title: 'Outbox: side effects leave the hot path in the same transaction' })}`;
  }

  function htmlKeystroke() {
    return `
<h2>Life of a keystroke</h2>
<p>Follow one character from Alice's keyboard to Bob's screen. The waterfall shows each hop's share of the budget. Solid bars are on the ack path or the collaborator path; dashed green bars run <b>after</b> the commit and never delay anyone.</p>
${c.lab('Life of a keystroke — latency budget per hop', 'Pick a stage, then press Play. Drag the sliders: client batching, last-mile RTT, quorum write time, and the WAN one-way delay for far-away users. The verdicts compare against ack p99 &lt; 200 ms (in-region) and collaborator p50 &lt; 100 ms (same region) / p99 &lt; 300 ms (cross-continent). p99 is estimated as 2× the typical path.', `
<div class="controls">
  <span class="small muted">Stage:</span>
  ${['S1', 'S2', 'S4', 'S5'].map((s) => `<button class="btn btn-xs" id="ha-k-st-${s}" data-st="${s}">${s}</button>`).join('')}
  <button class="btn btn-sm btn-primary" id="ha-k-play">▶ Play keystroke</button>
  <label><input type="checkbox" id="ha-k-far"> Alice on another continent</label>
  <label><input type="checkbox" id="ha-k-bobfar"> Bob on another continent</label>
  <label><input type="checkbox" id="ha-k-rpo0"> S5 sync cross-region commit (RPO 0)</label>
</div>
<div class="ha-ctl">
  ${slider('ha-k-batch', 'Client buffer wait (ms)', 0, 300, 10, 0)}
  ${slider('ha-k-rtt', 'Last-mile RTT (ms)', 10, 200, 5, 40)}
  ${slider('ha-k-q', 'Quorum write (ms)', 2, 40, 1, 8)}
  ${slider('ha-k-wan', 'WAN one-way (ms)', 30, 150, 5, 75)}
</div>
<svg class="ha-pipe" id="ha-k-pipe" viewBox="0 0 900 84"></svg>
<div class="ha-hopnote" id="ha-k-note">Press ▶ Play keystroke.</div>
<div class="ha-verdict" id="ha-k-verdict"></div>
<svg class="ha-wf" id="ha-k-wf"></svg>`)}
${c.callout('warn', 'The batching trap', 'DESIGN.md\'s 200 ms batch window is a <b>maximum</b> applied only while an op is in flight (Jupiter: one op outstanding, everything typed meanwhile is composed). Drag the buffer slider to 200 ms to see what a naive fixed timer does to the budget.')}`;
  }

  function htmlOpen() {
    return `
<h2>Life of a doc open</h2>
<p>1 M opens/s at S5, and most of them hit a doc someone already has open. The two levers are <b>warm owners</b> (serve from memory) and <b>bounded replay</b> (snapshot every 500 ops). The killer is snapshot <b>size</b>: transfer and parse grow linearly.</p>
${c.lab('Life of a doc open — warm vs cold', 'Press Play. Toggle a cold owner (nobody has the doc open), caches, a new TLS connection and the "edge does auth + route on upgrade" optimisation. Drag snapshot size and ops-since-snapshot. Compare against p50 &lt; 500 ms and p99 &lt; 1.5 s (p99 ≈ 2× typical).', `
<div class="controls">
  <button class="btn btn-sm btn-primary" id="ha-o-play">▶ Play open</button>
  <label><input type="checkbox" id="ha-o-cold"> cold owner</label>
  <label><input type="checkbox" id="ha-o-tls"> new TLS connection</label>
  <label><input type="checkbox" id="ha-o-mc" checked> metadata cache</label>
  <label><input type="checkbox" id="ha-o-ac" checked> ACL cache</label>
  <label><input type="checkbox" id="ha-o-sc" checked> snapshot cache</label>
  <label><input type="checkbox" id="ha-o-par"> edge does auth + route (skip REST)</label>
</div>
<div class="ha-ctl">
  ${slider('ha-o-size', 'Snapshot size (KB)', 10, 5000, 10, 100)}
  ${slider('ha-o-tail', 'Ops since snapshot', 0, 5000, 10, 250)}
  ${slider('ha-o-rtt', 'RTT (ms)', 10, 200, 5, 40)}
</div>
<svg class="ha-pipe" id="ha-o-pipe" viewBox="0 0 900 84"></svg>
<div class="ha-hopnote" id="ha-o-note">Press ▶ Play open.</div>
<div class="ha-verdict" id="ha-o-verdict"></div>
<svg class="ha-wf" id="ha-o-wf"></svg>`)}`;
  }

  function htmlEvolution() {
    return `
<h2>How the diagram evolves S0 → S5</h2>
${c.table(['Stage', 'Boxes on the diagram', 'Added because', 'Breaks next'], [
  ['S0', 'Browser → web app → Postgres', '—', 'Collaboration: whole-doc PUT = last writer wins'],
  ['S1', 'Browser ⇄ one app server (WebSocket + OT per doc) → Postgres op log + snapshots', 'Real-time co-editing needs a sequencer and an op log', 'SPOF; one box\'s CPU, memory and sockets'],
  ['S2', '+ L7 LB, stateless API tier, N = 8 collab servers, Redis leases + epochs, read replicas', '30 K op msgs/s; one owner per doc, found by consistent hashing', 'Op-log writes and size on one Postgres primary'],
  ['S3', '+ sharded SQL, Bigtable op log, GCS snapshots, Zanzibar, Kafka → indexer / notifications', '400 K msgs/s, 3 TB/day; side effects off the hot path', 'Millions of sockets on the OT boxes; hot docs; region outage'],
  ['S4', '+ edge gateways, doc_routes, broadcast tier, caches, tiered history', '15 M sockets, 300 K opens/s', 'Global latency, region failure'],
  ['S5', '+ home regions, cells, Spanner metadata/ACL, regional multi-zone op log', '1 B users across continents, residency, blast radius', '—'],
])}
${c.tabs([
  { label: 'S1', html: c.diagram(`
  Alice ─┐  WebSocket   ┌────────────────────────┐      ┌───────────────────────────┐
         ├─────────────►│ app server             │─────►│ Postgres                  │
  Bob ───┘              │  sockets + OT per doc  │      │  doc_operations, snapshots│
                        └────────────────────────┘      └───────────────────────────┘`, 'One box. Everything is in-process; the op log already exists.') },
  { label: 'S2', html: c.diagram(`
  clients ─► L7 LB (WS-aware) ─┬─► API tier (stateless REST) ─► Postgres primary + 2 replicas
                               └─► collab-1 … collab-8 (owner per doc) ─┘
                                        │  SET NX doc:owner:{doc} PX 10000 (epoch)
                                        └─► Redis (leases, presence, session routing)`, 'The owner lease + epoch is what makes "exactly one owner" safe.') },
  { label: 'S4', html: c.diagram(`
  clients ─► edge gateways (sockets) ─► doc session servers (OT) ─► Bigtable doc_ops (hot 30 d)
                 │  doc_routes(doc → server, epoch)     │               └─► history_chunks (GCS)
                 └─ broadcast tier for viewer-heavy docs └─► Kafka ─► indexer, snapshotter, notifications`, 'Sockets separated from OT CPU; routing in a strongly consistent store.') },
  { label: 'S5', html: c.diagram(`
   EU users ─► EU edge ─┐                        ┌─ cell 1 (an S4 stack) ─┐
   US users ─► US edge ─┼─► home region of doc ─►│ session srv · op log    │  async ─► paired backup region
   APAC ────► APAC edge ┘   (from Spanner)       └─ cell 2, cell 3 …       ┘
                         metadata + ACL tuples in Spanner (global)`, 'Every doc has a home region; far users pay WAN RTT on ack, never on local echo.') },
])}

<h2>Why these boundaries</h2>
${c.steps([
  { title: 'One owner per doc', html: 'Per-doc load is tiny (p99 ≤ 5 concurrent editors), so a single sequencer per doc gives a total order with zero distributed coordination on the hot path. The hard part moves to <b>ownership</b>: leases, epochs, fencing.' },
  { title: 'Edge gateways separate from session servers (S4)', html: 'Sockets scale with <b>people</b> (45 M); OT CPU scales with <b>typing</b> (15 M msgs/s). Separating them lets a gateway hold ~750 K idle sockets while session servers stay small enough to fail over quickly — and a deploy of OT code does not drop 45 M sockets.' },
  { title: 'Durable op log before ack', html: 'The ack is a promise. The op log is also the source of truth that snapshots, history, search and recovery are derived from.' },
  { title: 'Change stream for everything else', html: 'If indexing, thumbnails or notifications ran inline, their p99 would become the keystroke p99. The outbox/Kafka boundary isolates failures too: search can be down for an hour without anyone noticing while typing.' },
  { title: 'Stateless API tier', html: 'Rare, cacheable resource calls do not deserve the stateful machinery; they scale by pods and deploy freely.' },
])}
${c.code(EDGE_GO, { lang: 'go', title: 'Edge gateway forwarding with route cache + NOT_OWNER redirect (Go)' })}
${c.proscons(
  ['Single owner: no distributed consensus per keystroke, simple OT', 'Clear failure domains: gateway, owner, log, async consumers', 'Hot path has only 4 hops in-region'],
  ['Ownership handoff is the hardest code (leases, epochs, fencing)', 'A viral doc concentrates load on one owner → needs a broadcast tier and viewer limits', 'Cold opens pay lease + storage reads']
)}`;
  }

  function htmlEnd() {
    return `
<h2>Interview dialogue</h2>
${c.dialogue([
  { who: 'i', text: 'Draw the high-level architecture.' },
  { who: 'bad', text: 'Load balancer, a pool of stateless app servers, a database, a cache, and a queue.' },
  { who: 'i', text: 'Two people edit the same paragraph through two different app servers. Who decides the order?' },
  { who: 'bad', text: 'The database, with a lock…' },
  { who: 'good', text: 'Let me design from two journeys. Keystroke: local echo, op over a WebSocket to an edge gateway, routed to the doc\'s single owner — a session server that transforms, assigns the next rev, writes to the op log with an epoch-fenced quorum write, acks, broadcasts. Open: authz, route to the owner, snapshot plus a short tail, send, render.' },
  { who: 'i', text: 'Where does the time go on a keystroke?' },
  { who: 'good', text: 'In-region: ~20 ms last mile each way, ~1 ms per internal hop, ~8 ms quorum write → ack ≈ 50 ms, Bob sees it ≈ 55 ms. Cross-continent users pay ~75 ms per WAN crossing but never on local echo. Search, snapshots and notifications hang off a change stream and add nothing.' },
  { who: 'i', text: 'Why not let any server accept ops and merge in the database?' },
  { who: 'good', text: 'Then every op needs a distributed compare-and-set on the head rev — contention, retries, and transforms in the storage layer. Per-doc load is tiny, so one owner per doc is cheaper and simpler; the price is handling ownership changes with leases and fencing epochs.' },
  { who: 'note', text: 'Signal: architecture derived from the latency budgets and numbers, sync/async boundary stated explicitly, single-owner trade-off named.' },
], 'From boxes to journeys')}

<h2>Scenarios</h2>
${c.scenario({
  title: 'Owner crashes in the middle of a keystroke',
  severity: 'critical',
  context: 'collab-7 owns doc d7f3 with epoch 42. It writes rev 45 to the op log, then the process is OOM-killed before acking or broadcasting. Ten seconds later a long GC pause on a second instance of the old process ends and it tries to keep serving.',
  symptoms: ['Alice has seq 3 unacked', 'Bob never received rev 45', 'Two servers briefly think they own d7f3'],
  rootCause: 'Normal failure; the design must make it safe.',
  impact: 'Without fencing: two writers produce two different rev 46s → divergent docs. Without dedupe: Alice\'s retry writes her text twice.',
  solutions: [
    { name: 'Lease + epoch + fenced write', how: 'The lease expires (≤ 10 s); the router grants collab-3 epoch 43. collab-3 loads snapshot + tail up to head 45. The zombie\'s next write <code>… WHERE owner_epoch = 42</code> (or CheckAndMutate on the head row) fails → it shuts the doc down.', pros: ['Correct under GC pauses and partitions'], cons: ['Up to ~10 s of unavailability for that doc'], when: 'Always' },
    { name: 'Client recovery', how: 'Clients reconnect, edges re-route, <code>open {last_rev}</code> → resync includes rev 45 (Alice\'s own op = her ack); Bob gets rev 45. Retries dedupe on (client_id, client_seq).', pros: ['No lost or duplicated text'], cons: ['Brief "reconnecting…" banner'], when: 'Always' },
    { name: 'Faster detection', how: 'Edges notice the dead stream immediately and ask the router to revoke the lease early (epoch bump) instead of waiting for TTL.', pros: ['Failover in ~1–2 s'], cons: ['False positives on flaky networks cause extra handoffs'], when: 'S4+' },
  ],
  takeaway: 'Durability makes the op survive; dedupe makes the retry harmless; the epoch makes the zombie harmless.',
})}
${c.scenario({
  title: 'A doc goes viral: 200 K cold opens in a minute',
  severity: 'high',
  context: 'A company-wide announcement links a doc to 200 K employees at 9:00. The doc was cold.',
  symptoms: ['Router sees thousands of concurrent lease attempts for one doc_id', 'GCS reads for the same snapshot spike', 'Open p99 > 10 s; owner CPU pegged by broadcasts'],
  rootCause: 'Cold-open thundering herd + every viewer treated like an editor (socket into the owner, every op fanned out by the owner).',
  impact: 'One doc degrades the cell.',
  solutions: [
    { name: 'Single-flight + snapshot cache', how: 'Router coalesces lease requests per doc_id (one winner, others wait on the result); the owner single-flights the snapshot load; the recent-snapshot cache serves the rest.', pros: ['One storage read instead of 200 K'], cons: ['Queueing for the first ~100 ms'], when: 'Always' },
    { name: 'Viewer broadcast tier', how: 'Viewers connect to a broadcast tier that subscribes once to the owner and fans out; only editors talk to the owner. Presence for viewers aggregated ("1,203 viewing").', pros: ['Owner load ∝ editors, not viewers'], cons: ['Extra hop for viewers (~1–5 ms)'], when: 'S4: docs with > ~100 viewers' },
    { name: 'Static render for read-only', how: 'Serve a cached, periodically refreshed HTML render for "view only" links.', pros: ['Practically free at any scale'], cons: ['Seconds stale'], when: 'Announcements, published docs' },
  ],
  takeaway: 'Per-doc limits that keep the owner model simple must be enforced by architecture: separate viewers from editors.',
})}
${c.scenario({
  title: 'Someone put search indexing on the op path',
  severity: 'high',
  context: 'To make search "real-time", a team calls the indexer synchronously from the owner after each commit.',
  symptoms: ['Ack p99 jumps from 90 ms to 1.8 s', 'An Elasticsearch GC pause stalls typing for every doc on that owner', 'Owner threads pile up waiting'],
  rootCause: 'A slow, non-essential dependency was placed on the critical path; its p99 became the keystroke p99.',
  impact: 'Typing feels broken; acks time out; clients reconnect and retry, amplifying load.',
  solutions: [
    { name: 'Outbox / change stream', how: 'Commit the op (and an outbox row / change event) atomically; the indexer consumes Kafka, debounced ~30 s per doc, idempotent on (doc_id, rev).', pros: ['Zero impact on acks', 'Indexer outages isolated'], cons: ['Search lags by seconds'], when: 'Always' },
    { name: 'Budget guardrail', how: 'Code review rule + test: the commit path may call only the op log and in-memory state; anything else must be async. Alert on ack p99 &gt; 200 ms.', pros: ['Prevents regressions'], cons: ['Process overhead'], when: 'Always' },
  ],
  takeaway: 'Name the critical path and defend it: only what the ack promises may be on it.',
})}
${c.scenario({
  title: 'Slow authorization makes opens crawl',
  severity: 'medium',
  context: 'After migrating ACLs to a Zanzibar-style service, open p99 rises from 900 ms to 2.4 s. Deeply nested folder shares require multi-hop checks.',
  symptoms: ['Authz check p99 ~1.2 s for docs in deep folder trees', 'Cache hit rate low right after deploys'],
  rootCause: 'Uncached, deep relation-graph traversal on every open; the check is serial with routing and snapshot load.',
  impact: 'Open p99 SLO (1.5 s) violated.',
  solutions: [
    { name: 'Cache + zookies', how: 'Cache (user, doc) → role with a zookie (snapshot token) so cached checks are "at least as fresh as" the content version; precompute group membership (Leopard-style index).', pros: ['~1 ms checks'], cons: ['Memory; invalidation on ACL change'], when: 'Always' },
    { name: 'Parallelise the open', how: 'Start route lookup and snapshot load in parallel with authz; only <b>send</b> the content after authz succeeds.', pros: ['Hides authz latency'], cons: ['Wasted work for denied opens (rare)'], when: 'When authz p99 &gt; ~50 ms' },
  ],
  takeaway: 'On the read path, overlap independent steps and gate only the <i>response</i> on authorization.',
})}

<h2>Hard interview questions</h2>
${c.details('"Why not make the session servers stateless and keep the doc in Redis?"', '<p>Then every op is a read-modify-write on Redis with a CAS on the head rev, transforms happen in the client of Redis, and concurrent ops on one doc retry under contention. The in-memory owner does dedupe + transform + rev assignment in ~1 ms with no coordination. Statelessness is the wrong goal here; <b>recoverable</b> state (op log + snapshot + epoch) is the right one.</p>')}
${c.details('"How many network hops does a keystroke take and which are avoidable?"', '<p>Client → edge → owner → log (quorum, in parallel to replicas) → owner → edge → client, plus owner → edges → collaborators. At S1–S3 there is no edge (one hop fewer) but the OT boxes also hold sockets. You could co-locate edge and owner for docs with one editor (90 % of sessions) — a valid optimisation that trades blast-radius isolation for ~1 ms.</p>')}
${c.details('"Where would you put a cache, and what must never be cached?"', '<p>Cache: ACL checks (with zookies), metadata, recent snapshots, routes at edges (validated by epoch). Never cache the head of the doc outside its owner — a second copy that accepts reads is fine (viewer tier), but anything that accepts writes must be the owner.</p>')}
${c.details('"What is the blast radius of each component failing?"', '<p>Edge: its sockets reconnect elsewhere (seconds). Owner: its docs pause ≤ 10 s. Router: new cold opens stall; warm sessions continue. Op log: no acks anywhere in the region — clients buffer locally; the single most important dependency. Kafka/indexer: staleness only. Cells (S5) cap all of these to a fraction of users.</p>')}

${c.quiz([
  { q: 'Which component assigns the revision number for an op?', options: ['Edge gateway', 'The doc\'s session server (owner)', 'The op log store', 'The client'], answer: 1, explain: 'The owner is the single sequencer per doc; the store only enforces the fenced compare-and-set.' },
  { q: 'Which work may sit on the synchronous keystroke path?', options: ['Search indexing', 'Snapshot creation', 'Durable op write', 'Notifications'], answer: 2, explain: 'Only what the ack promises: dedupe, transform, durable write. The rest consumes the change stream.' },
  { q: 'Why separate edge gateways from session servers at S4?', options: ['Cheaper TLS certificates', 'Sockets scale with people, OT CPU with typing; deploys and failures stay isolated', 'To add caching', 'Required by WebSockets'], answer: 1, explain: '45 M mostly-idle sockets vs 15 M msgs/s of CPU work are different scaling units.' },
  { q: 'In-region, typical keystroke ack is closest to…', options: ['5 ms', '~50 ms', '~500 ms', '~2 s'], answer: 1, explain: '≈ 2 × ½ RTT (20 ms each) + a few 1 ms hops + ~8 ms quorum write.' },
  { q: 'A doc open is slow only for very large docs. The main lever is…', options: ['More session servers', 'Lazy-load / paginate the model and shrink snapshots', 'A bigger Kafka cluster', 'Disable the ACL cache'], answer: 1, explain: 'Transfer and parse grow linearly with snapshot size.' },
  { q: 'What stops a zombie owner (old epoch) from corrupting the doc?', options: ['Redis TTL', 'The epoch check inside the durable write', 'Clients ignore it', 'Kafka ordering'], answer: 1, explain: 'A lease can expire without the holder knowing; fencing must be enforced by the store.' },
  { q: 'Cold open of a viral doc by 200 K users. First fix?', options: ['Bigger GCS bucket', 'Single-flight the lease + snapshot load, then a viewer broadcast tier', 'Disable presence', 'Shorter lease TTL'], answer: 1, explain: 'Collapse the herd to one load, then keep viewers off the owner.' },
  { q: 'At S5, Alice is on another continent from the doc\'s home region. What does she feel when typing?', options: ['~150 ms lag on every character', 'Nothing — local echo; only her ack is slower', 'Edits are rejected', 'Her edits go to a local owner'], answer: 1, explain: 'Local echo is 0 ms; the WAN crossing adds to ack and collaborator visibility, not to her own typing.' },
])}

${c.takeaways([
  'Derive the architecture from two journeys: keystroke (ack &lt; 200 ms p99, collaborator &lt; 100 ms p50) and doc open (p50 &lt; 500 ms, p99 &lt; 1.5 s).',
  'One owner per doc (session server) sequences ops; a router with leases + epochs finds it; fencing makes ownership changes safe.',
  'In-region keystroke ≈ 50 ms: two half-RTTs, a few 1 ms hops and a ~8 ms quorum write. Local echo hides all of it from the typist.',
  'Only dedupe, transform and the durable write are synchronous; snapshots, search, notifications ride the change stream.',
  'Opens are cheap when the owner is warm; snapshots bound replay to ≤ 500 ops; size is the real enemy.',
  'S4 separates sockets (edge gateways) from OT CPU (session servers); S5 adds home regions and cells.',
  'Every component has a clear failure story: edge → reconnect, owner → ≤ 10 s failover, log → clients buffer, async → staleness only.',
])}`;
  }

  /* ------------------------------------------------------------------ */
  /* Lab 0: component explorer                                           */
  /* ------------------------------------------------------------------ */
  function wireMap(root) {
    const $ = (s) => root.querySelector(s);
    const svg = $('#ha-map-svg');
    const byId = Object.fromEntries(COMP.map((n) => [n.id, n]));
    let stage = 'S5', path = null, sel = null;
    function draw() {
      const si = STAGE_ORDER.indexOf(stage);
      const live = (n) => STAGE_ORDER.indexOf(n.stage) <= si;
      const onPath = (a, b) => path && PATHS[path].includes(a) && PATHS[path].includes(b);
      svg.innerHTML = EDGES.map(([a, b, k]) => {
        const A = byId[a], B = byId[b];
        if (!live(A) || !live(B)) return '';
        const hot = onPath(a, b) && (path !== 'async' ? k !== 'async' : k === 'async');
        const col = hot ? (path === 'write' ? '#fbbf24' : path === 'read' ? '#60a5fa' : '#22c55e') : k === 'async' ? '#166534' : '#334155';
        return `<line x1="${A.x}" y1="${A.y}" x2="${B.x}" y2="${B.y}" stroke="${col}" stroke-width="${hot ? 4 : 2}" ${k === 'async' ? 'stroke-dasharray="7 5"' : ''} opacity="${path && !hot ? 0.35 : 1}"/>`;
      }).join('');
      COMP.forEach((n) => {
        const el = $('#ha-x-node-' + n.id);
        el.classList.toggle('dim', !live(n) || (path && !PATHS[path].includes(n.id)));
        el.classList.toggle('hot', !!(path && PATHS[path].includes(n.id) && live(n)));
        el.classList.toggle('sel', sel === n.id);
      });
      root.querySelectorAll('[id^="ha-x-st-"]').forEach((b) => b.classList.toggle('sel', b.dataset.st === stage));
      ['write', 'read', 'async'].forEach((p) => $('#ha-x-path-' + p).classList.toggle('sel', path === p));
    }
    function info(id) {
      const n = byId[id];
      sel = id;
      const present = STAGE_ORDER.indexOf(n.stage) <= STAGE_ORDER.indexOf(stage);
      $('#ha-info').innerHTML = `<h4>${n.name} <span class="pill ${n.t === 'async' ? 'pill-db' : n.t === 'store' ? 'pill-miss' : 'pill-hit'}">${n.t === 'async' ? 'async' : n.t === 'store' ? 'storage' : n.t === 'core' ? 'core / stateful' : n.t}</span> <span class="small muted">introduced at ${n.stage}${present ? '' : ` — not present at ${stage}`}</span></h4>
        <p style="margin:4px 0 8px">${n.resp}</p>
        <div class="ha-kv"><div>State</div><div>${n.state}</div><div>Stores in</div><div>${n.store}</div><div>Scaling unit</div><div>${n.unit}</div><div>Partition key</div><div>${n.key}</div><div>Latency share</div><div>${n.lat}</div><div>When it fails</div><div>${n.fail}</div></div>`;
      draw();
    }
    COMP.forEach((n) => ($('#ha-x-node-' + n.id).onclick = () => info(n.id)));
    STAGE_ORDER.forEach((s) => ($('#ha-x-st-' + s).onclick = () => { stage = s; if (sel) info(sel); else draw(); }));
    ['write', 'read', 'async'].forEach((p) => ($('#ha-x-path-' + p).onclick = () => { path = path === p ? null : p; draw(); }));
    $('#ha-x-path-none').onclick = () => { path = null; draw(); };
    draw();
    info('session');
  }

  /* ------------------------------------------------------------------ */
  /* Shared journey player: pipeline + waterfall                         */
  /* ------------------------------------------------------------------ */
  function makePlayer(root, ctx, pfx) {
    const $ = (s) => root.querySelector(s);
    const pipe = $(`#${pfx}-pipe`), wf = $(`#${pfx}-wf`), note = $(`#${pfx}-note`);
    let lanes = [], hops = [], anim = null;
    const W = 900, LBL = 330, X0 = 340, X1 = 885, RH = 19, TOPW = 26;
    let scale = 1;
    const laneX = (id) => { const i = lanes.findIndex((l) => l[0] === id); return (W * (i + 0.5)) / lanes.length; };
    function drawPipe(active) {
      const bw = Math.min(140, W / lanes.length - 10);
      const act = new Set();
      (active || []).forEach((h) => { act.add(h.f); act.add(h.t); });
      let s = `<line x1="20" y1="66" x2="${W - 20}" y2="66" stroke="#1e293b" stroke-width="3"/>`;
      lanes.forEach(([id, name]) => {
        const x = laneX(id), on = act.has(id);
        s += `<line x1="${x}" y1="44" x2="${x}" y2="66" stroke="#334155"/>`;
        s += `<rect x="${x - bw / 2}" y="6" width="${bw}" height="38" rx="7" fill="${on ? '#1e3a8a' : '#0f172a'}" stroke="${on ? '#fbbf24' : '#334155'}" stroke-width="${on ? 2 : 1}"/>`;
        const words = name.split(' '), mid = Math.ceil(words.length / 2);
        const l1 = words.length > 2 ? words.slice(0, mid).join(' ') : name, l2 = words.length > 2 ? words.slice(mid).join(' ') : '';
        s += `<text x="${x}" y="${l2 ? 22 : 29}" text-anchor="middle" font-size="11" fill="#e2e8f0">${l1}</text>`;
        if (l2) s += `<text x="${x}" y="36" text-anchor="middle" font-size="11" fill="#e2e8f0">${l2}</text>`;
      });
      s += '<g id="' + pfx + '-dots"></g>';
      pipe.innerHTML = s;
    }
    function drawWf(targets, cursor, activeIdx) {
      const visible = hops.filter((h) => !h.more);
      const maxT = Math.max(...visible.map((h) => h.s + h.ms), ...targets.map((t) => t.ms)) * 1.08;
      scale = (X1 - X0) / maxT;
      const H = TOPW + hops.length * RH + 24;
      wf.setAttribute('viewBox', `0 0 ${W} ${H}`);
      let s = '';
      const step = maxT > 2000 ? 500 : maxT > 800 ? 200 : maxT > 300 ? 50 : maxT > 120 ? 20 : 10;
      for (let v = 0; v <= maxT; v += step) {
        const x = X0 + v * scale;
        s += `<line x1="${x}" y1="${TOPW - 6}" x2="${x}" y2="${H - 4}" stroke="#1e293b"/><text x="${x}" y="${TOPW - 10}" text-anchor="middle" font-size="10" fill="#64748b">${v}</text>`;
      }
      s += `<text x="${X0 - 8}" y="${TOPW - 10}" text-anchor="end" font-size="10" fill="#64748b">ms</text>`;
      hops.forEach((h, i) => {
        const y = TOPW + i * RH, on = activeIdx && activeIdx.has(i);
        const col = KCOL[h.k];
        s += `<text x="${LBL}" y="${y + 13}" text-anchor="end" font-size="11" fill="${on ? '#fbbf24' : h.async ? '#4ade80' : '#cbd5e1'}" font-weight="${on ? 700 : 400}">${h.n.length > 52 ? h.n.slice(0, 50) + '…' : h.n}</text>`;
        const x = X0 + h.s * scale, w = h.more ? X1 - x : Math.max(2, h.ms * scale);
        s += `<rect x="${x}" y="${y + 3}" width="${w}" height="${RH - 6}" rx="3" fill="${col}" fill-opacity="${h.async ? 0.15 : on ? 1 : 0.75}" stroke="${col}" ${h.async ? 'stroke-dasharray="4 3"' : ''}/>`;
        const lab = h.more ? '→ seconds later' : h.ms >= 1 ? Math.round(h.ms) + ' ms' : h.ms + ' ms';
        const lx = h.more ? X1 - 4 : x + w + 4;
        s += `<text x="${lx}" y="${y + 13}" font-size="10" fill="#94a3b8" text-anchor="${h.more || lx > X1 - 40 ? 'end' : 'start'}">${lab}</text>`;
      });
      targets.forEach((t) => {
        const x = X0 + t.ms * scale;
        s += `<line x1="${x}" y1="${TOPW - 4}" x2="${x}" y2="${H - 4}" stroke="${t.col}" stroke-width="2" stroke-dasharray="6 4"/><text x="${x - 3}" y="${H - 4}" text-anchor="end" font-size="10" fill="${t.col}" font-weight="700">${t.label}</text>`;
      });
      if (cursor != null) s += `<line x1="${X0 + cursor * scale}" y1="${TOPW - 4}" x2="${X0 + cursor * scale}" y2="${H - 4}" stroke="#fbbf24" stroke-width="2"/>`;
      wf.innerHTML = s;
    }
    let lastTargets = [];
    function set(newLanes, newHops, targets) {
      stop();
      lanes = newLanes; hops = newHops; lastTargets = targets;
      drawPipe(); drawWf(targets);
    }
    function stop() { if (anim) { clearInterval(anim); anim = null; } }
    function play() {
      stop();
      const starts = [...new Set(hops.map((h) => h.s))].sort((a, b) => a - b);
      const groups = starts.map((s) => hops.map((h, i) => [h, i]).filter(([h]) => h.s === s));
      let gi = 0, t0 = performance.now(), dur = 0;
      const begin = () => {
        const g = groups[gi];
        dur = Math.min(1700, 450 + Math.max(...g.map(([h]) => (h.more ? 40 : h.ms))) * 7);
        t0 = performance.now();
        drawPipe(g.map(([h]) => h));
        drawWf(lastTargets, g[0][0].s, new Set(g.map(([, i]) => i)));
        note.innerHTML = `<b>${g.map(([h]) => h.n).join(' · ')}</b> — ${g[0][0].note}`;
      };
      begin();
      anim = ctx.interval(() => {
        const g = groups[gi];
        const f = Math.min(1, (performance.now() - t0) / dur);
        const dots = pipe.querySelector('#' + pfx + '-dots');
        if (dots) dots.innerHTML = g.map(([h]) => {
          const x1 = laneX(h.f), x2 = laneX(h.t);
          const x = h.f === h.t ? x1 : x1 + (x2 - x1) * f;
          const r = h.f === h.t ? 6 + 4 * Math.sin(f * Math.PI) : 7;
          return `<circle cx="${x}" cy="66" r="${r}" fill="${KCOL[h.k]}" ${h.async ? 'fill-opacity="0.6"' : ''}/>`;
        }).join('');
        if (f >= 1) {
          gi++;
          if (gi >= groups.length) { stop(); drawPipe(); drawWf(lastTargets); return; }
          begin();
        }
      }, 30);
    }
    return { set, play, stop };
  }

  function verdictHtml(items) {
    return items.map((v) => `<div class="v ${v.ok === true ? 'ok' : v.ok === false ? 'bad' : ''}">${v.label}<br><b>${v.value}</b> <span class="small">${v.ok === true ? '✅' : v.ok === false ? '❌' : 'ℹ️'} ${v.target}</span></div>`).join('');
  }

  function wireSliders(root, ids, fmt, onChange) {
    ids.forEach((id) => {
      const el = root.querySelector('#' + id), out = root.querySelector('#' + id + '-v');
      const upd = () => { out.textContent = fmt(id, +el.value); };
      el.addEventListener('input', () => { upd(); onChange(); });
      upd();
    });
  }

  /* ------------------------------------------------------------------ */
  /* Lab 1: keystroke                                                    */
  /* ------------------------------------------------------------------ */
  function wireKeystroke(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const P = makePlayer(root, ctx, 'ha-k');
    let stage = 'S4';
    function params() {
      return { stage, batch: +$('#ha-k-batch').value, rtt: +$('#ha-k-rtt').value, q: +$('#ha-k-q').value, wan: +$('#ha-k-wan').value,
        far: $('#ha-k-far').checked, bobFar: $('#ha-k-bobfar').checked, rpo0: $('#ha-k-rpo0').checked };
    }
    function update() {
      const p = params(), r = keystroke(p);
      root.querySelectorAll('[id^="ha-k-st-"]').forEach((b) => b.classList.toggle('sel', b.dataset.st === stage));
      const ack = Math.round(r.ack), bob = Math.round(r.bob - 0);
      const targets = [{ ms: 100, label: 'collab p50 100', col: '#22c55e' }, { ms: 200, label: 'ack p99 200', col: '#f59e0b' }];
      if (r.far) targets.push({ ms: 300, label: 'x-continent p99 300', col: '#a78bfa' });
      P.set(KEY_LANES[stage], r.hops, targets);
      const items = [{ label: 'Alice sees her keystroke', value: '0 ms', ok: true, target: 'local echo' }];
      if (p.far) items.push({ label: 'Ack (typical / est. p99)', value: `${ack} / ${2 * ack} ms`, ok: null, target: 'cross-region: in-region target n/a' });
      else items.push({ label: 'Ack (typical / est. p99)', value: `${ack} / ${2 * ack} ms`, ok: 2 * ack < 200, target: 'p99 < 200 ms' });
      if (r.far) items.push({ label: 'Bob sees it (typical / est. p99)', value: `${bob} / ${2 * bob} ms`, ok: 2 * bob < 300, target: 'p99 < 300 ms x-continent' });
      else items.push({ label: 'Bob sees it (typical)', value: `${bob} ms`, ok: bob < 100, target: 'p50 < 100 ms' });
      const store = r.hops.filter((h) => h.k === 'store').reduce((s, h) => s + h.ms, 0);
      const net = r.hops.filter((h) => h.k === 'net' && h.path !== 'bcast').reduce((s, h) => s + h.ms, 0);
      items.push({ label: 'Ack budget split', value: `net ${Math.round((net / ack) * 100)}% · store ${Math.round((store / ack) * 100)}%`, ok: null, target: 'where the time goes' });
      $('#ha-k-verdict').innerHTML = verdictHtml(items);
    }
    wireSliders(root, ['ha-k-batch', 'ha-k-rtt', 'ha-k-q', 'ha-k-wan'], (id, v) => v + ' ms', update);
    ['#ha-k-far', '#ha-k-bobfar', '#ha-k-rpo0'].forEach((s) => $(s).addEventListener('change', update));
    ['S1', 'S2', 'S4', 'S5'].forEach((s) => ($('#ha-k-st-' + s).onclick = () => { stage = s; update(); P.play(); }));
    $('#ha-k-play').onclick = () => { update(); P.play(); };
    update();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 2: doc open                                                     */
  /* ------------------------------------------------------------------ */
  function wireOpen(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const P = makePlayer(root, ctx, 'ha-o');
    function update() {
      const p = { cold: $('#ha-o-cold').checked, tls: $('#ha-o-tls').checked, mc: $('#ha-o-mc').checked, ac: $('#ha-o-ac').checked,
        sc: $('#ha-o-sc').checked, par: $('#ha-o-par').checked, size: +$('#ha-o-size').value, tail: +$('#ha-o-tail').value, rtt: +$('#ha-o-rtt').value };
      const r = docOpen(p);
      const lanes = OPEN_LANES.filter(([id]) => r.hops.some((h) => h.f === id || h.t === id));
      P.set(lanes, r.hops, [{ ms: 500, label: 'p50 500', col: '#22c55e' }, { ms: 1500, label: 'p99 1.5 s', col: '#f59e0b' }]);
      const T = Math.round(r.total);
      const big = r.hops.reduce((a, h) => (h.ms > a.ms ? h : a), r.hops[0]);
      $('#ha-o-verdict').innerHTML = verdictHtml([
        { label: 'Open (typical)', value: sim.fmtMs ? sim.fmtMs(T) : T + ' ms', ok: T < 500, target: 'p50 < 500 ms' },
        { label: 'Est. p99 (2×)', value: sim.fmtMs ? sim.fmtMs(2 * T) : 2 * T + ' ms', ok: 2 * T < 1500, target: 'p99 < 1.5 s' },
        { label: 'Biggest hop', value: `${Math.round(big.ms)} ms`, ok: null, target: big.n.replace(/\(.*\)/, '').trim() },
        { label: 'Owner', value: p.cold ? 'cold: lease + load' : 'warm: from memory', ok: null, target: p.cold ? 'single-flight this!' : 'most opens at scale' },
      ]);
    }
    wireSliders(root, ['ha-o-size', 'ha-o-tail', 'ha-o-rtt'], (id, v) => (id === 'ha-o-size' ? (v >= 1000 ? (v / 1000).toFixed(1) + ' MB' : v + ' KB') : id === 'ha-o-tail' ? v + ' ops' : v + ' ms'), update);
    ['#ha-o-cold', '#ha-o-tls', '#ha-o-mc', '#ha-o-ac', '#ha-o-sc', '#ha-o-par'].forEach((s) => $(s).addEventListener('change', update));
    $('#ha-o-play').onclick = () => { update(); P.play(); };
    update();
  }

  /* ------------------------------------------------------------------ */
  CA.register({
    id: 'high-level-architecture',
    section: 'framing',
    order: 30,
    title: 'High-Level Architecture',
    level: 'Advanced',
    minutes: 45,
    labs: 3,
    tags: ['architecture', 'latency budget', 'write path', 'read path', 'edge gateway', 'session server', 'change stream'],
    summary: 'The components of Google Docs derived from two journeys — the life of a keystroke (ack < 200 ms p99) and the life of a doc open (p50 < 500 ms) — with a latency budget per hop, the sync/async boundary, and how the diagram grows S0 → S5.',
    render(root, ctx) {
      root.classList.add('m-high-level-architecture');
      root.innerHTML = STYLE + htmlIntro() + htmlMap() + htmlPaths() + htmlKeystroke() + htmlOpen() + htmlEvolution() + htmlEnd();
      wireMap(root);
      wireKeystroke(root, ctx);
      wireOpen(root, ctx);
    },
  });
})();
