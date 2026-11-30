/* Whiteboard HLD — interactive high-level diagrams for every scaling stage S0–S5 of a Google-Docs-like system,
   the final interview HLD and five deep-dive boards. One SVG engine (fixed grid, NEW/CHANGED diff badges, 🔥 hot
   spots, sync/async/stream/repl edges, animated request flows, drawing coach, SVG export, recall drill) plus a
   "🗄️ Database at this stage" panel (table cards with keys, diff vs previous stage, sizes and key queries). */
(function () {
  const { c } = CA;
  const L = (id, t) => `<a href="#/${id}">${t || id}</a>`;

  /* ------------------------------------------------------------------ */
  /* Component encyclopedia (by node id; diagrams may override with o.i) */
  /* ------------------------------------------------------------------ */
  const INFO = {
    alice: { what: 'Alice\'s browser tab: the editor model, a Jupiter OT client (one op in flight + a buffer), local echo and one socket.', why: 'The client is half of the protocol: it applies ops locally at 0 ms, keeps at most one op unacked, and transforms incoming ops against its pending ones.', num: '~1–1.5 op msgs/s while active (batched every 100–200 ms), peak ~3/s; ~120 B per stored op.', fail: 'Laptop sleeps / Wi-Fi drops → reconnect with the last acked rev and resend pending ops with the same (client_id, client_seq).', say: 'Clients apply edits locally first and send small ops, never the whole document.' },
    bob: { what: 'Bob\'s tab: a second editor of the same doc, with his own pending op.', why: 'Two concurrent editors are the whole problem: their ops are based on the same revision and must be transformed into one order.', num: 'p99 doc has ≤ 5 concurrent editors; hard cap ~100 editors per doc.', fail: 'If Bob\'s op is based on an old rev, the server transforms it against everything committed since.', say: 'Bob is the concurrent editor — his op and Alice\'s op race for the same revision.' },
    viewers: { what: 'Viewers of a hot doc (all-hands notes, a viral public doc): thousands of read-only sockets.', why: 'Viewers only receive. Separating them from editors keeps fan-out off the OT owner\'s critical path.', num: '10K viewers × ~3 op batches/s ⇒ 30K msgs/s for ONE doc.', fail: 'Slow viewers build queues → bounded buffers; on overflow drop the viewer to a snapshot catch-up.', say: 'Viewers beyond 100 editors join read-only and are served by a fan-out tier.' },
    lb: { what: 'L7 load balancer, WebSocket-aware: TLS, health checks; REST → API tier, sockets → the server that owns the doc.', why: 'Sockets must reach the doc owner (or be forwarded to it) — routing is by doc_id, not round-robin.', num: '~20K editors + viewers ⇒ ~50K sockets at S2; millions at S4 behind anycast.', fail: 'Idle timeouts silently kill quiet sockets → app heartbeats every ~25 s.', say: 'An L7 balancer: REST round-robin to the API tier, WebSockets routed by doc to the owning server.' },
    gw: { what: 'Edge / connection gateways: terminate TLS + WebSocket, authenticate, hold ~500K–1M sockets each and forward op messages to the doc\'s session server via doc_routes.', why: 'Connections ≠ compute. Socket count scales with users; OT CPU scales with active docs. Split them so an owner move doesn\'t drop sockets and a reconnect storm doesn\'t hit the OT engines.', num: '3 M concurrent editors + viewers ≈ 6–10 M sockets ⇒ ~10–20 gateways at 500K–1M (+N+1).', fail: 'A gateway dies → 500K reconnects: jittered backoff, handshake caps, resume tokens.', say: 'Gateways hold the sockets; doc session servers only do OT — connections are not compute.' },
    fanout: { what: 'Broadcast / fan-out tier: gets each committed op batch once and multicasts it to every gateway with subscribers of that doc.', why: 'The owner sends one message per gateway, not one per viewer — and slow viewers can\'t slow the owner.', num: 'Hot doc: 10K viewers spread over ~20 gateways ⇒ owner sends ~20 msgs per batch instead of 10K.', fail: 'Slow consumer → bounded per-socket queue; overflow ⇒ drop, client re-opens from a snapshot.', say: 'A fan-out tier turns one committed batch into per-gateway multicasts for viewer-heavy docs.' },
    api: { what: 'Stateless API tier: create, list ("Recent", "Shared with me"), metadata, share, comments, export jobs, signed upload URLs.', why: 'Everything request/response that is not on the keystroke path; scales on QPS behind the LB.', num: '~3K doc opens/s at S2, ~300K/s at S4 (metadata + ACL + routing per open).', fail: 'Read-your-writes: "I just shared it, why isn\'t it listed?" → read the primary for that user for a few seconds.', say: 'A stateless API tier for everything that is not a keystroke: list, share, metadata.' },
    collab: { what: 'Collab server: holds sockets for its docs and an in-memory OT engine per open doc; assigns gap-free revisions, commits, acks and broadcasts.', why: 'A single sequencer per doc makes OT simple (Jupiter): the server picks one total order.', num: '1 doc in RAM ≈ 100 KB model + recent ops; thousands of docs per server.', fail: 'Two servers believing they own the same doc ⇒ forked history — prevented by leases + epoch fencing.', say: 'Exactly one server owns a doc at a time and assigns its revisions.' },
    coord: { what: 'Redis: owner leases doc:owner:{doc_id} (SET NX PX 10000, renewed every 3 s), presence hashes and session routing.', why: 'Who owns doc d1 right now? needs one fast answer; presence is ephemeral and high-churn.', num: '~15K open docs ⇒ 15K lease keys renewed every 3 s ≈ 5K ops/s; presence ≤ 10 updates/s/user.', fail: 'A lease alone is not safety: a GC-paused owner can wake up after expiry — the epoch fence in the DB is what stops it.', say: 'Redis holds the owner lease; the epoch that comes with it is checked on every op write.' },
    authz: { what: 'Zanzibar-style authorization service: relation tuples (doc:d1#editor@user:42, doc:d1#parent@folder:f9), Check / Expand / Write, a check cache and zookies.', why: 'Sharing has inheritance (folders, groups, domains, link sharing). One service, one answer, consistent with the share the user just made.', num: 'Every open + every socket join + periodic re-checks ⇒ 10⁵–10⁶ checks/s at S4, > 95 % served from cache.', fail: 'New-enemy problem: a check served from a stale cache after a revoke → zookies (snapshot tokens) bound staleness.', say: 'ACL checks go to a Zanzibar-style service with relation tuples and zookies.' },
    pg: { what: 'Postgres: the source of truth for docs, ops, snapshots and ACLs at the early stages.', why: 'Transactions make the op commit + head_rev bump atomic; one box is plenty early on.', num: 'One primary ≈ 10–20K small inserts/s; the op log is what outgrows it.', fail: 'Op-log volume and index/vacuum churn on one primary; big JSONB snapshots bloat TOAST.', say: 'Postgres is the source of truth; the op log is what will outgrow it first.' },
    oplog: { what: 'Bigtable table doc_ops: row key {doc_id}#{rev zero-padded to 20}, family o (author, client_id, client_seq, op, ts) + a {doc_id}#head row (head_rev, owner_epoch).', why: 'Append-only, keyed by (doc, rev): range scans for "tail after snapshot", horizontal scale for 400K–15M writes/s.', num: 'S3: 400K op msgs/s peak ⇒ ~1.5 TB/day; S4: ~15 TB/day (hot 30 days ≈ 450 TB).', fail: 'Lexicographic row keys: unpadded revs sort 10 < 9; hot tablets for hot docs — fine since one doc ≤ a few hundred ops/s.', say: 'The op log moves to a wide-column store keyed doc_id#rev; the head row is the fencing point via CheckAndMutate.' },
    gcs: { what: 'Object storage: WAL backups, images (blobs), snapshots gs://snapshots/{doc_id}/{rev}.pb.zst, later compacted history chunks.', why: 'Big immutable bytes don\'t belong in a database row.', num: '~100 KB per snapshot; 500 M docs ⇒ ~50 TB of latest snapshots at S3.', fail: 'Read latency 20–50 ms ⇒ cache recent snapshots; never read-modify-write an object.', say: 'Snapshots and images live in object storage; the DB keeps only pointer rows.' },
    workers: { what: 'Async workers: snapshotter/compactor (every 500 ops or 60 s idle), tiering (ops > 30 d → history chunks), thumbnails, exports, notifications.', why: 'Keep everything that is not "commit this op" off the session server.', num: 'Snapshot rate ≈ op rate / 500 ⇒ ~800/s at S3.', fail: 'Compaction that deletes ops before the snapshot is durable = data loss — order matters.', say: 'Workers off the change stream build snapshots, compact history, index and notify.' },
    userdocs: { what: 'user_docs index: (user_id, doc_id, role, title, owner_name, last_opened_at), sharded by user_id; fed async from the change stream.', why: '"Recent" and "Shared with me" are per-user queries; docs are sharded by doc_id, so without this index every list is a 64-shard scatter-gather.', num: '~100 docs per user ⇒ 2 B rows at S3, 20 B at S4.', fail: 'Lag of seconds: a just-shared doc appears a moment later — say so explicitly.', say: 'A second index keyed by user_id serves the doc list without a scatter-gather.' },
    kafka: { what: 'Kafka change stream: doc-changes (key doc_id), acl-changes, comment-events, notifications — fed by the outbox and the op-log change stream.', why: 'Decouples search, notifications, thumbnails, user_docs and audit from the commit path; replayable.', num: 'Debounced doc-changed events ~40K/s at S3; per-key order by doc_id.', fail: 'Consumers lag silently → alert on lag in seconds; consumers must be idempotent.', say: 'Everything downstream hangs off a change stream via the outbox — never a dual write.' },
    search: { what: 'Elasticsearch index docs: doc_id, title, body, acl_principals[], owner, updated_at; re-indexed ~30 s after a doc changes.', why: 'Full-text search over docs you can access, filtered by principals.', num: '500 M docs × ~30 KB text ⇒ ~15 TB indexed at S3.', fail: 'ACL changes must reach the index fast or search leaks titles → acl-changes is a high-priority topic.', say: 'Search is a debounced consumer of the change stream with ACL principals denormalized.' },
    replicas: { what: 'Two async Postgres read replicas.', why: 'Offload list/metadata reads from the primary that also absorbs every op commit.', num: 'Lag normally < 100 ms; seconds under vacuum or load.', fail: 'Never read ACLs or head_rev from a replica — revocations and revisions must be fresh.', say: 'Read replicas take the list and metadata reads; ACL checks stay on the primary.' },
  };

  const N = (id, x, y, kind, label, sub, o) => Object.assign({ id, x, y, kind, label, sub: sub || '', w: 172, h: 56 }, o || {});
  const E = (f, t, kind, label, o) => Object.assign({ f, t, kind: kind || 'sync', label: label || '' }, o || {});

  /* One fixed grid for S0–S4 and the ⭐ HLD: a box never moves between stages, so the diff is what you add. */
  const G = {
    alice: [95, 170], bob: [95, 330], viewers: [95, 560],
    lb: [340, 170], gw: [340, 430], fanout: [340, 640],
    api: [610, 80], collab: [610, 260], coord: [610, 440],
    authz: [890, 80], pg: [890, 220], oplog: [890, 380], gcs: [890, 540], workers: [890, 690],
    userdocs: [1165, 200], replicas: [1165, 200], kafka: [1165, 380], search: [1165, 560],
  };
  const at = (id, kind, label, sub, o) => N(id, G[id][0], G[id][1], kind, label, sub, Object.assign(kind === 'client' ? { w: 150 } : {}, o || {}));
  const D = {};

  /* ---------------- S0 — one server, "Save" button ---------------- */
  D.s0 = {
    group: 'stage', title: 'S0 — One server, "Save" button', short: 'S0 · 50 DAU', W: 1260, H: 420, prev: null,
    nodes: [
      at('alice', 'client', 'Alice (browser)', 'edits a local copy'),
      at('bob', 'client', 'Bob (browser)', 'edits his own copy'),
      at('collab', 'svc', 'Web app (1 VM)', 'GET / PUT /docs/:id', { i: { what: 'One process serving the editor page and a REST API; Postgres runs on the same VM.', why: 'Simplest thing that works for 50 daily users.', num: '~2 saves/s × ~30 KB whole-doc PUTs ≈ 60 KB/s — trivially small.', fail: 'Two people editing ⇒ the later PUT overwrites the earlier one, silently.', say: 'At S0 the browser PUTs the whole document and the server overwrites the row.' } }),
      at('pg', 'data', 'Postgres (same VM)', 'users · documents', { i: { what: 'Postgres with one table that matters: documents(content TEXT) overwritten on every save.', why: 'Zero ops overhead; backups via nightly pg_dump.', num: '1 K docs × 30 KB ≈ 30 MB.', fail: 'Last-writer-wins on content: concurrent edits clobber each other.', say: 'One documents row per doc, content overwritten on save — last writer wins.' } }),
    ],
    edges: [E('alice', 'collab', 'sync', 'PUT whole doc', { lt: 0.42 }), E('bob', 'collab', 'sync', 'PUT whole doc', { lt: 0.42 }), E('collab', 'pg', 'sync', 'UPDATE content')],
    hot: { pg: 'LWW clobber' },
    order: ['alice', 'collab', 'pg', 'bob'],
    flows: [
      { name: 'Save — last writer wins (clobber)', steps: [
        ['alice', 'collab', 'Alice GET /docs/7 → content @ version 3 (≈30 KB)', 'documents'],
        ['bob', 'collab', 'Bob GET /docs/7 → the same version 3', 'documents'],
        ['alice', 'collab', 'Alice writes a new paragraph; autosave PUTs the WHOLE doc'],
        ['collab', 'pg', 'UPDATE documents SET content=$alice, version=4 WHERE id=7 → saved', 'documents'],
        ['bob', 'collab', 'Bob fixes a typo in his stale copy; autosave PUTs his whole doc'],
        ['collab', 'pg', 'UPDATE … SET content=$bob, version=5 → Alice\'s paragraph is silently GONE', 'documents'],
        ['collab', 'alice', 'With "AND version=3" Bob would get a "reload" error instead — safer, still not collaboration'],
      ] },
      { name: 'Open doc', steps: [
        ['alice', 'collab', 'GET /docs/7'],
        ['collab', 'pg', 'SELECT title, content, version FROM documents WHERE id=7', 'documents'],
        ['collab', 'alice', 'the whole 30 KB document in one response'],
      ] },
      { name: 'List my docs', steps: [
        ['alice', 'collab', 'GET /docs?owner=me'],
        ['collab', 'pg', 'SELECT id,title FROM documents WHERE owner_id=$me ORDER BY updated_at DESC LIMIT 50 (index documents_owner_recent)', 'documents'],
      ] },
    ],
    notes: {
      traffic: '100 MAU / 50 DAU · 10 concurrent editors · ~2 saves/s · 1 K docs',
      say: ['One VM: web app + Postgres. The client sends the <b>whole document</b> on save.', '<code>UPDATE documents SET content=…</code> is <b>last-writer-wins</b>: concurrent edits silently clobber.', 'An optimistic <code>version</code> check turns clobbering into "someone else edited — reload". Safer, but still not collaboration.', 'Load is irrelevant here; the <i>data model</i> is what breaks.'],
      numbers: ['~2 saves/s × 30 KB ≈ 60 KB/s', '1 K docs ≈ 30 MB'],
      breaks: 'Collaboration itself: two editors can\'t work at once. The fix is not more servers — it is sending <b>operations</b> instead of documents and having a server order them.',
      cost: '≈ $50/month',
    },
  };

  /* ---------------- S1 — real-time collab on one box ---------------- */
  D.s1 = {
    group: 'stage', title: 'S1 — Real-time collab on one box', short: 'S1 · 3K DAU', W: 1260, H: 620, prev: 's0',
    nodes: [
      at('alice', 'client', 'Alice (browser)', 'OT client · local echo'),
      at('bob', 'client', 'Bob (browser)', 'OT client · local echo'),
      at('collab', 'svc', 'App server + OT', 'WebSockets · OT per open doc', { i: { what: 'One app server holding every WebSocket plus an in-memory Jupiter OT engine per open doc; it assigns gap-free revisions and commits each op before acking.', why: 'Real-time needs one sequencer per doc: the server picks the total order, clients transform their pending ops against what they missed.', num: '500 concurrent editors, ~1K op msgs/s peak, a few hundred docs in RAM (~100 KB each).', fail: 'SPOF: a deploy or crash disconnects everyone; CPU, memory and sockets all on one box.', say: 'One server holds the sockets and an OT engine per open doc; it is the sequencer that assigns revisions.' } }),
      at('pg', 'data', 'Postgres primary', 'op log · snapshots · ACL', { i: { what: 'Postgres with an append-only doc_operations log, periodic doc_snapshots and doc_acl.', why: 'Commit = INSERT op + bump head_rev in one transaction ⇒ an acknowledged op is durable.', num: '~1K inserts/s peak; ~30 M op rows/day ≈ 3.6 GB/day.', fail: 'Op log grows forever; snapshots are what keep doc opens fast.', say: 'Postgres stores an append-only op log plus a snapshot every 500 ops.' } }),
      at('gcs', 'store', 'Backups (WAL archive)', 'object storage · PITR'),
    ],
    edges: [E('alice', 'collab', 'stream', 'WebSocket ops', { bi: true, lt: 0.42 }), E('bob', 'collab', 'stream', 'WebSocket ops', { bi: true, lt: 0.42 }), E('collab', 'pg', 'sync', 'txn: op + head_rev'), E('pg', 'gcs', 'repl', 'WAL ship')],
    hot: { collab: 'SPOF · 1 box' },
    order: ['alice', 'bob', 'collab', 'pg', 'gcs'],
    flows: [],
    notes: {
      traffic: '10 K MAU / 3 K DAU · 500 concurrent editors · 1 K op msgs/s · 50 opens/s · 100 K docs',
      say: ['Clients send <b>operations</b> over a <b>WebSocket</b>, applied locally first (0 ms echo).', 'The server runs a <b>Jupiter OT engine per open doc</b>: it assigns <code>rev</code> (gap-free), transforms late ops, acks after commit, broadcasts.', 'Postgres: append-only <b>op log</b> + <b>snapshot</b> every 500 ops or 60 s idle; open = snapshot + tail.', 'Idempotent retries: <code>UNIQUE(doc_id, client_id, client_seq)</code>.'],
      numbers: ['1K ops/s × 0.35 × 86,400 × 120 B ≈ 3.6 GB/day', '≈ 30 M op rows/day', 'Snapshot every 500 ops ⇒ tail ≤ 500 ops on open'],
      breaks: 'A single box is a SPOF and caps CPU, memory and sockets; every deploy disconnects everyone. Next: many collab servers — and the hard question "who owns doc d1?".',
      cost: '≈ $500/month',
    },
  };
  D.s1.flows = [
    { name: 'Type a character', steps: [
      ['alice', 'collab', 'Alice types "x": shown at 0 ms; op {base_rev:1041, client_id:"tabA", client_seq:88, op:[{r:120},{i:"x"}]}'],
      ['collab', 'pg', 'OT engine transforms it vs revs 1042–1043 it already has → becomes rev 1044; BEGIN; INSERT INTO doc_operations …; UPDATE documents SET head_rev=1044 WHERE id=d1 AND head_rev=1043; COMMIT', 'doc_operations,documents'],
      ['collab', 'alice', 'ack {client_seq:88, rev:1044} — only after COMMIT is durable'],
      ['collab', 'bob', 'broadcast rev 1044 (transformed); Bob transforms it against his own pending op and applies it'],
    ] },
    { name: 'Open doc', steps: [
      ['alice', 'collab', 'WS open {doc_id:d1}'],
      ['collab', 'pg', 'can Alice see it? SELECT role FROM doc_acl WHERE doc_id=d1 AND principal …', 'doc_acl'],
      ['collab', 'pg', 'latest snapshot: SELECT rev, content FROM doc_snapshots WHERE doc_id=d1 ORDER BY rev DESC LIMIT 1 → rev 1000', 'doc_snapshots'],
      ['collab', 'pg', 'tail: SELECT rev, op FROM doc_operations WHERE doc_id=d1 AND rev > 1000 ORDER BY rev (≤ 500 rows)', 'doc_operations'],
      ['collab', 'alice', 'snapshot@1000 + 44 ops ⇒ Alice is at rev 1044 and joins the live stream'],
    ] },
    { name: 'Share doc', steps: [
      ['alice', 'collab', 'POST /docs/d1/share {email:"bob@x.com", role:"editor"}'],
      ['collab', 'pg', 'INSERT INTO doc_acl VALUES (d1,\'user\',\'bob\',\'editor\') ON CONFLICT … DO UPDATE SET role=EXCLUDED.role', 'doc_acl'],
      ['collab', 'bob', 'if Bob has the doc open as a viewer: push "role changed" → editor UI unlocks'],
    ] },
    { name: 'Snapshot (every 500 ops)', steps: [
      ['collab', 'pg', 'INSERT INTO doc_snapshots(doc_id, rev, content) VALUES (d1, 1500, $model); UPDATE documents SET snapshot_rev=1500', 'doc_snapshots,documents'],
      ['pg', 'gcs', 'all of it is WAL, archived continuously (point-in-time restore)'],
    ] },
  ];

  /* ---------------- S2 — many collab servers, one owner per doc ---------------- */
  const LEASE_I = { what: 'Redis: owner lease doc:owner:{doc_id} = "collab-3|epoch=42" (SET NX PX 10000, renewed every 3 s), presence:{doc_id} hashes (TTL 30 s), session:{sid} routing.', why: 'Many collab servers ⇒ exactly one must own each doc. Consistent hashing proposes the owner; the lease makes it exclusive for 10 s.', num: '~15K open docs ⇒ ~5K lease renewals/s; presence ≤ 10 updates/s/user.', fail: 'Leases expire by wall-clock; a paused owner can still write after expiry ⇒ the owner_epoch fence in Postgres is the real safety.', say: 'Redis holds owner leases and presence; every lease comes with an epoch that fences writes.' };
  D.s2 = {
    group: 'stage', title: 'S2 — Many collab servers, one owner per doc', short: 'S2 · 200K DAU', W: 1260, H: 620, prev: 's1',
    nodes: [
      at('alice', 'client', 'Alice (browser)', 'OT client · reconnects'),
      at('bob', 'client', 'Bob (browser)', 'OT client · reconnects'),
      at('lb', 'edge', 'L7 LB (WS-aware)', 'REST ↔ API · WS ↔ owner'),
      at('api', 'svc', 'API tier ×N', 'list · metadata · share'),
      at('collab', 'svc', 'Collab servers ×8', 'hash ring · owner lease', { i: { what: 'N=8 collab servers. Each doc is owned by exactly one: consistent hashing picks the candidate, a Redis lease (TTL 10 s) makes it exclusive, and the lease\'s owner_epoch fences every op write.', why: 'Spread sockets and OT CPU while keeping one sequencer per doc.', num: '20K concurrent editors ⇒ ~2.5K per server; 30K op msgs/s total ⇒ ~4K/s per server.', fail: 'Split brain during a GC pause or partition ⇒ two writers; the epoch check (0 rows updated) stops the stale one.', say: 'Many collab servers, but exactly one owner per doc — lease plus epoch fencing.' } }),
      at('coord', 'cache', 'Redis', 'leases · presence · sessions', { i: LEASE_I }),
      at('pg', 'data', 'Postgres primary', 'op log ×16 partitions', { i: { what: 'Postgres primary: documents (+owner_epoch), doc_operations PARTITION BY HASH(doc_id) ×16, snapshots, ACL, comments, revisions, blobs, recent list.', why: 'Still one transactional store; partitioning keeps indexes and vacuum per partition manageable.', num: '30K op inserts/s peak, ~110 GB/day ⇒ ~3 TB/month of op rows.', fail: 'Write volume + table size on one primary; autovacuum can\'t keep up; snapshots (~2 TB of TOAST) bloat.', say: 'Postgres is still the truth, but the op log is now 30K inserts/s — it is the next thing to move.' } }),
      at('replicas', 'data', 'Read replicas ×2', 'async · list/metadata'),
      at('gcs', 'store', 'Object storage', 'images · WAL backups'),
    ],
    edges: [
      E('alice', 'lb', 'stream', 'HTTPS + WSS', { bi: true }), E('bob', 'lb', 'stream', 'HTTPS + WSS', { bi: true }),
      E('lb', 'api', 'sync', 'REST'), E('lb', 'collab', 'stream', 'WS → owner of doc', { bi: true }),
      E('collab', 'coord', 'sync', 'lease · presence'), E('collab', 'pg', 'sync', 'fenced commit', { lt: 0.5 }),
      E('api', 'pg', 'sync', 'ACL · writes', { lt: 0.3 }), E('api', 'replicas', 'sync', 'list reads', { lt: 0.72 }),
      E('pg', 'replicas', 'repl', 'async'), E('pg', 'gcs', 'repl', 'WAL / backups', { lt: 0.75 }),
    ],
    hot: { pg: '110 GB/day', coord: 'lease ≠ safety' },
    order: ['alice', 'bob', 'lb', 'api', 'collab', 'coord', 'pg', 'replicas', 'gcs'],
    flows: [],
    notes: {
      traffic: '1 M MAU / 200 K DAU · 20 K concurrent editors · 30 K op msgs/s · 3 K opens/s · 20 M docs',
      say: ['L7 LB (WebSocket-aware) → stateless <b>API tier</b> + a <b>collab tier</b> of 8 servers.', '<b>Exactly one collab server owns a doc</b>: consistent hashing + an <b>owner lease</b> in Redis (TTL 10 s) + a monotonically increasing <b>owner epoch</b> = fencing token.', 'Every op commit is fenced: <code>… WHERE head_rev=$rev-1 AND owner_epoch=$myEpoch</code> — 0 rows ⇒ I am no longer the owner.', 'Postgres primary + 2 read replicas; images in object storage; Redis also holds presence.'],
      numbers: ['30K ops/s ⇒ ~110 GB/day of op log', '20K editors ÷ 8 servers ≈ 2.5K each', 'Lease 10 s, renew every 3 s'],
      breaks: 'One Postgres primary absorbing 30K op inserts/s and ~110 GB/day: vacuum, index size and snapshot bloat; "my docs" lists join big tables. Next: split storage by access pattern.',
      cost: '≈ $15–30K/month',
    },
  };
  const s2Type = { name: 'Type a character', steps: [
    ['alice', 'lb', 'op {base_rev:1041, client_id, client_seq:88} over WSS'],
    ['lb', 'collab', 'route by doc_id → collab-3, the current owner (hash ring + lease)'],
    ['collab', 'pg', 'BEGIN; INSERT op rev 1044; UPDATE documents SET head_rev=1044 WHERE id=d1 AND head_rev=1043 AND owner_epoch=42; COMMIT', 'doc_operations,documents'],
    ['collab', 'coord', 'HSET presence:d1 tabA {cursor:121} — coalesced, ephemeral, never in the op log', 'presence'],
    ['collab', 'lb', 'ack to Alice (after COMMIT) + broadcast rev 1044 to the doc\'s other sockets'],
    ['lb', 'bob', 'Bob receives rev 1044 and transforms it against his pending op'],
  ] };
  const s2Open = { name: 'Open doc', steps: [
    ['alice', 'lb', 'GET /docs/d1'],
    ['lb', 'api', 'any stateless API node'],
    ['api', 'pg', 'ACL check on the PRIMARY (a revoke must be seen at once) + UPSERT user_recent_docs', 'doc_acl,user_recent_docs'],
    ['alice', 'lb', 'WS join {doc:d1}'],
    ['lb', 'collab', 'socket lands on the owner collab-3'],
    ['collab', 'pg', 'doc not in RAM: latest snapshot + tail ops (≤ 500)', 'doc_snapshots,doc_operations'],
    ['collab', 'lb', 'snapshot + tail, then live ops — p50 < 500 ms'],
  ] };
  const s2Share = { name: 'Share doc', steps: [
    ['alice', 'lb', 'POST /docs/d1/share {bob, editor}'],
    ['lb', 'api', 'stateless API'],
    ['api', 'pg', 'INSERT INTO doc_acl … (primary)', 'doc_acl'],
    ['api', 'collab', 'tell the owner "ACL changed for d1" → re-check live sessions (revocation)'],
  ] };
  const s2Fail = { name: 'Owner failover', steps: [
    ['collab', 'coord', 'collab-3 crashes (or GC-pauses) and stops renewing doc:owner:d1', 'owner'],
    ['coord', 'collab', 'after ≤ 10 s the key expires; collab-5 (next on the ring): SET doc:owner:d1 "collab-5" NX PX 10000', 'owner'],
    ['collab', 'pg', 'UPDATE documents SET owner_epoch=owner_epoch+1 WHERE id=d1 RETURNING owner_epoch → 43 (epoch 42 is now fenced)', 'documents'],
    ['collab', 'pg', 'load snapshot + tail → head_rev 1044', 'doc_snapshots,doc_operations'],
    ['lb', 'collab', 'clients reconnect with jitter, send last acked rev + resend unacked ops (same client_seq ⇒ UNIQUE dedupes)', 'doc_operations'],
    ['collab', 'pg', 'zombie collab-3 wakes up, commits with owner_epoch=42 → 0 rows ⇒ it drops the doc. No fork.', 'documents'],
  ] };
  D.s2.flows = [s2Type, s2Open, s2Share, s2Fail];

  /* ---------------- S3 — split storage by shape ---------------- */
  const SQL3_I = { what: 'Sharded SQL (Vitess / Citus), 64 shards by doc_id: documents, doc_acl, comments, doc_revisions, blobs, snapshots (pointer rows), outbox.', why: 'Metadata is relational and needs transactions per doc — shard by doc_id so every per-doc transaction is single-shard.', num: '500 M docs × ~300 B ≈ 150 GB of documents rows ⇒ ~2.3 GB per shard; plenty of headroom.', fail: 'Queries not keyed by doc_id (a user\'s doc list) scatter to 64 shards ⇒ the user_docs index.', say: 'Metadata goes to sharded SQL keyed by doc_id; per-doc transactions stay single-shard.' };
  D.s3 = {
    group: 'stage', title: 'S3 — Split storage by shape', short: 'S3 · 5M DAU', W: 1260, H: 760, prev: 's2',
    nodes: [
      at('alice', 'client', 'Alice (browser)', 'OT client · reconnects'),
      at('bob', 'client', 'Bob (browser)', 'OT client · reconnects'),
      at('lb', 'edge', 'L7 LB (WS-aware)', 'REST ↔ API · WS ↔ owner'),
      at('api', 'svc', 'API tier ×N', 'list · metadata · share'),
      at('collab', 'svc', 'Collab servers ×N', 'hash ring · owner lease'),
      at('coord', 'cache', 'Redis', 'leases · presence · sessions', { i: LEASE_I }),
      at('authz', 'svc', 'Authz (Zanzibar)', 'relation tuples · zookies'),
      at('pg', 'data', 'Sharded SQL ×64', 'Vitess · shard key doc_id', { i: SQL3_I }),
      at('oplog', 'data', 'Op log (Bigtable)', 'row key doc_id#rev'),
      at('gcs', 'store', 'Object storage', 'snapshots · images'),
      at('workers', 'svc', 'Workers', 'snapshot · compact · notify'),
      at('userdocs', 'data', 'user_docs index', 'sharded by user_id'),
      at('kafka', 'queue', 'Kafka', 'doc-changes · acl-changes'),
      at('search', 'analytics', 'Search (Elasticsearch)', 'docs + acl_principals'),
    ],
    edges: [
      E('alice', 'lb', 'stream', 'HTTPS + WSS', { bi: true }), E('bob', 'lb', 'stream', 'HTTPS + WSS', { bi: true }),
      E('lb', 'api', 'sync', 'REST'), E('lb', 'collab', 'stream', 'WS → owner of doc', { bi: true }),
      E('api', 'authz', 'sync', 'Check / Write'), E('collab', 'authz', 'sync', 'Check (cached)', { lt: 0.3 }),
      E('api', 'pg', 'sync', 'metadata', { lt: 0.3 }), E('api', 'userdocs', 'sync', 'Recent list', { lt: 0.8 }),
      E('collab', 'coord', 'sync', 'lease · presence'), E('collab', 'pg', 'sync', 'snapshot ptr', { lt: 0.62 }),
      E('collab', 'oplog', 'sync', 'fenced append', { lt: 0.55 }), E('collab', 'gcs', 'sync', 'snapshots', { lt: 0.52 }),
      E('pg', 'kafka', 'async', 'outbox relay', { lt: 0.55 }), E('oplog', 'kafka', 'async', 'change stream'),
      E('kafka', 'userdocs', 'async', 'index'), E('kafka', 'search', 'async', 'debounced'),
      E('kafka', 'workers', 'async', 'consume', { lt: 0.75 }), E('workers', 'gcs', 'sync', 'write snapshots'),
    ],
    hot: { collab: 'hot docs', search: 're-index load' },
    order: ['alice', 'bob', 'lb', 'collab', 'coord', 'oplog', 'pg', 'gcs', 'api', 'authz', 'userdocs', 'kafka', 'search', 'workers'],
    flows: [],
    notes: {
      traffic: '20 M MAU / 5 M DAU · 300 K concurrent editors · 400 K op msgs/s · 40 K opens/s · 500 M docs',
      say: ['Split storage <b>by access pattern</b>: metadata → <b>sharded SQL</b> (64 shards by <code>doc_id</code>); op log → <b>Bigtable</b> (<code>doc_id#rev</code>); snapshots → <b>object storage</b> with pointer rows.', 'ACLs → a <b>Zanzibar-style</b> authz service (relation tuples + cache + zookies).', '"Recent" / "Shared with me" → a <b>user_docs</b> index sharded by <code>user_id</code>, maintained async.', '<b>Outbox → Kafka</b> change stream feeds search, notifications, thumbnails, audit, compaction.'],
      numbers: ['400K ops/s ⇒ ~1.5 TB/day of op log', '~12.5 B op rows/day', '64 SQL shards · ~2.3 GB documents rows each'],
      breaks: 'Hot docs (10K viewers on one server), millions of sockets on the same boxes that run OT (reconnect storms hit OT), and one region as the blast radius.',
      cost: '≈ $300K–1M/month',
    },
  };
  D.s3.flows = [
    { name: 'Type a character', steps: [
      ['alice', 'lb', 'op {base_rev:1041, client_id, client_seq:88} over WSS'],
      ['lb', 'collab', 'route by doc_id → the owner'],
      ['collab', 'authz', 'session already checked on join; cached, re-checked when acl-changes says d1 changed', 'tuples'],
      ['collab', 'oplog', 'PUT row d1#…1044 (if absent), then CheckAndMutate d1#head IF head_rev=1043 AND owner_epoch=42 → 1044', 'doc_ops,head'],
      ['collab', 'lb', 'ack to Alice + broadcast to Bob — commit point = the head CAS'],
      ['oplog', 'kafka', 'change stream → doc-changes (key = doc_id, debounced)', 'doc-changes'],
      ['kafka', 'search', 'indexer re-indexes d1 ~30 s later', 'es_docs'],
    ] },
    { name: 'Open doc', steps: [
      ['alice', 'lb', 'GET /docs/d1'],
      ['lb', 'api', 'stateless API'],
      ['api', 'authz', 'Check(doc:d1#viewer@user:alice) — follows parent folder + group membership tuples', 'tuples'],
      ['api', 'pg', 'metadata from shard(d1): SELECT … FROM documents WHERE id=d1', 'documents'],
      ['lb', 'collab', 'WS join → the owner (loads the doc if cold)'],
      ['collab', 'pg', 'snapshot pointer: SELECT rev, object_key FROM snapshots WHERE doc_id=d1 ORDER BY rev DESC LIMIT 1', 'snapshots'],
      ['collab', 'gcs', 'GET gs://snapshots/d1/1000.pb.zst (~100 KB)', 'gcs_snap'],
      ['collab', 'oplog', 'ReadRows d1#…1001 → d1#…1044 (the tail)', 'doc_ops'],
      ['collab', 'lb', 'snapshot + 44 ops → Alice at rev 1044'],
    ] },
    { name: 'Share doc', steps: [
      ['alice', 'lb', 'POST /docs/d1/share {bob, editor}'],
      ['lb', 'api', 'stateless API'],
      ['api', 'authz', 'Write tuple (doc:d1, editor, user:bob) → zookie z1', 'tuples'],
      ['api', 'pg', 'BEGIN; upsert doc_acl row; INSERT INTO outbox (acl.changed d1); COMMIT — same shard', 'doc_acl,outbox'],
      ['pg', 'kafka', 'outbox relay → acl-changes', 'acl-changes'],
      ['kafka', 'userdocs', 'add d1 to Bob\'s "Shared with me" on shard(bob)', 'user_docs'],
      ['kafka', 'search', 'update acl_principals[] of d1 (high priority — search must not leak)', 'es_docs'],
    ] },
    { name: 'Owner failover', steps: [
      ['collab', 'coord', 'owner of d1 crashes; lease doc:owner:d1 stops being renewed', 'owner'],
      ['coord', 'collab', 'expires after 10 s; next server on the ring: SET … NX PX 10000', 'owner'],
      ['collab', 'oplog', 'CheckAndMutate d1#head IF owner_epoch=42 SET owner_epoch=43', 'head'],
      ['collab', 'gcs', 'load latest snapshot', 'gcs_snap'],
      ['collab', 'oplog', 'scan tail to head_rev; delete orphan rows above head written by the old owner', 'doc_ops'],
      ['lb', 'collab', 'clients reconnect, resync from their last acked rev, resend pending ops'],
      ['collab', 'oplog', 'zombie old owner: CheckAndMutate with epoch 42 → predicate false → fenced', 'head'],
    ] },
    { name: 'Recent docs list', steps: [
      ['alice', 'lb', 'GET /docs?view=recent'],
      ['lb', 'api', 'stateless API'],
      ['api', 'userdocs', 'SELECT doc_id,title,role FROM user_docs WHERE user_id=$me ORDER BY last_opened_at DESC LIMIT 50 → ONE shard', 'user_docs'],
    ] },
  ];

  /* ---------------- S4 — connections ≠ compute, hot docs, tiering ---------------- */
  const DSS_I = { what: 'Doc session servers: OT engines only. They own docs via doc_routes (session_server, epoch, lease_expires_at), batch ops per doc, commit with the epoch fence and hand broadcasts to the fan-out tier.', why: 'With sockets on gateways, moving a doc between session servers no longer drops a single connection.', num: '3 M concurrent editors ⇒ ~2 M active docs; ~4 M op msgs/s ⇒ hundreds of session servers.', fail: 'A hot doc is still bound to one owner — cap editors at ~100, everyone else is a viewer.', say: 'Doc session servers only do OT; ownership comes from a strongly consistent routing table.' };
  const ROUTE_I = { what: 'Routing table doc_routes(doc_id, session_server, epoch, lease_expires_at) in a strongly consistent store (Spanner/etcd-class); gateways cache it and watch for epoch changes.', why: 'Replaces Redis leases: a takeover is a conditional write, so two owners can\'t both win.', num: '~2–3 M rows (active docs); lookups mostly served from gateway caches.', fail: 'Store unavailable ⇒ no new ownership changes; existing owners keep serving until lease end.', say: 'A strongly consistent routing table maps doc → session server + epoch.' };
  const s4Nodes = (logical) => [
    at('alice', 'client', 'Alice (browser)', 'OT client · offline queue'),
    at('bob', 'client', 'Bob (browser)', 'OT client · offline queue'),
    at('viewers', 'client', 'Viewers ×10K', 'hot doc · read-only'),
    at('lb', 'edge', logical ? 'Global LB / anycast' : 'L4/L7 LB (anycast)', 'TLS · nearest PoP'),
    at('gw', 'stream', logical ? 'Edge gateways' : 'Edge gateways ×20', '~500K–1M sockets each'),
    at('fanout', 'stream', 'Fan-out tier', 'per-gateway multicast'),
    at('api', 'svc', logical ? 'API service' : 'API tier ×N', 'list · metadata · share'),
    at('collab', 'svc', logical ? 'Doc session service' : 'Doc session servers', 'OT · rev · fenced commit', { i: DSS_I }),
    at('coord', 'data', 'Routing table', 'doc → server, epoch', { i: ROUTE_I }),
    at('authz', 'svc', 'Authz (Zanzibar)', 'tuples · check cache'),
    at('pg', 'data', logical ? 'Metadata DB (sharded)' : 'Sharded SQL ×64', logical ? 'by doc_id · outbox' : 'Vitess · + history_chunks', { i: SQL3_I }),
    at('oplog', 'data', logical ? 'Op log (wide-column)' : 'Op log (hot 30 d)', 'Bigtable · doc_id#rev'),
    at('gcs', 'store', 'Object storage', 'snapshots · history · blobs'),
    at('workers', 'svc', 'Workers', 'compact · tier · export'),
    at('userdocs', 'data', 'user_docs index', 'sharded by user_id'),
    at('kafka', 'queue', logical ? 'Change stream (Kafka)' : 'Kafka', 'doc-changes · acl-changes'),
    at('search', 'analytics', logical ? 'Search index' : 'Search (Elasticsearch)', 'docs + acl_principals'),
  ];
  const s4Edges = [
    E('alice', 'lb', 'stream', 'HTTPS + WSS', { bi: true }), E('bob', 'lb', 'stream', 'HTTPS + WSS', { bi: true }), E('viewers', 'lb', 'stream', 'WSS (read-only)', { bi: true, lt: 0.3 }),
    E('lb', 'api', 'sync', 'REST'), E('lb', 'gw', 'stream', 'WSS'),
    E('gw', 'collab', 'stream', 'ops / acks', { bi: true, lt: 0.4 }), E('gw', 'coord', 'sync', 'route', { lt: 0.2 }),
    E('collab', 'fanout', 'stream', 'op batches', { lt: 0.65 }), E('fanout', 'gw', 'stream', 'multicast'),
    E('api', 'authz', 'sync', 'Check / Write'), E('collab', 'authz', 'sync', 'Check (cached)', { lt: 0.3 }),
    E('api', 'pg', 'sync', 'metadata', { lt: 0.3 }), E('api', 'userdocs', 'sync', 'Recent list', { lt: 0.8 }),
    E('collab', 'coord', 'sync', 'lease · epoch', { lt: 0.55 }), E('collab', 'pg', 'sync', 'snapshot ptr', { lt: 0.62 }),
    E('collab', 'oplog', 'sync', 'fenced append', { lt: 0.55 }), E('collab', 'gcs', 'sync', 'snapshots', { lt: 0.52 }),
    E('pg', 'kafka', 'async', 'outbox relay', { lt: 0.55 }), E('oplog', 'kafka', 'async', 'change stream'),
    E('kafka', 'userdocs', 'async', 'index'), E('kafka', 'search', 'async', 'debounced'),
    E('kafka', 'workers', 'async', 'consume', { lt: 0.75 }), E('workers', 'gcs', 'sync', 'chunks · snapshots'),
  ];
  const s4Flows = [
    { name: 'Type a character', steps: [
      ['alice', 'lb', 'op over WSS to the nearest PoP'],
      ['lb', 'gw', 'socket lives on an edge gateway (holds 500K–1M)'],
      ['gw', 'coord', 'doc_routes lookup (cached): d1 → dss-17, epoch 9', 'doc_routes'],
      ['gw', 'collab', 'forward op to dss-17'],
      ['collab', 'oplog', 'batch ops that arrived within ~10 ms; write rows, CheckAndMutate d1#head IF epoch=9', 'doc_ops,head'],
      ['collab', 'gw', 'ack to Alice — p99 < 200 ms in-region'],
      ['collab', 'fanout', 'ONE broadcast per op batch'],
      ['fanout', 'gw', 'one message per gateway with subscribers of d1 — not one per viewer'],
      ['lb', 'viewers', 'Bob and 10K viewers see "x" (p50 < 100 ms same region)'],
    ] },
    { name: 'Open doc', steps: [
      ['alice', 'lb', 'GET /docs/d1'],
      ['lb', 'api', 'stateless API'],
      ['api', 'authz', 'Check(doc:d1#viewer@user:alice) — check cache hit > 95 %', 'tuples'],
      ['api', 'pg', 'metadata (metadata cache in front)', 'documents'],
      ['lb', 'gw', 'WS join {doc:d1, since_rev?}'],
      ['gw', 'collab', 'routed to the owner; warm docs are served from RAM'],
      ['collab', 'gcs', 'cold doc: snapshot from the recent-snapshot cache / GCS', 'gcs_snap'],
      ['collab', 'oplog', 'tail from hot Bigtable rows', 'doc_ops'],
      ['collab', 'gw', 'snapshot + tail → client; p50 < 500 ms'],
    ] },
    { name: 'Share doc', steps: [
      ['alice', 'lb', 'POST /docs/d1/share {bob, editor}'],
      ['lb', 'api', 'stateless API'],
      ['api', 'authz', 'Write tuple → zookie', 'tuples'],
      ['api', 'pg', 'doc_acl row + outbox in one shard-local txn', 'doc_acl,outbox'],
      ['pg', 'kafka', 'acl-changes', 'acl-changes'],
      ['kafka', 'userdocs', 'Bob\'s "Shared with me"', 'user_docs'],
      ['kafka', 'search', 'acl_principals[] updated', 'es_docs'],
    ] },
    { name: 'Owner failover (no reconnects)', steps: [
      ['collab', 'coord', 'dss-17 dies; its lease_expires_at passes', 'doc_routes'],
      ['coord', 'collab', 'dss-22: UPDATE doc_routes SET session_server=\'dss-22\', epoch=10 WHERE doc_id=d1 AND lease_expires_at < now()', 'doc_routes'],
      ['collab', 'oplog', 'CheckAndMutate d1#head SET owner_epoch=10 (epoch 9 now fenced)', 'head'],
      ['collab', 'gcs', 'snapshot (cache / GCS) + tail', 'gcs_snap'],
      ['gw', 'coord', 'gateways see the new epoch (watch / invalidation)', 'doc_routes'],
      ['gw', 'collab', 'gateways re-send unacked ops to dss-22 — sockets never dropped, users see a ~1–2 s hiccup'],
    ] },
    { name: 'Hot doc: 10K viewers', steps: [
      ['viewers', 'lb', '10K viewers open a public doc within a minute'],
      ['lb', 'gw', 'spread over ~20 gateways'],
      ['gw', 'collab', 'viewer joins don\'t take an editor slot (≤ 100 editors); snapshot served from cache'],
      ['collab', 'fanout', 'owner emits op batches every ~50–100 ms'],
      ['fanout', 'gw', '20 messages per batch instead of 10K; presence coalesced to ≤ 10/s/user'],
      ['lb', 'viewers', 'slow viewers: bounded queue, overflow ⇒ drop + re-open from snapshot'],
    ] },
  ];
  D.s4 = {
    group: 'stage', title: 'S4 — Connections ≠ compute, hot docs, tiering', short: 'S4 · 50M DAU', W: 1260, H: 760, prev: 's3',
    nodes: s4Nodes(false), edges: s4Edges, flows: s4Flows,
    hot: { lb: '1 region', oplog: '15 TB/day' },
    order: ['alice', 'bob', 'viewers', 'lb', 'gw', 'collab', 'coord', 'oplog', 'fanout', 'pg', 'gcs', 'api', 'authz', 'userdocs', 'kafka', 'search', 'workers'],
    notes: {
      traffic: '200 M MAU / 50 M DAU · 3 M concurrent editors · 4 M op msgs/s · 300 K opens/s · 5 B docs',
      say: ['<b>Edge gateways</b> hold the sockets (~500K–1M each) and forward to <b>doc session servers</b> (OT only) by ownership.', '<b>Routing table</b> <code>doc_routes</code> in a strongly consistent store replaces Redis leases.', '<b>Fan-out tier</b> for viewer-heavy docs; per-doc op batching; presence ≤ 10/s/user; rate limits & load shedding.', '<b>Tiered op storage</b>: hot ops in Bigtable 30 days, older ops compacted into history chunks in GCS; caches for ACL checks, metadata and recent snapshots.'],
      numbers: ['4M ops/s ⇒ ~15 TB/day; 30 d hot ≈ 450 TB', '6–10 M sockets ⇒ ~10–20 gateways', '~2–3 M rows in doc_routes'],
      breaks: 'Global latency (a Tokyo editor on a US-hosted doc pays ~150 ms RTT per op) and region failure — one region is still the blast radius.',
      cost: '≈ $3–8M/month',
    },
  };
  D.hld = {
    group: 'hld', title: '⭐ Interview HLD — draw this', short: '⭐ Interview HLD', W: 1260, H: 760, prev: null,
    nodes: s4Nodes(true), edges: s4Edges, flows: s4Flows, hot: {},
    order: ['alice', 'bob', 'lb', 'gw', 'collab', 'coord', 'oplog', 'gcs', 'fanout', 'viewers', 'api', 'authz', 'pg', 'userdocs', 'kafka', 'search', 'workers'],
    notes: {
      traffic: 'Design target: 1 B MAU · 15 M concurrent editors · 15 M op msgs/s peak · 1 M opens/s · 20 B+ docs',
      say: ['<b>Left → right:</b> clients · edge · services · stores · async. <b>Top → bottom:</b> REST path, keystroke path, fan-out.', 'Draw the <b>keystroke path first</b>: client → gateway → doc session (one owner, assigns rev) → op log (fenced append) → ack + fan-out.', 'Say the invariants: <b>one owner per doc</b> (lease + epoch fence), <b>ack only after durable write</b>, <b>idempotent retries</b> by (client_id, client_seq).', 'Then the doc-open path (snapshot + tail), then the REST side (API, authz, sharded metadata, user_docs), then the change stream.', 'Finish with: "Globally, each doc has a home region — want me to zoom out?"'],
      numbers: ['15 M op msgs/s peak · ~120 B/op', '≈ 55 TB/day of raw op log', 'Ack p99 < 200 ms · open p50 < 500 ms', '≤ 100 editors/doc · 10K+ viewers'],
      breaks: 'Expect the deep dive to land on: the op commit path (OT + fencing), doc open cost, hot docs / fan-out, ACL checks & revocation, or region failover. Each has a board in the picker.',
      cost: '',
    },
  };

  /* ---------------- S5 — global: home regions, cells, Spanner (zoomed out) ---------------- */
  const CELL_I = { what: 'A cell ≈ one complete S4 stack (gateways, doc session servers, fan-out, caches, workers) serving a set of docs. Docs are assigned to cells.', why: 'Bounds blast radius: a bad deploy, poison op or overload hits one cell, not the planet; capacity is added a cell at a time.', num: '15 M editors over ~3 regions × ~8 cells ⇒ ~600K editors per cell.', fail: 'Cell down ⇒ placement moves its docs (new epoch) to another cell in the region.', say: 'Each cell is the whole S4 diagram for a slice of docs.' };
  const RD_I = { what: 'Regional stores: the op log for docs homed here (Bigtable/Spanner-regional, sync quorum across 3 zones), snapshot cache, local Spanner replicas for reads.', why: 'The keystroke path must commit in-region: a 3-zone quorum costs ~2–5 ms, a cross-continent quorum ~60–100 ms.', num: '~55 TB/day of raw op log globally before compaction, split across regions.', fail: 'Full-region loss: anything not yet async-replicated to the paired region (RPO ≈ seconds) — unless the doc pays for sync cross-region commit.', say: 'The op log is regional and multi-zone; it replicates asynchronously to a paired region.' };
  D.s5 = {
    group: 'stage', title: 'S5 — Global: home regions, cells, Spanner', short: 'S5 · 250M DAU', W: 1260, H: 780, prev: 's4', zoomOut: true,
    groups: [
      { x: 40, y: 232, w: 390, h: 262, label: 'US-East · home of doc A', color: '#60a5fa' },
      { x: 445, y: 232, w: 390, h: 262, label: 'US-Central · paired with US-East', color: '#60a5fa' },
      { x: 850, y: 232, w: 390, h: 262, label: 'EU-West · EU docs stay in EU', color: '#60a5fa' },
      { x: 40, y: 600, w: 1200, h: 158, label: 'Global plane', color: '#a78bfa' },
    ],
    nodes: [
      N('users', 520, 60, 'client', 'Users worldwide', '15 M concurrent editors', { w: 300 }),
      N('edge', 520, 165, 'stream', 'Edge gateways (every region)', 'TLS + sockets near the user · forward to home region', { w: 420 }),
      N('ctrl', 1050, 165, 'svc', 'Placement / routing', 'doc → home region, cell, epoch', { w: 250 }),
      N('c1', 140, 315, 'cell', 'Cell us-e1', 'S4 stack · doc A leader', { w: 160, i: CELL_I }),
      N('c1b', 330, 315, 'cell', 'Cells us-e2..8', 'more docs', { w: 160, i: CELL_I }),
      N('rd1', 235, 435, 'data', 'US-East op log', '3 zones · sync quorum', { w: 200, i: RD_I }),
      N('c2', 545, 315, 'cell', 'Cell us-c1', 'standby for doc A', { w: 160, i: CELL_I }),
      N('c2b', 735, 315, 'cell', 'Cells us-c2..8', 'docs homed here', { w: 160, i: CELL_I }),
      N('rd2', 640, 435, 'data', 'US-Central op log', '+ async replica of US-East', { w: 200, i: RD_I }),
      N('c3', 950, 315, 'cell', 'Cell eu-w1', 'EU-homed docs', { w: 160, i: CELL_I }),
      N('c3b', 1140, 315, 'cell', 'Cells eu-w2..8', 'residency: EU only', { w: 160, i: CELL_I }),
      N('rd3', 1045, 435, 'data', 'EU-West op log', 'pairs with EU-North', { w: 200, i: RD_I }),
      N('spanner', 250, 690, 'data', 'Spanner (global)', 'metadata · ACL tuples · user_docs', { w: 250 }),
      N('gcsg', 640, 690, 'store', 'Object storage', 'snapshots · history · blobs', { w: 230 }),
      N('xrep', 1020, 690, 'queue', 'Cross-region replication', 'op log → paired region (async)', { w: 250 }),
    ],
    edges: [
      E('users', 'edge', 'stream', 'WSS to nearest edge', { bi: true }),
      E('ctrl', 'edge', 'async', 'routing map'),
      E('edge', 'c1', 'stream', 'doc A → US-East', { lt: 0.3 }), E('edge', 'c2', 'stream', 'US-Central docs', { lt: 0.4 }), E('edge', 'c3', 'stream', 'EU docs', { lt: 0.3 }),
      E('c1', 'rd1'), E('c1b', 'rd1'), E('c2', 'rd2'), E('c2b', 'rd2'), E('c3', 'rd3'), E('c3b', 'rd3'),
      E('rd1', 'xrep', 'repl', 'async', { lt: 0.2 }), E('rd2', 'xrep', 'repl', 'async', { lt: 0.4 }), E('rd3', 'xrep', 'repl', 'async'),
      E('rd1', 'spanner', 'sync', 'metadata · ACL'), E('rd2', 'gcsg', 'sync', 'snapshots', { lt: 0.25 }),
    ],
    hot: {},
    order: ['users', 'edge', 'ctrl', 'c1', 'c1b', 'rd1', 'c2', 'c2b', 'rd2', 'c3', 'c3b', 'rd3', 'spanner', 'gcsg', 'xrep'],
    flows: [
      { name: 'Type from Tokyo into a US-homed doc', steps: [
        ['users', 'edge', 'Tokyo editor: socket to the Tokyo edge (~5 ms)'],
        ['edge', 'c1', 'forward over the backbone to doc A\'s home region US-East (~150 ms RTT) — local echo hides it'],
        ['c1', 'rd1', 'the leader commits to the regional op log: quorum across 3 zones (~2–5 ms)', 'oplog_regional'],
        ['rd1', 'xrep', 'async replication to US-Central (lag ~1–3 s ⇒ RPO for a full-region loss)', 'oplog_regional'],
        ['edge', 'users', 'ack + broadcast to every edge with subscribers — p99 < 300 ms cross-continent'],
      ] },
      { name: 'Open doc', steps: [
        ['users', 'edge', 'GET /docs/A at the nearest edge'],
        ['ctrl', 'edge', 'placement (Spanner, cached): A → US-East, cell us-e1, epoch 9', 'doc_routes'],
        ['edge', 'c1', 'route the open + socket to the home cell'],
        ['rd1', 'spanner', 'ACL check: Zanzibar on Spanner, served from a local replica at the zookie\'s timestamp', 'tuples'],
        ['c1', 'rd1', 'snapshot (cache) + tail from the regional op log', 'oplog_regional'],
      ] },
      { name: 'Share doc', steps: [
        ['users', 'edge', 'POST /docs/A/share'],
        ['edge', 'c1', 'API in the doc\'s home region'],
        ['rd1', 'spanner', 'Spanner commit of the tuple: external consistency, global (~tens of ms) → zookie', 'tuples,documents'],
        ['c1', 'rd1', 'outbox → change stream → user_docs, search, notifications (async)', 'user_docs'],
      ] },
      { name: 'Region failover (US-East lost)', steps: [
        ['ctrl', 'edge', 'US-East health fails; placement marks its docs as failing over'],
        ['ctrl', 'c2', 'doc A → US-Central cell us-c1: Spanner write home_region + epoch 9 → 10', 'documents,doc_routes'],
        ['xrep', 'rd2', 'US-Central replica is ~1–3 s behind (RPO ≈ seconds) — it knows its last replicated rev', 'oplog_regional'],
        ['edge', 'c2', 'edges re-route; clients resync and RE-SEND ops acked after the replica\'s head (they still hold them) — idempotent by client_seq'],
        ['c2', 'rd2', 'commits resume at epoch 10; if US-East returns, its old leader is fenced', 'oplog_regional'],
      ] },
    ],
    notes: {
      traffic: '1 B MAU / 250 M DAU · 15 M concurrent editors · 15 M op msgs/s · 1 M opens/s · 20 B+ docs',
      say: ['Zoom out: every <b>cell</b> is the S4 diagram. Every doc has a <b>home region</b> where its OT leader lives (creator / org policy / data residency).', '<b>Edge gateways worldwide</b> terminate sockets near the user and forward to the home region.', '<b>Spanner</b> for global metadata + ACL tuples (external consistency). The <b>op log is regional</b>: 3-zone sync quorum, async to a paired region (RPO ≈ seconds); enterprise docs can pay +60–100 ms for sync cross-region commit.', 'Failover moves a doc\'s leader with a <b>new epoch</b>; docs can migrate home region when collaborators move.'],
      numbers: ['15 M ops/s ⇒ ~55 TB/day before compaction', '~3+ regions × ~8 cells', 'RPO ≈ seconds (async) · RPO 0 costs +60–100 ms/op'],
      breaks: 'The risks are now operational: placement correctness, reconnect storms during failover, residency rules, and migrating hot docs between regions without a fork. Answers: epochs everywhere, jittered clients, cell-by-cell rollouts.',
      cost: '≈ $20–50M/month (estimate)',
    },
  };
  Object.assign(INFO, {
    users: { what: 'Browsers and mobile apps everywhere; each holds its unacked ops and recently acked ops.', why: 'Clients are part of durability: after a region failover they can re-send ops the new leader is missing.', num: '15 M concurrent editors, more viewers.', fail: 'Thundering reconnects after failover → full-jitter backoff, resume tokens.', say: 'Users connect to the nearest edge; the doc\'s leader lives in its home region.' },
    edge: { what: 'Edge gateways in every region: TLS, sockets, auth, and forwarding to the doc\'s home region over the private backbone.', why: 'Short handshakes and one long-lived backbone hop instead of public-internet round trips.', num: 'Cross-continent op round trip ~150 ms; local echo hides it from the typist.', fail: 'A bad gateway config is global — canary per region.', say: 'Edges terminate sockets locally and forward each op to the doc\'s home region.' },
    ctrl: { what: 'Placement / routing: doc → home region, cell, session server, epoch (stored in Spanner, cached at edges).', why: 'Failover and migration are placement changes; the epoch bump fences the old leader.', num: 'Low QPS writes, very high read fan-out (cached).', fail: 'Must keep working when a region is down — it lives in a multi-region Spanner config.', say: 'Placement in Spanner decides each doc\'s home region and epoch.' },
    spanner: { what: 'Spanner (global, external consistency): documents (+home_region, cell_id), interleaved comments/revisions/snapshots/blobs, relation tuples, user_docs.', why: 'Metadata and ACLs must be globally consistent (a revoke in London is seen in Tokyo); TrueTime gives consistent snapshots for zookies.', num: '20 B docs ≈ 6 TB of documents rows; ~60 B tuples; ~100 B user_docs rows.', fail: 'Write latency is a cross-region quorum (tens of ms) — fine for metadata, too slow for keystrokes.', say: 'Spanner holds metadata and ACL tuples globally; keystrokes never wait on it.' },
    gcsg: { what: 'Multi-region object storage: snapshots, history chunks, images.', why: 'Immutable bytes replicate cheaply and serve cold opens from any region.', num: 'Petabytes; snapshots ~100 KB each.', fail: 'Reads are 20–50 ms — cache recent snapshots near the leader.', say: 'Snapshots and history chunks sit in multi-region object storage.' },
    xrep: { what: 'Async cross-region replication of the op log to a paired region (residency-aware: EU pairs with EU).', why: 'Survive a full-region loss without paying a cross-continent quorum on every keystroke.', num: 'Lag ~1–3 s ⇒ RPO ≈ seconds; RPO 0 option costs +60–100 ms/op.', fail: 'Lag spikes during incidents — alert on replication lag in seconds.', say: 'The op log replicates asynchronously to a paired region; RPO is seconds unless the doc opts into sync.' },
  });

  /* ---------------- Deep-dive boards ---------------- */
  D.dop = {
    group: 'deep', title: 'Deep dive — keystroke → committed op (OT + fencing)', short: '⌨️ Op commit path', W: 1180, H: 580,
    nodes: [
      N('alice', 100, 110, 'client', 'Alice\'s editor', 'pending: ins "x" @120 · base 1041', { w: 170 }),
      N('gw', 340, 110, 'stream', 'Edge gateway', 'auth\'d socket · forwards'),
      N('sess', 590, 110, 'svc', 'Doc session (owner)', 'doc d1 · epoch 9 · head 1043'),
      N('ot', 430, 290, 'svc', 'OT engine (RAM)', 'transform vs 1042, 1043'),
      N('dedupe', 230, 290, 'cache', 'Dedupe window', '(client_id, client_seq) → rev'),
      N('rows', 850, 110, 'data', 'doc_ops rows', 'd1#00…1044 (if absent)'),
      N('head', 850, 290, 'data', 'd1#head row', 'CheckAndMutate epoch=9'),
      N('fan', 590, 470, 'stream', 'Fan-out', 'all sockets of d1'),
      N('bob', 340, 470, 'client', 'Bob\'s editor', 'transforms his pending op', { w: 170 }),
      N('zombie', 850, 470, 'svc', 'Old owner (zombie)', 'epoch 8 · woke from GC'),
      N('cs', 1080, 290, 'queue', 'Change stream', 'doc-changes', { w: 150 }),
    ],
    edges: [
      E('alice', 'gw', 'stream', 'op', { bi: true }), E('gw', 'sess', 'stream', 'forward', { bi: true }),
      E('sess', 'dedupe', 'sync', 'seen?'), E('sess', 'ot', 'sync', 'transform'),
      E('sess', 'rows', 'sync', '① put row'), E('sess', 'head', 'sync', '② CAS head'),
      E('sess', 'fan', 'stream', 'broadcast'), E('fan', 'bob', 'stream', 'rev 1044'),
      E('zombie', 'head', 'sync', 'CAS epoch 8 ✗'), E('head', 'cs', 'async', 'change'),
    ],
    hot: { head: 'the commit point' },
    order: ['alice', 'gw', 'sess', 'dedupe', 'ot', 'rows', 'head', 'fan', 'bob', 'zombie', 'cs'],
    flows: [
      { name: 'Type "x" (happy path)', steps: [
        ['alice', 'gw', 'editor applies "x" locally (0 ms); sends {base:1041, cid:tabA, seq:88, op:[r120,i"x"]} — one op in flight'],
        ['gw', 'sess', 'gateway forwards to the owner of d1 (doc_routes, epoch 9)'],
        ['sess', 'dedupe', '(tabA, 88) not seen → new op'],
        ['sess', 'ot', 'transform against 1042 (Bob: ins @10) and 1043 → position 120 → 121'],
        ['sess', 'rows', '① write d1#00000000000000001044 only if absent (author, cid, seq, op, epoch 9)', 'doc_ops'],
        ['sess', 'head', '② CheckAndMutate d1#head: IF head_rev=1043 AND owner_epoch=9 THEN head_rev=1044 — the commit point', 'head'],
        ['gw', 'alice', 'ack {seq:88, rev:1044} — Alice may now send her buffered ops'],
        ['sess', 'fan', 'broadcast rev 1044 to every socket of d1'],
        ['fan', 'bob', 'Bob transforms rev 1044 against his pending op, applies it'],
        ['head', 'cs', 'change stream → search, user_docs, notifications', 'doc-changes'],
      ] },
      { name: 'Lost ack → retry is idempotent', steps: [
        ['gw', 'alice', 'the ack for seq 88 is lost (socket drops)'],
        ['alice', 'gw', 'reconnect: resend {cid:tabA, seq:88} (same op, same base)'],
        ['gw', 'sess', 'forward to owner'],
        ['sess', 'dedupe', 'seen: (tabA, 88) → rev 1044 (fallback: read the doc_ops row\'s client_seq)', 'doc_ops'],
        ['gw', 'alice', 're-ack rev 1044 — nothing applied twice'],
      ] },
      { name: 'Zombie owner is fenced', steps: [
        ['zombie', 'head', 'old owner (epoch 8) wakes from a 15 s GC pause and tries to commit its rev 1044', 'head'],
        ['zombie', 'head', 'predicate owner_epoch=8 is false (head says 9) → no mutation → it learns it is fenced and drops d1', 'head'],
        ['sess', 'rows', 'if the zombie managed to write an orphan row above head_rev, the owner deletes rows > head_rev with an older epoch', 'doc_ops'],
      ] },
    ],
    notes: {
      traffic: 'Per doc: ≤ 100 editors, usually ≤ 5; ~1–3 op msgs/s per active editor',
      say: ['Invariants first: <b>one sequencer per doc</b>, <b>revisions gap-free</b>, <b>ack only after the durable commit</b>, <b>retries are idempotent</b>.', 'Jupiter OT: the client keeps one op in flight; the server transforms late ops against everything since their base rev.', 'Commit = write the op row, then a <b>CheckAndMutate on the head row</b> conditioned on <code>head_rev</code> and <code>owner_epoch</code> — the fencing token.', 'Orphan rows above <code>head_rev</code> are invisible garbage; readers only trust rows ≤ head.'],
      numbers: ['Ack p99 < 200 ms in-region', 'Bigtable single-row CAS ≈ 5–10 ms', 'Batch window ~10 ms per doc under load'],
      breaks: 'Gotchas: acking before the CAS (lost ops on crash), fencing only in the lease service (GC pause), non-idempotent retries (duplicated text), transforming on the client against the wrong base.',
      cost: '',
    },
  };

  D.dopen = {
    group: 'deep', title: 'Deep dive — open a doc (snapshot + tail)', short: '📂 Doc open path', W: 1180, H: 560,
    nodes: [
      N('alice', 100, 110, 'client', 'Alice\'s browser', 'GET /d/d1 · then WSS', { w: 170 }),
      N('api', 340, 110, 'svc', 'Doc API', 'metadata + ACL + route'),
      N('authz', 600, 50, 'svc', 'Zanzibar Check()', 'viewer@d1 ? at zookie'),
      N('meta', 600, 170, 'data', 'documents (SQL)', 'title · owner · snapshot_rev'),
      N('gw', 340, 330, 'stream', 'Edge gateway', 'socket · subscribe d1'),
      N('sess', 600, 330, 'svc', 'Doc session (owner)', 'd1 in RAM? head 1044'),
      N('scache', 860, 230, 'cache', 'Snapshot cache', 'hot docs · ~100 KB each'),
      N('gcs', 860, 360, 'store', 'Object storage', 'snap/d1/1000.json.gz'),
      N('oplog', 860, 480, 'data', 'Op log (tail)', 'scan d1#1001..d1#head'),
      N('userdocs', 1080, 110, 'data', 'user_docs', 'last_opened_at', { w: 150 }),
    ],
    edges: [
      E('alice', 'api', 'sync', 'HTTPS', { bi: true }), E('api', 'authz', 'sync', 'Check'), E('api', 'meta', 'sync', 'read row'),
      E('alice', 'gw', 'stream', 'WSS join', { bi: true }), E('gw', 'sess', 'stream', 'join d1', { bi: true }),
      E('sess', 'scache', 'sync', 'get snap'), E('sess', 'gcs', 'sync', 'miss → GET'), E('sess', 'oplog', 'sync', 'scan tail', { lt: 0.55 }),
      E('api', 'userdocs', 'async', 'touch recent', { lt: 0.55 }),
    ],
    hot: { oplog: 'long tail ⇒ slow open' },
    order: ['alice', 'api', 'authz', 'meta', 'gw', 'sess', 'scache', 'gcs', 'oplog', 'userdocs'],
    flows: [
      { name: 'Cold open (doc not in RAM)', steps: [
        ['alice', 'api', 'GET /d/d1 with session cookie'],
        ['api', 'authz', 'Check(user:alice, viewer, doc:d1) → allowed (cached, at the doc\'s zookie)', 'tuples'],
        ['api', 'meta', 'SELECT title, owner, snapshot_rev FROM documents WHERE doc_id=d1', 'documents'],
        ['alice', 'gw', 'open WSS; gateway asks doc_routes who owns d1 (or assigns one, epoch++)', 'doc_routes'],
        ['gw', 'sess', 'join d1 — the owner loads the doc'],
        ['sess', 'scache', 'snapshot cache miss'],
        ['sess', 'gcs', 'GET snap/d1/1000.json.gz (~100 KB, 20–50 ms)', 'snapshots,gcs_snap'],
        ['sess', 'oplog', 'scan d1#…1001 .. head (44 ops) and replay onto the snapshot', 'doc_ops,head'],
        ['gw', 'alice', 'send {rev:1044, content} — editor renders; p50 < 500 ms'],
        ['api', 'userdocs', 'async: user_docs(alice).last_opened_at = now()', 'user_docs'],
      ] },
      { name: 'Warm open (doc already live)', steps: [
        ['alice', 'api', 'GET /d/d1'],
        ['api', 'authz', 'Check → allowed (cache hit)', 'tuples'],
        ['alice', 'gw', 'WSS join'],
        ['gw', 'sess', 'owner already holds d1 at rev 1044 in RAM → send it directly (no storage reads)'],
        ['gw', 'alice', 'render + start receiving broadcasts — p50 ~150 ms'],
      ] },
      { name: 'Reconnect after a network blip', steps: [
        ['alice', 'gw', 'reconnect with {doc:d1, last_rev:1040, pending:[seq 88]}'],
        ['gw', 'sess', 'resync request'],
        ['sess', 'oplog', 'ops 1041..1044 are in RAM or one scan away', 'doc_ops'],
        ['gw', 'alice', 'send missed ops 1041..1044; client transforms its pending op 88 and resends — dedupe makes it safe'],
      ] },
    ],
    notes: {
      traffic: '~1 M opens/s at S5 · read:write ≈ 10:1 for opens · snapshot every ~1,000 ops or 5 min',
      say: ['Open = <b>authz</b> + <b>metadata</b> + <b>snapshot + tail replay</b> served by the doc\'s owner, so the content and the live session agree on the revision.', 'Snapshots bound the tail: at most ~1,000 ops to replay.', 'A live doc is served from RAM — the expensive path is only the cold open.'],
      numbers: ['Snapshot ~100 KB gz · GCS GET 20–50 ms', 'Tail ≤ 1,000 ops ≈ 120 KB scan', 'Open p50 < 500 ms, p99 < 1.5 s'],
      breaks: 'Gotchas: snapshot workers falling behind (tails grow, opens slow), serving content from a replica at a different rev than the socket, and checking ACL with a stale cache right after a revoke (use the zookie).',
      cost: '',
    },
  };

  D.dpres = {
    group: 'deep', title: 'Deep dive — presence & fan-out (incl. a hot doc)', short: '👥 Presence / fan-out', W: 1180, H: 600,
    nodes: [
      N('eds', 100, 120, 'client', 'Editors (≤100)', 'type + move cursors', { w: 170 }),
      N('viewers', 100, 460, 'client', 'Viewers (10K+)', 'read-only sockets', { w: 170 }),
      N('gw1', 340, 120, 'stream', 'Gateway A', 'editor sockets'),
      N('gw2', 340, 460, 'stream', 'Gateways B..Z', 'viewer sockets (many)'),
      N('sess', 600, 120, 'svc', 'Doc session (owner)', 'ops: ordered, durable'),
      N('pres', 340, 290, 'cache', 'Presence coalescer', 'cursors · ≤10/s/user · TTL'),
      N('fan', 600, 460, 'stream', 'Fan-out tier', 'pub/sub per doc · per-gw batch'),
      N('vcache', 860, 460, 'cache', 'Viewer snapshot', 'rev N for late joiners'),
      N('oplog', 860, 120, 'data', 'Op log', 'committed ops'),
    ],
    edges: [
      E('eds', 'gw1', 'stream', 'ops + cursors', { bi: true }), E('gw1', 'sess', 'stream', 'ops', { bi: true }),
      E('gw1', 'pres', 'stream', 'cursor', { lt: 0.55 }), E('sess', 'oplog', 'sync', 'commit'),
      E('sess', 'fan', 'stream', 'rev N batch'), E('pres', 'fan', 'stream', 'presence'),
      E('fan', 'gw2', 'stream', '1 msg per gateway'), E('gw2', 'viewers', 'stream', 'fan out locally'),
      E('fan', 'vcache', 'async', 'refresh'),
    ],
    hot: { fan: '10K × 3 ops/s' },
    order: ['eds', 'gw1', 'sess', 'oplog', 'pres', 'fan', 'gw2', 'viewers', 'vcache'],
    flows: [
      { name: 'Editor types → 10K viewers', steps: [
        ['eds', 'gw1', 'an editor types; op goes to the owner'],
        ['gw1', 'sess', 'forward'],
        ['sess', 'oplog', 'commit rev N (durable first)', 'doc_ops,head'],
        ['sess', 'fan', 'publish rev N once — the owner does NOT loop over 10K sockets'],
        ['fan', 'gw2', 'one message per gateway that has subscribers (~50 gateways, not 10K)'],
        ['gw2', 'viewers', 'each gateway writes to its local sockets'],
      ] },
      { name: 'Cursor move (presence)', steps: [
        ['eds', 'gw1', 'cursor moves 60×/s on the client — the client throttles to ≤10/s'],
        ['gw1', 'pres', 'coalesce: keep only the latest cursor per user; TTL 30 s', 'presence'],
        ['pres', 'fan', 'flush a presence batch every ~100 ms'],
        ['fan', 'gw2', 'viewers get presence at lower priority; dropped first under load'],
      ] },
      { name: 'Slow viewer', steps: [
        ['fan', 'gw2', 'gateway queue for one viewer exceeds its bound'],
        ['gw2', 'viewers', 'drop that viewer\'s backlog and send "resync from rev N" — never block the doc on one slow socket'],
        ['fan', 'vcache', 'the viewer reloads from the viewer snapshot + tail'],
      ] },
      { name: 'Join storm (doc goes viral)', steps: [
        ['viewers', 'gw2', '50K people open a link in a minute'],
        ['gw2', 'fan', 'subscribe; the first subscriber per gateway joins the doc topic'],
        ['fan', 'vcache', 'serve rev N from the viewer snapshot — no load on the owner or the op log'],
        ['sess', 'fan', 'editing continues; viewers > cap ⇒ read-only, editors capped at ~100'],
      ] },
    ],
    notes: {
      traffic: 'Hot doc: 100 editors × ~3 ops/s, 10K–50K viewers · presence ≤ 10/s/user',
      say: ['Separate <b>ops</b> (ordered, durable, never dropped) from <b>presence</b> (latest-wins, ephemeral, droppable).', 'The owner publishes once; a <b>fan-out tier</b> multiplies to gateways; gateways multiply to sockets — a two-level tree.', 'Caps: ~100 editors, viewers read-only, slow consumers resync instead of buffering forever.'],
      numbers: ['300 ops/s × 10K viewers = 3 M socket writes/s for one doc', '~50 gateways ⇒ 15K msgs/s out of the fan-out tier', 'Presence ≤ 10/s/user, TTL 30 s'],
      breaks: 'Gotchas: putting cursors in the op log (huge, useless history), the owner writing to every socket, unbounded per-socket buffers, and N² presence traffic in big docs (send cursors only for nearby viewers / editors).',
      cost: '',
    },
  };

  D.dacl = {
    group: 'deep', title: 'Deep dive — sharing & ACL check (Zanzibar)', short: '🔐 Sharing / ACL', W: 1180, H: 600,
    nodes: [
      N('owner', 100, 110, 'client', 'Owner (Alice)', 'Share → bob · editor', { w: 160 }),
      N('bob', 100, 330, 'client', 'Bob', 'opens / types', { w: 160 }),
      N('api', 340, 110, 'svc', 'Sharing API', 'validate · write tuple'),
      N('gw', 340, 330, 'stream', 'Edge gateway', 'per-op permission'),
      N('meta', 600, 520, 'data', 'doc_acl (SQL)', 'share-dialog list'),
      N('zan', 600, 110, 'svc', 'Zanzibar', 'Check · Write · Expand'),
      N('sess', 600, 330, 'svc', 'Doc session (owner)', 'cached perms per socket'),
      N('tuples', 860, 110, 'data', 'Relation tuples', 'doc:d1#editor@user:bob'),
      N('zcache', 860, 230, 'cache', 'Check cache', 'keyed by zookie'),
      N('kafka', 860, 400, 'queue', 'acl-changes', 'watch API / CDC'),
      N('userdocs', 1080, 280, 'data', 'user_docs', '"Shared with me"', { w: 150 }),
      N('search', 1080, 400, 'analytics', 'Search ACL', 'filter at query', { w: 150 }),
      N('notif', 1080, 520, 'ext', 'Email / notify', '"Alice shared…"', { w: 150 }),
    ],
    edges: [
      E('owner', 'api', 'sync', 'POST share', { bi: true }), E('api', 'zan', 'sync', 'Write tuple'), E('zan', 'tuples', 'sync', 'commit'),
      E('zan', 'zcache', 'sync', 'Check'), E('api', 'meta', 'sync', 'insert row', { lt: 0.75 }),
      E('bob', 'gw', 'stream', 'WSS', { bi: true }), E('gw', 'sess', 'stream', 'op', { bi: true, lt: 0.3 }), E('sess', 'zan', 'sync', 'Check(editor)', { lt: 0.45 }),
      E('tuples', 'kafka', 'async', 'watch', { bend: -200, lt: 0.6 }), E('kafka', 'userdocs', 'async'), E('kafka', 'search', 'async'), E('kafka', 'notif', 'async'),
    ],
    hot: { zan: 'every open + op' },
    order: ['owner', 'api', 'zan', 'tuples', 'zcache', 'meta', 'bob', 'gw', 'sess', 'kafka', 'userdocs', 'search', 'notif'],
    flows: [
      { name: 'Share (write path, zookie)', steps: [
        ['owner', 'api', 'Alice shares d1 with Bob as editor'],
        ['api', 'zan', 'Check(alice, owner|can_share, doc:d1) then Write(doc:d1#editor@user:bob)', 'tuples'],
        ['zan', 'tuples', 'Spanner commit at timestamp T → returns zookie(T)', 'tuples'],
        ['api', 'meta', 'insert doc_acl(d1, bob, editor) for the share dialog — same txn or via outbox', 'doc_acl,outbox'],
        ['api', 'owner', '200 OK + zookie; the doc row stores it as the doc\'s content-change zookie'],
        ['tuples', 'kafka', 'watch stream emits the tuple change', 'acl-changes'],
        ['kafka', 'userdocs', '"Shared with me" row for Bob (async — fine if seconds late)', 'user_docs'],
        ['kafka', 'notif', 'email Bob'],
      ] },
      { name: 'Bob opens & types (check path)', steps: [
        ['bob', 'gw', 'open d1'],
        ['gw', 'sess', 'join d1'],
        ['sess', 'zan', 'Check(bob, editor, doc:d1) at least as fresh as the doc\'s zookie', 'tuples'],
        ['zan', 'zcache', 'cache hit for (bob, editor, d1, ≥T) — < 10 ms p99'],
        ['sess', 'gw', 'allowed; the session caches the decision per socket for ~30 s or until an acl-change event'],
      ] },
      { name: 'Revoke while Bob is typing', steps: [
        ['owner', 'api', 'Alice removes Bob'],
        ['api', 'zan', 'Delete tuple → new zookie(T2)', 'tuples'],
        ['tuples', 'kafka', 'acl-change for d1', 'acl-changes'],
        ['kafka', 'userdocs', 'remove "Shared with me" row', 'user_docs'],
        ['sess', 'zan', 'session gets the acl-change (or its ~30 s re-check fires) → Check at T2 → denied', 'tuples'],
        ['sess', 'gw', 'reject further ops; close Bob\'s socket — the window is bounded and stated'],
      ] },
      { name: 'New-enemy problem', steps: [
        ['owner', 'api', '① remove Mallory, ② then add secret text'],
        ['api', 'zan', 'the revoke returns zookie T1; the content edit is stamped ≥ T1', 'tuples'],
        ['sess', 'zan', 'Mallory\'s Check must be evaluated at ≥ T1 — a stale replica at T0 would wrongly allow the new text'],
        ['zan', 'zcache', 'cache entries older than the zookie are not used → denied'],
      ] },
    ],
    notes: {
      traffic: '~1 M opens/s ⇒ ~1 M Checks/s + per-socket re-checks · ~3 tuples/doc · shares ≪ checks',
      say: ['ACL is a <b>relation tuple</b>: <code>doc:d1#editor@user:bob</code>; groups and folders nest (<code>doc:d1#parent@folder:f</code>).', '<b>Check</b> on every open and (cached) on every op; <b>Write</b> returns a <b>zookie</b> so later checks are at least that fresh — that solves the new-enemy problem.', 'Lists ("Shared with me") are a derived index fed by the watch stream, not a query over tuples.'],
      numbers: ['Check p99 < 10 ms (cached)', '~60 B tuples at S5', 'Revoke takes effect within ~seconds; state it'],
      breaks: 'Gotchas: checking only on open (revoked users keep typing), list queries over the tuple store, no zookie (new-enemy), forgetting link-sharing ("anyone with the link") as a tuple with a wildcard subject.',
      cost: '',
    },
  };

  D.dregion = {
    group: 'deep', title: 'Deep dive — multi-region: home region & failover', short: '🌍 Home-region failover', W: 1180, H: 600,
    groups: [
      { x: 300, y: 225, w: 410, h: 350, label: 'US-East · home of d1', color: '#60a5fa' },
      { x: 740, y: 225, w: 410, h: 350, label: 'US-Central · paired standby', color: '#60a5fa' },
    ],
    nodes: [
      N('tok', 100, 90, 'client', 'Editor in Tokyo', 'pending + recent acked ops', { w: 170 }),
      N('ny', 100, 330, 'client', 'Editor in New York', 'pending + recent acked ops', { w: 170 }),
      N('edgeA', 400, 90, 'edge', 'Edge (Tokyo)', 'forward to home region'),
      N('ctrl', 800, 90, 'svc', 'Placement (Spanner)', 'd1 → us-east · epoch 9', { w: 210 }),
      N('leader', 505, 320, 'svc', 'd1 leader (us-east)', 'session server · epoch 9', { w: 190 }),
      N('log1', 505, 480, 'data', 'Op log (3 zones)', 'sync quorum · rev 1044', { w: 190 }),
      N('standby', 945, 320, 'svc', 'Standby (us-central)', 'cold until promoted', { w: 190 }),
      N('log2', 945, 480, 'data', 'Op log replica', 'async · at rev 1041', { w: 190 }),
    ],
    edges: [
      E('tok', 'edgeA', 'stream', 'WSS', { bi: true }), E('ny', 'leader', 'stream', 'WSS (local edge)', { bi: true, lt: 0.4 }),
      E('edgeA', 'leader', 'stream', 'backbone ~150 ms', { lt: 0.55 }), E('ctrl', 'edgeA', 'async', 'routes'),
      E('leader', 'log1', 'sync', 'commit'), E('log1', 'log2', 'repl', 'async ~1–3 s lag'),
      E('ctrl', 'standby', 'sync', 'promote', { lt: 0.6 }), E('standby', 'log2', 'sync', 'resume'),
    ],
    hot: { log2: 'RPO ≈ lag' },
    order: ['tok', 'ny', 'edgeA', 'ctrl', 'leader', 'log1', 'log2', 'standby'],
    flows: [
      { name: 'Normal: Tokyo types into a US doc', steps: [
        ['tok', 'edgeA', 'local echo immediately; op to the Tokyo edge'],
        ['edgeA', 'leader', 'backbone to us-east (~150 ms RTT)'],
        ['leader', 'log1', 'commit with 3-zone quorum (~5 ms), epoch 9 fence', 'oplog_regional,head'],
        ['log1', 'log2', 'replicate asynchronously to us-central', 'oplog_regional'],
        ['edgeA', 'tok', 'ack rev 1044 — Tokyo\'s p99 is dominated by distance, not the DB'],
      ] },
      { name: 'Region failover', steps: [
        ['ctrl', 'edgeA', 'us-east unhealthy for > 30 s → placement starts failover for docs homed there'],
        ['ctrl', 'standby', 'Spanner txn: d1 home_region = us-central, epoch 9 → 10', 'documents,doc_routes'],
        ['standby', 'log2', 'load snapshot + replica tail: replica head is 1041 (1042–1044 were acked but not replicated)', 'oplog_regional'],
        ['tok', 'edgeA', 'clients reconnect with last_rev 1044 and their recently acked ops'],
        ['edgeA', 'standby', 'resend 1042–1044 by (client_id, client_seq): accepted as new commits at epoch 10 — idempotent', 'oplog_regional'],
        ['standby', 'log2', 'editing resumes; RPO for anything no client still holds ≈ replication lag'],
      ] },
      { name: 'Old leader comes back (split brain)', steps: [
        ['leader', 'log1', 'old us-east leader wakes up and tries to commit at epoch 9'],
        ['ctrl', 'standby', 'placement says epoch 10 lives in us-central'],
        ['leader', 'log1', 'its local log is now fenced: the next owner_epoch check against placement fails → it stops and hands over'],
        ['log1', 'log2', 'repair: diverged ops 1042–1044 from us-east are reconciled by client_seq, never blindly replayed'],
      ] },
    ],
    notes: {
      traffic: 'Home region per doc · cross-region RTT 60–150 ms · replication lag ~1–3 s',
      say: ['Each doc has <b>one home region</b> where its leader lives; edges forward ops there.', 'In-region commit is a 3-zone quorum; cross-region replication is <b>async</b>, so <b>RPO ≈ replication lag</b>.', 'Failover = <b>placement change + epoch bump</b>; clients re-send ops they hold, deduped by client_seq — the client is part of durability.', 'Option: sync cross-region commit for regulated docs (+60–100 ms per op).'],
      numbers: ['RTT us-east ↔ us-central ~25 ms, ↔ Tokyo ~150 ms', 'RPO ≈ 1–3 s · RTO ≈ 30–60 s', 'Sync cross-region costs +60–100 ms/op'],
      breaks: 'Gotchas: active-active writes to one doc in two regions (forked history), failing over on a blip (flapping), and no plan for the ops that were acked but not replicated.',
      cost: '',
    },
  };

  Object.assign(INFO, {
    sess: { what: 'Doc session server that currently owns the doc (per doc_routes / placement, with an epoch).', why: 'One sequencer per doc makes OT simple and revisions gap-free.', num: 'Thousands of docs per server; hot docs capped at ~100 editors.', fail: 'Crash ⇒ new owner, epoch++, reload snapshot + tail; clients resend.', say: 'The owner is the single sequencer for the doc.' },
    ot: { what: 'In-memory OT engine: transforms an incoming op against all ops committed since its base revision.', why: 'Clients edit optimistically against stale revisions; transform makes every replica converge.', num: 'Transform is µs; the window is usually 0–5 ops.', fail: 'A transform bug forks documents — property-test with random op pairs.', say: 'The server transforms late ops against everything since their base rev.' },
    dedupe: { what: 'Recent (client_id, client_seq) → committed rev, in RAM; falls back to the client_seq stored on the op row.', why: 'Lost acks cause retries; without dedupe a retry inserts text twice.', num: 'Keep the last ~1,000 per doc.', fail: 'Lost on owner change — the new owner rebuilds it from the tail rows.', say: 'Retries are idempotent by client id and sequence number.' },
    rows: { what: 'One row per op: key d1#<20-digit rev>, columns author, client_id, client_seq, op bytes, epoch.', why: 'Row key order = revision order ⇒ tail reads are one range scan.', num: '~120 B per op.', fail: 'Orphan rows above head (from a fenced owner) are ignored and cleaned up.', say: 'Each op is a row keyed by doc and zero-padded revision.' },
    head: { what: 'The d1#head row: head_rev, owner_epoch, snapshot_rev. Updated with CheckAndMutate.', why: 'A single-row conditional write is atomic in Bigtable — it is the commit point and the fence.', num: '~5–10 ms per CAS; batched per doc under load.', fail: 'Contention only within one doc — and one doc has one writer.', say: 'Commit is a compare-and-set on the head row, conditioned on the epoch.' },
    fan: { what: 'Fan-out: sends committed ops to every socket subscribed to the doc.', why: 'The owner should publish once, not loop over thousands of sockets.', num: 'One msg per gateway, gateways write locally.', fail: 'Slow sockets are dropped and told to resync.', say: 'Fan-out publishes once per gateway.' },
    zombie: { what: 'A previous owner that was paused (GC, VM migration) and still believes it owns the doc.', why: 'Leases expire by wall-clock; processes don\'t notice they were paused.', num: 'Pauses of 10–30 s happen in big fleets.', fail: 'Without the epoch check it would commit a conflicting rev 1044 ⇒ forked doc.', say: 'A zombie owner is harmless because every commit checks the epoch.' },
    cs: { what: 'Change stream from the op log head (CDC / outbox).', why: 'Search, user_docs and notifications must not slow down the keystroke path.', num: 'Seconds of lag is fine.', fail: 'Lag grows ⇒ stale search; never blocks editing.', say: 'Everything else hangs off a change stream.' },
    meta: { what: 'Doc metadata / share-dialog rows in sharded SQL (Spanner at S5).', why: 'Small, transactional, queried by doc_id.', num: '~300 B per doc.', fail: 'Shard down ⇒ opens for its docs fail; editing live docs continues.', say: 'Metadata lives in sharded SQL keyed by doc_id.' },
    scache: { what: 'Snapshot cache for recently opened docs.', why: 'Avoids a GCS GET on popular cold opens.', num: '~100 KB per doc.', fail: 'Miss ⇒ GCS (20–50 ms).', say: 'Recent snapshots are cached.' },
    eds: INFO.alice, gw1: INFO.gw, gw2: INFO.gw,
    pres: { what: 'Presence coalescer: latest cursor/selection per user per doc, TTL\'d, never persisted.', why: 'Cursors are 10× more frequent than ops and worthless after a second.', num: '≤ 10 updates/s/user after client throttling.', fail: 'Lost presence just redraws on the next move.', say: 'Presence is ephemeral and coalesced — never in the op log.' },
    vcache: { what: 'Viewer snapshot at rev N for late joiners and resyncing viewers.', why: 'A join storm must not hit the owner or the op log.', num: 'One per hot doc, refreshed every few seconds.', fail: 'Stale by seconds — the tail catches viewers up.', say: 'Viewers bootstrap from a cached snapshot.' },
    owner: INFO.alice,
    zan: { what: 'Zanzibar-style authorization: relation tuples, Check / Write / Expand / Watch, zookies.', why: 'One consistent ACL system for docs, folders, groups and link-sharing.', num: '~1 M Checks/s, p99 < 10 ms cached.', fail: 'Down ⇒ fail closed for new opens; live sessions use cached decisions briefly.', say: 'Zanzibar answers Check; writes return a zookie.' },
    tuples: { what: 'Relation tuples in Spanner: object#relation@subject.', why: 'Externally consistent writes give each change a timestamp (the zookie).', num: '~3 tuples per doc.', fail: 'Hot groups (company-wide) need denormalized expansion (Leopard index).', say: 'ACLs are tuples like doc:d1#editor@user:bob.' },
    zcache: { what: 'Check-result cache keyed by (user, relation, object) with the snapshot timestamp.', why: 'Most checks repeat; the zookie decides whether a cached answer is fresh enough.', num: 'Hit rate > 90%.', fail: 'Serving older-than-zookie answers ⇒ new-enemy bug.', say: 'Checks are cached but never older than the zookie.' },
    notif: { what: 'Notification / email service.', why: '"Alice shared a doc with you."', num: 'Low QPS.', fail: 'Async — retries.', say: 'Notifications hang off the change stream.' },
    tok: INFO.alice, ny: INFO.bob,
    edgeA: INFO.edge,
    leader: { what: 'The doc\'s session server in its home region (epoch 9).', why: 'One leader per doc, globally.', num: 'In-region commit ~5 ms.', fail: 'Region loss ⇒ promote the standby with epoch 10.', say: 'The leader lives in the doc\'s home region.' },
    log1: RD_I, log2: INFO.xrep,
    standby: { what: 'Session server in the paired region; becomes leader only after placement bumps the epoch.', why: 'No two leaders: the epoch is the fence across regions too.', num: 'RTO ≈ 30–60 s.', fail: 'Promoting on a blip ⇒ flapping; require sustained failure.', say: 'Failover is a placement change plus an epoch bump.' },
  });

  const STAGES = ['s0', 's1', 's2', 's3', 's4', 's5'];
  const DEEP = ['dop', 'dopen', 'dpres', 'dacl', 'dregion'];
  const ALL = ['hld'].concat(STAGES, DEEP);

  /* ------------------------------------------------------------------ */
  /* 🗄️ Database at every stage (DESIGN.md canonical schemas)            */
  /* Column syntax: 'name TYPE flag flag' — flags: pk sk fk idx uq part rk */
  /* ------------------------------------------------------------------ */
  const T = (k, name, cols, o) => Object.assign({ k, name, cols }, o || {});
  const SK = { sql: ['#38bdf8', 'SQL'], wide: ['#f97316', 'Wide-column'], obj: ['#fb923c', 'Object store'], kv: ['#f43f5e', 'In-memory KV'], authz: ['#a78bfa', 'Authz'], log: ['#eab308', 'Log'], search: ['#10b981', 'Search'], span: ['#818cf8', 'Spanner'] };
  const USERS = T('users', 'users', ['id BIGSERIAL pk', 'email TEXT uq', 'name TEXT', 'created_at TIMESTAMPTZ']);
  const ACL1 = ['doc_id UUID pk fk', 'principal_type TEXT pk', 'principal_id TEXT pk', 'role TEXT'];
  const OPS1 = ['doc_id UUID pk fk', 'rev BIGINT pk', 'author_id BIGINT', 'client_id TEXT uq', 'client_seq INT uq', 'op JSONB', 'created_at TIMESTAMPTZ'];
  const DOC1 = ['id UUID pk', 'owner_id BIGINT fk', 'title TEXT', 'head_rev BIGINT', 'snapshot_rev BIGINT', 'created_at TIMESTAMPTZ', 'updated_at TIMESTAMPTZ', 'deleted_at TIMESTAMPTZ'];
  const CMT = ['id UUID pk', 'doc_id UUID fk idx', 'parent_id UUID', 'author_id BIGINT', 'anchor JSONB', 'body TEXT', 'resolved BOOLEAN', 'created_at TIMESTAMPTZ idx'];
  const REVS = ['doc_id UUID pk', 'rev BIGINT pk', 'name TEXT', 'created_by BIGINT', 'created_at TIMESTAMPTZ'];
  const BLOBS = ['id UUID pk', 'doc_id UUID', 'object_key TEXT', 'sha256 BYTEA', 'bytes BIGINT', 'mime TEXT'];
  const DOC3 = ['doc_id UUID pk sk', 'owner_id BIGINT', 'title TEXT', 'snapshot_rev BIGINT', 'created_at TIMESTAMPTZ', 'updated_at TIMESTAMPTZ', 'deleted_at TIMESTAMPTZ'];
  const OPS3 = ['{doc_id}#{rev:020} ROWKEY rk', 'o:author INT64', 'o:client_id BYTES', 'o:client_seq INT64', 'o:op BYTES', 'o:ts TIMESTAMP'];
  const HEAD = ['{doc_id}#head ROWKEY rk', 'h:head_rev INT64', 'h:owner_epoch INT64', 'h:snapshot_rev INT64'];
  const SNAP3 = ['doc_id UUID pk sk', 'rev BIGINT pk', 'object_key TEXT', 'bytes INT'];
  const UDOCS = ['user_id BIGINT pk sk', 'doc_id UUID pk', 'role TEXT', 'title TEXT', 'owner_name TEXT', 'last_opened_at TIMESTAMPTZ idx'];
  const TUP = ['namespace TEXT pk', 'object_id TEXT pk', 'relation TEXT pk', 'subject TEXT pk'];
  const ES = ['doc_id KEYWORD', 'title TEXT', 'body TEXT', 'acl_principals KEYWORD[]', 'owner KEYWORD', 'updated_at DATE'];
  const TOPIC = (k, key) => T(k, k, [`key ${key} pk`, 'value PROTO'], { kind: 'topic' });
  const KAFKA = (o) => ({ id: 'kafka', name: 'Kafka', kind: 'log', sub: 'change stream (outbox relay)', tables: [
    TOPIC('doc-changes', 'doc_id'), TOPIC('acl-changes', 'object_id'), TOPIC('comment-events', 'doc_id'), TOPIC('notifications', 'user_id')].map((t) => Object.assign(t, o && o[t.k])) });

  const DB = {};
  DB.s0 = {
    glance: '1 store · 2 tables · ~50 MB',
    stores: [{ id: 'pg', name: 'Postgres (same VM)', kind: 'sql', sub: 'one database, no replicas', tables: [
      T('users', 'users', USERS.cols, { key: 'PK id · UNIQUE email', rows: 100, size: '~20 KB' }),
      T('documents', 'documents', ['id BIGSERIAL pk', 'owner_id BIGINT fk idx', 'title TEXT', 'content TEXT', 'version INT', 'updated_at TIMESTAMPTZ idx'], { key: 'PK id · INDEX (owner_id, updated_at DESC)', rows: 1e3, size: '~50 MB', note: 'content = the WHOLE doc, overwritten on every save' }),
    ] }],
    queries: [
      { t: 'Save (whole doc, last-writer-wins)', sql: 'UPDATE documents SET content=$1, version=version+1, updated_at=now()\nWHERE id=$2 [AND version=$3];   -- 0 rows ⇒ "reload"', touches: 'documents' },
      { t: 'Open', sql: 'SELECT title, content, version FROM documents WHERE id=$1;', touches: 'documents' },
      { t: 'My docs', sql: 'SELECT id, title FROM documents WHERE owner_id=$1\nORDER BY updated_at DESC LIMIT 50;', touches: 'documents' },
    ],
    pain: 'One column holds the whole doc: two people saving = one of them loses their work. No history, no ops, nothing to merge.',
  };
  DB.s1 = {
    glance: '1 store · 5 tables · op log +3.6 GB/day',
    stores: [{ id: 'pg', name: 'Postgres (same box as the app)', kind: 'sql', sub: 'one primary · nightly backups', tables: [
      T('users', 'users', USERS.cols, { key: 'PK id', rows: 1e4, size: '~2 MB' }),
      T('documents', 'documents', DOC1, { key: 'PK id (UUID)', rows: 1e5, size: '~30 MB', note: 'content moved out: head_rev + snapshot_rev point into the log' }),
      T('doc_operations', 'doc_operations', OPS1, { key: 'PK (doc_id, rev) · UNIQUE (doc_id, client_id, client_seq)', rows: 3e7, per: '/day', size: '+3.6 GB/day', note: 'append-only; rev is gap-free per doc' }),
      T('doc_snapshots', 'doc_snapshots', ['doc_id UUID pk fk', 'rev BIGINT pk', 'content JSONB'], { key: 'PK (doc_id, rev)', rows: 2e5, size: '~20 GB (TOAST)', note: 'every 500 ops or 60 s idle' }),
      T('doc_acl', 'doc_acl', ACL1, { key: 'PK (doc_id, principal_type, principal_id)', rows: 3e5, size: '~25 MB' }),
    ] }],
    queries: [
      { t: 'Commit an op (one txn)', sql: 'INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op)\nVALUES ($1, $head+1, …) ON CONFLICT (doc_id, client_id, client_seq) DO NOTHING;\nUPDATE documents SET head_rev=$head+1 WHERE id=$1 AND head_rev=$head;', touches: 'doc_operations,documents' },
      { t: 'Open = snapshot + tail', sql: 'SELECT rev, content FROM doc_snapshots WHERE doc_id=$1 ORDER BY rev DESC LIMIT 1;\nSELECT op FROM doc_operations WHERE doc_id=$1 AND rev > $snap ORDER BY rev;', touches: 'doc_snapshots,doc_operations' },
      { t: 'Can Bob edit?', sql: "SELECT role FROM doc_acl WHERE doc_id=$1 AND principal_type='user' AND principal_id=$2;", touches: 'doc_acl' },
    ],
    pain: 'doc_operations is the fastest-growing table on a single box; app, sockets and DB share one CPU. Lose the box ⇒ everyone is offline.',
  };
  const S2SQL = [
    T('users', 'users', USERS.cols, { key: 'PK id', rows: 1e6, size: '~150 MB' }),
    T('documents', 'documents', DOC1.concat(['owner_epoch BIGINT']), { key: 'PK id', rows: 2e7, size: '~6 GB', note: 'owner_epoch = fencing token of the current owner lease' }),
    T('doc_operations', 'doc_operations', OPS1.map((x) => x.replace('doc_id UUID pk fk', 'doc_id UUID pk fk part')), { key: 'PK (doc_id, rev) · PARTITION BY HASH (doc_id) ×16', rows: 9e8, per: '/day', size: '+110 GB/day', note: '16 hash partitions keep indexes & vacuum manageable' }),
    T('doc_snapshots', 'doc_snapshots', ['doc_id UUID pk fk', 'rev BIGINT pk', 'content JSONB'], { key: 'PK (doc_id, rev)', rows: 2e7, size: '~2 TB (TOAST)' }),
    T('doc_acl', 'doc_acl', ACL1, { key: 'PK (doc_id, principal_type, principal_id)', rows: 6e7, size: '~5 GB' }),
    T('comments', 'comments', CMT, { key: 'PK id · INDEX (doc_id, created_at)', rows: 1e8, size: '~30 GB', note: 'anchor re-mapped through later ops' }),
    T('doc_revisions', 'doc_revisions', REVS, { key: 'PK (doc_id, rev)', rows: 2e8, size: '~20 GB' }),
    T('blobs', 'blobs', BLOBS, { key: 'PK id', rows: 5e7, size: '~8 GB (+ bytes in object storage)' }),
    T('user_recent_docs', 'user_recent_docs', ['user_id BIGINT pk idx', 'doc_id UUID pk', 'last_opened_at TIMESTAMPTZ idx'], { key: 'PK (user_id, doc_id) · INDEX (user_id, last_opened_at DESC)', rows: 2e7, size: '~2 GB' }),
  ];
  const REDIS = [
    T('owner', 'doc:owner:{doc_id}', ['key STRING pk', 'value "collab-3|epoch=42"', 'TTL 10s'], { kind: 'kv', key: 'SET NX PX 10000 · renew every 3 s', rows: 2e4, size: '~2 MB' }),
    T('presence', 'presence:{doc_id}', ['key HASH pk', 'session→{user,cursor,color} FIELD', 'TTL 30s'], { kind: 'kv', key: 'HSET per session, TTL 30 s', rows: 2e4, size: '~20 MB' }),
    T('session', 'session:{sid}', ['key STRING pk', 'value user/doc'], { kind: 'kv', key: 'routing for reconnects', rows: 2e4, size: '~5 MB' }),
  ];
  DB.s2 = {
    glance: '3 stores · 12 tables · op log +110 GB/day',
    stores: [
      { id: 'pg', name: 'Postgres primary + 2 read replicas', kind: 'sql', sub: 'writes → primary · lists/opens → replicas', tables: S2SQL },
      { id: 'redis', name: 'Redis', kind: 'kv', sub: 'leases · presence · sessions (ephemeral)', tables: REDIS },
      { id: 'obj', name: 'Object storage', kind: 'obj', sub: 'images + backups', tables: [T('img', 'blobs/{sha256}', ['object_key PATH pk', 'bytes BLOB'], { kind: 'obj', key: 'content-addressed', rows: 5e7, size: '~10 TB' })] },
    ],
    queries: [
      { t: 'Fenced commit (owner with epoch 42)', sql: 'UPDATE documents SET head_rev=$rev, updated_at=now()\nWHERE id=$doc AND head_rev=$rev-1 AND owner_epoch=42;   -- 0 rows ⇒ I am no longer owner\nINSERT INTO doc_operations … ;   -- same txn', touches: 'documents,doc_operations' },
      { t: 'Take ownership', sql: 'SET doc:owner:d1 "collab-5|epoch=43" NX PX 10000\nUPDATE documents SET owner_epoch=43 WHERE id=$doc AND owner_epoch < 43;', touches: 'owner,documents' },
      { t: 'Recent docs', sql: 'SELECT doc_id FROM user_recent_docs WHERE user_id=$1\nORDER BY last_opened_at DESC LIMIT 50;   -- read replica', touches: 'user_recent_docs' },
    ],
    pain: '~0.9 B op rows/day (≈ 10K inserts/s avg, 30K peak) on one primary; vacuum and index bloat; the WAL is the bottleneck. "My docs" joins hit the same box.',
  };
  const sqlS3 = (n, sz) => [
    T('users', 'users', USERS.cols, { key: 'PK id · own unsharded keyspace', rows: n.users, size: sz.users }),
    T('documents', 'documents', DOC3, { key: 'PK doc_id · SHARD KEY doc_id', rows: n.docs, size: sz.docs, note: 'head_rev + owner_epoch moved to the Bigtable head row' }),
    T('doc_acl', 'doc_acl', ACL1.map((x) => x.replace('doc_id UUID pk fk', 'doc_id UUID pk sk')), { key: 'PK (doc_id, principal_type, principal_id) · shard doc_id', rows: n.docs * 3, size: sz.acl, note: 'share-dialog list; Zanzibar answers Check()' }),
    T('comments', 'comments', CMT.map((x) => x.replace('doc_id UUID fk idx', 'doc_id UUID sk idx')), { key: 'PK id · shard doc_id', rows: n.docs * 4, size: sz.cmt }),
    T('doc_revisions', 'doc_revisions', REVS.map((x) => x.replace('doc_id UUID pk', 'doc_id UUID pk sk')), { key: 'PK (doc_id, rev) · shard doc_id', rows: n.docs * 10, size: sz.revs }),
    T('blobs', 'blobs', BLOBS.map((x) => x.replace('doc_id UUID', 'doc_id UUID sk')), { key: 'PK id · shard doc_id', rows: n.docs * 2, size: sz.blobs }),
    T('snapshots', 'snapshots', SNAP3, { from: 'doc_snapshots', key: 'PK (doc_id, rev) · pointer rows only', rows: n.docs * 2, size: sz.snapRows, note: 'bytes moved to gs://snapshots/{doc_id}/{rev}.pb.zst' }),
    T('outbox', 'outbox', ['id BIGSERIAL pk', 'aggregate_id UUID', 'type TEXT', 'payload JSONB', 'created_at TIMESTAMPTZ'], { key: 'PK id · written in the same txn as the change', rows: 1e6, size: '~1 GB (drained)' }),
  ];
  DB.s3 = {
    glance: '8 stores · 22 tables/indexes/topics · op log +1.5 TB/day',
    stores: [
      { id: 'sql', name: 'Sharded SQL ×64 (Vitess/Citus)', kind: 'sql', sub: 'shard key doc_id · ~2.3 GB documents/shard', tables: sqlS3({ users: 2e7, docs: 5e8 }, { users: '~3 GB', docs: '~150 GB', acl: '~100 GB', cmt: '~600 GB', revs: '~500 GB', blobs: '~150 GB', snapRows: '~60 GB' }) },
      { id: 'udocs', name: 'user_docs keyspace', kind: 'sql', sub: 'sharded by user_id · fed async from the change stream', tables: [
        T('user_docs', 'user_docs', UDOCS, { from: 'user_recent_docs', key: 'PK (user_id, doc_id) · SHARD KEY user_id', rows: 2e9, size: '~400 GB', note: '"Recent" + "Shared with me" from one shard' })] },
      { id: 'bt', name: 'Bigtable — op log', kind: 'wide', sub: 'table doc_ops · row per op', tables: [
        T('doc_ops', 'doc_ops', OPS3, { from: 'doc_operations', key: 'ROW KEY {doc_id}#{rev:020} — tail = one prefix scan', rows: 1.25e10, per: '/day', size: '+1.5 TB/day' }),
        T('head', '{doc_id}#head row', HEAD, { key: 'CheckAndMutate IF head_rev=? AND owner_epoch=? — the commit point', rows: 5e8, size: '~30 GB', note: 'moved from documents.head_rev / owner_epoch' })] },
      { id: 'obj', name: 'Object storage (GCS)', kind: 'obj', sub: 'snapshots · images', tables: [
        T('gcs_snap', 'snapshots/{doc_id}/{rev}.pb.zst', ['object_key PATH pk', 'bytes ~100KB'], { kind: 'obj', key: 'immutable objects', rows: 1e9, size: '~50 TB' }),
        T('img', 'blobs/{sha256}', ['object_key PATH pk', 'bytes BLOB'], { kind: 'obj', key: 'content-addressed', rows: 1e9, size: '~0.5 PB' })] },
      { id: 'zan', name: 'Zanzibar-style authz', kind: 'authz', sub: 'relation tuples + check cache · zookies', tables: [
        T('tuples', 'relation_tuples', TUP, { key: "('doc','d123','editor','user:42')", rows: 1.5e9, size: '~150 GB' })] },
      KAFKA(),
      { id: 'es', name: 'Elasticsearch', kind: 'search', sub: 'debounced ~30 s/doc', tables: [T('es_docs', 'index docs', ES, { kind: 'idx', key: '_id = doc_id', rows: 5e8, size: '~10 TB' })] },
      { id: 'redis', name: 'Redis', kind: 'kv', sub: 'still: leases · presence · sessions', tables: REDIS.map((t) => Object.assign({}, t, { rows: 3e5 })) },
    ],
    queries: [
      { t: 'Fenced commit (Bigtable)', sql: 'MutateRow  d1#00000000000000001044  {o:op, o:client_seq=88, o:epoch=9}   -- if absent\nCheckAndMutate d1#head\n  IF h:head_rev = 1043 AND h:owner_epoch = 9  THEN SET h:head_rev = 1044', touches: 'doc_ops,head' },
      { t: 'Open: snapshot + tail', sql: "SELECT object_key FROM snapshots WHERE doc_id=$1 ORDER BY rev DESC LIMIT 1;   -- 1 shard\nGET gs://snapshots/d1/1000.pb.zst\nReadRows start='d1#…1001' end='d1#head'", touches: 'snapshots,gcs_snap,doc_ops' },
      { t: 'Recent / Shared with me (one shard)', sql: 'SELECT doc_id, title, role FROM user_docs WHERE user_id=$1\nORDER BY last_opened_at DESC LIMIT 50;', touches: 'user_docs' },
    ],
    pain: 'Storage is fine now. What breaks is compute: hot docs, 300K sockets on the same boxes that run OT, and one region.',
  };
  const s4Tables = (s) => s.map((st) => Object.assign({}, st, { tables: st.tables.slice() }));
  DB.s4 = { glance: '9 stores · 26 tables/indexes/topics · 30 days hot ≈ 450 TB', stores: s4Tables([
    { id: 'sql', name: 'Sharded SQL ×N (Vitess/Citus)', kind: 'sql', sub: 'shard key doc_id · resharded online', tables: sqlS3({ users: 2e8, docs: 5e9 }, { users: '~30 GB', docs: '~1.5 TB', acl: '~1 TB', cmt: '~6 TB', revs: '~5 TB', blobs: '~1.5 TB', snapRows: '~0.6 TB' }).concat([
      T('history_chunks', 'history_chunks', ['doc_id UUID pk sk', 'from_rev BIGINT pk', 'to_rev BIGINT', 'object_key TEXT'], { key: 'PK (doc_id, from_rev)', rows: 2e10, size: '~2 TB (+ PBs in GCS)', note: 'ops older than 30 days, "author × 5-min" groups' })]) },
    { id: 'udocs', name: 'user_docs keyspace', kind: 'sql', sub: 'sharded by user_id', tables: [T('user_docs', 'user_docs', UDOCS, { key: 'PK (user_id, doc_id) · SHARD KEY user_id', rows: 2e10, size: '~4 TB' })] },
    { id: 'bt', name: 'Bigtable — op log (hot tier)', kind: 'wide', sub: 'GC policy: 30 days', tables: [
      T('doc_ops', 'doc_ops', OPS3, { key: 'ROW KEY {doc_id}#{rev:020} · GC after 30 days', rows: 1.25e11, per: '/day', size: '+15 TB/day · ~450 TB hot', chg: 'tiered: hot 30 days, then compacted to history_chunks' }),
      T('head', '{doc_id}#head row', HEAD, { key: 'CheckAndMutate on head_rev + owner_epoch', rows: 5e9, size: '~300 GB' })] },
    { id: 'route', name: 'Routing store (Spanner / etcd-class)', kind: 'span', sub: 'strongly consistent · replaces Redis leases', tables: [
      T('doc_routes', 'doc_routes', ['doc_id UUID pk', 'session_server TEXT', 'epoch BIGINT', 'lease_expires_at TIMESTAMP'], { from: 'owner', key: 'PK doc_id · conditional takeover bumps epoch', rows: 2.5e6, size: '~250 MB' })] },
    { id: 'cache', name: 'Caches & counters', kind: 'kv', sub: 'all rebuildable', tables: [
      T('acl_cache', 'acl check cache', ['(user,rel,doc,zookie) KEY pk', 'allowed BOOL'], { kind: 'kv', key: 'never older than the zookie', rows: 1e8, size: '~10 GB' }),
      T('meta_cache', 'metadata cache', ['doc_id KEY pk', 'title,owner,snapshot_rev VALUE'], { kind: 'kv', key: 'TTL 60 s + invalidate on change', rows: 5e7, size: '~15 GB' }),
      T('snap_cache', 'recent-snapshot cache', ['doc_id KEY pk', 'snapshot ~100KB'], { kind: 'kv', key: 'LRU', rows: 1e6, size: '~100 GB' }),
      T('quotas', 'quotas', ['principal TEXT pk', 'resource TEXT pk', 'window_start TIMESTAMP pk', 'used INT'], { key: 'rate limits & load shedding', rows: 1e8, size: '~10 GB' }),
      T('presence', 'presence (gateway RAM)', ['doc_id KEY pk', 'user→cursor ≤10/s'], { from: 'presence', kind: 'kv', key: 'coalesced, TTL 30 s, never persisted', rows: 3e6, size: '~3 GB' })] },
  ]) };
  DB.s4.stores.splice(3, 0, DB.s3.stores[3], DB.s3.stores[4], DB.s3.stores[5], DB.s3.stores[6]);
  DB.s4.stores[3] = Object.assign({}, DB.s3.stores[3], { tables: DB.s3.stores[3].tables.map((t) => Object.assign({}, t, { rows: t.rows * 10, size: t.k === 'gcs_snap' ? '~500 TB' : '~5 PB' })) });
  DB.s4.stores[4] = Object.assign({}, DB.s3.stores[4], { tables: [Object.assign({}, DB.s3.stores[4].tables[0], { rows: 1.5e10, size: '~1.5 TB' })] });
  DB.s4.stores[6] = Object.assign({}, DB.s3.stores[6], { tables: [Object.assign({}, DB.s3.stores[6].tables[0], { rows: 5e9, size: '~100 TB' })] });
  DB.s4.queries = [
    { t: 'Claim a doc (routing table, fenced)', sql: "UPDATE doc_routes SET session_server='ds-17', epoch=epoch+1,\n  lease_expires_at=now()+INTERVAL '10s'\nWHERE doc_id=$1 AND lease_expires_at < now()   -- RETURNING epoch", touches: 'doc_routes' },
    { t: 'Commit (unchanged — still the head CAS)', sql: 'CheckAndMutate d1#head IF head_rev=$r-1 AND owner_epoch=$epoch THEN head_rev=$r', touches: 'doc_ops,head' },
    { t: 'Tiering job (daily)', sql: "ReadRows d1#… older than 30 days → write gs://history/d1/{from}-{to}\nINSERT INTO history_chunks (doc_id, from_rev, to_rev, object_key) VALUES (…);\n-- then Bigtable GC drops the rows", touches: 'history_chunks,doc_ops' },
  ];
  DB.s4.pain = '~125 B op rows/day; the store is fine but fan-out, hot docs and a single region are not. Global users pay 150 ms RTTs; a region outage is a global outage.';
  const s4t = (k) => { for (const st of DB.s4.stores) for (const t of st.tables) if (t.k === k) return t; return null; };
  const scale = (k, o) => Object.assign({}, s4t(k), o);
  const IL = 'INTERLEAVE IN PARENT documents';
  DB.s5 = {
    glance: '7 stores · Spanner global + regional op logs · +55 TB/day before compaction',
    stores: [
      { id: 'span', name: 'Spanner (global, external consistency)', kind: 'span', sub: 'metadata · ACL tuples · placement · user_docs', tables: [
        scale('users', { rows: 1e9, size: '~150 GB', key: 'PK id' }),
        T('documents', 'documents', DOC3.concat(['home_region STRING', 'cell_id STRING']).map((x) => x.replace(' sk', '')), { key: 'PK doc_id · home_region constrained by org policy', rows: 2e10, size: '~6 TB', note: 'home_region: EU docs stay in EU' }),
        scale('comments', { rows: 8e10, size: '~25 TB', key: 'PK (doc_id, id) · ' + IL, chg: IL }),
        scale('doc_revisions', { rows: 2e11, size: '~20 TB', key: 'PK (doc_id, rev) · ' + IL, chg: IL }),
        scale('snapshots', { rows: 4e10, size: '~2.5 TB', key: 'PK (doc_id, rev) · ' + IL, chg: IL }),
        scale('blobs', { rows: 4e10, size: '~6 TB', key: 'PK (doc_id, id) · ' + IL, chg: IL }),
        scale('doc_acl', { rows: 6e10, size: '~4 TB' }),
        scale('history_chunks', { rows: 8e10, size: '~8 TB' }),
        scale('outbox', { key: 'or Spanner change streams', size: '~10 GB (drained)' }),
        scale('tuples', { rows: 6e10, size: '~6 TB', key: 'Zanzibar runs on Spanner · zookie = commit timestamp' }),
        scale('user_docs', { rows: 1e11, size: '~20 TB', key: 'PK (user_id, doc_id)' }),
        T('doc_routes', 'doc_routes (placement)', ['doc_id UUID pk', 'home_region STRING', 'cell_id STRING', 'session_server TEXT', 'epoch BIGINT', 'lease_expires_at TIMESTAMP'], { key: 'PK doc_id · failover = txn that bumps epoch', rows: 1e7, size: '~1.5 GB' }),
      ] },
      { id: 'rlog', name: 'Regional op log (per home region)', kind: 'wide', sub: 'Bigtable / Spanner-regional · 3-zone sync quorum · async → paired region', tables: [
        T('oplog_regional', 'doc_ops (regional)', OPS3, { from: 'doc_ops', key: 'ROW KEY {doc_id}#{rev:020} · replicated async (lag ~1–3 s)', rows: 4.6e11, per: '/day', size: '+55 TB/day (all regions)' }),
        Object.assign({}, s4t('head'), { rows: 2e10, size: '~1.2 TB', key: 'CAS head_rev + owner_epoch · epoch also checked vs placement' })] },
      { id: 'obj', name: 'Object storage (multi-region)', kind: 'obj', sub: 'snapshots · history · images', tables: [scale('gcs_snap', { rows: 4e10, size: '~2 PB' }), scale('img', { rows: 4e10, size: '~20 PB' })] },
      Object.assign(KAFKA(), { name: 'Kafka (per region)', sub: 'change streams · residency-aware' }),
      { id: 'es', name: 'Search (per region)', kind: 'search', sub: 'index stays with the data\'s region', tables: [scale('es_docs', { rows: 2e10, size: '~400 TB' })] },
      { id: 'cache', name: 'Caches & counters (per cell)', kind: 'kv', sub: 'rebuildable', tables: DB.s4.stores[8].tables },
    ],
    queries: [
      { t: 'Where does d1 live?', sql: 'SELECT home_region, cell_id, session_server, epoch FROM doc_routes WHERE doc_id=@d;\n-- stale read (≤ 10 s) from the nearest replica is fine for routing', touches: 'doc_routes' },
      { t: 'Region failover for d1 (one Spanner txn)', sql: "UPDATE documents SET home_region='us-central' WHERE doc_id=@d;\nUPDATE doc_routes SET home_region='us-central', cell_id='us-c1', epoch=epoch+1 WHERE doc_id=@d;", touches: 'documents,doc_routes' },
      { t: 'Open with interleaved children (one split, one read)', sql: 'SELECT d.title, s.object_key, c.body FROM documents d\n  JOIN snapshots s USING (doc_id) LEFT JOIN comments c USING (doc_id)\nWHERE d.doc_id=@d ORDER BY s.rev DESC LIMIT 1;', touches: 'documents,snapshots,comments' },
    ],
    pain: 'RPO ≈ replication lag for a full-region loss; placement and residency rules are now the riskiest code. Moving a hot doc between regions must be an epoch-fenced handoff.',
  };
  DB.hld = DB.s4;
  const DBV = {
    dop: { base: 's4', only: ['doc_ops', 'head', 'doc-changes'], queries: [
      { t: '① op row (only if absent)', sql: "CheckAndMutate 'd1#00000000000000001044'\n  IF column o:op does NOT exist THEN Put {o:op, o:client_id=tabA, o:client_seq=88, o:epoch=9}", touches: 'doc_ops' },
      { t: '② head CAS = commit point', sql: "CheckAndMutate 'd1#head'\n  IF h:head_rev = 1043 AND h:owner_epoch = 9\n  THEN Put h:head_rev = 1044          -- false ⇒ fenced or lost a race", touches: 'head' },
      { t: 'Alternative: one SQL / Spanner transaction', sql: 'BEGIN;\nUPDATE documents SET head_rev=1044 WHERE id=$d AND head_rev=1043 AND owner_epoch=9;\nINSERT INTO doc_operations (doc_id, rev, client_id, client_seq, op) VALUES (…);\nCOMMIT;', touches: 'doc_ops,head' }] },
    dopen: { base: 's4', only: ['documents', 'tuples', 'doc_routes', 'snapshots', 'snap_cache', 'gcs_snap', 'doc_ops', 'head', 'user_docs'] },
    dpres: { base: 's4', only: ['doc_ops', 'head', 'presence'], queries: [
      { t: 'Presence update (ephemeral)', sql: 'presence[d1][alice] = {cursor:121, sel:[118,121], color:"#f97316", ts}\n-- in gateway / fan-out RAM, TTL 30 s, flushed every ~100 ms, never written to disk', touches: 'presence' },
      { t: 'Viewer resync', sql: "ReadRows start='d1#…{N+1}' end='d1#head'   -- or the viewer snapshot cache", touches: 'doc_ops,head' }] },
    dacl: { base: 's4', only: ['tuples', 'acl_cache', 'doc_acl', 'outbox', 'acl-changes', 'user_docs', 'es_docs'], queries: [
      { t: 'Share = Write tuple (returns zookie)', sql: "Write(+ doc:d1#editor@user:bob)  → zookie(T)\nINSERT INTO doc_acl VALUES ('d1','user','bob','editor');  INSERT INTO outbox …", touches: 'tuples,doc_acl,outbox' },
      { t: 'Check at least as fresh as the zookie', sql: 'Check(user:bob, editor, doc:d1, at_least=zookie(T))  → allowed\n-- rewrites: editor ⊇ owner; viewer ⊇ editor ∪ parent#viewer', touches: 'tuples,acl_cache' },
      { t: '"Shared with me" (derived, async)', sql: "INSERT INTO user_docs (user_id, doc_id, role, title, …) VALUES ('bob','d1','editor',…)\n-- from the acl-changes topic", touches: 'user_docs,acl-changes' }] },
    dregion: { base: 's5', only: ['documents', 'doc_routes', 'oplog_regional', 'head'] },
  };

  /* ------------------------------------------------------------------ */
  /* SVG engine (adapted from the Uber whiteboard module)                */
  /* ------------------------------------------------------------------ */
  const KC = { client: '#cbd5e1', edge: '#a78bfa', proxy: '#a78bfa', svc: '#60a5fa', data: '#f97316', store: '#fb923c', cache: '#f43f5e', queue: '#eab308', stream: '#22d3ee', analytics: '#10b981', ext: '#94a3b8', cell: '#60a5fa' };
  const KLBL = { client: 'Client', edge: 'Edge / LB / gateway', proxy: 'Proxy / pooler', svc: 'Service / server', data: 'Database (source of truth)', store: 'Object storage', cache: 'In-memory store / cache', queue: 'Log / queue', stream: 'Realtime / sockets', analytics: 'Analytics', ext: 'External vendor', cell: 'Cell (= an S4 stack)' };
  const EC = { sync: '#94a3b8', async: '#eab308', stream: '#22d3ee', repl: '#f97316' };
  const EDASH = { sync: '', async: '7 5', stream: '', repl: '2 4' };
  const EW = { sync: 1.6, async: 1.6, stream: 2.6, repl: 1.8 };
  const ELBL = { sync: 'sync request (RPC / HTTP / SQL)', async: 'async (via log / queue)', stream: 'stream / long-lived socket', repl: 'replication' };
  const xe = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const f1 = (v) => Math.round(v * 10) / 10;
  let UID = 0;

  function nmap(d) { if (!d._nm) { d._nm = {}; d.nodes.forEach((n) => { d._nm[n.id] = n; }); } return d._nm; }
  function hit(n, tx, ty) {
    const dx = tx - n.x, dy = ty - n.y;
    if (!dx && !dy) return [n.x, n.y];
    const hw = n.w / 2 + 4, hh = n.h / 2 + 4;
    const s = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
    return [n.x + dx * s, n.y + dy * s];
  }
  function geom(a, b, bend) {
    if (bend) {
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1;
      const cx = mx + (-dy / L) * bend, cy = my + (dx / L) * bend;
      const p = hit(a, cx, cy), q = hit(b, cx, cy);
      const pt = (t) => { const u = 1 - t; return [u * u * p[0] + 2 * u * t * cx + t * t * q[0], u * u * p[1] + 2 * u * t * cy + t * t * q[1]]; };
      return { p, q, pt, d: `M${f1(p[0])},${f1(p[1])} Q${f1(cx)},${f1(cy)} ${f1(q[0])},${f1(q[1])}` };
    }
    const p = hit(a, b.x, b.y), q = hit(b, a.x, a.y);
    const pt = (t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    return { p, q, pt, d: `M${f1(p[0])},${f1(p[1])} L${f1(q[0])},${f1(q[1])}` };
  }
  function geo(d) {
    if (!d._geo) { const m = nmap(d); d._geo = d.edges.map((e) => (m[e.f] && m[e.t] ? geom(m[e.f], m[e.t], e.bend) : null)); }
    return d._geo;
  }
  // Find the edge a flow step travels on (either direction). Returns {i, rev} or null.
  function findEdge(d, f, t) {
    for (let i = 0; i < d.edges.length; i++) { const e = d.edges[i]; if (e.f === f && e.t === t) return { i, rev: false }; }
    for (let i = 0; i < d.edges.length; i++) { const e = d.edges[i]; if (e.f === t && e.t === f) return { i, rev: true }; }
    return null;
  }
  function stepPath(d, f, t) {
    const fe = findEdge(d, f, t);
    if (fe) { const g = geo(d)[fe.i]; return { i: fe.i, pt: fe.rev ? (x) => g.pt(1 - x) : g.pt }; }
    const m = nmap(d); if (!m[f] || !m[t]) return null;
    const g = geom(m[f], m[t], 0); return { i: -1, pt: g.pt, d: g.d };
  }

  // Diff vs previous stage: {nodes:{id:'new'|'chg'}, edges:{idx:true}, added[], removed[], changed[]}
  function diffOf(d) {
    const out = { nodes: {}, edges: {}, added: [], removed: [], changed: [], edgesAdded: 0 };
    const p = d.prev && D[d.prev];
    if (!p || d.zoomOut) return out;
    const pm = nmap(p), m = nmap(d);
    d.nodes.forEach((n) => {
      const o = pm[n.id];
      if (!o) { out.nodes[n.id] = 'new'; out.added.push(n); }
      else if (o.label !== n.label) { out.nodes[n.id] = 'chg'; out.changed.push([o, n]); }
    });
    p.nodes.forEach((o) => { if (!m[o.id]) out.removed.push(o); });
    const pk = {}; p.edges.forEach((e) => { pk[e.f + '>' + e.t] = 1; pk[e.t + '>' + e.f] = 1; });
    d.edges.forEach((e, i) => { if (!pk[e.f + '>' + e.t]) { out.edges[i] = true; out.edgesAdded++; } });
    return out;
  }

  function lblLayout(e, g) {
    const c = g.pt(e.lt || 0.5), Wd = (x) => x.length * 5.7 + 10;
    let lines = [e.label];
    if (!e.bend) {
      const dx = Math.abs(g.q[0] - g.p[0]), dy = Math.abs(g.q[1] - g.p[1]);
      if (dx > dy && Wd(e.label) > Math.hypot(dx, dy) - 6 && e.label.indexOf(' ') > 0) {
        let best = -1;
        for (let i = 0; i < e.label.length; i++) if (e.label[i] === ' ' && (best < 0 || Math.abs(i - e.label.length / 2) < Math.abs(best - e.label.length / 2))) best = i;
        lines = [e.label.slice(0, best), e.label.slice(best + 1)];
      }
    }
    const w = Math.max.apply(null, lines.map(Wd)), h = lines.length * 13 + 3;
    return { c, lines, w, h, r: [c[0] - w / 2, c[1] - h / 2, c[0] + w / 2, c[1] + h / 2] };
  }
  function fitText(text, maxW, base, k) { const need = String(text).length * base * k; return need > maxW ? Math.max(8, f1(base * maxW / need)) : base; }
  function pill(x, y, text, bg, fg, anchor) {
    const w = String(text).length * 6.1 + 14, x0 = anchor === 'end' ? x - w : x;
    return `<rect x="${f1(x0)}" y="${f1(y - 9)}" width="${f1(w)}" height="17" rx="8.5" fill="${bg}"/><text x="${f1(x0 + w / 2)}" y="${f1(y + 3.5)}" text-anchor="middle" font-size="10" font-weight="700" fill="${fg}">${xe(text)}</text>`;
  }

  // Place NEW/CHANGED and 🔥 pills on the node corner/side that collides with the fewest edges, labels, nodes and pills.
  function pillLayout(d, df, labels) {
    const ck = (df.nodes ? Object.keys(df.nodes).join(',') : '') + '|' + labels;
    if (d._pl && d._pl.k === ck) return d._pl.v;
    const G = geo(d), pts = [], lrs = [], out = [];
    d.edges.forEach((e, i) => { const g = G[i]; if (!g) return; for (let t = 0.02; t <= 0.98; t += 0.01) pts.push(g.pt(t)); if (labels && e.label) lrs.push(lblLayout(e, g).r); });
    const nrs = d.nodes.map((n) => [n.x - n.w / 2, n.y - n.h / 2, n.x + n.w / 2, n.y + n.h / 2]);
    const ov = (a, b) => a[0] < b[2] + 1 && b[0] < a[2] + 1 && a[1] < b[3] + 1 && b[1] < a[3] + 1;
    const cost = (r, id) => {
      let c = 0;
      if (r[0] < 2 || r[1] < 2 || r[2] > d.W - 2 || r[3] > d.H - 2) c += 100;
      pts.forEach((p) => { if (p[0] > r[0] - 2 && p[0] < r[2] + 2 && p[1] > r[1] - 2 && p[1] < r[3] + 2) c += 1; });
      lrs.forEach((l) => { if (ov(r, l)) c += 30; });
      d.nodes.forEach((n, j) => { if (n.id !== id && ov(r, nrs[j])) c += 100; });
      out.forEach((q) => { if (ov(r, q.r)) c += 100; });
      return c;
    };
    const place = (n, t, bg, pref) => {
      const w = String(t).length * 6.1 + 14, x0 = n.x - n.w / 2, y0 = n.y - n.h / 2;
      const C = { tl: [x0 - 4, y0 - 11], tr: [x0 + n.w + 4 - w, y0 - 11], bl: [x0 - 4, y0 + n.h - 6], br: [x0 + n.w + 4 - w, y0 + n.h - 6], tc: [n.x - w / 2, y0 - 11], bc: [n.x - w / 2, y0 + n.h - 6] };
      let best = null;
      pref.forEach((k, i) => { const r = [C[k][0], C[k][1], C[k][0] + w, C[k][1] + 17], v = cost(r, n.id) + i * 0.01; if (!best || v < best.v) best = { v, r }; });
      out.push({ id: n.id, t, bg, r: best.r, cost: Math.floor(best.v) });
    };
    d.nodes.forEach((n) => { const st = df.nodes && df.nodes[n.id]; if (st) place(n, st === 'new' ? 'NEW' : 'CHANGED', st === 'new' ? '#16a34a' : '#ca8a04', ['tl', 'bl', 'tr', 'br', 'tc', 'bc']); });
    d.nodes.forEach((n) => { if (d.hot && d.hot[n.id]) place(n, '🔥 ' + d.hot[n.id], '#b91c1c', ['tr', 'br', 'tc', 'bc', 'bl', 'tl']); });
    d._pl = { k: ck, v: out };
    return out;
  }

  /*
   * o: { diff, labels, revealed:Set|null, current:id, sel:id, active:edgeIdx, ghost:{d}, recall:{num:{id:n}, filled:{id:label}, checked, pick}, thumb }
   */
  function renderSVG(d, o) {
    o = o || {};
    const u = 'h' + (++UID), m = nmap(d), G = geo(d), df = o.diff ? diffOf(d) : { nodes: {}, edges: {} };
    const shown = (id) => !o.revealed || o.revealed.has(id);
    let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${d.W} ${d.H}" width="100%" font-family="Inter, system-ui, -apple-system, Segoe UI, sans-serif" class="hsvg">`;
    s += '<defs>';
    Object.keys(EC).concat(['hl']).forEach((k) => {
      s += `<marker id="${u}-${k}" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="${k === 'stream' ? 12 : 10}" markerHeight="${k === 'stream' ? 12 : 10}" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${k === 'hl' ? '#ffffff' : EC[k]}"/></marker>`;
    });
    s += '</defs>';
    s += `<rect width="${d.W}" height="${d.H}" fill="#0b1020"/>`;
    (d.groups || []).forEach((g) => {
      s += `<rect x="${g.x}" y="${g.y}" width="${g.w}" height="${g.h}" rx="14" fill="${g.color}" fill-opacity=".05" stroke="${g.color}" stroke-opacity=".55" stroke-dasharray="6 5"/>`;
      if (!o.thumb) s += `<text x="${g.x + 12}" y="${g.y + 18}" font-size="12" font-weight="700" fill="${g.color}">${xe(g.label)}</text>`;
    });
    // edges
    d.edges.forEach((e, i) => {
      const g = G[i]; if (!g || !shown(e.f) || !shown(e.t)) return;
      const act = o.active === i, col = act ? '#ffffff' : EC[e.kind], w = act ? 3.4 : EW[e.kind];
      const mk = `url(#${u}-${act ? 'hl' : e.kind})`;
      s += `<g class="he" data-i="${i}">`;
      if (df.edges[i]) s += `<path d="${g.d}" fill="none" stroke="#22c55e" stroke-opacity=".35" stroke-width="9" stroke-linecap="round"/>`;
      s += `<path d="${g.d}" fill="none" stroke="${col}" stroke-width="${w}"${EDASH[e.kind] && !act ? ` stroke-dasharray="${EDASH[e.kind]}"` : ''} marker-end="${mk}"${e.bi ? ` marker-start="${mk}"` : ''}${act ? '' : ' stroke-opacity=".9"'}/>`;
      if (o.labels && e.label && !o.thumb) {
        const L = lblLayout(e, g);
        s += `<rect x="${f1(L.r[0])}" y="${f1(L.r[1])}" width="${f1(L.w)}" height="${L.h}" rx="4" fill="#0b1020" fill-opacity=".92" stroke="${col}" stroke-opacity=".35"/>`;
        L.lines.forEach((ln, j) => { s += `<text x="${f1(L.c[0])}" y="${f1(L.r[1] + 12 + j * 13)}" text-anchor="middle" font-size="10.5" fill="${act ? '#fff' : '#cbd5e1'}">${xe(ln)}</text>`; });
      }
      s += '</g>';
    });
    if (o.ghost) s += `<path d="${o.ghost}" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-dasharray="4 4" marker-end="url(#${u}-hl)"/>`;
    // nodes
    d.nodes.forEach((n) => {
      if (!shown(n.id)) return;
      const col = KC[n.kind] || '#60a5fa', x0 = n.x - n.w / 2, y0 = n.y - n.h / 2;
      const rc = o.recall, num = rc && rc.num[n.id];
      const isCur = o.current === n.id, isSel = o.sel === n.id;
      s += `<g class="hn" data-id="${n.id}" style="cursor:pointer">`;
      if (isCur) s += `<rect x="${x0 - 6}" y="${y0 - 6}" width="${n.w + 12}" height="${n.h + 12}" rx="12" fill="none" stroke="${col}" stroke-opacity=".45" stroke-width="6"/>`;
      if (rc) {
        const fill = rc.filled[n.id];
        let st = '#475569';
        if (rc.checked && fill) st = fill === n.label ? '#22c55e' : '#ef4444';
        else if (rc.checked) st = '#ef4444';
        if (rc.pick === n.id) st = '#ffffff';
        s += `<rect x="${x0}" y="${y0}" width="${n.w}" height="${n.h}" rx="9" fill="#111a2e" stroke="${st}" stroke-width="${rc.pick === n.id ? 3 : 2}" stroke-dasharray="${fill ? '' : '5 4'}"/>`;
        s += `<circle cx="${x0 + 14}" cy="${y0 + 14}" r="10" fill="#22304d"/><text x="${x0 + 14}" y="${y0 + 18}" text-anchor="middle" font-size="11" font-weight="700" fill="#e2e8f0">${num}</text>`;
        if (fill) s += `<text x="${n.x + 8}" y="${n.y + 5}" text-anchor="middle" font-size="${fitText(fill, n.w - 36, 12.5, 0.56)}" font-weight="700" fill="#e2e8f0">${xe(fill)}</text>`;
        if (rc.checked && fill !== n.label) s += `<text x="${n.x}" y="${y0 + n.h + 14}" text-anchor="middle" font-size="10" fill="#22c55e">${xe(n.label)}</text>`;
        s += '</g>';
        return;
      }
      s += `<rect x="${x0}" y="${y0}" width="${n.w}" height="${n.h}" rx="9" fill="${col}" fill-opacity=".13" stroke="${isSel ? '#ffffff' : col}" stroke-width="${isSel ? 2.6 : 1.6}"${n.kind === 'ext' ? ' stroke-dasharray="5 4"' : ''}/>`;
      if (n.kind === 'cell') s += `<rect x="${x0 + 4}" y="${y0 + 4}" width="${n.w - 8}" height="${n.h - 8}" rx="6" fill="none" stroke="${col}" stroke-opacity=".4"/>`;
      if (n.kind === 'data' || n.kind === 'store') s += `<path d="M${x0 + 8},${y0 + 7} q${n.w / 2 - 8},8 ${n.w - 16},0" fill="none" stroke="${col}" stroke-opacity=".5"/>`;
      const ly = n.sub && !o.thumb ? n.y - 3 : n.y + 5;
      s += `<text x="${n.x}" y="${ly}" text-anchor="middle" font-size="${fitText(n.label, n.w - 14, 13, 0.58)}" font-weight="700" fill="#f1f5f9">${xe(n.label)}</text>`;
      if (n.sub && !o.thumb) s += `<text x="${n.x}" y="${n.y + 14}" text-anchor="middle" font-size="${fitText(n.sub, n.w - 12, 10.5, 0.55)}" fill="#94a3b8">${xe(n.sub)}</text>`;
      s += '</g>';
    });
    if (!o.thumb && !o.recall) pillLayout(d, df, !!o.labels).forEach((p) => { if (shown(p.id)) s += pill(p.r[0], p.r[1] + 9, p.t, p.bg, '#fff'); });
    s += `<circle class="hdot" r="7" cx="-20" cy="-20" fill="#ffffff" stroke="#60a5fa" stroke-width="3"/>`;
    s += '</svg>';
    return s;
  }

  function legendHTML() {
    const ks = ['client', 'edge', 'svc', 'data', 'store', 'cache', 'queue', 'stream', 'analytics', 'ext', 'cell'];
    let h = '<div class="hl-legend">';
    ks.forEach((k) => { h += `<span><i style="border-color:${KC[k]};background:${KC[k]}22${k === 'ext' ? ';border-style:dashed' : ''}"></i>${KLBL[k]}</span>`; });
    Object.keys(EC).forEach((k) => {
      h += `<span><svg width="34" height="10"><line x1="1" y1="5" x2="33" y2="5" stroke="${EC[k]}" stroke-width="${EW[k]}"${EDASH[k] ? ` stroke-dasharray="${EDASH[k]}"` : ''}/></svg>${ELBL[k]}</span>`;
    });
    h += '<span><b class="hl-b" style="background:#16a34a">NEW</b> added at this stage</span><span><b class="hl-b" style="background:#ca8a04">CHANGED</b> same box, new role</span><span><b class="hl-b" style="background:#b91c1c">🔥</b> what breaks next</span>';
    return h + '</div>';
  }

  /* ------------------------------------------------------------------ */
  /* Page sections                                                       */
  /* ---------------- 🗄️ DB panel: diff + renderer ---------------- */
  const FLAG = { pk: ['🔑', 'primary key'], rk: ['🔑', 'row key'], sk: ['🧩', 'shard key'], fk: ['↗', 'foreign key'], idx: ['⚡', 'indexed'], uq: ['◆', 'unique'], part: ['▦', 'partition key'] };
  const colName = (s) => s.split(' ')[0];
  function colParts(s) {
    const p = s.split(' '), flags = [], type = [];
    p.slice(1).forEach((x) => { if (FLAG[x]) flags.push(x); else type.push(x); });
    return { name: p[0], type: type.join(' '), flags };
  }
  function fmtN(n) {
    if (n == null) return '';
    const u = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
    for (const [v, s] of u) if (n >= v) { const x = n / v; return (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10) + ' ' + s; }
    return String(n);
  }
  function dbTables(db) { const out = []; db.stores.forEach((st) => st.tables.forEach((t) => out.push({ t, st }))); return out; }
  function dbView(key) {
    const v = DBV[key];
    if (!v) return { db: DB[key], diff: dbDiff(key), deep: false };
    const base = DB[v.base], only = new Set(v.only);
    const stores = base.stores.map((st) => Object.assign({}, st, { tables: st.tables.filter((t) => only.has(t.k)) })).filter((st) => st.tables.length);
    const queries = v.queries || base.queries.filter((q) => q.touches.split(',').some((k) => only.has(k)));
    return { db: { stores, queries, glance: `subset of ${D[v.base].short.split(' ·')[0]} — the tables this deep dive touches`, pain: '' }, diff: null, deep: true };
  }
  // Diff of tables vs the previous stage: {k: {st, add[], rem[], from, why}}, dropped[]
  function dbDiff(key) {
    const d = D[key], pk = d && d.prev;
    if (!pk || !DB[pk] || !DB[key]) return null;
    const prev = {}, out = { t: {}, dropped: [] }, claimed = {};
    dbTables(DB[pk]).forEach((x) => { prev[x.t.k] = x; });
    dbTables(DB[key]).forEach(({ t, st }) => {
      const o = prev[t.k] || (t.from && prev[t.from]);
      if (!o) { out.t[t.k] = { st: 'new' }; return; }
      claimed[o.t.k] = 1;
      const pc = o.t.cols.map(colName), cc = t.cols.map(colName), remodel = o.st.kind !== st.kind || t.kind === 'kv';
      const add = remodel ? [] : cc.filter((x) => pc.indexOf(x) < 0), rem = remodel ? [] : o.t.cols.filter((x) => cc.indexOf(colName(x)) < 0);
      const renamed = o.t.k !== t.k, moved = o.st.id !== st.id;
      let s = '';
      if (moved || renamed) s = 'moved'; else if (add.length || rem.length || (t.chg && t.chg !== o.t.chg)) s = 'chg';
      const why = [o.st.kind !== st.kind ? `remodelled: ${SK[o.st.kind][1]} → ${SK[st.kind][1]}` : '', t.chg && t.chg !== o.t.chg ? t.chg : ''].filter(Boolean).join(' · ');
      out.t[t.k] = { st: s, add, rem, from: renamed ? o.t.name : '', fromStore: moved ? o.st.name : '', why };
    });
    Object.keys(prev).forEach((k) => {
      if (claimed[k] || out.t[k]) return;
      const by = dbTables(DB[key]).find((x) => x.t.from === k);
      out.dropped.push({ name: prev[k].t.name, store: prev[k].st.name, by: by ? by.t.name : '' });
    });
    return out;
  }
  const DBST = { new: ['NEW', '#16a34a'], moved: ['MOVED', '#2563eb'], chg: ['CHANGED', '#ca8a04'] };
  function cardHTML(t, st, df, hl) {
    const s = df && df.st, kc = SK[st.kind] ? SK[st.kind][0] : '#38bdf8';
    let h = `<div class="db-card${s ? ' db-' + s : ''}${hl && hl.has(t.k) ? ' hot' : ''}" data-t="${xe(t.k)}" style="--kc:${kc}">`;
    h += `<div class="db-ch"><b>${xe(t.name)}</b>${s ? `<span class="db-st" style="background:${DBST[s][1]}">${DBST[s][0]}</span>` : ''}</div>`;
    if (t.key) h += `<div class="db-key">${xe(t.key)}</div>`;
    h += '<ul class="db-cols">';
    t.cols.forEach((cs) => {
      const p = colParts(cs), added = df && df.st && df.st !== 'new' && df.add.indexOf(p.name) >= 0;
      h += `<li class="${added ? 'add' : ''}${p.flags.some((f) => f === 'pk' || f === 'rk') ? ' key' : ''}"><span class="db-fl">${p.flags.map((f) => `<i title="${FLAG[f][1]}">${FLAG[f][0]}</i>`).join('')}</span><span class="db-cn">${added ? '+ ' : ''}${xe(p.name)}</span><span class="db-ct">${xe(p.type)}</span></li>`;
    });
    if (df && df.rem) df.rem.forEach((cs) => { h += `<li class="rem"><span class="db-fl"></span><span class="db-cn">− ${xe(colName(cs))}</span><span class="db-ct">${xe(colParts(cs).type)}</span></li>`; });
    h += '</ul>';
    if (df && (df.from || df.fromStore || df.why)) h += `<div class="db-why">${df.from ? `was <b>${xe(df.from)}</b>` : ''}${df.from && df.fromStore ? ' · ' : ''}${df.fromStore ? `moved from <b>${xe(df.fromStore)}</b>` : ''}${df.why ? `${df.from || df.fromStore ? ' · ' : ''}${xe(df.why)}` : ''}</div>`;
    if (t.rows != null) {
      const pct = Math.max(4, Math.min(100, Math.log10(Math.max(1, t.rows)) / 12 * 100));
      h += `<div class="db-sz"><div class="db-bar"><i style="width:${f1(pct)}%"></i></div><span>~${fmtN(t.rows)} rows${t.per || ''}</span><span>${xe(t.size || '')}</span></div>`;
    }
    if (t.note) h += `<div class="db-note">${xe(t.note)}</div>`;
    return h + '</div>';
  }
  function dbHTML(key, hl) {
    const v = dbView(key), db = v.db, df = v.diff;
    if (!db) return '';
    const nT = dbTables(db).length;
    let h = `<div class="db-head"><b>🗄️ Database at this stage</b><span class="db-gl">${xe(db.glance || '')}</span><span class="db-cnt">${db.stores.length} stores · ${nT} tables</span></div>`;
    h += '<div class="db-leg"><span>🔑 primary / row key</span><span>🧩 shard key</span><span>↗ foreign key</span><span>⚡ index</span><span>◆ unique</span><span>▦ partition</span>' + (df ? '<span><b class="hl-b" style="background:#16a34a">NEW</b> table</span><span><b class="hl-b" style="background:#2563eb">MOVED</b> new store / renamed</span><span><b class="hl-b" style="background:#ca8a04">CHANGED</b> columns / policy</span><span class="add">+ column added</span><span class="rem">− column removed</span>' : '') + '<span>bar = rows (log scale)</span></div>';
    h += '<div class="db-stores">';
    db.stores.forEach((st) => {
      const kc = SK[st.kind] || SK.sql;
      h += `<section class="db-store" style="--kc:${kc[0]}"><header><span class="db-kind">${kc[1]}</span><b>${xe(st.name)}</b><small>${xe(st.sub || '')}</small></header><div class="db-cards">`;
      st.tables.forEach((t) => { h += cardHTML(t, st, df && df.t[t.k], hl); });
      h += '</div></section>';
    });
    h += '</div>';
    if (df && df.dropped.length) h += `<div class="db-drop"><b>Dropped / replaced vs previous stage:</b> ${df.dropped.map((x) => `<span class="rem">${xe(x.name)}</span> <small>(${xe(x.store)}${x.by ? ' → ' + xe(x.by) : ''})</small>`).join(' · ')}</div>`;
    h += `<div class="db-qs"><b>Key queries</b>${db.queries.map((q) => `<div class="db-q${hl && q.touches.split(',').some((k) => hl.has(k)) ? ' hot' : ''}" data-touch="${xe(q.touches)}"><div>${xe(q.t)}</div><pre>${xe(q.sql)}</pre></div>`).join('')}</div>`;
    if (db.pain) h += `<div class="db-pain">🔥 <b>Where the data layer hurts next:</b> ${xe(db.pain)}</div>`;
    return h;
  }
  const STYLE = `<style>
  .m-hld-whiteboard .hsvg{display:block;border-radius:10px}
  .m-hld-whiteboard .hw-pick{display:flex;flex-wrap:wrap;gap:14px;margin:6px 0 10px}
  .m-hld-whiteboard .hw-grp{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
  .m-hld-whiteboard .hw-grp>span{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin-right:2px}
  .m-hld-whiteboard .hw-b{background:#111a2e;border:1px solid var(--border);color:var(--text);border-radius:8px;padding:5px 10px;font-size:12.5px;cursor:pointer}
  .m-hld-whiteboard .hw-b:hover{border-color:var(--accent)}
  .m-hld-whiteboard .hw-b.on{background:var(--accent);color:#0b1020;border-color:var(--accent);font-weight:700}
  .m-hld-whiteboard .hw-bar{display:flex;flex-wrap:wrap;gap:14px;align-items:center;font-size:13px;color:var(--muted);margin-bottom:8px}
  .m-hld-whiteboard .hw-main{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:12px;align-items:start}
  @media (max-width:1100px){.m-hld-whiteboard .hw-main{grid-template-columns:1fr}}
  .m-hld-whiteboard .hw-title{font-weight:700;margin:0 0 6px;font-size:15px}
  .m-hld-whiteboard .hw-title small{color:var(--muted);font-weight:400;margin-left:8px}
  .m-hld-whiteboard .hw-side{background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:12px 14px;font-size:13px;max-height:760px;overflow:auto}
  .m-hld-whiteboard .hw-side h4{margin:10px 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--accent)}
  .m-hld-whiteboard .hw-side h4:first-child{margin-top:0}
  .m-hld-whiteboard .hw-side ul{margin:0;padding-left:18px}
  .m-hld-whiteboard .hw-side li{margin:3px 0}
  .m-hld-whiteboard .hw-side .say{border-left:3px solid var(--good);padding:6px 10px;background:#22c55e14;border-radius:4px;font-style:italic}
  .m-hld-whiteboard .hw-modes{margin-top:12px;background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:12px}
  .m-hld-whiteboard .hw-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  .m-hld-whiteboard .hw-narr{margin:10px 0 0;padding-left:22px;font-size:13px}
  .m-hld-whiteboard .hw-narr li{margin:3px 0;color:var(--muted)}
  .m-hld-whiteboard .hw-narr li.cur{color:var(--text);font-weight:600}
  .m-hld-whiteboard .hw-narr li.done{color:#cbd5e1}
  .m-hld-whiteboard .hw-narr li b{color:var(--accent)}
  .m-hld-whiteboard .hw-drawsay{margin-top:10px;font-size:14px;min-height:44px}
  .m-hld-whiteboard .hw-diff{margin-top:12px;font-size:13px}
  .m-hld-whiteboard .hw-diff .add{color:var(--good)} .m-hld-whiteboard .hw-diff .rem{color:var(--bad);text-decoration:line-through} .m-hld-whiteboard .hw-diff .chg{color:var(--warn)}
  .m-hld-whiteboard .hl-legend{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:11.5px;color:var(--muted);margin-top:8px}
  .m-hld-whiteboard .hl-legend span{display:inline-flex;align-items:center;gap:6px}
  .m-hld-whiteboard .hl-legend i{display:inline-block;width:16px;height:11px;border:1.6px solid;border-radius:3px}
  .m-hld-whiteboard .hl-b{color:#fff;border-radius:8px;padding:0 6px;font-size:10px}
  .m-hld-whiteboard .hw-thumbs{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}
  .m-hld-whiteboard .hw-thumb{background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:8px;cursor:pointer}
  .m-hld-whiteboard .hw-thumb:hover{border-color:var(--accent)}
  .m-hld-whiteboard .hw-thumb div{font-size:12.5px;font-weight:700;margin-bottom:6px}
  .m-hld-whiteboard .hw-thumb small{display:block;color:var(--muted);font-weight:400;margin-top:6px;font-size:11.5px;line-height:1.35}
  .m-hld-whiteboard .hwr-chips{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}
  .m-hld-whiteboard .hwr-chip{background:#111a2e;border:1px dashed #475569;color:var(--text);border-radius:14px;padding:4px 10px;font-size:12.5px;cursor:pointer}
  .m-hld-whiteboard .hwr-chip.used{opacity:.35}
  .m-hld-whiteboard .hwr-chip.sel{border-style:solid;border-color:var(--accent);background:#60a5fa22}
  .m-hld-whiteboard .hwr-score{font-weight:700;margin-left:8px}
  .m-hld-whiteboard kbd{background:#1e293b;border:1px solid var(--border);border-radius:4px;padding:0 5px;font-size:11px}
  .m-hld-whiteboard .hw-dbwrap{margin-top:12px;background:var(--panel);border:1px solid var(--border);border-radius:10px;padding:12px 14px}
  .m-hld-whiteboard .db-head{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:baseline;font-size:15px}
  .m-hld-whiteboard .db-gl{color:var(--muted);font-size:13px}
  .m-hld-whiteboard .db-cnt{margin-left:auto;font-size:12px;background:#1e293b;border-radius:10px;padding:2px 9px}
  .m-hld-whiteboard .db-leg{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:11px;color:var(--muted);margin:6px 0 10px}
  .m-hld-whiteboard .db-leg .add,.m-hld-whiteboard .db-cols .add{color:#4ade80}
  .m-hld-whiteboard .db-leg .rem,.m-hld-whiteboard .db-drop .rem{color:#f87171;text-decoration:line-through}
  .m-hld-whiteboard .db-stores{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-start}
  .m-hld-whiteboard .db-store{border:1.5px solid var(--kc);border-radius:10px;background:color-mix(in srgb,var(--kc) 6%,transparent);padding:8px;flex:1 1 260px;max-width:100%}
  .m-hld-whiteboard .db-store>header{display:flex;flex-wrap:wrap;gap:2px 8px;align-items:baseline;margin-bottom:6px;font-size:13px}
  .m-hld-whiteboard .db-store>header small{color:var(--muted);font-size:11px;width:100%}
  .m-hld-whiteboard .db-kind{background:var(--kc);color:#0b1020;font-size:10px;font-weight:700;border-radius:6px;padding:1px 6px;text-transform:uppercase;letter-spacing:.04em}
  .m-hld-whiteboard .db-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(205px,1fr));gap:8px}
  .m-hld-whiteboard .db-card{background:#0b1020;border:1px solid #334155;border-top:3px solid var(--kc);border-radius:7px;padding:6px 8px;font-size:11.5px;transition:box-shadow .2s,transform .2s}
  .m-hld-whiteboard .db-card.db-new{border-color:#16a34a;border-top-color:#16a34a;box-shadow:inset 0 0 0 1px #16a34a55}
  .m-hld-whiteboard .db-card.db-moved{border-color:#2563eb;border-top-color:#2563eb}
  .m-hld-whiteboard .db-card.db-chg{border-color:#ca8a04;border-top-color:#ca8a04}
  .m-hld-whiteboard .db-card.hot,.m-hld-whiteboard .db-q.hot{box-shadow:0 0 0 2px #fff,0 0 16px #60a5fa;transform:translateY(-1px)}
  .m-hld-whiteboard .db-ch{display:flex;justify-content:space-between;gap:6px;align-items:center;font-family:var(--mono,ui-monospace,monospace);font-size:12px}
  .m-hld-whiteboard .db-st{color:#fff;border-radius:7px;padding:0 6px;font-size:9.5px;font-weight:700;font-family:Inter,system-ui,sans-serif}
  .m-hld-whiteboard .db-key{color:#fbbf24;font-size:10.5px;margin:3px 0;font-family:var(--mono,ui-monospace,monospace);word-break:break-word}
  .m-hld-whiteboard .db-cols{list-style:none;margin:2px 0;padding:0}
  .m-hld-whiteboard .db-cols li{display:grid;grid-template-columns:30px minmax(0,1fr) auto;gap:4px;padding:1px 0;border-bottom:1px dashed #1e293b;font-family:var(--mono,ui-monospace,monospace);font-size:11px}
  .m-hld-whiteboard .db-cols li.key .db-cn{font-weight:700;color:#f1f5f9}
  .m-hld-whiteboard .db-cols li.rem{color:#f87171;text-decoration:line-through;opacity:.8}
  .m-hld-whiteboard .db-fl i{font-style:normal;font-size:10px}
  .m-hld-whiteboard .db-cn{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .m-hld-whiteboard .db-ct{color:var(--muted);font-size:10px;white-space:nowrap}
  .m-hld-whiteboard .db-why{margin-top:4px;color:#93c5fd;font-size:10.5px}
  .m-hld-whiteboard .db-sz{display:grid;grid-template-columns:1fr auto;gap:2px 8px;margin-top:5px;font-size:10.5px;color:#cbd5e1}
  .m-hld-whiteboard .db-bar{grid-column:1/-1;height:5px;background:#1e293b;border-radius:3px;overflow:hidden}
  .m-hld-whiteboard .db-bar i{display:block;height:100%;background:linear-gradient(90deg,var(--kc),#f43f5e)}
  .m-hld-whiteboard .db-note{margin-top:3px;color:var(--muted);font-style:italic;font-size:10.5px}
  .m-hld-whiteboard .db-drop{margin-top:10px;font-size:12.5px}
  .m-hld-whiteboard .db-qs{margin-top:10px;display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:8px;font-size:12px}
  .m-hld-whiteboard .db-qs>b{grid-column:1/-1}
  .m-hld-whiteboard .db-q{background:#0b1020;border:1px solid var(--border);border-radius:7px;padding:6px 8px}
  .m-hld-whiteboard .db-q>div{font-weight:700;margin-bottom:3px}
  .m-hld-whiteboard .db-q pre{margin:0;white-space:pre-wrap;font-size:11px;color:#a5f3fc;background:none;padding:0;border:0}
  .m-hld-whiteboard .db-pain{margin-top:10px;font-size:12.5px;border-left:3px solid var(--bad);padding:6px 10px;background:#ef444414;border-radius:4px}
  .m-hld-whiteboard .hw-thumb .db-mini{display:flex;flex-wrap:wrap;gap:3px;margin-top:6px}
  .m-hld-whiteboard .hw-thumb .db-mini i{font-style:normal;font-size:10px;border:1px solid var(--kc);color:#e2e8f0;border-radius:4px;padding:0 4px}
  .m-hld-whiteboard .hw-thumb .db-mini i.n{background:#16a34a33}
  </style>`;

  /* ------------------------------------------------------------------ */
  /* Page sections                                                       */
  /* ------------------------------------------------------------------ */
  function sIntro() {
    return `
    <h2>Why the diagram is half of the interview</h2>
    <p>In a “design Google Docs” round the board is the shared artefact, and the interviewer grades what is <i>on</i> it. Is the <b>op log</b> visibly the source of truth? Is there visibly <b>one owner per doc</b>? Do the arrows show which hops are <b>sync</b>, which go through a log (<b>async</b>) and which are long-lived <b>sockets</b>? Can you point at the box that breaks at 10× and say why? And can you say <b>what is in the database</b> at each stage? Most candidates skip that last question.</p>
    <p>This module gives you one visual language for <b>every scaling stage</b> (${L('scaling-journey', 'S0 → S5')}), the <b>⭐ final interview HLD</b>, and five <b>deep-dive boards</b> interviewers love: the op commit path (${L('operational-transformation', 'OT')} + fencing), the doc open path, presence and fan-out, sharing via Zanzibar, and home-region failover. Boxes keep their grid positions from stage to stage, so the diff between two stages is literally what you add to the board. Under every diagram, <b>🗄️ Database at this stage</b> shows the stores and tables, their keys, how big they are and the queries that matter. All of it is diff-highlighted against the previous stage.</p>
    ${c.callout('key', 'How to use this module', 'Open the explorer and pick a stage, then turn on <b>Highlight what changed</b>. Play the <b>type-a-character</b> flow and watch which DB cards light up. Then press <b>✏️ Draw it</b> and say each line out loud. When you can draw the ⭐ HLD and its database panel from memory in under 10 minutes, do the blank-whiteboard drill.')}
    <h2>The drawing protocol (what to draw, in what order)</h2>
    ${c.steps([
      { title: '1 · Frame (30 s)', html: 'Write four numbers in a corner: <b>~50 M DAU</b>, <b>~3 M concurrent editors</b>, <b>~4 M op msgs/s</b> at peak and <b>~15 TB/day of op log</b>. Add the per-doc limit: <b>≤ 100 editors</b>, 10K+ viewers. Every later box is justified by one of these numbers.' },
      { title: '2 · Clients and the two front doors (1 min)', html: 'Draw the editors on the left. Add an <b>LB → Doc API</b> for request/response (open, list, share) and <b>edge gateways</b> for WebSockets. Saying “two traffic shapes, two front doors” early is a strong signal.' },
      { title: '3 · The core: one owner per doc (3 min)', html: 'Gateways → <b>doc session servers</b>, routed by a <b>routing table</b> that holds doc → server plus an <b>epoch</b>. State the invariants: a single sequencer per doc, gap-free revisions, ack only after a durable commit, and retries made idempotent by <code>(client_id, client_seq)</code>.' },
      { title: '4 · Storage split by shape (2 min)', html: '<b>Op log</b> (wide-column, keyed <code>doc_id#rev</code>), <b>metadata</b> (sharded SQL by <code>doc_id</code>), <b>snapshots</b> (object storage) and <b>ACL</b> (Zanzibar tuples). Say the head-row CAS: <code>IF head_rev = r-1 AND epoch = e</code>.' },
      { title: '5 · The async spine (1 min)', html: '<b>Outbox → Kafka</b>, drawn <b>dashed</b>, feeding search, user_docs (“Recent / Shared with me”), notifications and compaction workers. None of these are on the keystroke path.' },
      { title: '6 · Point at the database, then the next bottleneck (1 min)', html: 'Under the diagram, list the stores with their keys and one query each. Then circle the hot spot, which might be a hot doc, a reconnect storm or a region loss, and say: “this is where I’d like to deep-dive.”' },
    ])}
    <h2>Stage-by-stage cheat sheet</h2>
    <p>This table is generated from the same diagrams and database panels as the explorer below.</p>
    ${c.table(['Stage', 'Traffic', 'Boxes you add', '🗄️ Database', 'What breaks next'], STAGES.map((k) => {
      const d = D[k], df = diffOf(d), db = DB[k], dd = dbDiff(k);
      const adds = d.zoomOut ? 'Zoom out: edge gateways worldwide, home regions × cells, placement in Spanner, cross-region replication' : (df.added.length ? df.added.map((n) => n.label).join(', ') : '—');
      const newT = dd ? Object.keys(dd.t).filter((x) => dd.t[x].st === 'new').map((x) => dbTables(db).find((y) => y.t.k === x).t.name) : dbTables(db).map((x) => x.t.name);
      return [`<b>${xe(d.title)}</b>`, xe(d.notes.traffic), xe(adds), `<b>${db.stores.length} stores · ${dbTables(db).length} tables</b><br><small>${xe(db.glance)}</small>${newT.length ? `<br><small>new: ${xe(newT.join(', '))}</small>` : ''}`, d.notes.breaks];
    }))}`;
  }

  function sExplorer() {
    const btn = (k) => `<button class="hw-b" data-d="${k}">${xe(D[k].short)}</button>`;
    return c.lab('Diagram explorer: every stage, the final HLD and the deep dives',
      'Pick a diagram and <b>click any box</b> to see what it does, its numbers, how it fails and the one sentence to say about it. Play a request flow to watch it travel the arrows; the <b>🗄️ database cards</b> it touches light up below. Or press <b>✏️ Draw it</b> to rehearse the drawing order.',
      `<div class="hw">
        <div class="hw-pick">
          <div class="hw-grp"><span>Interview</span>${btn('hld')}</div>
          <div class="hw-grp"><span>Scaling stages</span>${STAGES.map(btn).join('')}</div>
          <div class="hw-grp"><span>Deep dives</span>${DEEP.map(btn).join('')}</div>
        </div>
        <div class="hw-bar">
          <label><input type="checkbox" id="hw-diff" checked> Highlight what changed vs. previous stage</label>
          <label><input type="checkbox" id="hw-lbl" checked> Arrow labels</label>
          <button class="btn btn-xs btn-ghost" id="hw-dl">⬇ Download SVG</button>
          <span>Keys: <kbd>←</kbd>/<kbd>→</kbd> previous / next diagram</span>
        </div>
        <div class="hw-modes">
          <div class="hw-row">
            <b>▶ Request flow</b>
            <select id="hw-flow"></select>
            <button class="btn btn-sm" id="hw-play">▶ Play</button>
            <button class="btn btn-sm btn-ghost" id="hw-step">Step ⏭</button>
            <button class="btn btn-sm btn-ghost" id="hw-reset">Reset</button>
            <label>Speed <input type="range" id="hw-speed" min="0.4" max="3" step="0.2" value="1"></label>
            <span style="flex:1"></span>
            <b>✏️ Draw it</b>
            <button class="btn btn-sm" id="hw-dstart">Start</button>
            <button class="btn btn-sm btn-ghost" id="hw-dprev">◀ Prev</button>
            <button class="btn btn-sm btn-ghost" id="hw-dnext">Next ▶</button>
            <button class="btn btn-sm btn-ghost" id="hw-dall">Show all</button>
          </div>
        </div>
        <div class="hw-main" style="margin-top:10px">
          <div><div class="hw-title" id="hw-title"></div><div id="hw-svg"></div>${legendHTML()}</div>
          <aside class="hw-side" id="hw-side"></aside>
        </div>
        <div class="hw-modes">
          <div class="hw-drawsay" id="hw-dsay"></div>
          <ol class="hw-narr" id="hw-narr"></ol>
        </div>
        <div class="hw-dbwrap" id="hw-db"></div>
        <div class="hw-diff" id="hw-diffl"></div>
      </div>`);
  }

  function sThumbs() {
    const mini = (k) => {
      const dd = dbDiff(k);
      return `<p class="db-mini">${dbTables(DB[k]).map(({ t, st }) => `<i style="--kc:${(SK[st.kind] || SK.sql)[0]}" class="${dd && dd.t[t.k] && dd.t[t.k].st === 'new' ? 'n' : ''}">${xe(t.name.length > 18 ? t.name.slice(0, 17) + '…' : t.name)}</i>`).join('')}</p>`;
    };
    return `<h2>All stages side by side</h2>
    <p>The evolution at a glance, with each stage's database underneath (green = new table). Click a card to load it into the explorer above.</p>
    <div class="hw-thumbs">${STAGES.concat(['hld']).map((k) => `<div class="hw-thumb" data-d="${k}"><div>${xe(D[k].title)}</div>${renderSVG(D[k], { thumb: true })}<small>${xe(D[k].notes.traffic)}</small><small>🗄️ ${DB[k].stores.length} stores · ${dbTables(DB[k]).length} tables — ${xe(DB[k].glance)}</small>${mini(k)}</div>`).join('')}</div>`;
  }

  const CODE = {
    sql: `-- S2: fenced commit on one Postgres (owner holds lease epoch 42)
BEGIN;
-- 1. the commit point: advances head only if I am still the owner and nobody raced me
UPDATE documents
   SET head_rev = $rev, updated_at = now()
 WHERE id = $doc AND head_rev = $rev - 1 AND owner_epoch = $my_epoch;
-- 0 rows => ROLLBACK, drop the doc from memory: a newer owner exists (or a bug)

-- 2. the op itself; UNIQUE (doc_id, client_id, client_seq) makes retries harmless
INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op)
VALUES ($doc, $rev, $author, $client_id, $client_seq, $op)
ON CONFLICT (doc_id, client_id, client_seq) DO NOTHING;
COMMIT;   -- only now: ack {client_seq, rev} and broadcast rev

-- taking ownership after the Redis lease (SET NX PX 10000) returns epoch 43
UPDATE documents SET owner_epoch = 43 WHERE id = $doc AND owner_epoch < 43;`,
    go: `// S3/S4: commit one op to Bigtable. The head-row CheckAndMutate is the commit point and the fence.
func (s *Session) commit(ctx context.Context, d *Doc, op Op) (int64, error) {
	rev := d.Head + 1
	rowKey := fmt.Sprintf("%s#%020d", d.ID, rev)

	// 1. write the op row only if absent (an orphan from a fenced owner may exist: overwrite is fine,
	//    readers only trust rows <= head_rev)
	put := bigtable.NewMutation()
	put.Set("o", "op", bigtable.ServerTime, op.Bytes)
	put.Set("o", "client", bigtable.ServerTime, []byte(op.ClientID+"/"+strconv.Itoa(op.ClientSeq)))
	put.Set("o", "epoch", bigtable.ServerTime, i64(s.epoch))
	if err := s.ops.Apply(ctx, rowKey, put); err != nil {
		return 0, err
	}

	// 2. CAS the head: IF head_rev == rev-1 AND owner_epoch == my epoch THEN head_rev = rev
	cond := bigtable.ChainFilters(
		bigtable.ColumnFilter("head_rev"), bigtable.ValueFilter(regexp.QuoteMeta(string(i64(rev-1)))))
	fence := bigtable.ChainFilters(
		bigtable.ColumnFilter("owner_epoch"), bigtable.ValueFilter(regexp.QuoteMeta(string(i64(s.epoch)))))
	set := bigtable.NewMutation()
	set.Set("h", "head_rev", bigtable.ServerTime, i64(rev))
	m := bigtable.NewCondMutation(bigtable.ChainFilters(cond, fence), set, nil)
	var matched bool
	if err := s.ops.Apply(ctx, d.ID+"#head", m, bigtable.GetCondMutationResult(&matched)); err != nil {
		return 0, err
	}
	if !matched {
		s.drop(d.ID) // fenced (new epoch) or raced: reload from storage, never "retry blindly"
		return 0, ErrNotOwner
	}
	d.Head = rev
	return rev, nil // now ack + broadcast
}`,
    spanner: `-- S4/S5: claim a doc in the routing table (Spanner). The returned epoch fences every later commit.
UPDATE doc_routes
   SET session_server = @me,
       epoch = epoch + 1,
       lease_expires_at = TIMESTAMP_ADD(CURRENT_TIMESTAMP(), INTERVAL 10 SECOND)
 WHERE doc_id = @doc
   AND (lease_expires_at < CURRENT_TIMESTAMP() OR session_server = @me)
THEN RETURN epoch;
-- the new owner then copies the epoch into the head row before accepting ops:
--   CheckAndMutate {doc}#head IF owner_epoch < @epoch THEN owner_epoch = @epoch

-- S5 region failover for one doc: one transaction, epoch bump included
UPDATE documents  SET home_region = 'us-central' WHERE doc_id = @doc;
UPDATE doc_routes SET home_region = 'us-central', cell_id = 'us-c1',
                      session_server = NULL, epoch = epoch + 1
 WHERE doc_id = @doc;`,
    js: `// Client: one op in flight (Jupiter), local echo, idempotent resend.
class DocClient {
  constructor(sock, doc) {
    this.sock = sock; this.doc = doc;
    this.rev = doc.rev;          // last server rev applied
    this.inflight = null;        // sent, not acked
    this.buffer = null;          // composed local ops waiting
    this.seq = 0; this.clientId = crypto.randomUUID();
    this.recentAcked = [];       // kept ~60 s: re-sent after a region failover
  }
  local(op) {                    // user typed: apply now, 0 ms
    this.doc.apply(op);
    this.buffer = this.buffer ? compose(this.buffer, op) : op;
    this.flush();
  }
  flush() {
    if (this.inflight || !this.buffer) return;
    this.inflight = { op: this.buffer, base: this.rev, seq: ++this.seq, cid: this.clientId };
    this.buffer = null;
    this.sock.send(JSON.stringify(this.inflight));
  }
  onAck(msg) {                   // {seq, rev}
    this.recentAcked.push(Object.assign({}, this.inflight, { rev: msg.rev }));
    this.rev = msg.rev; this.inflight = null; this.flush();
  }
  onRemote(msg) {                // {rev, op} from someone else
    let op = msg.op;
    if (this.inflight) [this.inflight.op, op] = transform(this.inflight.op, op);
    if (this.buffer) [this.buffer, op] = transform(this.buffer, op);
    this.doc.apply(op); this.rev = msg.rev;
  }
  onReconnect() {                // same cid+seq => the server dedupes
    this.sock.send(JSON.stringify({ resync: true, lastRev: this.rev }));
    if (this.inflight) this.sock.send(JSON.stringify(this.inflight));
  }
}`,
  };
  function sCode() {
    return `<h2>The code behind the arrows</h2>
    <p>Each tab shows the code for one arrow that interviewers poke at. The S2 fenced commit is the <code>Collab server → Postgres</code> arrow. The Bigtable CheckAndMutate is the <code>Doc session → Op log</code> arrow from S3 on. The Spanner routing claim is the <code>Routing table</code> box. The client shows what the <code>Editor ⇄ Gateway</code> socket actually carries.</p>
    ${c.tabs([
      { label: 'SQL — S2 fenced commit', html: c.code(CODE.sql, { lang: 'sql', title: 'Postgres: head_rev CAS + owner_epoch fence + idempotent insert, one transaction' }) },
      { label: 'Go — Bigtable head CAS', html: c.code(CODE.go, { lang: 'go', title: 'Op row, then CheckAndMutate on {doc}#head (S3–S5)' }) },
      { label: 'SQL — Spanner routing', html: c.code(CODE.spanner, { lang: 'sql', title: 'doc_routes claim (S4) and home-region failover (S5)' }) },
      { label: 'JS — client', html: c.code(CODE.js, { lang: 'js', title: 'Pending/in-flight ops, transform on remote, idempotent resend' }) },
    ])}
    ${c.callout('warn', 'The one line people get wrong', 'Acking before step 2 succeeds. If the owner crashes between the ack and the commit, the client throws away an op the server never stored, and the text silently disappears. <b>Ack only after the head CAS.</b>')}`;
  }

  function sDialogue() {
    return `<h2>Mock: drawing the HLD out loud</h2>
    ${c.dialogue([
      { who: 'i', text: 'Design Google Docs. You have the whiteboard.' },
      { who: 'c', text: 'First, some numbers. At ~50 M DAU there are ~3 M concurrent editors sending ~4 M op messages/s at peak. That\'s ~15 TB of op log a day. Per doc it\'s tiny: at most ~100 editors and usually 2–5. So the design is millions of small, independent, strongly ordered streams.' },
      { who: 'good', text: 'The candidate turns the numbers into a design insight: each doc is a small stream with a single order. That insight leads straight to “one owner per doc”.' },
      { who: 'c', text: '<i>(draws editors, LB → Doc API, edge gateways)</i> There are two front doors. HTTP handles open, list and share. WebSockets carry ops and cursors, and the gateways hold those sockets.' },
      { who: 'c', text: '<i>(draws doc session servers + routing table)</i> Each doc has exactly one session server that sequences its ops: it assigns revisions and transforms late ops with OT. Ownership comes from a strongly consistent routing table with an <b>epoch</b>, and every commit is checked against that epoch.' },
      { who: 'bad', text: '“Each server applies ops and writes them to the DB; we use a distributed lock so only one server edits a doc.” — There\'s no fencing token, so a GC-paused server with an expired lock still writes, and the doc forks.' },
      { who: 'c', text: '<i>(draws op log, sharded SQL, object storage, Zanzibar)</i> Storage is split by shape. The op log goes in Bigtable keyed <code>doc_id#rev</code>, and commit is a CAS on the head row: <code>IF head_rev = r-1 AND epoch = e</code>. Metadata goes in SQL sharded by doc_id, snapshots in GCS, and ACLs are Zanzibar tuples. Opening a doc means loading the snapshot plus the tail.' },
      { who: 'i', text: 'What\'s in the database right now? Walk me through the tables.' },
      { who: 'c', text: '<i>(writes under the diagram)</i> <code>doc_ops</code>: row key <code>d1#00…1044</code> holding author, client_id, client_seq and the op bytes, about 125 B rows a day. A <code>{doc}#head</code> row with head_rev and owner_epoch. <code>documents</code> and <code>doc_acl</code> sharded by doc_id. <code>user_docs</code> sharded by <i>user_id</i> so “Recent” is a single-shard read. <code>doc_routes</code> maps doc → server and epoch.' },
      { who: 'good', text: 'Keys and shard keys are named and justified by the query they serve. Most candidates can\'t answer this at all.' },
      { who: 'i', text: 'What breaks first at 10×?' },
      { who: 'c', text: '<i>(circles the doc session box)</i> Hot docs. A doc with 10K viewers is still one owner, so viewers become read-only subscribers behind a fan-out tier. After that comes a region outage, which is when I\'d add home regions and Spanner. Which would you like to dig into?' },
      { who: 'note', text: 'Total: ~9 minutes, ~16 boxes, a database list with keys, every arrow sync/async/stream, and a circled hot spot.' },
    ], '“Design Google Docs” — the first 10 minutes')}`;
  }

  function sMistakes() {
    return `<h2>Mistakes that cost the round</h2>
    ${c.table(['Mistake', 'Why it hurts', 'Do this instead'], [
      ['“Each server writes to the DB” with no owner', 'Two servers assign rev 1044 to different ops ⇒ divergent documents.', 'Draw one owner per doc (routing table + epoch) and say “single sequencer”.'],
      ['A lock or lease with no fencing token', 'A paused process keeps writing after its lease expires.', 'Put the epoch in the commit predicate: <code>AND owner_epoch = e</code>.'],
      ['Saving the whole document', 'Last-writer-wins is fine for S0 and nothing else.', 'Make the op log the source of truth, with snapshots as a cache.'],
      ['Cursors in the op log', 'They are 10× the volume of ops and worthless after a second.', 'Presence is ephemeral and coalesced, kept in RAM with a TTL.'],
      ['The owner writes to 10K sockets', 'A hot doc melts its server.', 'The owner publishes once; a fan-out tier sends to gateways, which send to their sockets.'],
      ['No database under the diagram', 'The interviewer can\'t tell what survives a crash or how a list query is served.', 'Name the stores, tables, PK/shard keys and one query each (the 🗄️ panel).'],
      ['“Recent docs” via a scatter-gather over doc shards', '64+ shards per page load.', 'Keep a <code>user_docs</code> index sharded by user_id, fed from the change stream.'],
      ['Active-active writes for one doc in two regions', 'You get two sequencers, and the history forks.', 'One home region per doc; failover = placement change + epoch bump.'],
    ])}`;
  }

  function sRecall() {
    return c.lab('Blank-whiteboard recall drill',
      'The boxes and arrows are drawn but the labels are gone. Click a numbered box, then the label that belongs there (or pick the label first, then the box). <b>Check</b> grades you. Aim for 100% on the ⭐ HLD and on S3, the stage where storage splits, before your interview. Then cover the explorer\'s DB panel and say each table\'s key out loud.',
      `<div class="hw-row">
        <label>Diagram <select id="hwr-pick">${ALL.map((k) => `<option value="${k}">${xe(D[k].short)}</option>`).join('')}</select></label>
        <button class="btn btn-sm" id="hwr-check">Check</button>
        <button class="btn btn-sm btn-ghost" id="hwr-reveal">Reveal</button>
        <button class="btn btn-sm btn-ghost" id="hwr-new">Shuffle / restart</button>
        <span class="hwr-score" id="hwr-score"></span>
      </div>
      <div class="hwr-chips" id="hwr-chips"></div>
      <div id="hwr-svg"></div>`);
  }

  function sScenarios() {
    return `<h2>Diagram failure scenarios</h2>
    ${c.scenario({
      title: 'A lease without a fencing token forks the doc',
      severity: 'critical',
      context: 'Your S2 diagram shows “Redis lock per doc”. The interviewer asks what happens if collab-3 pauses for 15 s in GC while collab-5 takes the lock.',
      symptoms: ['Both servers believe they own d1', 'Both commit a rev 1044, with different ops', 'Clients connected to different servers now hold different text'],
      rootCause: 'Leases expire by wall-clock time, and a paused process doesn\'t notice. Nothing on the <i>write path</i> rejects the old owner.',
      impact: 'Silent divergence, the worst failure an editor can have. Nobody gets an error.',
      solutions: [
        { name: 'Epoch as a fencing token on every commit', how: 'The lease hands out a monotonically increasing epoch. The commit is <code>UPDATE … WHERE head_rev = r-1 AND owner_epoch = e</code> (S2) or a CheckAndMutate on the head row (S3+). Draw the epoch on the arrow.', pros: ['Safe even with clock skew and GC pauses', 'Costs nothing: it\'s a predicate on a write you already do'], cons: ['Every store in the commit path must support a conditional write'], when: 'Always, from the moment you have more than one collab server.' },
        { name: 'Single transaction in a strongly consistent store', how: 'In Spanner, read the route and write the op in one transaction.', pros: ['No separate lease service'], cons: ['Higher per-op latency'], when: 'When the doc\'s ops already live in Spanner.' },
      ],
      takeaway: 'Locks give you liveness. The fence is what gives you safety, so draw it.',
    })}
    ${c.scenario({
      title: '“What happens at 10×?” and the diagram has no seams',
      severity: 'high',
      context: 'You drew “App servers → Postgres”. The interviewer asks how it handles 4 M op msgs/s and a doc with 10K viewers.',
      symptoms: ['You start redrawing from scratch', 'You say “add more servers and shard the database” without saying shard by what', 'The interviewer takes over the board'],
      rootCause: 'The boxes don\'t follow the axes along which load grows: sockets, per-doc sequencing, op-log bytes, opens and ACL checks.',
      impact: 'You lose the “drives the conversation” signal.',
      solutions: [
        { name: 'Draw along scaling axes', how: 'Use separate boxes for gateways (sockets), doc session servers (sequencing), the op log (bytes/day), metadata (opens) and authz (checks). Then the 10× answer is per box: add gateways, shard session servers by doc, let Bigtable scale by key range, and add a fan-out tier for viewers.', pros: ['Every follow-up has a place on the board'], cons: ['A few more boxes'], when: 'Always.' },
        { name: 'Pre-mark the hot spots', how: 'Circle what breaks next (the 🔥 badges here) to invite the deep dive you\'re ready for.', pros: ['You choose where the conversation goes'], cons: [], when: 'In the last minute of the HLD.' },
      ],
      takeaway: 'Boxes should be the units you would scale, shard or fail independently.',
    })}
    ${c.scenario({
      title: 'The database is a single cylinder labelled “DB”',
      severity: 'medium',
      context: 'The interviewer asks how “Shared with me” is served at 50 M DAU and what the op-log key looks like.',
      symptoms: ['You say “SELECT … WHERE user_id = ?” on a table sharded by doc_id', 'You can\'t say how big the op log gets', 'You suggest a secondary index on a 450 TB table'],
      rootCause: 'The diagram never said which store holds what, keyed by what, so access patterns were never checked against keys.',
      impact: 'Your data model falls apart under one follow-up question, and data modelling is half of this design.',
      solutions: [
        { name: 'Draw the 🗄️ panel', how: 'Under the boxes, write each store with its tables, the PK/shard key, a size estimate and the query it serves. For example, <code>doc_ops: row key doc_id#rev (~125 B rows/day)</code> and <code>user_docs: PK (user_id, doc_id), sharded by user_id</code>.', pros: ['Every access pattern visibly hits one partition'], cons: ['One more minute of drawing'], when: 'From S2 on, and always for the ⭐ HLD.' },
        { name: 'Second index fed by the change stream', how: 'Add a dashed arrow from Kafka to <code>user_docs</code>; it\'s OK for the list to be seconds stale.', pros: ['No cross-shard queries'], cons: ['Eventual consistency, which you should state'], when: 'Whenever a query\'s key differs from the shard key.' },
      ],
      takeaway: 'A box is a promise. Its table keys are where you prove it holds.',
    })}`;
  }

  function sFollowups() {
    return `<h2>Hard follow-ups on the diagram</h2>
    ${c.details('“Why not make every server able to accept ops for every doc, and use CRDTs?”', '<p>That design is legitimate (it\'s ' + L('crdts', 'the CRDT route') + '): any replica accepts ops, and merging is commutative. You pay in metadata (tombstones and per-character IDs) and in complex rich-text semantics. Google Docs uses a central sequencer with OT, which makes the server authoritative and keeps the op log small. On the board, either draw one owner per doc or say clearly that you chose CRDTs, and draw sync between replicas instead.</p>')}
    ${c.details('“Your owner crashes. What does the user see?”', '<p>The socket stays up because gateways hold it (S4+). The routing table assigns a new owner with epoch+1, which loads the snapshot plus the tail (~100–300 ms) and accepts the client\'s resent in-flight op, deduped by <code>(client_id, client_seq)</code>. The user sees a brief “saving…”. Before S4 the socket was on the collab server itself, so every client reconnected with jitter.</p>')}
    ${c.details('“Why is user_docs sharded by user_id when everything else is sharded by doc_id?”', '<p>Because its query is “my recent docs”, which is keyed by user. Sharding by doc_id would turn it into a 64-shard scatter-gather. The cost is a second copy fed asynchronously, so a newly shared doc appears in “Shared with me” a few seconds later. State that, then ' + L('database-at-every-stage', 'show the table') + '.</p>')}
    ${c.details('“Where exactly is the commit point?”', '<p>It\'s the conditional write on the head row (S3+) or the head_rev UPDATE (S1–S2). The op row may already be written, but it is only visible once head_rev covers it. Rows above head_rev are orphans: readers ignore them, and the next owner deletes those that carry an older epoch.</p>')}
    ${c.details('“How does the doc open stay fast as history grows?”', '<p>Snapshots bound the tail to about 1,000 ops, and ops older than 30 days are compacted into <code>history_chunks</code> in GCS (S4). An open costs metadata + Check + snapshot (~100 KB) + a tail scan (≤ ~120 KB). See the open-path deep dive.</p>')}`;
  }

  function sQuiz() {
    return c.quiz([
      { q: 'S0 → S1: what is the key change in the database?', options: ['Add read replicas', 'documents.content is replaced by an append-only doc_operations log + snapshots', 'Shard documents by owner_id', 'Move content to Redis'], answer: 1, explain: 'S0 overwrites the whole doc (last writer wins). S1 makes the op log the source of truth; head_rev and snapshot_rev on documents point into it.' },
      { q: 'In S2, which predicate fences a zombie collab server?', options: ['WHERE updated_at < now()', 'WHERE head_rev = $rev-1 AND owner_epoch = $myEpoch', 'SET NX on the Redis key', 'A unique index on rev'], answer: 1, explain: 'The Redis lease proposes an owner; the epoch inside the commit predicate is what rejects an old owner that is still running.' },
      { q: 'Why is user_docs (S3) sharded by user_id rather than doc_id?', options: ['user_id is smaller', '“Recent / Shared with me” is queried by user, so it must be a single-shard read', 'To avoid foreign keys', 'Because Zanzibar requires it'], answer: 1, explain: 'Shard by the key of the query. It is a derived index, fed asynchronously from the change stream.' },
      { q: 'In S3+, the op-log row key is {doc_id}#{rev zero-padded}. What does the padding buy you?', options: ['Compression', 'Lexicographic order = revision order, so “ops after rev N” is one range scan', 'Uniform hashing across tablets', 'Encryption'], answer: 1, explain: 'Bigtable sorts keys as bytes; zero-padding keeps 1044 after 999. The doc_id prefix keeps one doc\'s ops together.' },
      { q: 'S4 draws gateways separately from doc session servers. Why?', options: ['Cost', 'So moving a doc between session servers, or restarting one, drops no sockets, and sockets scale independently', 'For TLS only', 'Because OT requires it'], answer: 1, explain: 'Connections and compute scale and fail differently. Gateways hold ~500K–1M sockets; session servers own docs.' },
      { q: 'A hot doc has 10K viewers. Which change prevents the owner from melting?', options: ['A bigger VM', 'Publish once to a fan-out tier → one message per gateway → local sockets; viewers are read-only', 'Put cursors in the op log', 'More Kafka partitions'], answer: 1, explain: 'A two-level fan-out tree, editor caps, presence throttling, and slow consumers that resync from a viewer snapshot.' },
      { q: 'S5: Tokyo edits a doc homed in us-east. Where is the op committed?', options: ['In Tokyo, then merged', 'In the doc\'s home region (us-east), 3-zone quorum; replicated async to the paired region', 'Synchronously in all regions', 'In Spanner with a global quorum per keystroke'], answer: 1, explain: 'One leader per doc in its home region. Local echo hides the ~150 ms RTT. Async replication means RPO ≈ seconds unless the doc opts into sync cross-region commit.' },
      { q: 'Which statement about the 🗄️ panel at S3 vs S2 is correct?', options: ['documents still holds head_rev and owner_epoch', 'head_rev/owner_epoch moved into the Bigtable {doc}#head row, and doc_snapshots became pointer rows + GCS objects', 'Redis was removed', 'doc_acl was deleted'], answer: 1, explain: 'The commit point moves to where the ops live. Redis leases survive until S4, where doc_routes replaces them; doc_acl stays as the share-dialog list.' },
    ]);
  }

  function sTakeaways() {
    return c.takeaways([
      'Grow the board on a fixed grid: each stage adds a few boxes for one reason, and you should know the number behind each one.',
      'Show the invariant on the board: one owner per doc, gap-free revs, ack after the durable commit, idempotent retries.',
      'Every owner lease comes with an epoch, and every commit checks it (head-row CAS / fenced UPDATE).',
      'Split storage by shape: op log in a wide-column store (doc_id#rev), metadata in SQL sharded by doc_id, snapshots in object storage, ACLs as Zanzibar tuples, user_docs sharded by user_id.',
      'Arrow style is a design decision: solid = sync, dashed = async via the outbox/Kafka, thick = socket.',
      'Always draw the 🗄️ database under the diagram: stores, tables, keys, sizes and the 2–3 key queries.',
      'At global scale, zoom out to a home region per doc, cells, Spanner for metadata/ACL, and an async op-log replica (RPO ≈ seconds).',
      'Finish by circling what breaks next and offering the deep dive.',
    ]);
  }

  /* ------------------------------------------------------------------ */
  /* Wiring                                                              */
  /* ------------------------------------------------------------------ */
  function infoFor(d, id) {
    const n = nmap(d)[id], i = Object.assign({}, INFO[id] || {}, n.i || {});
    return { n, what: i.what || n.sub, why: i.why, num: i.num, fail: i.fail, say: i.say || i.what || n.sub };
  }

  function wireExplorer(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const st = { k: 'hld', sel: null, active: null, ghost: null, reveal: null, cur: null, di: -1, si: -1, playing: false, t: 0, last: 0, pt: null };
    const opts = () => ({ diff: $('#hw-diff').checked, labels: $('#hw-lbl').checked, revealed: st.reveal, current: st.cur, sel: st.sel, active: st.active, ghost: st.ghost });
    const draw = () => { $('#hw-svg').innerHTML = renderSVG(D[st.k], opts()); placeDot(); };
    const flow = () => { const d = D[st.k]; return d.flows[+$('#hw-flow').value || 0] || d.flows[0]; };
    let lastHl = null;
    function dbPaint() {
      const f = flow(), s = st.si >= 0 && f && f.steps[st.si], hl = new Set(s && s[3] ? s[3].split(',') : []), key = Array.from(hl).sort().join(',');
      if ($('#hw-db').dataset.k === st.k) {
        if (key === lastHl) return;
        lastHl = key;
        root.querySelectorAll('#hw-db .db-card').forEach((el) => el.classList.toggle('hot', hl.has(el.dataset.t)));
        root.querySelectorAll('#hw-db .db-q').forEach((el) => el.classList.toggle('hot', el.dataset.touch.split(',').some((x) => hl.has(x))));
        return;
      }
      $('#hw-db').dataset.k = st.k; lastHl = key;
      $('#hw-db').innerHTML = dbHTML(st.k, hl);
    }

    function side() {
      const d = D[st.k], el = $('#hw-side');
      if (st.sel && nmap(d)[st.sel]) {
        const x = infoFor(d, st.sel);
        el.innerHTML = `<h4>${xe(x.n.label)}</h4><p style="margin:0;color:var(--muted)">${xe(x.n.sub)}</p>
          <h4>What it is</h4><p>${x.what || ''}</p>${x.why ? `<h4>Why it's here</h4><p>${x.why}</p>` : ''}${x.num ? `<h4>Numbers</h4><p>${x.num}</p>` : ''}${x.fail ? `<h4>How it fails</h4><p>${x.fail}</p>` : ''}
          ${x.say ? `<h4>Say it in one line</h4><div class="say">“${x.say}”</div>` : ''}${d.hot && d.hot[st.sel] ? `<h4>🔥 Hot spot</h4><p>${xe(d.hot[st.sel])}</p>` : ''}
          <p><button class="btn btn-xs btn-ghost" id="hw-back">← stage notes</button></p>`;
        return;
      }
      const nt = d.notes;
      el.innerHTML = `<h4>Traffic</h4><p>${xe(nt.traffic)}</p><h4>Say while drawing</h4><ul>${nt.say.map((x) => `<li>${x}</li>`).join('')}</ul>
        <h4>Numbers to write on the board</h4><ul>${nt.numbers.map((x) => `<li>${x}</li>`).join('')}</ul>
        <h4>${d.group === 'deep' ? 'Gotchas' : 'What breaks next'}</h4><p>${nt.breaks}</p>${nt.cost ? `<h4>Cost</h4><p>${xe(nt.cost)}</p>` : ''}
        <p style="color:var(--muted);font-size:12px">Tip: click any box for details; the 🗄️ panel below shows this stage's tables.</p>`;
    }

    function diffList() {
      const d = D[st.k], el = $('#hw-diffl');
      if (d.group === 'hld') { el.innerHTML = c.callout('tip', 'This is the board you leave behind', 'This is the S4 grid with logical names. Draw it in the order <b>✏️ Draw it</b> gives you, which takes 8–10 minutes, and write the 🗄️ tables underneath. Then go deeper with the deep-dive boards in the picker.'); return; }
      if (d.group === 'deep') { el.innerHTML = c.callout('info', 'Deep-dive board', 'When the interviewer zooms in, erase a corner and draw this board. Lead with the invariant, then walk the flow, then the failure case (use the flow selector). The 🗄️ panel shows only the tables this path touches.'); return; }
      if (d.zoomOut) { el.innerHTML = c.callout('info', 'What changed from S4', 'This view is zoomed out, and every <b>cell</b> is a full S4 stack. What\'s new: edge gateways in every region forwarding to each doc\'s <b>home region</b>, placement and epochs in <b>Spanner</b>, a <b>regional 3-zone op log</b> replicated asynchronously to a paired region, and data residency (EU docs stay in the EU). In the 🗄️ panel, most SQL tables moved into Spanner and the children are interleaved under <code>documents</code>.'); return; }
      const df = diffOf(d);
      if (!d.prev) { el.innerHTML = c.callout('info', 'Starting point', 'Everything runs on one machine and the whole document is one column. Each later stage adds a few boxes for one reason.'); return; }
      const parts = [];
      if (df.added.length) parts.push(`<div class="add">+ Added: ${df.added.map((n) => xe(n.label)).join(' · ')}</div>`);
      if (df.changed.length) parts.push(`<div class="chg">~ Changed: ${df.changed.map((p) => `${xe(p[0].label)} → <b>${xe(p[1].label)}</b> <span style="color:var(--muted)">(${xe(p[1].sub)})</span>`).join(' · ')}</div>`);
      if (df.removed.length) parts.push(`<div>− Removed: <span class="rem">${df.removed.map((n) => xe(n.label)).join('</span> · <span class="rem">')}</span></div>`);
      parts.push(`<div style="color:var(--muted)">+ ${df.edgesAdded} new arrows (green halo)</div>`);
      el.innerHTML = `<b>What changed from ${xe(D[d.prev].title)}:</b>${parts.join('')}`;
    }

    function narr() {
      const d = D[st.k], m = nmap(d), f = flow();
      $('#hw-narr').innerHTML = (f ? f.steps : []).map((s, i) => `<li class="${i === st.si ? 'cur' : i < st.si ? 'done' : ''}"><b>${xe((m[s[0]] || {}).label || s[0])} → ${xe((m[s[1]] || {}).label || s[1])}</b>: ${xe(s[2])}${s[3] ? ` <span style="color:#fbbf24">🗄️ ${xe(s[3].split(',').join(', '))}</span>` : ''}</li>`).join('');
      dbPaint();
    }
    function placeDot() {
      const dot = $('#hw-svg .hdot'); if (!dot) return;
      if (!st.pt) { dot.setAttribute('cx', -20); dot.setAttribute('cy', -20); return; }
      const p = st.pt(Math.min(1, st.t)); dot.setAttribute('cx', f1(p[0])); dot.setAttribute('cy', f1(p[1]));
    }
    function stepTo(i) {
      const f = flow(); if (!f || i < 0 || i >= f.steps.length) return false;
      const p = stepPath(D[st.k], f.steps[i][0], f.steps[i][1]);
      st.si = i; st.t = 0;
      st.active = p && p.i >= 0 ? p.i : null; st.ghost = p && p.i < 0 ? p.d : null; st.pt = p ? p.pt : null;
      st.reveal = null; st.cur = null;
      draw(); narr();
      return true;
    }
    function resetFlow() { st.playing = false; st.si = -1; st.active = null; st.ghost = null; st.pt = null; $('#hw-play').textContent = '▶ Play'; draw(); narr(); }

    function load(k) {
      if (!D[k]) return;
      st.k = k; st.sel = null; st.reveal = null; st.cur = null; st.di = -1;
      root.querySelectorAll('.hw-b').forEach((b) => b.classList.toggle('on', b.dataset.d === k));
      const d = D[k];
      $('#hw-title').innerHTML = `${xe(d.title)}<small>${xe(d.notes.traffic)}</small>`;
      $('#hw-flow').innerHTML = d.flows.map((f, i) => `<option value="${i}">${xe(f.name)}</option>`).join('');
      $('#hw-dsay').innerHTML = '';
      resetFlow(); side(); diffList();
    }

    root.querySelectorAll('.hw-b').forEach((b) => b.addEventListener('click', () => load(b.dataset.d)));
    root.querySelectorAll('.hw-thumb').forEach((t) => t.addEventListener('click', () => {
      load(t.dataset.d);
      const ex = $('.hw'); if (ex && ex.scrollIntoView) ex.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
    $('#hw-diff').addEventListener('change', draw);
    $('#hw-lbl').addEventListener('change', draw);
    $('#hw-svg').addEventListener('click', (ev) => {
      const g = ev.target.closest && ev.target.closest('.hn');
      st.sel = g ? g.getAttribute('data-id') : null; side(); draw();
    });
    $('#hw-side').addEventListener('click', (ev) => { if (ev.target.id === 'hw-back') { st.sel = null; side(); draw(); } });
    $('#hw-flow').addEventListener('change', resetFlow);
    $('#hw-play').addEventListener('click', () => {
      if (st.playing === true) { st.playing = false; $('#hw-play').textContent = '▶ Play'; return; }
      const f = flow(); if (!f) return;
      if (st.si < 0 || (st.si >= f.steps.length - 1 && st.t >= 1)) stepTo(0);
      st.playing = true; $('#hw-play').textContent = '⏸ Pause';
    });
    $('#hw-step').addEventListener('click', () => {
      const f = flow(); if (!f) return;
      if (!stepTo(st.si + 1 < f.steps.length ? st.si + 1 : 0)) return;
      st.playing = 'once'; $('#hw-play').textContent = '▶ Play';
    });
    $('#hw-reset').addEventListener('click', resetFlow);

    const order = () => { const d = D[st.k]; return d.order.filter((id) => nmap(d)[id]); };
    function drawSay() {
      const d = D[st.k], o = order();
      if (st.di < 0) { $('#hw-dsay').innerHTML = ''; return; }
      const x = infoFor(d, o[st.di]);
      $('#hw-dsay').innerHTML = `<b>${st.di + 1}/${o.length} · ${xe(x.n.label)}</b> — <span style="color:var(--muted)">${xe(x.n.sub)}</span><br>🗣️ “${x.say || ''}”${st.di === o.length - 1 ? '<br><b style="color:var(--good)">Done. Now label the arrows, write the 🗄️ tables underneath and circle what breaks next.</b>' : ''}`;
    }
    function drawGo(i) {
      const o = order(); i = Math.max(-1, Math.min(o.length - 1, i));
      st.playing = false; st.si = -1; st.active = null; st.ghost = null; st.pt = null; narr();
      st.di = i; st.reveal = new Set(o.slice(0, i + 1)); st.cur = i >= 0 ? o[i] : null; st.sel = st.cur;
      side(); draw(); drawSay();
    }
    $('#hw-dstart').addEventListener('click', () => drawGo(0));
    $('#hw-dnext').addEventListener('click', () => drawGo(st.reveal ? st.di + 1 : 0));
    $('#hw-dprev').addEventListener('click', () => { if (st.reveal) drawGo(st.di - 1); });
    $('#hw-dall').addEventListener('click', () => { st.reveal = null; st.cur = null; st.di = -1; st.sel = null; $('#hw-dsay').innerHTML = ''; side(); draw(); });

    $('#hw-dl').addEventListener('click', () => {
      const svg = renderSVG(D[st.k], { diff: $('#hw-diff').checked, labels: $('#hw-lbl').checked });
      if (typeof Blob === 'undefined' || !window.URL || !URL.createObjectURL) return;
      const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      const a = document.createElement('a'); a.href = url; a.download = `gdocs-${st.k}.svg`; document.body.appendChild(a); a.click(); a.remove();
      ctx.timeout(() => URL.revokeObjectURL(url), 2000);
    });

    const keys = (ev) => {
      if (document.body.classList.contains('tour-on')) return;
      const tg = ev.target && ev.target.tagName, ty = ev.target && ev.target.type;
      if ((tg === 'INPUT' && ty !== 'checkbox') || tg === 'SELECT' || tg === 'TEXTAREA' || (ev.target && ev.target.isContentEditable)) return;
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
      const i = ALL.indexOf(st.k), j = (i + (ev.key === 'ArrowRight' ? 1 : -1) + ALL.length) % ALL.length;
      load(ALL[j]);
    };
    document.addEventListener('keydown', keys);
    ctx.onCleanup(() => document.removeEventListener('keydown', keys));

    ctx.raf((ts) => {
      const dt = st.last ? Math.min(100, ts - st.last) : 16; st.last = ts;
      if (!st.playing || !st.pt) return;
      const speed = +$('#hw-speed').value || 1;
      st.t += dt * speed / 1300;
      placeDot();
      if (st.playing === 'once') { if (st.t >= 1) st.playing = false; return; }
      if (st.t >= 1.5) {
        if (!stepTo(st.si + 1)) { st.playing = false; $('#hw-play').textContent = '↻ Replay'; }
      }
    });

    load('hld');
  }

  function wireRecall(root) {
    const $ = (s) => root.querySelector(s);
    const rs = { k: 'hld', assign: {}, chips: [], chip: null, pick: null, checked: false, num: {} };
    function fresh() {
      const d = D[rs.k];
      rs.assign = {}; rs.chip = null; rs.pick = null; rs.checked = false; rs.num = {};
      d.nodes.slice().sort((a, b) => (a.x - b.x) || (a.y - b.y)).forEach((n, i) => { rs.num[n.id] = i + 1; });
      rs.chips = d.nodes.map((n) => n.label);
      for (let i = rs.chips.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = rs.chips[i]; rs.chips[i] = rs.chips[j]; rs.chips[j] = t; }
      paint();
    }
    function paint() {
      const d = D[rs.k], filled = {}, used = {};
      Object.keys(rs.assign).forEach((id) => { filled[id] = rs.chips[rs.assign[id]]; used[rs.assign[id]] = 1; });
      $('#hwr-svg').innerHTML = renderSVG(d, { labels: false, recall: { num: rs.num, filled, checked: rs.checked, pick: rs.pick } });
      $('#hwr-chips').innerHTML = rs.chips.map((l, i) => `<button class="hwr-chip${used[i] ? ' used' : ''}${rs.chip === i ? ' sel' : ''}" data-ci="${i}">${xe(l)}</button>`).join('');
      if (rs.checked) {
        const ok = d.nodes.filter((n) => filled[n.id] === n.label).length;
        $('#hwr-score').innerHTML = `${ok} / ${d.nodes.length} correct ${ok === d.nodes.length ? '🎉' : ''}`;
        $('#hwr-score').style.color = ok === d.nodes.length ? 'var(--good)' : 'var(--warn)';
      } else $('#hwr-score').textContent = `${Object.keys(rs.assign).length} / ${d.nodes.length} placed`;
    }
    function place(id, ci) {
      Object.keys(rs.assign).forEach((k) => { if (rs.assign[k] === ci) delete rs.assign[k]; });
      rs.assign[id] = ci; rs.chip = null; rs.pick = null; rs.checked = false;
    }
    $('#hwr-svg').addEventListener('click', (ev) => {
      const g = ev.target.closest && ev.target.closest('.hn'); if (!g) return;
      const id = g.getAttribute('data-id');
      if (rs.chip != null) place(id, rs.chip);
      else if (rs.assign[id] != null && rs.pick !== id) { delete rs.assign[id]; rs.pick = id; rs.checked = false; }
      else rs.pick = rs.pick === id ? null : id;
      paint();
    });
    $('#hwr-chips').addEventListener('click', (ev) => {
      const b = ev.target.closest && ev.target.closest('.hwr-chip'); if (!b) return;
      const ci = +b.dataset.ci;
      if (rs.pick) place(rs.pick, ci); else rs.chip = rs.chip === ci ? null : ci;
      paint();
    });
    $('#hwr-check').addEventListener('click', () => { rs.checked = true; rs.pick = null; rs.chip = null; paint(); });
    $('#hwr-reveal').addEventListener('click', () => {
      const d = D[rs.k], usedIdx = {};
      rs.assign = {};
      d.nodes.forEach((n) => { const ci = rs.chips.findIndex((l, i) => l === n.label && !usedIdx[i]); usedIdx[ci] = 1; rs.assign[n.id] = ci; });
      rs.checked = true; rs.pick = null; rs.chip = null; paint();
    });
    $('#hwr-new').addEventListener('click', fresh);
    $('#hwr-pick').addEventListener('change', () => { rs.k = $('#hwr-pick').value; fresh(); });
    fresh();
  }

  CA.register({
    id: 'hld-whiteboard',
    section: 'framing',
    order: 40,
    title: 'Whiteboard HLD: Every Stage + Its Database',
    level: 'Expert',
    minutes: 50,
    labs: 2,
    tags: ['high level design', 'architecture diagram', 'whiteboard', 'interview', 'scaling stages', 'database schema', 'deep dive', 'fencing', 'zanzibar', 'multi-region'],
    summary: 'Interactive Google Docs architecture diagrams for S0–S5, the final interview HLD and five deep-dive boards, each with a "Database at this stage" panel showing tables, keys, sizes and queries. Includes what-changed highlighting, animated request flows, a drawing coach and a blank-whiteboard recall drill.',
    render(root, ctx) {
      root.innerHTML = STYLE + sIntro() + sExplorer() + sThumbs() + sCode() + sDialogue() + sMistakes() + sRecall() + sScenarios() + sFollowups() + sQuiz() + sTakeaways();
      wireExplorer(root, ctx);
      wireRecall(root);
    },
  });
})();
