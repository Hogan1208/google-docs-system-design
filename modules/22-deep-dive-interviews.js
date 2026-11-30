(function () {
  const { c, sim } = CA;
  const I = (t) => ({ who: 'i', text: t });
  const C = (t) => ({ who: 'c', text: t });
  const B = (t) => ({ who: 'bad', text: t });
  const G = (t) => ({ who: 'good', text: t });
  const N = (t) => ({ who: 'note', text: t });
  const L = (id, label) => `<a href="#/${id}">${label || id}</a>`;

  /* Signals the interviewer scores (same six everywhere in this module). */
  const SIGNALS = [
    ['scope', 'Scoping'],
    ['quant', 'Quantification'],
    ['trade', 'Trade-offs'],
    ['depth', 'Technical depth'],
    ['fail', 'Failure modes'],
    ['comm', 'Driving & communication'],
  ];
  const SIG_NAME = Object.fromEntries(SIGNALS);

  /* ================================================================== */
  /* PART 1 — three full transcripts                                     */
  /* Each phase: t0/t1 minutes, label, goal, sig (signals scored),       */
  /* scribble = what the interviewer privately writes down.              */
  /* ================================================================== */
  const DIAG_HLD = `
 Browser (local echo 0 ms, op batch every 100–200 ms, pending queue)
   │  WebSocket: open{doc,last_rev} · op{client_id,client_seq,base_rev,op} · presence
   ▼
 Edge / connection gateways  (500K–1M sockets each; auth, rate limit, presence coalescing)
   │  route by doc_routes(doc_id → session server, epoch)
   ▼
 Doc session server = OWNER of doc  ──────────────► Fan-out tier (viewers, 10K+)
   │  ACL check (cached Zanzibar) → transform vs ops since base_rev → assign rev
   │  CheckAndMutate {doc}#head (head_rev, owner_epoch) + write op row    ◄─ fencing
   ▼                                   ▼                          ▼
 Op log (Bigtable doc_ops,     Snapshots (GCS) +          Metadata/ACL (sharded SQL → Spanner)
 key doc_id#rev, 3 zones)      pointer rows              user_docs by user_id
   │ change stream / outbox
   ▼
 Kafka doc-changes → search indexer (ES) · notifications · thumbnails · audit · compaction`;

  const DIAG_FAILOVER = `
 t=0s     collab-3 owns doc d1, epoch 42, lease renewed every 3 s (TTL 10 s)
 t=1s     collab-3 enters a 15 s stop-the-world GC pause (holds 4 un-committed ops)
 t=1–11s  clients: ops stay in their pending queues (local echo continues)
 t=11s    lease expires → controller assigns collab-5, epoch 43 (CAS on doc_routes)
 t=11.3s  clients reconnect → open{doc, last_rev=118} → resync, re-send pending ops
          (same client_id/client_seq → idempotent; server transforms vs ops ≥ 119)
 t=16s    collab-3 wakes, tries CheckAndMutate(head WHERE owner_epoch=42) → REJECTED
          → it learns it is deposed, drops in-memory state, closes its sockets
 Result:  no acked op lost, no duplicate rev, ~10 s of "reconnecting…" worst case
          (active health checks + shorter TTL cut that to ~2–3 s)`;

  const TRANSCRIPTS = [
    {
      key: 'a',
      title: 'A · The full arc (60 min, staff)',
      len: 60,
      who: 'A calm, senior interviewer who lets you drive and probes the classic deep dives.',
      outcome: 'Strong hire at staff: drove the time plan, used numbers to decide, pre-empted the fencing question, and gave a crisp DB evolution.',
      phases: [
        {
          t0: 0, t1: 5, label: 'Scope & non-functionals', sig: ['scope', 'comm'],
          goal: 'Bounded scope, explicit out-of-scope, per-path non-functional targets, a time plan.',
          scribble: 'Scoped in 4 min. Out-of-scope list ✔. Used the editor limit (≤100) as a design lever — unusual, good.',
          lines: [
            I(`Let's design Google Docs.`),
            C(`Let me scope it, and please correct me. <b>Core</b>: create, open and list docs ("Recent", "Shared with me"); <b>real-time co-editing</b> with sub-second propagation; presence (live cursors); comments and suggestions; version history with restore; sharing with roles owner/editor/commenter/viewer; offline editing. <b>Secondary</b>: search over docs you can access, images, export to PDF/DOCX. <b>Out of scope</b> unless you want it: Sheets/Slides, the layout engine, billing.`),
            I(`Fine. What are the non-functionals?`),
            C(`Different paths want different guarantees: <ul><li><b>Typing</b>: 0 ms local echo (optimistic); server ack p99 &lt; 200 ms in-region; a collaborator sees my keystroke p50 &lt; 100 ms same region, p99 &lt; 300 ms cross-continent.</li><li><b>Durability</b>: an <b>acknowledged op is never lost</b> — we ack only after a durable, replicated write.</li><li><b>Availability</b>: 99.99% for editing, and we <i>degrade</i> to read-only or an offline queue instead of failing.</li><li><b>Doc open</b>: p50 &lt; 500 ms, p99 &lt; 1.5 s.</li><li><b>Limits</b>: ~1.02 M characters per doc, ≤ 100 simultaneous editors (the rest join as viewers), hot docs with 10 K+ viewers.</li></ul>`),
            I(`Why do you care about the 100-editor limit?`),
            C(`Because it is a design lever. Every op for a doc must be serialised by one sequencer. Capping editors bounds the fan-in and the transform work per doc, so one owner process can always keep up. Viewers don't send ops, so they go on a separate fan-out path. The 1 M-char cap bounds a snapshot to a few MB, which keeps doc open inside the 1.5 s budget.`),
            G(`Limits are treated as architecture inputs, not trivia. That is a staff habit.`),
            B(`"Users edit documents together; it must be fast, scalable and highly available." No numbers, no out-of-scope list, nothing to design against.`),
            C(`Time plan: 5 minutes scope, 5 numbers, 5 API and data model, 10 high-level design, then 25 minutes of deep dives — I'd suggest <b>concurrency control (OT vs CRDT)</b>, <b>collab-server ownership and failover</b>, and <b>how the database evolves</b>. Then multi-region if we have time.`),
            N(`Saying the plan out loud costs 15 seconds and buys you control of the interview.`),
          ],
        },
        {
          t0: 5, t1: 10, label: 'Back-of-envelope', sig: ['quant'],
          goal: 'Derive the 4–5 numbers that drive decisions; say what each one forces.',
          scribble: 'Numbers derived not recited. Spotted that per-doc rate is tiny → "partition by doc, serialise within doc". That is the key insight.',
          lines: [
            I(`Give me the numbers you need.`),
            C(`Assume Google scale: <b>1 B MAU, 250 M DAU</b>. Peak <b>15 M concurrent editors</b>. Clients batch keystrokes every 100–200 ms and people type ~30% of the time, so an active editor sends <b>1–1.5 op messages/s</b>, peak ~3. Fleet peak ≈ <b>15 M op msgs/s</b>.`),
            C(`Storage: a stored op is ~<b>120 B</b> compressed. 15 M × 0.35 (average/peak) × 86,400 × 120 B ≈ <b>55 TB/day</b> of op log before compaction. Doc opens peak at <b>~1 M/s</b>; with a ~100 KB rich snapshot that is ~100 GB/s of snapshot reads if nothing is cached. Sockets: editors plus viewers ≈ 40–50 M concurrent; at 500 K–1 M per gateway node that is 50–100 gateways plus headroom.`),
            I(`Which of those numbers worries you most?`),
            C(`Not the 15 M/s — that partitions perfectly by <code>doc_id</code>. The number that shapes the design is the <b>per-doc</b> rate: 90% of sessions have one editor, p99 has ≤ 5, so a typical doc sees ~5–15 ops/s. That means <b>partition by doc, serialise within a doc</b> on one owner is cheap. The exceptions are hot docs — 10 K viewers — which is a fan-out problem, not a sequencing problem.`),
            C(`Second: 55 TB/day means we can't keep every op hot forever. We need snapshots, compaction and tiering.`),
            G(`Each number is turned into a decision: partitioning key, owner model, fan-out tier, tiering.`),
            B(`Spending five minutes on bytes per year to three significant figures, and never using them again.`),
          ],
        },
        {
          t0: 10, t1: 15, label: 'API & data model', sig: ['depth', 'scope'],
          goal: 'The few APIs that matter, with idempotency and revisions; core tables and the queries they serve.',
          scribble: 'base_rev + client_seq explained unprompted. Rejected whole-doc blob with a reason (LWW clobber). Good.',
          lines: [
            I(`What are the APIs?`),
            C(`REST for cold paths: <code>POST /docs</code>, <code>GET /docs/{id}</code> → metadata + snapshot + its <code>rev</code>, <code>GET /docs?view=recent</code>, <code>POST /docs/{id}/share</code>. A <b>WebSocket</b> for editing. Client → server: <code>open{doc_id, last_rev}</code>, <code>op{client_id, client_seq, base_rev, op}</code>, <code>presence{cursor}</code>. Server → client: <code>ack{client_seq, rev}</code>, <code>op{rev, author, op}</code>, <code>presence</code>, <code>resync{from_rev}</code>.`),
            I(`Why does the op carry base_rev?`),
            C(`It tells the server which ops the client had seen. The server transforms the incoming op against every op in <code>(base_rev, head]</code> and gives it <code>head+1</code>. And <code>(doc_id, client_id, client_seq)</code> is unique, so a retry after a lost ack is a no-op — the server just re-sends the original ack.`),
            I(`Data model?`),
            C(`Start simple, on Postgres: <code>documents(id, owner_id, title, head_rev, snapshot_rev, …)</code>, append-only <code>doc_operations(doc_id, rev, author_id, client_id, client_seq, op, PRIMARY KEY(doc_id, rev), UNIQUE(doc_id, client_id, client_seq))</code>, <code>doc_snapshots(doc_id, rev, content)</code>, and <code>doc_acl(doc_id, principal_type, principal_id, role)</code>. Open = latest snapshot + ops after it. I'll show later how each of these moves to a different store.`),
            I(`Why not just store the document as one blob and overwrite it?`),
            C(`That's the stage-zero design: <code>UPDATE documents SET content=…</code>. It is last-writer-wins, so concurrent edits silently clobber each other. An optimistic version check turns that into "someone else edited, reload" — still not collaboration. The op log gives per-keystroke durability, history, resync and idempotency for free.`),
            G(`Schema tied to the exact queries (open, commit, retry) and to the failure it prevents.`),
          ],
        },
        {
          t0: 15, t1: 25, label: 'High-level design', sig: ['depth', 'comm'],
          goal: 'One clear diagram; walk a keystroke end to end; show where ack happens.',
          scribble: 'Walked life of a keystroke. Ack after durable write ✔, broadcast never before commit ✔. Called out evolution S1→S4 briefly.',
          diagram: DIAG_HLD,
          lines: [
            C(`I'll draw the end state and call out how we got there. Clients hold one WebSocket to an <b>edge gateway</b>. Gateways don't run OT; they look up <code>doc_routes</code> and forward to the <b>doc session server</b> that owns the doc. Exactly one owner per doc at a time.`),
            C(`Life of a keystroke: <ol><li>Browser applies it locally (0 ms) and batches for ~150 ms.</li><li>Gateway forwards <code>op{base_rev=118}</code> to the owner.</li><li>Owner checks ACL (cached), transforms against revs 119..head, assigns <code>rev=121</code>.</li><li>Owner writes the op row and does a CheckAndMutate on the doc's head row: <code>head_rev=120 AND owner_epoch=42</code>.</li><li>Only after that durable, multi-zone write: <b>ack</b> to the author and <b>broadcast</b> to collaborators.</li><li>Async: change stream → Kafka → search, notifications, thumbnails, audit.</li></ol>`),
            I(`Why not broadcast first to save latency?`),
            C(`If we broadcast and then the write fails, collaborators have applied an op that doesn't exist in the log — they'd diverge from anyone who opens the doc later. The write is ~5–10 ms in-region, so we pay it. Presence is the opposite: ephemeral, never in the op log, broadcast immediately.`),
            I(`And the stateless parts?`),
            C(`List, share, metadata, export go through a normal stateless API tier on sharded SQL. Snapshots live in object storage. ACLs live in a Zanzibar-style service. That split appeared at stage 3 — before that it was all one Postgres.`),
            N(`Draw the skeleton in 3 minutes, then walk the request. Don't explain the load balancer.`),
          ],
        },
        {
          t0: 25, t1: 35, label: 'Deep dive 1 — OT vs CRDT', sig: ['trade', 'depth'],
          goal: 'Pick a concurrency model for this system, defend it, walk a concrete transform, know when the other wins.',
          scribble: 'Chose OT because the server already exists (ACL per op, durability, history). Knew TP2 only matters without a central order. Walked insert-inside-delete correctly. Named when CRDT wins.',
          lines: [
            I(`Why OT? CRDTs are the modern answer.`),
            C(`Both converge; the question is which fits <i>this</i> system. We already need a central server per doc: to enforce ACLs on every op, to make ops durable before ack, to build history, and to fan out. Given a central sequencer, <b>Jupiter-style client–server OT</b> only needs to transform against one total order. That removes the hard TP2 property that broke peer-to-peer OT. The doc stays plain text + attributes, with no per-character IDs or tombstones.`),
            I(`But OT has been proven wrong many times.`),
            C(`Those proofs are about OT <i>without</i> a central order, where any two sites transform in different orders and you need TP2. With a server that assigns revisions, I only need TP1 for each pair of op types. I'd still fuzz it: generate random concurrent op pairs, apply both orders, assert the same text. That test runs in CI forever.`),
            I(`Concrete. Base rev 10. Alice inserts "X" at 5. Bob deletes positions 3 to 7. Bob's op arrives first.`),
            C(`Bob's delete becomes rev 11. Alice's op says base 10, so the server transforms it against rev 11. Her position 5 is inside the deleted range [3, 7), so it maps to 3. Her op becomes "insert X at 3" = rev 12. Bob receives rev 12 as is. Alice gets ack for rev 12 and Bob's rev 11 — her client transforms rev 11 against her pending op, which it already did locally. Both end with the same string.`),
            I(`When would you pick a CRDT?`),
            C(`When there is no trusted server in the loop: offline-first apps that sync for days, peer-to-peer, or end-to-end encrypted docs where the server can't read ops to transform them. Then Yjs or Automerge. The costs: per-character IDs and tombstones (memory and snapshot size grow with history, so you need GC), and interleaving anomalies for concurrent inserts at the same spot.`),
            G(`A decision tied to the system's other requirements, plus the conditions that flip it. That is the staff trade-off pattern.`),
            B(`"CRDTs are better because they don't need a server." — we have a server, for many reasons, so this misses the point.`),
          ],
        },
        {
          t0: 35, t1: 45, label: 'Deep dive 2 — ownership & failover', sig: ['fail', 'depth'],
          goal: 'Guarantee one sequencer per doc; survive pauses, crashes and deploys without losing or forking ops.',
          scribble: 'Separated placement (consistent hashing) from correctness (lease + epoch fencing at the store). Handled GC pause zombie. Client resync idempotent. Thought about deploy storms.',
          diagram: DIAG_FAILOVER,
          lines: [
            I(`How do you make sure only one server sequences a doc?`),
            C(`Two layers. <b>Placement</b>: consistent hashing picks a preferred server for a doc. <b>Correctness</b>: an <b>owner lease</b> with a monotonically increasing <b>owner epoch</b>. At stage 2 that's Redis <code>SET doc:owner:{doc} collab-3|epoch=42 NX PX 10000</code>, renewed every 3 s. Later it is a <code>doc_routes</code> row in a strongly consistent store. The important part: <b>every op commit is fenced</b> — the write checks <code>owner_epoch = 42</code>.`),
            I(`A lease is enough. Why the epoch?`),
            C(`A lease only tells the holder what was true when it last checked. If collab-3 pauses for 15 s in GC, its lease expires, collab-5 takes over with epoch 43 — and then collab-3 wakes up still believing it is the owner, with ops in memory. Without fencing it writes rev 121 a second time: a forked log. With fencing, its CheckAndMutate fails, it learns it is deposed and drops its state.`),
            I(`What does the user see during that?`),
            C(`Typing never blocks: local echo continues and ops wait in the client's pending queue. After the takeover, clients reconnect with <code>open{last_rev}</code>, get the missed ops, transform their pending ops and re-send with the same <code>client_seq</code>. Worst case ~10 s of "Reconnecting…" if we rely on lease expiry; with active health checks and a shorter TTL it's 2–3 s.`),
            I(`Deploys. You restart 300 session servers every week.`),
            C(`Graceful handoff: mark a server draining, and for each doc it owns, flush, release the lease, and let the next owner take epoch+1 immediately — a ~300 ms blip instead of a TTL wait. Drain slowly, a few percent of docs per second, and send clients a reconnect hint with jitter so we don't create a reconnect storm.`),
            G(`Knows that leases are an optimisation and the fencing token is the guarantee — and covers the planned case (deploys), not just crashes.`),
            B(`"We use a Redis lock so only one server owns the doc." Then can't answer the GC-pause question.`),
          ],
        },
        {
          t0: 45, t1: 52, label: 'Deep dive 3 — the database at each stage', sig: ['depth', 'quant', 'trade'],
          goal: 'Show the database evolving with load, with the breaking number at each step and an online migration.',
          scribble: 'Gave S0→S5 with the breaking number each time. Bigtable row key reasoning (no hotspot, prefix scan for open). Mentioned online migration. Very strong.',
          lines: [
            I(`Walk me through how the database evolves.`),
            C(`<b>S0</b>: one Postgres, <code>documents.content</code> overwritten on save. Breaks collaboration. <b>S1</b>: same Postgres, append-only <code>doc_operations</code> + <code>doc_snapshots</code> every 500 ops or 60 s idle; 1 K op/s is easy. <b>S2</b>: add <code>owner_epoch</code> for fencing, hash-partition the op log into 16 partitions, add read replicas and Redis. At <b>30 K op/s and ~110 GB/day</b> the single primary, its WAL and vacuum are the bottleneck.`),
            C(`<b>S3</b>: split by shape. Metadata, ACL rows, comments → <b>Vitess, 64 shards by doc_id</b>; a <code>user_docs</code> index sharded by <code>user_id</code> for "Recent"; op log → <b>Bigtable</b> <code>doc_ops</code>, row key <code>{doc_id}#{rev, 20 digits}</code>; snapshots → GCS with pointer rows; ACL → Zanzibar tuples; outbox → Kafka. <b>S4</b>: tiering — ops hot for 30 days, then compacted into <code>history_chunks</code>; <code>doc_routes</code> in a strongly consistent store. <b>S5</b>: Spanner for metadata and ACL with <code>home_region</code>, children interleaved under <code>documents</code>.`),
            I(`Why that Bigtable row key? Why not timestamp first?`),
            C(`A monotonically increasing prefix sends every write to the last tablet — a hotspot. <code>doc_id</code> is random, so writes spread over all tablets. Within a doc, zero-padded revs sort correctly, so doc open is <b>one prefix scan</b> from <code>snapshot_rev+1</code>. The <code>{doc_id}#head</code> row holds <code>head_rev, owner_epoch</code> and the CheckAndMutate is the fence.`),
            I(`How did you get from Postgres to Bigtable without downtime?`),
            C(`Per doc, behind a flag: dual-write ops to both, backfill history, verify with per-doc checksums at the same rev, then flip reads, then stop writing Postgres. Because each doc has one owner, the owner can do the cutover for its doc at a rev boundary — no global freeze.`),
            G(`The number that breaks each stage is named. The migration is per-key and reversible.`),
          ],
        },
        {
          t0: 52, t1: 57, label: 'Multi-region', sig: ['fail', 'trade'],
          goal: 'Home regions, latency maths, region loss with stated RPO/RTO, data residency.',
          scribble: 'Home region + edge gateways. Did latency maths. RPO ≈ seconds by default, sync opt-in for enterprise with the cost. Mentioned client queue as extra safety.',
          lines: [
            I(`A Tokyo user and a New York user edit the same doc.`),
            C(`Each doc has a <b>home region</b> where its owner lives. Both users connect to a nearby edge gateway that forwards to the home region. Say home is us-east: Tokyo → us-east RTT is ~160 ms, so Tokyo sees acks in ~200 ms and NY sees Tokyo's keystrokes in ~100–150 ms. Local echo hides all of it for the typist. The p99 &lt; 300 ms cross-continent target holds.`),
            I(`us-east goes down.`),
            C(`The op log is synchronous across 3 zones in-region and <b>async</b> to a paired region, so a full-region loss has an RPO of a few seconds. Failover: the routing store (Spanner) moves doc ownership to the backup region with epoch+1; clients reconnect and resync. Any op a client hasn't seen acked is still in its pending queue, so it gets re-sent. Enterprise docs can opt into a synchronous cross-region commit — RPO 0 — and pay ~60–100 ms per op.`),
            I(`Data residency?`),
            C(`<code>home_region</code> is constrained by org policy: an EU org's docs live and replicate only within the EU. Edge gateways elsewhere terminate TLS and forward but don't persist content.`),
            G(`RPO stated as a number, the cost of making it zero stated as a number, and the customer gets to choose.`),
          ],
        },
        {
          t0: 57, t1: 60, label: 'Wrap-up', sig: ['comm'],
          goal: 'Summarise, name top risks, say what you would do next.',
          scribble: 'Clean close. Named risks with mitigations. Staff.',
          lines: [
            I(`We have a few minutes. Summarise.`),
            C(`Partition by doc, one fenced owner per doc running Jupiter OT; ack only after a durable multi-zone write; storage split by shape — sharded SQL/Spanner for metadata, Bigtable for the op log, GCS for snapshots, Zanzibar for ACLs, Kafka for everything async. <b>Top risks</b>: (1) hot docs — handled by a fan-out tier and viewer-only joins; (2) owner failover correctness — epochs plus idempotent client resync, tested with chaos; (3) op-log cost — compaction and tiering. <b>Next</b> I'd go into offline sync limits and ACL-aware search.`),
            I(`Good. Questions for me?`),
            N(`End with risks and next steps. It is how a staff engineer leaves a design review.`),
          ],
        },
      ],
    },
    {
      key: 'b',
      title: 'B · The database interviewer (45 min)',
      len: 45,
      who: 'A storage-focused interviewer. Skips pleasantries, wants schemas, row keys, and an online migration.',
      outcome: 'Hire at staff: wrote real schemas, defended the Bigtable key, did the doc-open cost maths, and planned a per-doc migration.',
      phases: [
        {
          t0: 0, t1: 4, label: 'Fast scope', sig: ['scope'],
          goal: 'Agree scope in under 4 minutes because the interviewer has signalled the focus.',
          scribble: 'Adapted to my focus immediately. Did not re-pitch the whole product.',
          lines: [
            I(`Google Docs. I mostly care about data. Skip the product tour.`),
            C(`Understood. I'll keep scope to: docs, real-time editing via an op log, snapshots, history, sharing and "Recent". I'll assume Google scale but show you the database at each stage from one server up, since that's where the decisions are. OK?`),
            I(`Go.`),
            N(`When the interviewer tells you the focus, believe them. Cut your plan and say what you cut.`),
          ],
        },
        {
          t0: 4, t1: 8, label: 'Storage numbers', sig: ['quant'],
          goal: 'Op rate, op-log growth, doc count, snapshot sizes, open cost.',
          scribble: 'Derived 55 TB/day from first principles and showed the formula. Doc-open bandwidth too.',
          lines: [
            C(`An active editor sends ~1–1.5 op messages/s; at peak 15 M editors → 15 M/s. Each stored op ~120 B. Growth ≈ peak × 0.35 × 86,400 × 120 B ≈ <b>55 TB/day</b> raw. 20 B+ docs; average snapshot ~30 KB text, ~100 KB rich model.`),
            I(`How expensive is opening a doc?`),
            C(`Snapshot read (~100 KB from GCS or a cache) + a prefix scan of ops after it. Snapshot every 500 ops, so worst case ~500 × 120 B = 60 KB of tail. At 1 M opens/s, if nothing is cached, that's ~100+ GB/s — so we keep a recent-snapshot cache close to the session servers, and the owner already has the doc in memory for docs that are open.`),
            G(`Doc open cost expressed as bytes and rows per open, then scaled.`),
          ],
        },
        {
          t0: 8, t1: 14, label: 'Write S0 and S1 schemas', sig: ['depth'],
          goal: 'Real DDL; the exact commit query; why each constraint exists.',
          scribble: 'Wrote DDL with PK (doc_id, rev) and UNIQUE (doc_id, client_id, client_seq). Commit query conditional on head_rev. Knew why.',
          lines: [
            I(`Write me the tables for the first real-time version.`),
            C(`<code>doc_operations(doc_id UUID, rev BIGINT, author_id, client_id TEXT, client_seq INT, op JSONB, created_at, PRIMARY KEY (doc_id, rev), UNIQUE (doc_id, client_id, client_seq))</code>. Commit in one transaction: <code>INSERT INTO doc_operations …</code> with <code>rev = head_rev + 1</code>, then <code>UPDATE documents SET head_rev=$rev WHERE id=$doc AND head_rev=$rev-1</code>. Zero rows updated means someone else committed — abort.`),
            I(`If there's only one server, why the conditional update?`),
            C(`Defence in depth: it turns any bug that produces two writers into an error instead of a fork. It's also exactly the hook we'll need at stage 2, when we add <code>AND owner_epoch=$mine</code>.`),
            I(`And the unique constraint?`),
            C(`Idempotent retries. The client re-sends an op after a lost ack; the insert hits the unique key, and the server replies with the original rev instead of applying it twice.`),
            G(`Every constraint maps to a failure it prevents.`),
          ],
        },
        {
          t0: 14, t1: 22, label: 'What breaks at stage 2', sig: ['quant', 'fail'],
          goal: 'Name the breaking point with numbers and the cheap fixes before the expensive ones.',
          scribble: 'Named WAL/vacuum/index bloat at ~30K op/s; tried partitioning first; knew when it stops working. Mature.',
          lines: [
            I(`Stage 2: 1 M users, 30 K op msgs/s. What breaks?`),
            C(`Write rate and table size on one primary. 30 K inserts/s, each with two index entries, plus WAL and replication; ~110 GB/day of op rows; autovacuum on a hot append table; and the <code>(doc_id, rev)</code> index no longer fits in RAM. Also the "my docs" query scans an index that every share and open touches.`),
            I(`What would you try first?`),
            C(`Cheap things first: <code>PARTITION BY HASH (doc_id)</code> into 16 partitions so each index and vacuum is smaller; batch ops per doc per ~100 ms into one insert; move snapshots out to object storage; add read replicas for the cold paths; a <code>user_recent_docs</code> table with <code>(user_id, last_opened_at DESC)</code>. That buys maybe 2–3×. It doesn't fix the single-writer ceiling, so I plan stage 3 while doing it.`),
            I(`Why not shard Postgres by doc_id and stop?`),
            C(`You could — and for metadata I do. But the op log is an append-only, key-ordered, never-updated stream with 30-day hot reads: that's exactly what a wide-column store is built for, with much cheaper storage per TB and no vacuum. Different shapes, different stores.`),
            G(`Exhausts cheap options before re-architecting, and explains the shape mismatch.`),
          ],
        },
        {
          t0: 22, t1: 32, label: 'Bigtable / Cassandra modelling', sig: ['depth', 'trade'],
          goal: 'Row keys, partition sizes, the fencing write, and the Cassandra equivalent.',
          scribble: 'Row key + head row CheckAndMutate. Cassandra bucket to bound partition size; LWT cost acknowledged. Strong.',
          lines: [
            I(`Model the op log in Bigtable.`),
            C(`Table <code>doc_ops</code>, row key <code>{doc_id}#{rev zero-padded to 20}</code>, family <code>o</code> with <code>author, client_id, client_seq, op, ts</code>. A special row <code>{doc_id}#head</code> with <code>head_rev, owner_epoch</code>. Commit = write the op row, then <b>CheckAndMutate</b> the head row: if <code>owner_epoch = 42 AND head_rev = 120</code> then set <code>head_rev = 121</code>.`),
            I(`The op row is written before the check. Isn't that a problem?`),
            C(`The head row is the commit point. A deposed owner may leave an orphan row at rev 121, but readers only trust ops ≤ <code>head_rev</code>, and the real owner overwrites rev 121 with its own op before advancing head. Alternatively put the op inside the head row's mutation as a cell — but that makes the head row huge. I prefer orphan-tolerant reads.`),
            I(`Same thing in Cassandra.`),
            C(`<code>PRIMARY KEY ((doc_id, bucket), rev)</code> with <code>bucket = rev / 10000</code> so a busy doc's partition stays bounded. The head is a separate row updated with an LWT: <code>UPDATE doc_head SET head_rev=121 WHERE doc_id=? IF head_rev=120 AND owner_epoch=42</code>. LWT is a Paxos round, ~4 round trips — fine at 5–15 ops/s per doc, and we batch ops per ~100 ms anyway.`),
            I(`A doc with 10 K viewers. Hot tablet?`),
            C(`Writes to that doc are still ≤ 100 editors' worth. The viewers never read Bigtable — they get ops from the owner via the fan-out tier, and join from the cached snapshot. So the tablet isn't hot.`),
            G(`Knows exactly where the commit point is and why orphan rows are harmless.`),
          ],
        },
        {
          t0: 32, t1: 38, label: 'Snapshots, compaction, tiering', sig: ['quant', 'trade'],
          goal: 'Snapshot policy, compaction, history granularity, cost.',
          scribble: 'Policy with numbers; tiering with granularity trade-off; mentioned legal hold exception. Senior-staff touch.',
          lines: [
            I(`55 TB/day. You can't keep all of that hot.`),
            C(`Snapshot every 500 ops or 60 s idle, written by the owner to <code>gs://snapshots/{doc_id}/{rev}.pb.zst</code> with a pointer row. Ops stay hot in Bigtable for <b>30 days</b>. A compaction job then folds older ops into <code>history_chunks(doc_id, from_rev, to_rev, object_key)</code> in GCS, and version history past 30 days is coarsened to "author × 5-minute" groups.`),
            I(`What do you lose?`),
            C(`Keystroke-level history older than 30 days. Users mostly restore named versions or a recent state, so that's acceptable, and it cuts hot storage by roughly 10×. Exception: docs under <b>legal hold</b> are excluded from coarsening — we keep their full ops and chunks immutable.`),
            G(`Accepts a product trade-off explicitly and handles the compliance exception.`),
          ],
        },
        {
          t0: 38, t1: 45, label: 'Online migration + wrap', sig: ['fail', 'comm'],
          goal: 'Postgres → Bigtable with no downtime and a rollback path.',
          scribble: 'Per-doc cutover at a rev boundary, checksums, reversible. Clear wrap.',
          lines: [
            I(`Move the op log from Postgres to Bigtable with zero downtime.`),
            C(`<ol><li>Dual-write: owners write ops to Postgres (source of truth) and Bigtable.</li><li>Backfill history per doc, idempotent by <code>(doc_id, rev)</code>.</li><li>Verify: per-doc checksum of text at the same rev from both stores.</li><li>Flip reads per doc behind a flag, 1% → 100%.</li><li>Flip the source of truth per doc: on its next ownership change the new owner uses Bigtable's head row.</li><li>Stop Postgres writes, keep it read-only 30 days for rollback.</li></ol>`),
            I(`Why per doc?`),
            C(`Because ownership is per doc, every doc already has a single writer — I can cut over at an exact rev with no global freeze, and roll back one doc at a time.`),
            N(`The database interviewer scores migrations very highly. Always say how you'd get from the old store to the new one.`),
          ],
        },
      ],
    },
    {
      key: 'c',
      title: 'C · The adversarial interviewer (60 min)',
      len: 60,
      who: 'Interrupts, pushes back on everything, throws failures and compliance curveballs.',
      outcome: 'Lean hire → hire at staff after a strong recovery: stayed calm, disagreed with evidence, and treated curveballs as failure questions.',
      phases: [
        {
          t0: 0, t1: 5, label: 'Interrupted scope', sig: ['scope', 'comm'],
          goal: 'Keep control when the interviewer cuts you off.',
          scribble: 'Did not get flustered when cut off. Stated assumptions in one breath.',
          lines: [
            I(`Design Google Docs. And don't spend 10 minutes on requirements.`),
            C(`Two sentences then: real-time co-editing with sub-second propagation, sharing, history, offline; ack only after durable write; ≤ 100 editors and 10 K+ viewers per doc. I'll assume Google scale — 15 M concurrent editors — and go straight to the design.`),
            I(`Fine.`),
            N(`Being cut off is a test of composure, not of content. Compress, don't skip.`),
          ],
        },
        {
          t0: 5, t1: 15, label: 'Design in 10 minutes', sig: ['depth', 'comm'],
          goal: 'Skeleton first, then the keystroke path.',
          scribble: 'Skeleton in 3 minutes, then keystroke path. Good prioritisation under pressure.',
          lines: [
            C(`Skeleton: edge gateways hold sockets → doc session servers, one owner per doc running Jupiter OT → op log in Bigtable, snapshots in GCS, metadata in Spanner, ACLs in a Zanzibar service, Kafka for search/notifications. Keystroke: local apply → batched op with <code>base_rev</code> → owner transforms, assigns rev → fenced durable write → ack + broadcast.`),
            I(`Why do you need an owner at all? Make the servers stateless and use the database.`),
            C(`A stateless design means every op does read-transform-write against the DB with a conditional write. With 5 editors on a doc, concurrent ops conflict on the head row and retry — throughput collapses and latency spikes under exactly the load we care about. An owner holds the doc in memory and serialises without contention. The DB still enforces correctness via the epoch.`),
            G(`Disagrees with a reason the interviewer can verify (contention on the head row), and keeps the DB as the safety net.`),
          ],
        },
        {
          t0: 15, t1: 25, label: 'Pushback: "a Redis lock is enough"', sig: ['fail', 'depth'],
          goal: 'Hold your ground politely with a concrete failure case and a combined fix.',
          scribble: 'Did not cave. Gave the GC-pause counterexample and offered "keep Redis, add fencing at the store". Mature disagreement.',
          lines: [
            I(`I don't buy the epoch thing. Redis <code>SET NX PX</code> with 10 s TTL. Done.`),
            C(`That works in the common case, and I'd keep it for placement. The failure it misses: the owner stalls longer than the TTL — GC, VM migration, a slow disk. The lock expires, a new owner takes it, the old one wakes and writes. Redis can't stop that write because the write doesn't go through Redis. A fencing token checked <i>by the op-log store</i> does.`),
            I(`Make the TTL 60 s.`),
            C(`Then any real crash means up to 60 s with no one able to edit that doc, and a long enough pause still beats it. TTL trades availability for the probability of a zombie; only the fence makes the zombie harmless. It's one extra condition on a write we already do.`),
            I(`Okay — what about Redis failing over and losing the key?`),
            C(`Then two servers can both get the lease. That's exactly why the epoch comes from a <b>monotonic counter in the strongly consistent store</b> (or the head row itself), not from Redis. At stage 4 we move routing to a Spanner/etcd-class store for that reason.`),
            G(`"Keep your idea, add mine" — agreement plus a concrete counterexample is how you win pushback.`),
            B(`"You're right, a Redis lock is fine." (caving) — or arguing for 3 minutes without a concrete failure case.`),
          ],
        },
        {
          t0: 25, t1: 33, label: 'Curveball: 10 K people open the same doc', sig: ['quant', 'trade'],
          goal: 'Separate sequencing load from fan-out load; protect the owner.',
          scribble: 'Split editors vs viewers; fan-out tier; join from cached snapshot; presence throttled. Did the maths.',
          lines: [
            I(`An all-hands doc. 10,000 people open it in one minute.`),
            C(`Split the load. <b>Joins</b>: 10 K opens in 60 s ≈ 170/s — served from the recent-snapshot cache plus a short op tail, never from the owner's CPU. <b>Editors</b>: capped at 100; the rest join as viewers. <b>Fan-out</b>: 100 editors × 1.5 ops/s = 150 ops/s × 10 K viewers = <b>1.5 M messages/s</b> — the owner must not do that. It publishes each op once to a fan-out tier (a tree of relay nodes), each relay serving ~1 K viewers.`),
            I(`And presence? 10 K cursors.`),
            C(`Viewers' cursors aren't shown; editors' cursors are coalesced to ≤ 10 updates/s/user and batched per ~100 ms. Viewers can get ops in 200 ms batches — they don't need keystroke latency.`),
            G(`Number → bottleneck → separate tier. And the product trade (viewers get batched updates) is explicit.`),
          ],
        },
        {
          t0: 33, t1: 42, label: 'Curveball: the region goes down', sig: ['fail', 'quant'],
          goal: 'State what still works, what degrades, RPO/RTO, and how you recover.',
          scribble: 'Clear RPO/RTO; acknowledged async loss window honestly; client queue argument; capacity headroom in backup region.',
          lines: [
            I(`us-east just went dark. Everything. What happens?`),
            C(`Docs homed elsewhere: unaffected. Docs homed in us-east: clients show "Reconnecting…" but keep typing into their pending queues. The routing store (Spanner, multi-region) reassigns those docs to the paired region with epoch+1; new owners load snapshot + op log from the async replica. RTO: minutes for the region decision, then seconds per doc. RPO: the async lag, typically a few seconds.`),
            I(`So you lose acked ops. You promised you never would.`),
            C(`Honestly: for a full-region loss with async replication, yes, up to the lag — the promise holds for zone and machine failures. Two mitigations: clients keep acked ops until a "replicated" watermark arrives, so a connected client can re-send them; and enterprise docs can choose synchronous cross-region commit at +60–100 ms per op. I'd make that a per-org setting and state it in the SLA.`),
            I(`Will the paired region survive the load?`),
            C(`Only if we provisioned for it: each region runs at ≤ ~50% of what it can do when paired 1:1, or we shed — viewers and new opens first, existing editors last.`),
            G(`Admits the limit, quantifies it, gives the option to pay for more. Honesty plus numbers beats a fake guarantee.`),
          ],
        },
        {
          t0: 42, t1: 50, label: 'Curveball: legal hold & residency', sig: ['scope', 'trade'],
          goal: 'Fold compliance into the data lifecycle without breaking editing.',
          scribble: 'Legal hold applied to deletion/compaction paths, not to editing. Residency via home_region. Good product sense.',
          lines: [
            I(`Legal says: this org is under legal hold. No edit history may be destroyed. Also, their docs must stay in the EU.`),
            C(`Legal hold doesn't stop editing — it stops <b>destruction</b>. I add a <code>legal_hold</code> flag at org/doc level checked by every destructive path: trash purge, compaction coarsening, retention deletion, "delete version". The op log and history chunks for held docs go to a bucket with object retention locks. Restore still works — it's new ops on top.`),
            C(`Residency: <code>home_region</code> constrained by org policy, so the owner, op log and its replica stay in EU regions; Spanner placement for their metadata rows is EU-only. Search index and backups for that org are EU-pinned too — that's where people forget.`),
            I(`What if a held doc is "deleted" by a user?`),
            C(`It's hidden from the user (soft-deleted) but retained until the hold is released, then normal retention applies.`),
            N(`Compliance curveballs test whether you know where data lives — including derived copies (search, backups, caches, logs).`),
          ],
        },
        {
          t0: 50, t1: 56, label: 'Curveball: the 1 M-character doc', sig: ['quant', 'depth'],
          goal: 'Open cost, memory, OT cost on huge docs.',
          scribble: 'Chunked loading + viewport-first. Knew OT op cost is position-based not size-based. Good.',
          lines: [
            I(`A 1 M-character doc takes 8 seconds to open. Fix it.`),
            C(`1 M chars is ~1–2 MB text and maybe 5–10 MB rich model. Three moves: (1) send the snapshot in <b>chunks</b>, viewport first, rest streamed; (2) snapshot more often for big docs so the op tail stays short; (3) cache the serialised snapshot at the edge of the session tier. The owner keeps the model in a rope / piece table so a transform and apply is O(log n), not O(n).`),
            I(`And editing latency?`),
            C(`An op is position-based, so transform cost depends on concurrent ops, not doc size. The risk is the client: layout of a huge doc. That's virtualised rendering — out of scope, but I'd flag it.`),
          ],
        },
        {
          t0: 56, t1: 60, label: 'Wrap-up: "what would you cut?"', sig: ['comm', 'trade'],
          goal: 'Prioritise like an owner.',
          scribble: 'Prioritised by risk/cost. Leaned hire → hire.',
          lines: [
            I(`You have a team of five for six months. What do you cut?`),
            C(`Keep: owner + fencing, op log, snapshots, ACL enforcement, reconnect/resync — that's correctness. Simplify: single region with multi-zone (no cells, no residency yet), Postgres sharded by doc for metadata, no fan-out tier until a doc actually has 1 K viewers (cap viewers meanwhile). Cut: suggestion mode, DOCX import, cross-region sync commit. And I'd write the convergence fuzzer in week one.`),
            N(`Senior-staff signal: scoping by risk and team capacity, not by technical elegance.`),
          ],
        },
      ],
    },
  ];

  /* ================================================================== */
  /* PART 2 — four focused deep dives (tabs)                             */
  /* ================================================================== */
  const DEEP = [
    {
      label: 'OT vs CRDT',
      title: 'Deep dive: concurrency control — OT or CRDT?',
      context: 'The single most common Google Docs deep dive. The interviewer wants a decision for this system, a concrete transform, and the conditions under which you would switch.',
      lines: [
        I(`Pick one: OT or CRDT. Defend it.`),
        C(`OT, specifically <b>Jupiter-style client–server OT</b>. Reason: this system already has an authoritative server per doc — for ACL checks on every op, durability before ack, version history and fan-out. Given that server, OT gets a total order for free and only needs TP1. Docs stay compact (text + attributes), and server-side features like suggestions, restore and search see plain text.`),
        I(`CRDTs handle offline better.`),
        C(`They do when offline is long and there's no server to rebase on. Our offline is "minutes to days, then reconnect to the server". The client keeps <code>base_rev</code> + a pending queue; the server transforms the queue against missed ops. I'd cap it: beyond ~10 K missed ops or past the compaction horizon, the client rebases on a fresh snapshot or we create a conflict copy. That covers 99.9% of real offline sessions.`),
        I(`Memory. Compare the two for a 100 K-char doc with heavy editing.`),
        C(`OT server: the doc model — ~100 KB text, a few hundred KB with attributes. A sequence CRDT keeps an ID per item plus tombstones for deleted text. Yjs merges runs of sequential typing so it's often only 1.5–3× the text, but scattered edits and deletes can push it to 10–30×, and it never shrinks without GC — and GC needs everyone to have seen the deletes, which is hard offline.`),
        I(`What's the strongest argument against your choice?`),
        C(`The server is on the critical path for convergence — every op needs a round trip to be ordered. If we ever want peer-to-peer editing, end-to-end encryption (server can't read ops), or local-first apps that sync for weeks, OT is the wrong tool and I'd move to Yjs/Automerge with a server that only relays and stores encrypted updates.`),
        G(`The candidate argues against their own choice — interviewers love that.`),
      ],
      diagram: `
 Jupiter OT (central order)                 Sequence CRDT (no central order)
 ─────────────────────────                  ─────────────────────────────────
 client ──op(base_rev)──► owner             replica A ◄──updates──► replica B
          ◄──ack(rev)────  assigns rev       each char = (clientID, clock) + left/right origin
 client transforms pending vs missed ops    deletes → tombstones (GC needs causal stability)
 server transforms incoming vs (base,head]  merge = commutative, any order, any transport
 state: text + attrs (compact)              state: text + IDs + tombstones (grows with history)
 needs TP1 only                             needs no transform; interleaving anomalies possible`,
      caption: 'The two models side by side. The decision depends on whether a trusted server is in the loop.',
      rubric: [
        ['Decision', 'Picks one for this system and ties it to other requirements (ACL per op, durability, history).'],
        ['Mechanics', 'Walks one concrete transform (insert inside a concurrent delete) correctly.'],
        ['Theory, used', 'Knows TP1 vs TP2 and why a central order removes TP2 — without reciting papers.'],
        ['Costs', 'Quantifies CRDT metadata/tombstones vs OT server dependency.'],
        ['Flip conditions', 'Names when the other choice wins (P2P, E2E encryption, local-first).'],
      ],
      redFlags: ['"CRDTs are strictly better" or "OT is broken" without context', 'Cannot transform a single insert/delete pair', 'Ignores undo, rich-text attributes and offline', 'Thinks CRDT removes the need for a server for auth and storage'],
      twoMore: ['Property-based convergence fuzzing in CI', 'Per-user undo as inverse ops transformed forward', 'Rich-text attribute ops (retain with attributes)', 'Why Google Wave/Docs chose central-server OT'],
      weak: 'Lists pros and cons of OT and CRDT in the abstract and says "it depends".',
      strong: 'Chooses Jupiter OT because of the server the system already needs, proves it with a transform, then argues against itself.',
      links: ['operational-transformation', 'crdts', 'offline-editing-sync'],
    },
    {
      label: 'Database per stage',
      title: 'Deep dive: how the database looks at every stage',
      context: 'Interviewers increasingly ask "start with one box and scale it". The signal is whether you know which number breaks each store and what the next store looks like.',
      lines: [
        I(`Show me the database on day one.`),
        C(`One Postgres. <code>documents(id, owner_id, title, content, version, updated_at)</code>. Save = <code>UPDATE documents SET content=$1, version=version+1 WHERE id=$2 AND version=$3</code>. It works for 100 users and breaks the first time two people edit — not because of load but because whole-doc overwrite can't merge.`),
        I(`Then?`),
        C(`Stage 1, still one Postgres: <code>doc_operations</code> append-only, PK <code>(doc_id, rev)</code>, unique <code>(doc_id, client_id, client_seq)</code>; <code>doc_snapshots</code> every 500 ops; <code>doc_acl</code>. Stage 2 adds <code>owner_epoch</code>, hash partitions, comments, <code>doc_revisions</code>, <code>blobs</code>, <code>user_recent_docs</code>, Redis for leases and presence.`),
        I(`When do you leave Postgres for the op log?`),
        C(`When one primary can't absorb the write rate: ~30 K op msgs/s and ~110 GB/day at stage 2 is the edge. Stage 3 splits by shape: Vitess 64 shards by <code>doc_id</code> for metadata; <code>user_docs</code> sharded by <code>user_id</code>; Bigtable <code>doc_ops</code> keyed <code>doc_id#rev</code>; GCS snapshots; Zanzibar tuples; Kafka. By stage 5 metadata and ACLs live in Spanner with <code>home_region</code>, and comments/snapshots/revisions are interleaved under <code>documents</code>.`),
        I(`Why two shard keys — doc_id and user_id?`),
        C(`Two access patterns. Everything about one doc (open, commit, share, comments) wants to be on one shard → <code>doc_id</code>. "My recent docs" wants all of one user's rows together → <code>user_id</code>. A single key forces scatter-gather for one of them, so I keep a second, async-maintained index keyed by user, fed from the change stream.`),
        G(`Each move is justified by an access pattern or a number, not by fashion.`),
      ],
      diagram: `
 S0  Postgres: users, documents(content)                      ← whole-doc overwrite (LWW)
 S1  Postgres: documents(head_rev), doc_operations, doc_snapshots, doc_acl
 S2  Postgres primary + 2 replicas (+owner_epoch, 16 hash partitions) · Redis leases/presence · object store
 S3  Vitess 64×doc_id (metadata, acl, comments, outbox) · user_docs by user_id
     Bigtable doc_ops {doc_id}#{rev} + {doc_id}#head · GCS snapshots · Zanzibar · Kafka · Elasticsearch
 S4  + tiering: 30-day hot ops → history_chunks in GCS · doc_routes (strongly consistent) · caches
 S5  Spanner (documents + interleaved children, home_region, cell_id, tuples) · regional op log`,
      caption: 'The same data, re-homed as each store hits its limit.',
      rubric: [
        ['Breaking points', 'Names the number that breaks each stage (concurrency at S0, write rate at S2, sockets/hot docs at S3).'],
        ['Shape-based stores', 'Matches each data shape (append log, metadata, blobs, tuples) to a store.'],
        ['Keys', 'Defends shard keys and row keys from access patterns; avoids hotspots.'],
        ['Migration', 'Explains how to move online (dual-write, backfill, verify, per-doc cutover).'],
        ['Cost', 'Knows tiering/compaction and what history granularity is lost.'],
      ],
      redFlags: ['Jumping to Spanner/Bigtable at 100 users', 'One store for everything forever', 'Timestamp-prefixed row keys', 'No migration story'],
      twoMore: ['Cassandra bucketed partitions + LWT head row', 'Outbox vs change streams', 'Snapshot cache hit rate and doc-open cost', 'Legal-hold exceptions to compaction'],
      weak: 'Draws the final architecture with Spanner on day one and can\'t say why the earlier stages broke.',
      strong: 'Evolves the schema stage by stage, names each breaking number, and migrates per doc at a rev boundary.',
      links: ['database-at-every-stage', 'storage-oplog-snapshots', 'scaling-journey'],
    },
    {
      label: 'Ownership & failover',
      title: 'Deep dive: collab-server ownership, leases and fencing',
      context: 'Correctness of the whole system depends on "exactly one sequencer per doc". The interviewer will try to break it with pauses, partitions and deploys.',
      lines: [
        I(`Two servers both think they own doc d1. What happens?`),
        C(`Without protection, both assign rev 121 to different ops — the log forks and clients diverge permanently. That's why the op-log write is <b>fenced</b>: the commit checks <code>owner_epoch</code> on the head row. Only one epoch is current, so only one server's commit can succeed.`),
        I(`How is the epoch issued?`),
        C(`By the routing store, with a compare-and-set: <code>UPDATE doc_routes SET session_server='s5', epoch=epoch+1, lease_expires_at=now()+10s WHERE doc_id='d1' AND epoch=42</code>. The new owner then writes epoch 43 into the head row before accepting ops. Any commit carrying 42 now fails.`),
        I(`The old owner is partitioned from the store, not paused. It keeps accepting ops from clients it can still reach.`),
        C(`It can accept them, but it can't commit them, so it can't <b>ack</b> them. Clients see no ack and, after a timeout, reconnect through the gateway and land on the new owner. Better: the owner self-fences — if it hasn't renewed its lease within TTL minus a safety margin by its own monotonic clock, it stops accepting ops.`),
        I(`How do clients avoid losing or duplicating ops across the switch?`),
        C(`Every op has <code>(client_id, client_seq)</code>. On reconnect the client sends <code>open{last_rev}</code>; the new owner sends missed ops; the client transforms its pending queue and re-sends. If an op was actually committed before the switch, the unique key catches the duplicate and the server returns the original rev.`),
        G(`Each failure (pause, partition, crash, duplicate) has a named mechanism.`),
      ],
      diagram: DIAG_FAILOVER,
      caption: 'A GC-pause zombie, defeated by the epoch check at the store.',
      rubric: [
        ['Placement vs correctness', 'Consistent hashing for placement; lease + epoch for correctness.'],
        ['Fencing at the store', 'The store rejects stale epochs — not the owner\'s own belief.'],
        ['Client protocol', 'Resync with last_rev; idempotent re-send via client_seq.'],
        ['Planned moves', 'Graceful drain on deploy, jittered reconnects, rebalancing.'],
        ['Timing', 'Quantifies failover time vs TTL; self-fencing with clock margin.'],
      ],
      redFlags: ['"Redis lock" as the whole answer', 'Assumes failure detection is perfect', 'Broadcasts before durable commit', 'No idempotency on retries'],
      twoMore: ['Owner-side batching: one fenced write per ~100 ms', 'Hot-doc migration to a bigger box', 'Chaos tests: kill -STOP owners in staging', 'Monitoring: rejected-epoch writes as a split-brain canary'],
      weak: 'Uses a distributed lock and says failures are handled by the lock expiring.',
      strong: 'Separates placement from correctness, fences at the store, and walks the client resync.',
      links: ['collab-server-scaling', 'reliability-observability', 'realtime-sync-presence'],
    },
    {
      label: 'Multi-region',
      title: 'Deep dive: going global — home regions, latency and region loss',
      context: 'At stage 5 the interviewer checks latency maths, the honesty of your RPO, and data residency.',
      lines: [
        I(`Why not active-active editing in every region?`),
        C(`Because a doc needs one sequencer. Two regions sequencing the same doc means cross-region consensus per op (~100+ ms) or a CRDT. Instead each doc has a <b>home region</b>; the owner lives there. Most docs' collaborators are in one geography, so most ops never leave the region.`),
        I(`How do you pick the home region?`),
        C(`Creator's region by default, constrained by org policy and residency. A background job watches where a doc's editors actually are and migrates the home when, say, 80% of edit traffic for 7 days comes from another region — migration is an ownership change with epoch+1 after the op log is caught up in the target.`),
        I(`Latency for the far collaborator?`),
        C(`Edge gateway near them, then a warm long-haul connection to the home region. Sydney → us-east RTT ~200 ms: ack ~220 ms, other collaborators see the op ~120–250 ms later depending on where they are. Local echo hides it for the typist; cursors may lag a bit. Inside the 300 ms p99 target.`),
        I(`What's in Spanner and what isn't?`),
        C(`Spanner: metadata, ACL tuples, <code>doc_routes</code> — small, globally consistent, read-heavy. Not the op log: 15 M ops/s through a global commit would add latency and cost for no benefit, because one region writes each doc. The op log is regional and multi-zone, async to a paired region.`),
        G(`Uses the global store only where global consistency buys something.`),
      ],
      diagram: `
           Tokyo user ──► edge gw (Tokyo) ──┐  warm long-haul (~160 ms RTT)
                                             ▼
 NY user ──► edge gw (NY) ──────────► us-east: OWNER of doc (home region)
                                             │ op log: sync 3 zones (RPO 0 for zone loss)
                                             │ async ─► us-west replica (RPO ≈ seconds)
 Spanner (global): documents.home_region, doc_routes(epoch), ACL tuples`,
      caption: 'Edge everywhere, sequencing in one home region per doc.',
      rubric: [
        ['Single sequencer', 'Explains why per-doc active-active is avoided.'],
        ['Latency maths', 'Gives RTT-based estimates for far collaborators.'],
        ['Honest RPO', 'States async loss window and offers sync commit at a cost.'],
        ['Residency', 'Constrains home region and derived copies (search, backups).'],
        ['Capacity', 'Plans headroom in the failover region; shedding order.'],
      ],
      redFlags: ['"Multi-master everywhere" with no conflict story', 'RPO 0 claimed with async replication', 'Op log in a global synchronous store', 'Forgetting backups/search in residency'],
      twoMore: ['Cells to bound blast radius', 'Home-region migration protocol', 'TrueTime / external consistency for ACL changes', 'Failover drills and region-evacuation runbooks'],
      weak: 'Puts everything in Spanner, claims zero data loss, and ignores latency.',
      strong: 'Home region per doc, edge gateways, honest RPO with a paid option for zero, residency covering derived data.',
      links: ['multi-region-consistency', 'reliability-observability'],
    },
  ];

  /* ================================================================== */
  /* PART 3 — branching "choose your answer" scenarios                  */
  /* lvl: staff | senior | junior | wrong ; next overrides node.next     */
  /* ================================================================== */
  const LVL_PTS = { staff: 3, senior: 2, junior: 1, wrong: 0 };
  const BRANCH = [
    {
      id: 'ot', title: 'OT vs CRDT', intro: 'Minute 25. The interviewer: "Let\'s talk about concurrent edits."', start: 'o1',
      nodes: {
        o1: { q: 'Two users type in the same paragraph at the same time. How do you make both screens end up identical?', sig: ['depth', 'scope'], next: 'o2', opts: [
          { lvl: 'staff', t: 'A central owner per doc assigns revisions (a total order). Clients send ops with base_rev; the server transforms each op against the ops it missed (Jupiter OT) and broadcasts. Clients transform their pending ops against incoming ones. Converges with TP1 only.', r: 'Good. Why that over a CRDT?', w: 'Mechanism + the property that makes it correct.' },
          { lvl: 'senior', t: 'Operational transformation: transform concurrent ops so they commute.', r: 'Who decides the order? Walk me through it.', w: 'Right name, no mechanism.', next: 'o1p' },
          { lvl: 'junior', t: 'Lock the paragraph while someone is typing in it.', r: 'Then two people can\'t type in the same paragraph, which is the requirement.', w: 'Locking kills real-time collaboration.', next: 'o1p' },
          { lvl: 'wrong', t: 'Last write wins on the whole document — the latest save is kept.', r: 'That silently deletes one person\'s typing.', w: 'That is the S0 design that breaks collaboration.', next: 'o1p' },
        ] },
        o1p: { q: '(Recovery) Base rev 10. Alice inserts "X" at 5; Bob deletes 3..7. Bob\'s op arrives first. What does the server store?', sig: ['depth'], next: 'o2', opts: [
          { lvl: 'staff', t: 'rev 11 = Bob\'s delete [3,7). Alice\'s insert (base 10) is transformed against rev 11: position 5 is inside the deleted range so it maps to 3 → rev 12 = insert "X" at 3.', r: 'Correct.', w: 'Worked the transform precisely.' },
          { lvl: 'senior', t: 'Rev 11 is Bob\'s delete; Alice\'s insert is shifted left by the deleted length, to 1.', r: 'Shifted by 4 from 5 gives 1, which is before the deletion. Check again.', w: 'Shifted blindly instead of clamping to the delete start.' },
          { lvl: 'junior', t: 'Reject Alice\'s op and ask her to retry.', r: 'Then every concurrent edit becomes a retry loop.', w: 'No transform at all.' },
          { lvl: 'wrong', t: 'Apply both as-is at their original positions.', r: 'Then the two screens show different text.', w: 'Divergence.' },
        ] },
        o2: { q: 'Why OT here rather than a CRDT like Yjs?', sig: ['trade'], next: 'o3', opts: [
          { lvl: 'staff', t: 'We already need an authoritative server per doc for ACL checks per op, durability before ack, history and fan-out. With that server OT is simpler: compact state, no tombstones, plain-text history. I\'d pick a CRDT for P2P, E2E-encrypted or local-first apps.', r: 'Nice — you argued from the system. Let me push on offline.', w: 'Decision derived from the rest of the system, plus flip conditions.' },
          { lvl: 'senior', t: 'OT is what Google Docs uses and it\'s battle-tested.', r: 'Appeal to authority. Why is it right for this design?', w: 'True but not a reason.' },
          { lvl: 'junior', t: 'CRDTs are too new to trust.', r: 'Yjs and Automerge run in many production apps.', w: 'Factually weak.' },
          { lvl: 'wrong', t: 'CRDTs don\'t converge for text.', r: 'They do — that\'s their whole point.', w: 'Wrong.' },
        ] },
        o3: { q: 'A user edits offline for three days on a plane, then reconnects. 40,000 ops happened meanwhile. What happens?', sig: ['fail', 'quant'], next: 'o4', opts: [
          { lvl: 'staff', t: 'Client sends its pending queue with base_rev. Transforming 2K local ops against 40K missed ops is ~80M pair transforms — too slow inline. Past a threshold (e.g. 10K missed ops or beyond the compaction horizon) the client fetches a fresh snapshot, transforms its ops against the compacted diff in chunks off the hot path, and if intent is unrecoverable we save a conflict copy.', r: 'Good — you sized it.', w: 'Quantified the cost and set a limit with a graceful fallback.' },
          { lvl: 'senior', t: 'The server transforms its pending ops against the missed ones, same as always.', r: 'How long does that take for 40K ops?', w: 'Correct mechanism, no limits.' },
          { lvl: 'junior', t: 'Discard the offline edits and reload.', r: 'The user just lost three days of work.', w: 'Unacceptable product outcome.' },
          { lvl: 'wrong', t: 'Overwrite the server doc with the offline copy.', r: 'And lose everyone else\'s 40K ops.', w: 'LWW again.' },
        ] },
        o4: { q: 'How do you gain confidence that your transform functions are correct?', sig: ['fail', 'depth'], next: null, opts: [
          { lvl: 'staff', t: 'Property-based fuzzing in CI: random docs, random concurrent op pairs (incl. rich-text attributes), apply both orders, assert identical results; plus a production invariant — periodically checksum the owner\'s model vs snapshot+replay and alert on mismatch.', r: 'That\'s what I wanted.', w: 'Tests the invariant, and monitors it in prod.' },
          { lvl: 'senior', t: 'Unit tests for each pair of op types.', r: 'Hand-written cases miss the corners. Anything more systematic?', w: 'Necessary, not sufficient.' },
          { lvl: 'junior', t: 'Code review by the team.', r: 'Reviews don\'t find convergence bugs.', w: 'No testing strategy.' },
          { lvl: 'wrong', t: 'OT is proven correct, so no testing needed.', r: 'Several published OT algorithms were later found incorrect.', w: 'Overconfidence.' },
        ] },
      },
    },
    {
      id: 'own', title: 'Ownership & failover', intro: 'Minute 35. "You said one server owns each doc. Convince me."', start: 'w1',
      nodes: {
        w1: { q: 'How do you guarantee exactly one sequencer per doc?', sig: ['depth', 'fail'], next: 'w2', opts: [
          { lvl: 'staff', t: 'Consistent hashing chooses a preferred owner; an owner lease with a monotonically increasing epoch grants it; every op commit is a conditional write on the head row checking owner_epoch — so a stale owner can\'t commit.', r: 'Where is the epoch checked, exactly?', w: 'Placement vs correctness separated; fencing named.' },
          { lvl: 'senior', t: 'An owner lease in Redis with a 10-second TTL, renewed every 3 seconds.', r: 'What if the owner pauses for 15 seconds?', w: 'Lease without fencing.', next: 'w1p' },
          { lvl: 'junior', t: 'Consistent hashing always maps the doc to one server.', r: 'Membership changes and two servers disagree on the ring for a while. Then?', w: 'Placement isn\'t a guarantee.', next: 'w1p' },
          { lvl: 'wrong', t: 'Sticky sessions on the load balancer.', r: 'Stickiness is per client, not per doc.', w: 'Different clients of one doc can land anywhere.', next: 'w1p' },
        ] },
        w1p: { q: '(Pushback) The old owner was paused 15 s, the lease expired, a new owner took over. The old one wakes and writes rev 121. What stops it?', sig: ['fail'], next: 'w2', opts: [
          { lvl: 'staff', t: 'Nothing on its side — so the store must: the new owner bumped epoch to 43 in the head row; the zombie\'s CheckAndMutate with epoch 42 fails; it learns it\'s deposed, drops state and closes sockets.', r: 'Right — fencing at the store.', w: 'Recovered with the fencing token.' },
          { lvl: 'senior', t: 'It checks the lease before writing.', r: 'It can pause between the check and the write.', w: 'Check-then-act race.' },
          { lvl: 'junior', t: 'Make the TTL longer than any pause.', r: 'Pauses are unbounded, and long TTLs hurt failover.', w: 'Trades availability for hope.' },
          { lvl: 'wrong', t: 'Two writes to rev 121 are fine; the last one wins.', r: 'Clients that saw the first op now diverge.', w: 'Forked log.' },
        ] },
        w2: { q: 'What does the user experience while ownership moves?', sig: ['scope', 'fail'], next: 'w3', opts: [
          { lvl: 'staff', t: 'Typing never blocks (local echo); ops wait in the pending queue; "Reconnecting…" for ~2–3 s with active detection (≤10 s on lease expiry). Then open{last_rev} → missed ops → transform pending → re-send with the same client_seq; duplicates are caught by the unique key.', r: 'Good — you covered idempotency.', w: 'UX + protocol + idempotency.' },
          { lvl: 'senior', t: 'The client reconnects and re-sends unacked ops.', r: 'What if the op was committed but the ack was lost?', w: 'Misses duplicates.' },
          { lvl: 'junior', t: 'Show an error and ask them to refresh.', r: 'And their unsent typing?', w: 'Data loss in the UX.' },
          { lvl: 'wrong', t: 'Nothing; failover is instant.', r: 'Detection alone takes seconds.', w: 'Unrealistic.' },
        ] },
        w3: { q: 'You deploy the session tier weekly — 300 servers. How?', sig: ['fail', 'comm'], next: null, opts: [
          { lvl: 'staff', t: 'Graceful drain: per doc, flush, release lease, new owner takes epoch+1 immediately (~300 ms blip). Drain a few % of docs per second, jitter client reconnect hints, watch reconnect rate and ack p99 as rollout gates; automatic pause if they regress.', r: 'Strong.', w: 'Planned failover treated as a first-class path with gates.' },
          { lvl: 'senior', t: 'Rolling restart, 10% at a time.', r: 'Each restart drops thousands of docs at once. Then?', w: 'Ignores reconnect storms.' },
          { lvl: 'junior', t: 'Deploy at night.', r: 'It\'s always daytime somewhere.', w: 'Not a strategy.' },
          { lvl: 'wrong', t: 'Restart all servers together; clients reconnect.', r: '15 M clients reconnecting at once.', w: 'Thundering herd.' },
        ] },
      },
    },
    {
      id: 'db', title: 'Database at every stage', intro: 'Minute 45. "Start from one server. Show me the database as you grow."', start: 'd1',
      nodes: {
        d1: { q: 'Day one, 100 users. What\'s the schema and what breaks first?', sig: ['scope', 'depth'], next: 'd2', opts: [
          { lvl: 'staff', t: 'One Postgres: users, documents(content, version). Save overwrites content. What breaks isn\'t load — it\'s collaboration: concurrent saves clobber each other (LWW). So the first real change is an op log, not sharding.', r: 'Good instinct.', w: 'Knows the first failure is semantic, not scale.' },
          { lvl: 'senior', t: 'Postgres with documents and users; it breaks when we have too many writes.', r: 'At 100 users? What actually breaks?', w: 'Wrong first failure.' },
          { lvl: 'junior', t: 'Start with Cassandra so we never need to migrate.', r: 'For 100 users? What does that cost you?', w: 'Premature scale.' },
          { lvl: 'wrong', t: 'Store docs as files on disk.', r: 'No concurrency control, no queries for "my docs".', w: 'Not a database answer.' },
        ] },
        d2: { q: 'Stage 2: 30K op msgs/s, ~110 GB/day of ops on one Postgres primary. Next move?', sig: ['quant', 'trade'], next: 'd3', opts: [
          { lvl: 'staff', t: 'Cheap first: hash-partition doc_operations (16), batch ops per doc, snapshots to object storage, replicas for cold reads. Then split by shape: metadata to Vitess sharded by doc_id; op log to Bigtable keyed doc_id#rev; user_docs by user_id; outbox → Kafka.', r: 'Why Bigtable for the op log?', w: 'Exhausts cheap fixes, then splits by shape.' },
          { lvl: 'senior', t: 'Shard Postgres by doc_id.', r: 'That works. Is Postgres the right shape for an append-only 55 TB/day log at the end state?', w: 'Valid but not shape-aware.' },
          { lvl: 'junior', t: 'Add more read replicas.', r: 'Replicas don\'t add write capacity.', w: 'Wrong bottleneck.' },
          { lvl: 'wrong', t: 'Bigger machine forever.', r: 'Vertical scaling has a ceiling, and we\'re near it.', w: 'No plan.' },
        ] },
        d3: { q: 'Design the Bigtable row key for the op log.', sig: ['depth'], next: 'd4', opts: [
          { lvl: 'staff', t: '{doc_id}#{rev zero-padded to 20}. Random doc_id spreads writes across tablets; zero-padded rev sorts ops so open = one prefix scan from snapshot_rev+1. A {doc_id}#head row with head_rev, owner_epoch is updated by CheckAndMutate — that\'s the commit and the fence.', r: 'Exactly.', w: 'Key from access pattern, hotspot avoided, commit point named.' },
          { lvl: 'senior', t: '{doc_id}#{rev}.', r: 'Rev 9 sorts after rev 10 as a string. Fix?', w: 'Missed lexicographic ordering.' },
          { lvl: 'junior', t: '{timestamp}#{doc_id}.', r: 'Every write hits the last tablet.', w: 'Hotspot.' },
          { lvl: 'wrong', t: 'A random UUID per op.', r: 'How do you read a doc\'s ops in order?', w: 'Destroys the access pattern.' },
        ] },
        d4: { q: 'How do you move the op log from Postgres to Bigtable with no downtime?', sig: ['fail', 'comm'], next: null, opts: [
          { lvl: 'staff', t: 'Per doc: dual-write, backfill idempotently by (doc_id, rev), verify with per-doc checksums, flip reads behind a flag, flip the source of truth at a rev boundary on the next ownership change, keep Postgres read-only for rollback.', r: 'Great — the per-doc single writer makes that clean.', w: 'Reversible, per-key, verified.' },
          { lvl: 'senior', t: 'Dual-write then switch over.', r: 'How do you know the copies match? And rollback?', w: 'Missing verify/rollback.' },
          { lvl: 'junior', t: 'Maintenance window over a weekend.', r: '99.99% availability allows 4 minutes a month.', w: 'Violates the SLO.' },
          { lvl: 'wrong', t: 'Export and import, then point the app at Bigtable.', r: 'Ops written during the copy are lost.', w: 'Data loss.' },
        ] },
      },
    },
    {
      id: 'mr', title: 'Multi-region & region loss', intro: 'Minute 52. "Your users are global. And regions fail."', start: 'r1',
      nodes: {
        r1: { q: 'Users in Tokyo and New York edit the same doc. Where does it sequence?', sig: ['trade', 'quant'], next: 'r2', opts: [
          { lvl: 'staff', t: 'In the doc\'s home region (one sequencer). Both users hit nearby edge gateways that forward over warm connections. Tokyo↔us-east ~160 ms RTT: Tokyo ack ~200 ms, local echo 0 ms; within the 300 ms cross-continent p99.', r: 'Good. How is the home picked?', w: 'One sequencer, latency maths.' },
          { lvl: 'senior', t: 'In the region closest to the doc creator.', r: 'And the far collaborator\'s latency?', w: 'Right idea, no numbers.' },
          { lvl: 'junior', t: 'Each region sequences its own users\' ops and we merge.', r: 'How do you merge two total orders?', w: 'Two sequencers = no total order.' },
          { lvl: 'wrong', t: 'Use Spanner for every op so it\'s globally consistent.', r: '15 M ops/s through global commits at +100 ms each?', w: 'Wrong tool for the op log.' },
        ] },
        r2: { q: 'The home region goes completely dark. What do you lose?', sig: ['fail', 'quant'], next: 'r3', opts: [
          { lvl: 'staff', t: 'Op log is sync across 3 zones, async to the paired region: RPO ≈ replication lag (seconds). Clients keep unacked ops and can keep acked ops until a replicated watermark, which narrows it further. Enterprise docs can opt into sync cross-region commit (RPO 0) for +60–100 ms per op.', r: 'Honest and quantified.', w: 'States the loss window and the price of zero.' },
          { lvl: 'senior', t: 'Nothing; we replicate to another region.', r: 'Synchronously?', w: 'Claims RPO 0 with async replication.' },
          { lvl: 'junior', t: 'Restore from last night\'s backup.', r: 'A day of edits gone.', w: 'RPO of 24 h.' },
          { lvl: 'wrong', t: 'Regions don\'t go down.', r: 'They do.', w: 'Denial.' },
        ] },
        r3: { q: 'An EU customer requires their docs never leave the EU. What changes?', sig: ['scope', 'depth'], next: null, opts: [
          { lvl: 'staff', t: 'home_region constrained by org policy to EU regions; op log + replica, snapshots, Spanner placement for their rows, search index, backups and logs all EU-pinned. Edge gateways outside the EU only forward, never persist content.', r: 'You remembered the derived copies. Good.', w: 'Covers primary and derived data.' },
          { lvl: 'senior', t: 'Store their docs in an EU region.', r: 'And the search index? Backups?', w: 'Misses derived copies.' },
          { lvl: 'junior', t: 'Encrypt the data so location doesn\'t matter.', r: 'Residency rules are about location.', w: 'Misunderstands the requirement.' },
          { lvl: 'wrong', t: 'Block EU users.', r: 'That\'s not a design.', w: 'No.' },
        ] },
      },
    },
  ];

  /* Ten moments: weak vs strong */
  const MOMENTS = [
    ['Opening', '"So, what features do you want?" (waits)', 'Proposes scope + out-of-scope + time plan, asks 1–2 questions'],
    ['Numbers', 'Bytes per year, never used', '"Per-doc rate is ~10 ops/s → partition by doc, serialise within doc"'],
    ['Data model', 'documents(content) overwritten on save', 'op log + snapshots; (doc_id, rev) PK; (doc_id, client_id, client_seq) unique'],
    ['Ack', '"We ack when the server receives it"', '"Ack only after a durable, multi-zone write; broadcast never before commit"'],
    ['Concurrency', '"CRDTs are better"', '"Jupiter OT because we already have a server per doc; CRDT if P2P/E2E"'],
    ['Ownership', '"Redis lock"', '"Lease for placement, epoch fencing at the store for correctness"'],
    ['Hot doc', '"Add more servers"', '"Cap editors at 100; viewers via fan-out tier; join from cached snapshot"'],
    ['Database growth', 'Spanner on day one', 'S0→S5 with the number that breaks each stage, migrate per doc'],
    ['Region loss', '"No data loss"', '"RPO ≈ seconds async; sync commit opt-in at +60–100 ms"'],
    ['Close', 'Stops talking when time runs out', 'Summary, top three risks with mitigations, next steps'],
  ];

  /* ================================================================== */
  /* Render helpers                                                      */
  /* ================================================================== */
  const mm = (m) => String(Math.floor(m)).padStart(2, '0') + ':' + String(Math.round((m % 1) * 60)).padStart(2, '0');
  const SEG_COL = ['#3b82f6', '#06b6d4', '#8b5cf6', '#a855f7', '#f97316', '#ef4444', '#eab308', '#22c55e', '#64748b'];

  function renderTranscript(t) {
    const tl = t.phases.map((p, i) => `<button class="dd-tlseg" data-jump="dd-ph-${t.key}-${i}" style="flex:${p.t1 - p.t0};background:${SEG_COL[i % SEG_COL.length]}33;border-color:${SEG_COL[i % SEG_COL.length]}" title="${p.label}"><span class="mono">${p.t0}′</span> ${p.label}</button>`).join('');
    return `${c.callout('info', 'Interviewer style', `${t.who}<br><b>Outcome:</b> ${t.outcome}`)}
      <div class="small muted">Phase timeline — click a phase to jump to it (${t.len} minutes):</div>
      <div class="dd-tl">${tl}</div>
      ${t.phases.map((p, i) => `<div class="dd-phase" id="dd-ph-${t.key}-${i}">
        <div class="dd-ts">⏱ ${mm(p.t0)} – ${mm(p.t1)} · scores: ${p.sig.map((s) => SIG_NAME[s]).join(', ')}</div>
        <h3>${p.label}</h3>
        <p class="small muted"><b>Goal:</b> ${p.goal}</p>
        ${c.dialogue(p.lines)}
        ${p.diagram ? c.diagram(p.diagram, 'Drawn on the whiteboard during this phase.') : ''}
        <div class="dd-scribble">🗒️ <b>Interviewer's private note:</b> ${p.scribble}</div>
      </div>`).join('')}`;
  }

  function renderDeep(d) {
    return `<h3>${d.title}</h3>
      <p class="muted">${d.context}</p>
      ${c.dialogue(d.lines, 'Pushback chain — ' + d.label)}
      ${c.diagram(d.diagram, d.caption)}
      ${c.callout('key', 'Hidden rubric for this deep dive', c.table(['Signal', 'What a staff answer shows'], d.rubric.map((r) => ['<b>' + r[0] + '</b>', r[1]])))}
      ${c.table(['', 'Answer'], [['<span class="bad">Weak</span>', d.weak], ['<span class="good">Strong</span>', d.strong]])}
      <div class="grid-2">
        ${c.callout('danger', 'Red flags', '<ul>' + d.redFlags.map((x) => '<li>' + x + '</li>').join('') + '</ul>')}
        ${c.callout('tip', 'Two more minutes? Mention…', '<ul>' + d.twoMore.map((x) => '<li>' + x + '</li>').join('') + '</ul>')}
      </div>
      <p class="small muted">Go deeper: ${d.links.map((l) => L(l)).join(' · ')}</p>`;
  }

  const RUBRIC_ROWS = [
    ['Scoping', 'Lists features; asks many questions', 'Proposes scope, out-of-scope and per-path NFRs in &lt; 5 min; uses limits (100 editors, 1 M chars) as levers', 'Also frames what <i>not</i> to build for the business and why'],
    ['Quantification', 'Computes QPS and storage', 'Turns numbers into decisions (per-doc rate → partition by doc; 55 TB/day → tiering)', 'Cost per user / per region; capacity headroom strategy'],
    ['Trade-offs', 'Lists pros/cons', 'Picks, gives the flip condition (OT now, CRDT if E2E/P2P)', 'Sequences decisions over quarters; reversibility'],
    ['Technical depth', 'Knows the names (OT, Bigtable, lease)', 'Walks a transform, a row key, a fenced commit, a migration — precisely', 'Spots second-order effects (orphan rows, GC of tombstones, hot tablets)'],
    ['Failure modes', 'Answers when asked', 'Raises zombie owners, lost acks, region loss <i>before</i> being asked, with RPO/RTO numbers', 'Chaos/drills, invariant monitoring, blast-radius (cells)'],
    ['Driving & communication', 'Follows the interviewer', 'Time plan, signposts, proposes deep dives, checks in, closes with risks', 'Handles adversarial pushback calmly; disagrees with evidence'],
  ];

  CA.register({
    id: 'deep-dive-interviews',
    section: 'interview',
    order: 220,
    title: 'Mock Interviews: Design Google Docs (Staff)',
    level: 'Expert',
    minutes: 90,
    labs: 4,
    tags: ['interview', 'mock', 'transcript', 'staff', 'ot', 'crdt', 'fencing', 'database', 'multi-region', 'rubric'],
    summary: 'Three full 45–60 minute "Design Google Docs" staff interviews with a phase timeline, four deep dives (OT vs CRDT, database per stage, ownership & failover, multi-region), the hidden rubric, a fencing simulator, an OT-or-CRDT decision lab and a scored choose-your-answer interview.',
    render(root, ctx) {
      root.innerHTML = `
<style>
.m-deep-dive-interviews .dd-tl { display: flex; gap: 3px; margin: 6px 0 14px; }
.m-deep-dive-interviews .dd-tlseg { border: 1px solid var(--border); border-radius: 6px; color: var(--text); font: inherit; font-size: 0.72em; padding: 6px 4px; cursor: pointer; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
.m-deep-dive-interviews .dd-tlseg:hover { filter: brightness(1.4); }
.m-deep-dive-interviews .dd-phase { border-left: 3px solid var(--accent2); padding-left: 12px; margin: 18px 0; scroll-margin-top: 70px; }
.m-deep-dive-interviews .dd-phase.dd-flash { animation: ddflash 1.4s ease-out; }
@keyframes ddflash { 0% { background: #a78bfa33; } 100% { background: transparent; } }
.m-deep-dive-interviews .dd-ts { font-family: var(--mono); color: var(--accent); font-size: 0.82em; }
.m-deep-dive-interviews .dd-scribble { margin: 8px 0; padding: 8px 12px; border: 1px dashed #eab30888; border-radius: 8px; background: #1f1a08; font-size: 0.9em; }
.m-deep-dive-interviews .dd-pl { display: grid; grid-template-columns: 1.5fr 1fr; gap: 14px; }
@media (max-width: 960px) { .m-deep-dive-interviews .dd-pl { grid-template-columns: 1fr; } }
.m-deep-dive-interviews .dd-box { border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; background: var(--bg2); }
.m-deep-dive-interviews .dd-feed { max-height: 380px; min-height: 220px; overflow-y: auto; }
.m-deep-dive-interviews .dd-ptl { position: relative; display: flex; gap: 2px; height: 30px; margin: 8px 0 4px; }
.m-deep-dive-interviews .dd-ptl button { border: 1px solid var(--border); border-radius: 5px; color: var(--text); font: inherit; font-size: 0.68em; cursor: pointer; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; padding: 0 3px; }
.m-deep-dive-interviews .dd-ptl button.cur { outline: 2px solid var(--warn); }
.m-deep-dive-interviews .dd-head { position: absolute; top: -4px; bottom: -4px; width: 2px; background: var(--warn); pointer-events: none; transition: left 0.3s; }
.m-deep-dive-interviews .dd-clock { font-family: var(--mono); font-size: 1.6em; font-weight: 800; }
.m-deep-dive-interviews .dd-sigrow { display: grid; grid-template-columns: 150px 1fr 40px; gap: 8px; align-items: center; margin: 4px 0; font-size: 0.85em; }
.m-deep-dive-interviews .dd-bar { height: 10px; background: #1e293b; border-radius: 6px; overflow: hidden; }
.m-deep-dive-interviews .dd-bar > div { height: 100%; background: linear-gradient(90deg, #6366f1, #22c55e); transition: width 0.4s; }
.m-deep-dive-interviews .dd-notes { max-height: 200px; overflow-y: auto; font-size: 0.85em; }
.m-deep-dive-interviews .dd-notes div { border-bottom: 1px dashed var(--border); padding: 4px 0; }
.m-deep-dive-interviews .dd-yourturn { border: 1px dashed var(--accent); border-radius: 8px; padding: 8px 10px; margin: 6px 0; color: var(--accent); }
.m-deep-dive-interviews .fo-nodes { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 10px 0; }
.m-deep-dive-interviews .fo-node { border: 2px solid var(--border); border-radius: 10px; padding: 8px 10px; background: var(--panel2); font-size: 0.85em; min-height: 92px; }
.m-deep-dive-interviews .fo-node.owner { border-color: var(--good); box-shadow: 0 0 0 2px #22c55e33; }
.m-deep-dive-interviews .fo-node.paused { border-color: var(--warn); background: #241d06; }
.m-deep-dive-interviews .fo-node.down { border-color: var(--bad); background: #2a0d0d; opacity: 0.8; }
.m-deep-dive-interviews .fo-node.part { border-color: var(--orange); background: #2a1606; }
.m-deep-dive-interviews .fo-node.zombie { border-color: #f43f5e; border-style: dashed; }
.m-deep-dive-interviews .fo-name { font-weight: 700; font-family: var(--mono); }
.m-deep-dive-interviews .fo-rows { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
@media (max-width: 860px) { .m-deep-dive-interviews .fo-rows, .m-deep-dive-interviews .fo-nodes { grid-template-columns: 1fr; } }
.m-deep-dive-interviews .fo-row { font-family: var(--mono); font-size: 0.8em; border: 1px solid var(--border); border-radius: 8px; padding: 8px; background: #070b16; white-space: pre; overflow-x: auto; }
.m-deep-dive-interviews .fo-log { max-height: 170px; overflow-y: auto; }
.m-deep-dive-interviews .oc-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
@media (max-width: 900px) { .m-deep-dive-interviews .oc-grid { grid-template-columns: 1fr; } }
.m-deep-dive-interviews .oc-req label { display: flex; gap: 8px; align-items: flex-start; margin: 5px 0; color: var(--text); font-size: 0.9em; }
.m-deep-dive-interviews .oc-score { display: grid; grid-template-columns: 60px 1fr 40px; gap: 8px; align-items: center; margin: 6px 0; }
.m-deep-dive-interviews .oc-score .dd-bar > div.ot { background: #3b82f6; }
.m-deep-dive-interviews .oc-score .dd-bar > div.crdt { background: #a855f7; }
.m-deep-dive-interviews .oc-verdict { font-size: 1.15em; font-weight: 800; margin: 6px 0; }
.m-deep-dive-interviews .oc-reasons li { margin: 2px 0; font-size: 0.88em; }
.m-deep-dive-interviews .dd-opts { display: grid; gap: 8px; margin: 10px 0; }
.m-deep-dive-interviews .dd-opt { text-align: left; background: var(--bg2); border: 1px solid var(--border); color: var(--text); border-radius: 8px; padding: 9px 12px; cursor: pointer; font: inherit; font-size: 0.9em; }
.m-deep-dive-interviews .dd-opt:hover { border-color: var(--accent); }
.m-deep-dive-interviews .dd-trans { max-height: 420px; overflow-y: auto; }
.m-deep-dive-interviews .lvl-staff { color: var(--good); } .m-deep-dive-interviews .lvl-senior { color: var(--accent); }
.m-deep-dive-interviews .lvl-junior { color: var(--warn); } .m-deep-dive-interviews .lvl-wrong { color: var(--bad); }
</style>
<p class="lead">This page is the interview itself. Three complete "Design Google Docs" interviews at staff level, each with a different
interviewer, a clickable phase timeline and the interviewer's private notes. Then four focused deep dives, the hidden rubric, and four
labs: replay a transcript in practice mode, break an owner with a GC pause, decide OT vs CRDT under pushback, and take a scored
choose-your-answer interview.</p>

<h2>How to use this module</h2>
${c.steps([
  { title: 'Watch the shape', html: 'Read <b>Transcript A</b> once. Notice: scope → numbers → API → design in 25 minutes, then deep dives where the level is decided.' },
  { title: 'Practise out loud', html: 'Open <b>Lab 1</b> in practice mode. Candidate answers are hidden until you have said yours out loud.' },
  { title: 'Break things', html: 'Use <b>Lab 2</b> to see why a lease without fencing forks the op log, and <b>Lab 3</b> to rehearse OT vs CRDT pushback.' },
  { title: 'Get scored', html: 'Run all four scenarios in <b>Lab 4</b>. Re-read the deep dive for your weakest signal.' },
])}
${c.table(['Time (60 min)', 'Phase', 'What you must produce'], TRANSCRIPTS[0].phases.map((p) => [`<span class="mono">${mm(p.t0)}–${mm(p.t1)}</span>`, `<b>${p.label}</b>`, p.goal]))}
${c.callout('key', 'What actually decides the level', `<ul>
<li><b>Senior</b>: a correct, complete design; handles follow-ups when asked.</li>
<li><b>Staff</b>: drives; quantifies before choosing; picks trade-offs and states when they flip; finds failure modes <i>before</i> being asked; talks about migration and operations.</li>
<li><b>Senior staff</b>: all that, plus cost, team boundaries, sequencing over quarters and what not to build.</li></ul>`)}

<h2>The hidden rubric</h2>
<p>Interviewers fill in a form with roughly these six signals. They write evidence (quotes), not impressions. Give them quotable sentences.</p>
${c.table(['Signal', 'Senior looks like', 'Staff looks like', 'Senior staff adds'], RUBRIC_ROWS.map((r) => ['<b>' + r[0] + '</b>', r[1], r[2], r[3]]))}
${c.callout('tip', 'Quotable sentences the interviewer writes down', `<ul>
<li>"Per-doc rate is ~10 ops/s, so I partition by doc and serialise within a doc."</li>
<li>"We ack only after a durable, multi-zone write — broadcast never happens before commit."</li>
<li>"The lease is for placement; the epoch checked by the store is for correctness."</li>
<li>"I'd choose OT because the server already exists; I'd switch to a CRDT for end-to-end encryption."</li>
<li>"RPO for a full-region loss is the async lag — seconds. Zero costs ~60–100 ms per op."</li></ul>`)}

<h2>Three full mock interviews</h2>
<p>Same question, three interviewers. <b>A</b> lets you drive, <b>B</b> only cares about data, <b>C</b> pushes back on everything and throws curveballs.
Each phase ends with the interviewer's private note — the hidden rubric in action.</p>
${c.tabs(TRANSCRIPTS.map((t) => ({ label: t.title, html: renderTranscript(t) })))}

<h2>Live Lab 1 — Transcript player &amp; practice mode</h2>
${c.lab('Replay an interview on a clock', 'Pick a transcript and press <b>Play</b>, or step line by line. Click a phase on the timeline to jump. In <b>practice mode</b> every candidate answer is hidden: say yours out loud, then press <b>Reveal</b>. Watch the interviewer\'s notebook and the six signal bars fill as phases complete.', `
  <div class="controls">
    ${TRANSCRIPTS.map((t, i) => `<button class="btn btn-sm${i === 0 ? ' btn-primary' : ''}" id="dd-tr-${t.key}" data-tr="${i}">${t.title.split(' (')[0]}</button>`).join('')}
    <label><input type="checkbox" id="dd-practice"> Practice mode</label>
    <label>Speed <select id="dd-speed"><option value="2600">slow</option><option value="1300" selected>normal</option><option value="450">fast</option></select></label>
  </div>
  <div class="controls">
    <button class="btn btn-primary" id="dd-play">▶ Play</button>
    <button class="btn" id="dd-step">Step ⏭</button>
    <button class="btn btn-good" id="dd-reveal" disabled>Reveal answer</button>
    <button class="btn btn-sm btn-ghost" id="dd-restart">↺ Restart</button>
    <span class="dd-clock" id="dd-clock">00:00</span><span class="small muted" id="dd-phname"></span>
  </div>
  <div class="dd-ptl" id="dd-ptl"></div>
  <div class="dd-pl">
    <div class="dd-box"><div class="dialogue dd-feed" id="dd-feed"></div></div>
    <div>
      <div class="dd-box"><b>Signals the interviewer has evidence for</b><div id="dd-sigs"></div></div>
      <div class="dd-box" style="margin-top:10px"><b>🗒️ Interviewer's notebook</b><div class="dd-notes" id="dd-notes"><div class="muted">Notes appear as phases complete.</div></div></div>
    </div>
  </div>`)}

<h2>Four deep dives</h2>
<p>Each tab is a pushback chain the interviewer runs at minute 25+, with the rubric they use, the weak vs strong answer, red flags and what to add with two spare minutes.</p>
${c.tabs(DEEP.map((d) => ({ label: d.label, html: renderDeep(d) })))}

<h2>Live Lab 2 — Owner failover &amp; fencing simulator</h2>
${c.lab('Break the single-owner guarantee', 'Three collaborators type into doc <span class="mono">d1</span> (~6 ops/s). <span class="mono">collab-3</span> owns it with a 10 s lease renewed every 3 s. Inject a <b>GC pause</b>, a <b>crash</b>, a <b>network partition</b> or a <b>graceful drain</b>. Then turn <b>fencing off</b> and repeat the GC pause: watch the zombie owner fork the op log.', `
  <div class="controls">
    <button class="btn btn-danger btn-sm" id="dd-fo-pause">⏸ GC pause owner</button>
    <label>pause <select id="dd-fo-plen"><option value="2">2 s</option><option value="15" selected>15 s</option></select></label>
    <button class="btn btn-danger btn-sm" id="dd-fo-crash">💥 Crash owner</button>
    <button class="btn btn-danger btn-sm" id="dd-fo-part">✂ Partition owner ↔ store</button>
    <button class="btn btn-good btn-sm" id="dd-fo-drain">⇄ Graceful drain (deploy)</button>
  </div>
  <div class="controls">
    <label><input type="checkbox" id="dd-fo-fence" checked> Fencing (epoch checked by the store)</label>
    <label><input type="checkbox" id="dd-fo-fast"> Active health checks (2 s detection)</label>
    <label>Sim speed <select id="dd-fo-speed"><option value="1">1×</option><option value="2" selected>2×</option><option value="4">4×</option></select></label>
    <button class="btn btn-sm btn-ghost" id="dd-fo-reset">↺ Reset</button>
  </div>
  <div class="fo-nodes" id="dd-fo-nodes"></div>
  <div class="fo-rows">
    <div><div class="small muted">Routing store — <span class="mono">doc_routes</span></div><div class="fo-row" id="dd-fo-route"></div></div>
    <div><div class="small muted">Bigtable — <span class="mono">d1#head</span> (the commit point)</div><div class="fo-row" id="dd-fo-head"></div></div>
  </div>
  ${c.stats([{ label: 'Sim time', value: '0 s', id: 'dd-fo-t' }, { label: 'Acked ops', value: '0', id: 'dd-fo-acked', tone: 'good' }, { label: 'Client pending', value: '0', id: 'dd-fo-pend', tone: 'warn' }, { label: 'Zombie writes rejected', value: '0', id: 'dd-fo-rej' }, { label: 'Forked revs', value: '0', id: 'dd-fo-fork', tone: 'bad' }, { label: 'Longest stall', value: '0 s', id: 'dd-fo-stall' }])}
  <canvas id="dd-fo-chart" style="height:170px"></canvas>
  <div class="fo-log small" id="dd-fo-log"></div>`)}

<h2>Live Lab 3 — OT or CRDT? Decide under pushback</h2>
${c.lab('Requirements in, decision + interviewer pushback out', 'Tick the requirements of the product you are designing and move the sliders. The lab scores Jupiter OT vs a sequence CRDT (Yjs-style), estimates metadata size, and shows the pushback the interviewer will throw at the winner — with a staff-level counter.', `
  <div class="oc-grid">
    <div class="oc-req">
      <label><input type="checkbox" id="dd-oc-server" checked> A trusted server sits in every edit path (auth, durability, history)</label>
      <label><input type="checkbox" id="dd-oc-acl" checked> Enforce ACL on every op, server-side suggestions/search/audit</label>
      <label><input type="checkbox" id="dd-oc-offline"> Offline-first: edits for days/weeks without a server</label>
      <label><input type="checkbox" id="dd-oc-p2p"> Peer-to-peer sync (no central server)</label>
      <label><input type="checkbox" id="dd-oc-e2e"> End-to-end encryption (server can't read ops)</label>
      <label><input type="checkbox" id="dd-oc-rich" checked> Rich text with complex formatting intent</label>
      <label><input type="checkbox" id="dd-oc-mobile"> Low-memory mobile clients must hold big docs</label>
      <div class="controls" style="margin-top:8px">
        <label>Doc size <input type="range" id="dd-oc-chars" min="3" max="6" step="0.05" value="5"> <span class="control-val" id="dd-oc-chars-v"></span></label>
      </div>
      <div class="controls">
        <label>Deleted history <input type="range" id="dd-oc-del" min="0" max="90" value="50"> <span class="control-val" id="dd-oc-del-v"></span></label>
      </div>
      <div class="controls">
        <label>Edit pattern: sequential ↔ scattered <input type="range" id="dd-oc-scatter" min="0" max="100" value="30"> <span class="control-val" id="dd-oc-scatter-v"></span></label>
      </div>
    </div>
    <div>
      <div class="oc-score"><b>OT</b><div class="dd-bar"><div class="ot" id="dd-oc-bar-ot"></div></div><span class="mono" id="dd-oc-s-ot">0</span></div>
      <div class="oc-score"><b>CRDT</b><div class="dd-bar"><div class="crdt" id="dd-oc-bar-cr"></div></div><span class="mono" id="dd-oc-s-cr">0</span></div>
      <div class="oc-verdict" id="dd-oc-verdict"></div>
      <ul class="oc-reasons" id="dd-oc-reasons"></ul>
    </div>
  </div>
  <canvas id="dd-oc-chart" style="height:180px"></canvas>
  <div id="dd-oc-push"></div>`)}

<h2>Live Lab 4 — Choose-your-answer interview</h2>
${c.lab('Branching interview with scoring', 'Pick a scenario. At each step choose the answer you would give (options are shuffled). Weak answers trigger pushback and a recovery question; strong answers trigger escalation. At the end you get a radar across the six signals and a level calibration.', `
  <div class="controls">
    <span>Scenario:</span>
    ${BRANCH.map((s, i) => `<button class="btn btn-sm${i === 0 ? ' btn-primary' : ''}" id="dd-br-${i}" data-scn="${i}">${s.title}</button>`).join('')}
    <label><input type="checkbox" id="dd-br-lvl"> show answer level immediately</label>
    <button class="btn btn-sm btn-ghost" id="dd-br-restart">↺ Restart</button>
  </div>
  <div class="small muted" id="dd-br-prog"></div>
  <div class="dialogue dd-trans" id="dd-br-trans"></div>
  <div id="dd-br-ask"></div>
  <div id="dd-br-res"></div>`)}

<h2>Weak vs strong: ten moments</h2>
<p>The same ten moments occur in almost every Google Docs interview. The difference between levels is usually one sentence.</p>
${c.table(['Moment', '<span class="bad">Weak</span>', '<span class="good">Strong</span>'], MOMENTS.map((m) => ['<b>' + m[0] + '</b>', m[1], m[2]]))}

<h2>How interviews go wrong (and how to recover)</h2>
${c.scenario({
  title: 'Minute 35 and you are still drawing boxes',
  severity: 'high',
  context: 'Scope took 9 minutes, estimation 8, and the high-level design is half drawn. No deep dive has started.',
  symptoms: ['Interviewer asks "can we jump ahead?"', 'You are explaining the load balancer', 'No mention of OT, fencing or storage yet'],
  rootCause: 'No time budget; depth spent on low-signal components.',
  impact: 'The interviewer never sees depth — the most heavily weighted staff signal. Typical write-up: "solid, but didn\'t see staff depth".',
  solutions: [
    { name: 'Say the time plan at minute 0', how: '"5 scope, 5 numbers, 5 API, 10 design, then deep dives on concurrency, ownership and storage." Check yourself at 10 and 25.', pros: ['Interviewer sees you drive', 'Easy to course-correct'], cons: ['Requires discipline to cut'], when: 'Every interview.' },
    { name: 'Skeleton first', how: 'Draw all boxes with one line each in 3 minutes, then walk the keystroke path. Add detail only where asked.', pros: ['Complete picture early'], cons: ['Looks thin for a minute'], when: 'When the design is running long.' },
    { name: 'Propose the deep dive yourself', how: '"The riskiest part is one-owner-per-doc correctness. Can I go deep there?"', pros: ['Shows judgement'], cons: ['They may redirect — that\'s fine'], when: 'Around minute 25.' },
  ],
  takeaway: 'Depth is scored; breadth is expected. Protect 25+ minutes for deep dives.',
})}
${c.scenario({
  title: 'You cave on "a Redis lock is enough"',
  severity: 'high',
  context: 'The interviewer pushes back on fencing tokens. You agree to keep the peace.',
  symptoms: ['You say "yes, that would work"', 'Later you can\'t explain the GC-pause case', 'Interviewer writes "accepted a flawed design"'],
  rootCause: 'Treating pushback as a request to agree, instead of a test of conviction backed by evidence.',
  impact: 'Fails the failure-modes signal and the communication signal at once.',
  solutions: [
    { name: 'Agree, then give one concrete counterexample', how: '"It works in the common case. The failure: owner pauses 15 s, lease expires, new owner takes over, old one wakes and writes rev 121 twice."', pros: ['Respectful', 'Verifiable'], cons: ['Needs a crisp example ready'], when: 'Any pushback on correctness.' },
    { name: 'Offer the combined design', how: '"Keep Redis for placement; add the epoch check at the op-log store." One extra condition on a write we already do.', pros: ['Interviewer\'s idea survives'], cons: [], when: 'After the counterexample.' },
  ],
  takeaway: 'Disagree with a concrete failure case and a combined fix. Never cave, never lecture.',
})}
${c.scenario({
  title: 'Claiming "zero data loss" in a region failure',
  severity: 'medium',
  context: 'Asked what happens when the home region disappears, you say "we replicate, so nothing is lost".',
  symptoms: ['Interviewer asks "synchronously?"', 'You hesitate', 'The rest of your durability story is now doubted'],
  rootCause: 'Conflating zone-level durability (sync quorum) with region-level (async).',
  impact: 'Loses trust in every other guarantee you stated.',
  solutions: [
    { name: 'State RPO honestly with numbers', how: '"Zone loss: RPO 0. Region loss: RPO = async lag, a few seconds. Clients still hold unacked ops."', pros: ['Credible'], cons: [], when: 'Always.' },
    { name: 'Offer a paid option', how: 'Sync cross-region commit for enterprise docs: RPO 0 at +60–100 ms per op, configured per org.', pros: ['Turns a limit into a product choice'], cons: ['Latency and cost'], when: 'Regulated customers.' },
  ],
  takeaway: 'Precise, honest guarantees beat big ones. Name the window and the price of closing it.',
})}

<h2>Hard follow-up questions</h2>
${c.details('"Your owner acks after the Bigtable write. What is the p99 of that write, and what if it spikes?"', `<p>In-region multi-zone Bigtable writes are ~5–10 ms p50, tens of ms p99. Ack p99 target is 200 ms, so there is headroom. If it spikes, the owner <b>batches</b>: ops arriving during an in-flight write are committed together in the next write (group commit), so throughput holds and latency degrades gracefully. Alert on write p99 and on owner queue depth; past a threshold the owner sheds presence and viewer fan-out first.</p>`)}
${c.details('"Why is presence not in the op log?"', `<p>Cursors change ~10×/s per user and are worthless after a second. Logging them would multiply op-log volume several times and pollute history. Presence lives in memory on the owner (S2: a Redis hash with 30 s TTL), is coalesced to ≤ 10 updates/s/user, and is broadcast without a durable write. Losing it on failover is harmless — clients re-send their cursor on reconnect.</p>`)}
${c.details('"A poison op crashes every owner that loads the doc. What now?"', `<p>Owners crash-loop and failover keeps moving the doc. Detect: the same <code>doc_id</code> appears in N crash reports within minutes. Quarantine: mark the doc read-only in <code>doc_routes</code>, serve the last good snapshot. Fix: identify the op (replay snapshot + ops in a sandbox), patch the transform/apply bug, or skip the op with an audit record. Prevent: validate ops at the gateway (schema, bounds) and fuzz the apply path.</p>`)}
${c.details('"How do you verify, in production, that all clients converged?"', `<p>Owners periodically include a checksum of the doc at rev N in a broadcast; clients compute their own at rev N and report mismatches. The server also re-derives snapshot+replay checksums during compaction. A mismatch triggers a client resync and an alert with the op range — a production invariant, not just a test.</p>`)}
${c.details('"Undo: Alice presses Ctrl+Z after Bob typed in the same paragraph."', `<p>Per-user undo: Alice's undo stack holds the inverse of <i>her</i> ops. On undo, the inverse is transformed forward against every op committed since (including Bob's), then sent as a new op. History is never rewritten — undo is just another op. Edge cases: if Bob deleted the text Alice inserted, her inverse becomes a no-op.</p>`)}
${c.details('"How many doc session servers do you need at stage 5?"', `<p>~10 M docs open at peak (15 M editors, ~1.5 editors per open doc). Memory: ~200 KB per open doc (model + buffers + presence) → ~2 TB, i.e. ~40 servers at 64 GB usable — memory isn't the constraint. CPU: 15 M op msgs/s; at ~50–100 K msgs/s per server (transform, fenced write via batching, broadcast) → ~150–300 servers, ×2 for N+1 and failover headroom, spread across regions and cells. Gateways are separate: 40–50 M sockets at 500 K–1 M each → 50–100 nodes plus headroom.</p>`)}

<h2>Check yourself</h2>
${c.quiz([
  { q: 'Which number most directly justifies "partition by doc, serialise within a doc on one owner"?', options: ['15 M op msgs/s fleet-wide', 'The per-doc op rate (~5–15 ops/s for the p99 doc)', '55 TB/day of op log', '1 M doc opens/s'], answer: 1, explain: 'The fleet total partitions perfectly. What matters is that each doc\'s rate is small enough for one sequencer.' },
  { q: 'A GC-paused owner wakes after its lease expired and tries to commit rev 121. What stops it?', options: ['Its own lease check', 'The load balancer', 'The store rejects the write because owner_epoch no longer matches (fencing)', 'TCP keepalive'], answer: 2, explain: 'Only a check at the store is safe against pauses between check and write.' },
  { q: 'Base rev 10: Alice inserts at 5, Bob deletes [3,7) and is sequenced first. Alice\'s op becomes:', options: ['insert at 5', 'insert at 1', 'insert at 3', 'rejected'], answer: 2, explain: 'A position inside a concurrently deleted range maps to the start of that range.' },
  { q: 'When does a CRDT clearly beat central-server OT?', options: ['Always', 'When docs are large', 'When there is no trusted server that can read ops (P2P, E2E encryption, long local-first sync)', 'When there are many viewers'], answer: 2, explain: 'Without a server to order and transform, CRDTs are the natural tool.' },
  { q: 'Why is the Bigtable op-log row key {doc_id}#{rev zero-padded} and not {timestamp}#{doc_id}?', options: ['Shorter keys', 'Random doc_id spreads writes; padded rev gives ordered prefix scans for doc open', 'Bigtable requires UUIDs first', 'Timestamps are not unique'], answer: 1, explain: 'Monotonic prefixes hotspot the last tablet; doc_id-prefix gives one prefix scan per open.' },
  { q: 'Honest RPO for a full home-region loss with async cross-region replication:', options: ['0', 'Replication lag, typically seconds', '24 hours', 'Undefined'], answer: 1, explain: 'Zone loss is RPO 0 (sync quorum). Region loss is the async lag unless the org pays for sync commit.' },
  { q: '10 K people open one doc. Which statement is right?', options: ['The owner should broadcast to all 10 K sockets', 'Fan-out is ~1.5 M msgs/s and belongs in a fan-out tier; joins come from the snapshot cache', 'Shard the doc across 10 servers', 'Reject viewers beyond 100'], answer: 1, explain: '100 editors × 1.5 ops/s × 10 K viewers. The owner publishes once; relays fan out.' },
  { q: 'Best migration of the op log from Postgres to Bigtable?', options: ['Weekend downtime', 'Export/import', 'Per-doc dual-write → backfill → checksum verify → flip reads → flip source of truth at a rev boundary', 'Rewrite all clients'], answer: 2, explain: 'Per-doc single writers make an exact, reversible cutover possible.' },
])}
${c.takeaways([
  'Spend ≤ 25 minutes on scope, numbers, API and design — the level is decided in the deep dives.',
  'Partition by doc, serialise within a doc: one owner running Jupiter OT, fenced by an epoch at the store.',
  'Ack only after a durable, replicated write; presence is ephemeral and never logged.',
  'Pick OT because the server already exists; name the flip conditions for CRDTs (P2P, E2E, local-first).',
  'Show the database evolving S0→S5 with the number that breaks each stage, and migrate per doc.',
  'Be honest about RPO; offer the paid option. Disagree with a concrete failure case and a combined fix.',
])}
`;

      const $ = (s) => root.querySelector(s);
      const setStat = (id, v) => { const el = root.querySelector('#' + id + ' .stat-value'); if (el) el.textContent = v; };
      const WHO = { i: ['🧑‍💼', 'Interviewer', 'dlg-i'], c: ['👩‍💻', 'Candidate (staff)', 'dlg-c'], bad: ['🚫', 'Weak answer', 'dlg-bad'], good: ['✅', 'Why this lands', 'dlg-good'], note: ['📝', 'Coach note', 'dlg-note'] };
      const lineHtml = (l) => { const m = WHO[l.who]; return `<div class="dlg-line ${m[2]}"><div class="dlg-who">${m[0]} ${m[1]}</div><div class="dlg-text">${l.text}</div></div>`; };

      /* ---------- transcript timeline navigation ---------- */
      root.querySelectorAll('[data-jump]').forEach((b) => b.addEventListener('click', () => {
        const el = root.querySelector('#' + b.dataset.jump);
        if (!el) return;
        if (el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        el.classList.remove('dd-flash'); void el.offsetWidth; el.classList.add('dd-flash');
      }));

      /* ================= Lab 1: transcript player ================= */
      const P = { tr: 0, flat: [], cur: 0, playing: false, waiting: false, acc: 0 };
      function build(i) {
        P.tr = i; P.flat = []; P.cur = 0; P.waiting = false;
        TRANSCRIPTS[i].phases.forEach((ph, pi) => ph.lines.forEach((l, k) => P.flat.push({ pi, l, t: ph.t0 + ((k + 0.5) / ph.lines.length) * (ph.t1 - ph.t0) })));
        root.querySelectorAll('[data-tr]').forEach((b) => b.classList.toggle('btn-primary', Number(b.dataset.tr) === i));
        const t = TRANSCRIPTS[i];
        $('#dd-ptl').innerHTML = t.phases.map((p, pi) => `<button data-seg="${pi}" style="flex:${p.t1 - p.t0};background:${SEG_COL[pi % SEG_COL.length]}33;border-color:${SEG_COL[pi % SEG_COL.length]}" title="${p.label}">${p.label}</button>`).join('') + '<div class="dd-head" id="dd-head"></div>';
        $('#dd-ptl').querySelectorAll('[data-seg]').forEach((b) => b.addEventListener('click', () => jump(Number(b.dataset.seg))));
        pdraw();
      }
      function phaseDone(pi) { const last = P.flat.map((x, j) => (x.pi === pi ? j : -1)).filter((j) => j >= 0).pop(); return P.cur > last; }
      function jump(pi) {
        P.cur = P.flat.findIndex((x) => x.pi === pi);
        P.waiting = false;
        pdraw();
      }
      function stepOnce() {
        if (P.cur >= P.flat.length) { P.playing = false; $('#dd-play').textContent = '▶ Play'; return; }
        const nx = P.flat[P.cur];
        if ($('#dd-practice').checked && nx.l.who === 'c' && !P.waiting) { P.waiting = true; pdraw(); return; }
        if (P.waiting) return;
        P.cur++;
        pdraw();
      }
      function pdraw() {
        const t = TRANSCRIPTS[P.tr];
        const curPi = P.cur < P.flat.length ? P.flat[P.cur].pi : t.phases.length - 1;
        const time = P.cur === 0 ? 0 : P.cur >= P.flat.length ? t.len : P.flat[P.cur - 1].t;
        $('#dd-clock').textContent = mm(time);
        $('#dd-phname').textContent = ' / ' + mm(t.len) + ' · ' + t.phases[curPi].label;
        const head = $('#dd-head'); if (head) head.style.left = (time / t.len) * 100 + '%';
        $('#dd-ptl').querySelectorAll('[data-seg]').forEach((b) => b.classList.toggle('cur', Number(b.dataset.seg) === curPi));
        const shown = P.flat.slice(0, P.cur).filter((x) => x.pi === curPi);
        let html = `<div class="dlg-title">⏱ ${mm(t.phases[curPi].t0)} · ${t.phases[curPi].label}</div>` + shown.map((x) => lineHtml(x.l)).join('');
        if (P.waiting) html += `<div class="dd-yourturn">🤔 <b>Your turn.</b> The interviewer is waiting. Answer out loud (30–60 s), then press <b>Reveal answer</b>.</div>`;
        if (P.cur >= P.flat.length) html += `<div class="dd-yourturn">🏁 End of transcript. ${t.outcome}</div>`;
        const feed = $('#dd-feed'); feed.innerHTML = html; feed.scrollTop = feed.scrollHeight;
        $('#dd-reveal').disabled = !P.waiting;
        const earned = {}, max = {};
        SIGNALS.forEach(([k]) => { earned[k] = 0; max[k] = 0; });
        const notes = [];
        t.phases.forEach((ph, pi) => { ph.sig.forEach((s) => { max[s]++; if (phaseDone(pi)) earned[s]++; }); if (phaseDone(pi)) notes.push(`<div><span class="mono small">${mm(ph.t1)}</span> ${ph.scribble}</div>`); });
        $('#dd-sigs').innerHTML = SIGNALS.map(([k, n]) => `<div class="dd-sigrow"><span>${n}</span><div class="dd-bar"><div style="width:${max[k] ? (earned[k] / max[k]) * 100 : 0}%"></div></div><span class="mono">${earned[k]}/${max[k]}</span></div>`).join('');
        $('#dd-notes').innerHTML = notes.length ? notes.reverse().join('') : '<div class="muted">Notes appear as phases complete.</div>';
      }
      root.querySelectorAll('[data-tr]').forEach((b) => b.addEventListener('click', () => { build(Number(b.dataset.tr)); }));
      $('#dd-play').addEventListener('click', () => { P.playing = !P.playing; $('#dd-play').textContent = P.playing ? '⏸ Pause' : '▶ Play'; if (P.playing) stepOnce(); });
      $('#dd-step').addEventListener('click', () => { if (P.waiting) return; stepOnce(); });
      $('#dd-reveal').addEventListener('click', () => { if (!P.waiting) return; P.waiting = false; P.cur++; pdraw(); });
      $('#dd-restart').addEventListener('click', () => build(P.tr));
      $('#dd-practice').addEventListener('change', () => { if (!$('#dd-practice').checked && P.waiting) { P.waiting = false; pdraw(); } });
      ctx.interval(() => {
        if (!P.playing) return;
        P.acc += 100;
        if (P.acc >= +$('#dd-speed').value) { P.acc = 0; stepOnce(); }
      }, 100);
      build(0);

      /* ================= Lab 2: failover & fencing ================= */
      const NAMES = ['collab-3', 'collab-5', 'collab-7'];
      const TTL = 10, RENEW = 3, RATE = 6;
      let F;
      const flog = sim.logger($('#dd-fo-log'));
      function freset() {
        F = {
          t: 0, acc: 0, renewAt: 0,
          srv: NAMES.map((n) => ({ n, st: 'up', until: 0, epoch: 0, buf: 0, staleRev: 0, sinceAck: 0 })),
          route: { owner: 0, epoch: 42, exp: TTL },
          head: { rev: 118, epoch: 42 },
          conn: 0, reconnectAt: 0, pending: 0, acked: 0, rej: 0, fork: 0, stall: 0, stallMax: 0, partFenced: false,
          hist: { pend: [], ack: [] }, ackWin: 0, sample: 0, detectAt: Infinity,
        };
        F.srv[0].epoch = 42;
        flog.clear();
        flog.log('collab-3 owns d1 · epoch 42 · head_rev 118 · lease TTL 10 s, renew every 3 s', 'info');
        fdraw();
      }
      function owner() { return F.srv[F.route.owner]; }
      function canReachStore(s) { return s.st === 'up'; }
      function takeover(reason) {
        const old = F.route.owner;
        let nx = -1;
        for (let k = 1; k <= NAMES.length; k++) { const j = (old + k) % NAMES.length; if (F.srv[j].st === 'up' && j !== old) { nx = j; break; } }
        if (nx < 0) return;
        F.route = { owner: nx, epoch: F.route.epoch + 1, exp: F.t + TTL };
        F.srv[nx].epoch = F.route.epoch;
        F.head.epoch = F.route.epoch;
        F.conn = nx;
        F.reconnectAt = F.t + 0.4 + Math.random() * 0.6;
        F.renewAt = F.t + RENEW;
        F.detectAt = Infinity;
        flog.log(`${reason} → controller CAS doc_routes: owner=${NAMES[nx]}, epoch=${F.route.epoch}. New owner writes epoch into d1#head. Clients reconnect, send open{last_rev=${F.head.rev}}, re-send pending ops.`, 'warn');
      }
      function zombieWrite(s) {
        if (!s.buf) return;
        const fence = $('#dd-fo-fence').checked;
        if (fence && s.epoch !== F.head.epoch) {
          F.rej += s.buf;
          flog.log(`${s.n} wakes with ${s.buf} buffered ops → CheckAndMutate(d1#head WHERE owner_epoch=${s.epoch}) FAILED (head epoch ${F.head.epoch}). It learns it is deposed, drops state, closes sockets. No harm.`, 'ok');
        } else if (!fence && s.epoch !== F.route.epoch) {
          const clash = Math.max(0, Math.min(s.buf, F.head.rev - s.staleRev));
          F.fork += clash;
          flog.log(`${s.n} (zombie, epoch ${s.epoch}) writes revs ${s.staleRev + 1}..${s.staleRev + s.buf} — ${clash} of those revs were already assigned by the real owner. OP LOG FORKED: clients that saw different rev ${s.staleRev + 1} now diverge permanently.`, 'err');
        } else {
          F.head.rev += s.buf; F.acked += s.buf; F.pending = Math.max(0, F.pending - s.buf);
          flog.log(`${s.n} resumes and commits ${s.buf} buffered ops (lease still valid).`, 'ok');
        }
        s.buf = 0;
      }
      function ftick(dt) {
        F.t += dt;
        const fast = $('#dd-fo-fast').checked;
        // clients generate ops
        F.acc += RATE * dt;
        while (F.acc >= 1) { F.acc -= 1; F.pending++; }
        // server state transitions
        F.srv.forEach((s, j) => {
          if ((s.st === 'paused' || s.st === 'part' || s.st === 'down') && F.t >= s.until) {
            const was = s.st;
            s.st = 'up';
            if (was === 'down') { s.buf = 0; s.epoch = j === F.route.owner ? s.epoch : 0; flog.log(`${s.n} restarted (empty memory). It is ${j === F.route.owner ? 'still listed as owner — will renew' : 'not the owner'}.`, 'dim'); }
            else { flog.log(`${s.n} ${was === 'paused' ? 'GC pause ends' : 'partition heals'}.`, 'dim'); zombieWrite(s); }
          }
        });
        const o = owner();
        // partitioned owner keeps accepting ops into its buffer until it self-fences
        if (o.st === 'part') {
          const believed = F.t < F.route.exp - 1;
          if (!believed && !F.partFenced) { F.partFenced = true; flog.log(`${o.n} hasn't renewed for TTL−1 s by its own monotonic clock → self-fences, stops accepting ops.`, 'warn'); }
        }
        // lease renewal
        if (o.st === 'up' && F.t >= F.renewAt && o.epoch === F.route.epoch) { F.route.exp = F.t + TTL; F.renewAt = F.t + RENEW; }
        // detection / expiry
        if (fast && o.st !== 'up' && F.detectAt === Infinity) F.detectAt = F.t + 2;
        if (F.t >= F.route.exp) takeover(`Lease expired at t=${F.route.exp.toFixed(1)} s`);
        else if (fast && F.t >= F.detectAt && owner().st !== 'up') takeover('Health check: owner unresponsive for 2 s (safe to act early — fencing protects us)');
        // commit
        const ow = owner();
        let acked = 0;
        if (ow.st === 'up' && F.conn === F.route.owner && F.t >= F.reconnectAt && F.pending > 0) {
          const fence = $('#dd-fo-fence').checked;
          if (!fence || ow.epoch === F.head.epoch) { acked = F.pending; F.head.rev += F.pending; F.acked += F.pending; F.pending = 0; }
        }
        if (F.pending > 0) { F.stall += dt; F.stallMax = Math.max(F.stallMax, F.stall); } else F.stall = 0;
        F.ackWin += acked;
        F.sample += dt;
        if (F.sample >= 0.5) {
          F.hist.pend.push(F.pending); F.hist.ack.push(F.ackWin / F.sample);
          if (F.hist.pend.length > 120) { F.hist.pend.shift(); F.hist.ack.shift(); }
          F.ackWin = 0; F.sample = 0;
        }
      }
      function fdraw() {
        $('#dd-fo-nodes').innerHTML = F.srv.map((s, j) => {
          const isOwner = j === F.route.owner;
          const zombie = !isOwner && s.epoch && s.epoch < F.route.epoch && (s.st === 'paused' || s.st === 'part');
          const cls = s.st === 'paused' ? 'paused' : s.st === 'down' ? 'down' : s.st === 'part' ? 'part' : isOwner ? 'owner' : '';
          const label = s.st === 'paused' ? `⏸ GC pause (${Math.max(0, s.until - F.t).toFixed(1)} s left)` : s.st === 'down' ? `💥 crashed (restarts in ${Math.max(0, s.until - F.t).toFixed(1)} s)` : s.st === 'part' ? `✂ cut off from store (${Math.max(0, s.until - F.t).toFixed(1)} s)` : '● healthy';
          return `<div class="fo-node ${cls}${zombie ? ' zombie' : ''}"><div class="fo-name">${s.n}</div><div>${label}</div><div class="small">${isOwner ? '<b class="good">OWNER of d1</b>' : zombie ? '<b class="bad">ZOMBIE — still believes it owns d1</b>' : '<span class="muted">standby</span>'}</div><div class="small mono">believes epoch: ${s.epoch || '—'} · buffered ops: ${s.buf}</div></div>`;
        }).join('');
        $('#dd-fo-route').textContent = `doc_id | session_server | epoch | lease_expires_at\nd1     | ${NAMES[F.route.owner].padEnd(14)} | ${String(F.route.epoch).padEnd(5)} | t+${Math.max(0, F.route.exp - F.t).toFixed(1)} s`;
        $('#dd-fo-head').textContent = `row key  d1#head\nhead_rev    = ${F.head.rev}\nowner_epoch = ${F.head.epoch}${$('#dd-fo-fence').checked ? '   ← every commit: CheckAndMutate(epoch==mine && head_rev==rev-1)' : '   ← FENCING OFF: writes not checked!'}`;
        setStat('dd-fo-t', F.t.toFixed(1) + ' s');
        setStat('dd-fo-acked', F.acked);
        setStat('dd-fo-pend', F.pending);
        setStat('dd-fo-rej', F.rej);
        setStat('dd-fo-fork', F.fork);
        setStat('dd-fo-stall', F.stallMax.toFixed(1) + ' s');
        sim.lineChart($('#dd-fo-chart'), { series: [{ name: 'client pending ops', color: '#eab308', data: F.hist.pend }, { name: 'acked ops/s', color: '#22c55e', data: F.hist.ack }], yLabel: 'ops', xLabel: 'last 60 s (0.5 s samples)' });
      }
      function inject(kind) {
        const o = owner();
        if (o.st !== 'up') { flog.log('The owner is already unhealthy — wait for failover first.', 'dim'); return; }
        if (kind === 'pause') {
          const len = +$('#dd-fo-plen').value;
          o.st = 'paused'; o.until = F.t + len; o.buf = Math.min(4, F.pending) || 4; o.staleRev = F.head.rev;
          flog.log(`${o.n} enters a ${len} s stop-the-world GC pause holding ${o.buf} accepted-but-uncommitted ops (clients still have them pending — no ack yet).`, 'warn');
        } else if (kind === 'crash') {
          o.st = 'down'; o.until = F.t + 20; o.buf = 0;
          flog.log(`${o.n} crashes. Its sockets drop; clients keep typing into their pending queues.`, 'err');
        } else if (kind === 'part') {
          o.st = 'part'; o.until = F.t + 18; o.buf = 3; o.staleRev = F.head.rev; F.partFenced = false;
          flog.log(`${o.n} is partitioned from the store/routing (clients can still reach it). It can't commit or renew — so it can't ack.`, 'warn');
        } else if (kind === 'drain') {
          if (F.pending) { F.head.rev += F.pending; F.acked += F.pending; F.pending = 0; }
          flog.log(`${o.n} draining for deploy: flushes, releases lease.`, 'info');
          const old = F.route.owner;
          takeover('Graceful handoff');
          F.srv[old].epoch = 0;
          F.reconnectAt = F.t + 0.3;
        }
        fdraw();
      }
      $('#dd-fo-pause').addEventListener('click', () => inject('pause'));
      $('#dd-fo-crash').addEventListener('click', () => inject('crash'));
      $('#dd-fo-part').addEventListener('click', () => inject('part'));
      $('#dd-fo-drain').addEventListener('click', () => inject('drain'));
      $('#dd-fo-reset').addEventListener('click', freset);
      $('#dd-fo-fence').addEventListener('change', () => { flog.log($('#dd-fo-fence').checked ? 'Fencing ON: the store checks owner_epoch on every commit.' : 'Fencing OFF: the store accepts any write. Now try a 15 s GC pause.', $('#dd-fo-fence').checked ? 'ok' : 'err'); fdraw(); });
      freset();
      ctx.interval(() => { const sp = +$('#dd-fo-speed').value; for (let k = 0; k < sp; k++) ftick(0.1); fdraw(); }, 100);

      /* ================= Lab 3: OT vs CRDT ================= */
      const ocIds = ['server', 'acl', 'offline', 'p2p', 'e2e', 'rich', 'mobile'];
      function ocUpdate() {
        const on = {}; ocIds.forEach((k) => (on[k] = $('#dd-oc-' + k).checked));
        const chars = Math.round(Math.pow(10, +$('#dd-oc-chars').value));
        const del = +$('#dd-oc-del').value / 100;
        const scat = +$('#dd-oc-scatter').value / 100;
        $('#dd-oc-chars-v').textContent = sim.fmt(chars) + ' chars';
        $('#dd-oc-del-v').textContent = Math.round(del * 100) + '% of inserted text later deleted';
        $('#dd-oc-scatter-v').textContent = scat < 0.33 ? 'mostly typing runs' : scat < 0.66 ? 'mixed' : 'scattered small edits';
        // memory model (rough, Yjs-like run merging)
        const inserted = chars / Math.max(0.1, 1 - del);
        const runLen = 1 + 30 * Math.pow(1 - scat, 2);
        const items = inserted / runLen;
        const otBytes = chars * 1.3;
        const crdtBytes = chars * 1.0 + items * 24 + (on.offline ? 0 : 0);
        const ratio = crdtBytes / otBytes;
        let ot = 0, cr = 0;
        const why = [];
        const add = (side, pts, text) => { if (side === 'ot') ot += pts; else cr += pts; why.push(`<li><span class="${side === 'ot' ? 'lvl-senior' : 'lvl-staff'}" style="color:${side === 'ot' ? '#60a5fa' : '#c084fc'}">+${pts} ${side.toUpperCase()}</span> ${text}</li>`); };
        if (on.server) add('ot', 3, 'A trusted server already orders ops — Jupiter OT needs only TP1 against that total order.');
        else add('crdt', 3, 'No server in the edit path to sequence ops — CRDTs merge in any order.');
        if (on.acl) add('ot', 2, 'Server must read ops anyway (ACL per op, suggestions, search, audit) — plain-text model is simplest.');
        if (on.offline) add('crdt', 2, 'Long offline divergence: CRDT merges without a costly server rebase of thousands of ops.');
        if (on.p2p) add('crdt', 4, 'Peer-to-peer: there is no central order, so OT would need TP2 — use a CRDT.');
        if (on.e2e) add('crdt', 4, 'E2E encryption: the server can\'t read ops, so it can\'t transform them.');
        if (on.rich) add('ot', 1, 'Mature rich-text OT (retain-with-attributes); CRDT rich text (e.g. Peritext/Yjs) works but is younger.');
        if (on.mobile) { if (ratio > 3) add('ot', 2, `CRDT metadata is ~${ratio.toFixed(1)}× the OT model here — heavy for low-memory clients.`); else add('ot', 1, 'Low-memory clients favour the compact OT model, though CRDT overhead is modest for this edit pattern.'); }
        if (ratio > 8) add('ot', 1, `Tombstones + per-item IDs make the CRDT ~${ratio.toFixed(0)}× larger; needs GC, which needs causal stability.`);
        const tot = Math.max(1, ot + cr);
        $('#dd-oc-bar-ot').style.width = (ot / tot) * 100 + '%';
        $('#dd-oc-bar-cr').style.width = (cr / tot) * 100 + '%';
        $('#dd-oc-s-ot').textContent = ot; $('#dd-oc-s-cr').textContent = cr;
        const win = ot > cr ? 'ot' : cr > ot ? 'crdt' : 'tie';
        $('#dd-oc-verdict').innerHTML = win === 'ot' ? '➜ Choose <span style="color:#60a5fa">Jupiter OT</span> (central server)' : win === 'crdt' ? '➜ Choose a <span style="color:#c084fc">sequence CRDT</span> (Yjs / Automerge)' : '➜ Too close to call — say which requirement decides it';
        $('#dd-oc-reasons').innerHTML = why.join('');
        sim.barChart($('#dd-oc-chart'), { labels: ['OT model (server+client)', 'CRDT live text', 'CRDT metadata+tombstones', 'CRDT total'], values: [otBytes, chars, items * 24, crdtBytes], colors: ['#3b82f6', '#c084fc', '#f97316', '#a855f7'], fmt: (v) => sim.fmtBytes(v) });
        const push = win === 'crdt'
          ? { q: '"With a CRDT, how do you stop a viewer from sending ops, and how do you garbage-collect tombstones?"', a: 'The relay/storage server still authenticates every update and drops updates from principals without edit rights (it can check the signer even if it can\'t read the content). Tombstone GC needs causal stability — every replica has seen the delete — so I snapshot and compact only below a version vector all active replicas have acknowledged, and force stale replicas (offline &gt; N days) to re-sync from a snapshot.' }
          : { q: '"What if product wants end-to-end encryption next year? Your server can\'t transform ciphertext."', a: 'Then OT is the wrong tool for those docs. I\'d keep the server for ordering and storage of opaque encrypted updates and move E2E docs to a CRDT (Yjs) client-side, as a separate doc type. The op log, ownership and fencing still apply — the owner just sequences encrypted blobs. That\'s why I keep the op format behind an interface.' };
        $('#dd-oc-push').innerHTML = c.dialogue([I(push.q), C(push.a), N(win === 'tie' ? 'When scores tie, the staff move is to name the single requirement that breaks the tie and ask the interviewer about it.' : 'Pre-empt this pushback before they ask: name the flip condition yourself.')], 'The pushback you will get');
      }
      ocIds.forEach((k) => $('#dd-oc-' + k).addEventListener('change', ocUpdate));
      ['chars', 'del', 'scatter'].forEach((k) => $('#dd-oc-' + k).addEventListener('input', ocUpdate));
      ocUpdate();

      /* ================= Lab 4: branching interview ================= */
      const trEl = $('#dd-br-trans'), askEl = $('#dd-br-ask'), resEl = $('#dd-br-res'), progEl = $('#dd-br-prog');
      const LVL = { staff: 'Staff', senior: 'Senior', junior: 'Junior', wrong: 'Wrong' };
      let st = null;
      function bline(cls, who, html) {
        trEl.insertAdjacentHTML('beforeend', `<div class="dlg-line ${cls}"><div class="dlg-who">${who}</div><div class="dlg-text">${html}</div></div>`);
        trEl.scrollTop = trEl.scrollHeight;
      }
      function startScn(i) {
        const s = BRANCH[i];
        st = { s, i, node: s.start, pts: {}, max: {}, hist: [], rand: sim.rng((Date.now() & 0xffff) + i * 7919) };
        SIGNALS.forEach(([k]) => { st.pts[k] = 0; st.max[k] = 0; });
        trEl.innerHTML = ''; resEl.innerHTML = '';
        root.querySelectorAll('[data-scn]').forEach((b) => b.classList.toggle('btn-primary', Number(b.dataset.scn) === i));
        bline('dlg-note', '📝 Setup', s.intro);
        ask();
      }
      function ask() {
        const n = st.s.nodes[st.node];
        bline('dlg-i', '🧑‍💼 Interviewer', n.q);
        const order = n.opts.map((_, j) => j);
        for (let k = order.length - 1; k > 0; k--) { const r = Math.floor(st.rand() * (k + 1)); [order[k], order[r]] = [order[r], order[k]]; }
        progEl.textContent = `Decision ${st.hist.length + 1} · ${st.s.title} · tests: ${n.sig.map((k) => SIG_NAME[k]).join(', ')}`;
        askEl.innerHTML = `<div class="dd-opts">${order.map((j, pos) => `<button class="dd-opt" data-opt="${j}" data-lvl="${n.opts[j].lvl}">${String.fromCharCode(65 + pos)}. ${n.opts[j].t}</button>`).join('')}</div>`;
        askEl.querySelectorAll('[data-opt]').forEach((b) => b.addEventListener('click', () => choose(Number(b.dataset.opt))));
      }
      function choose(j) {
        const n = st.s.nodes[st.node], o = n.opts[j];
        const sigs = n.sig.includes('comm') ? n.sig : n.sig.concat('comm');
        sigs.forEach((k) => { const w = k === 'comm' && !n.sig.includes('comm') ? 0.5 : 1; st.pts[k] += LVL_PTS[o.lvl] * w; st.max[k] += 3 * w; });
        st.hist.push({ q: n.q, lvl: o.lvl, w: o.w });
        bline('dlg-c', '🙋 You' + ($('#dd-br-lvl').checked ? ` <span class="lvl-${o.lvl}">(${LVL[o.lvl]})</span>` : ''), o.t);
        bline(o.lvl === 'staff' ? 'dlg-good' : o.lvl === 'senior' ? 'dlg-note' : 'dlg-bad', o.lvl === 'staff' ? '✅ Coach' : '📝 Coach', `<span class="lvl-${o.lvl}"><b>${LVL[o.lvl]}-level answer.</b></span> ${o.w}`);
        bline('dlg-i', '🧑‍💼 Interviewer', o.r);
        const next = o.next !== undefined ? o.next : n.next;
        if (next && st.s.nodes[next]) { st.node = next; ask(); } else finish();
      }
      function finish() {
        askEl.innerHTML = '';
        progEl.textContent = `Finished · ${st.hist.length} decisions`;
        const pct = {};
        SIGNALS.forEach(([k]) => (pct[k] = st.max[k] ? st.pts[k] / st.max[k] : null));
        const vals = SIGNALS.map(([k]) => pct[k]).filter((v) => v != null);
        const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
        const counts = { staff: 0, senior: 0, junior: 0, wrong: 0 };
        st.hist.forEach((h) => counts[h.lvl]++);
        const verdict = avg >= 0.85 ? ['Strong staff signal', 'good'] : avg >= 0.7 ? ['Staff-leaning / strong senior', 'good'] : avg >= 0.5 ? ['Senior signal', 'warn'] : ['Below the senior bar — re-read the deep dive', 'bad'];
        resEl.innerHTML = `<h3>Your signal profile</h3><div class="grid-2"><div><canvas id="dd-br-radar" style="height:280px"></canvas></div><div>
          ${SIGNALS.map(([k, nme]) => `<div class="dd-sigrow"><span>${nme}</span><div class="dd-bar"><div style="width:${pct[k] == null ? 0 : pct[k] * 100}%"></div></div><span class="mono">${pct[k] == null ? '—' : Math.round(pct[k] * 100) + '%'}</span></div>`).join('')}
          <p class="${verdict[1]}"><b>${verdict[0]}</b> · overall ${Math.round(avg * 100)}%</p>
          <p class="small">Answers: <span class="lvl-staff">${counts.staff} staff</span> · <span class="lvl-senior">${counts.senior} senior</span> · <span class="lvl-junior">${counts.junior} junior</span> · <span class="lvl-wrong">${counts.wrong} wrong</span></p>
          <p class="small muted">Weak spots: ${st.hist.filter((h) => h.lvl !== 'staff').map((h) => h.w).join(' · ') || 'none — try another scenario.'}</p></div></div>`;
        drawRadar($('#dd-br-radar'), SIGNALS.map(([k]) => pct[k] || 0));
      }
      function drawRadar(cv, vals) {
        const p = sim.prepCanvas(cv);
        if (!p) return;
        const { ctx: g, w, h } = p;
        const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 34, n = vals.length;
        g.clearRect(0, 0, w, h);
        g.strokeStyle = '#22304d'; g.fillStyle = '#94a3b8'; g.font = '11px sans-serif'; g.textAlign = 'center';
        for (let ring = 1; ring <= 4; ring++) {
          g.beginPath();
          for (let k = 0; k <= n; k++) { const a = -Math.PI / 2 + (k * 2 * Math.PI) / n; const x = cx + Math.cos(a) * (R * ring) / 4, y = cy + Math.sin(a) * (R * ring) / 4; k ? g.lineTo(x, y) : g.moveTo(x, y); }
          g.stroke();
        }
        SIGNALS.forEach(([, nme], k) => { const a = -Math.PI / 2 + (k * 2 * Math.PI) / n; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); g.stroke(); g.fillText(nme, cx + Math.cos(a) * (R + 18), cy + Math.sin(a) * (R + 14) + 4); });
        g.beginPath();
        vals.forEach((v, k) => { const a = -Math.PI / 2 + (k * 2 * Math.PI) / n; const x = cx + Math.cos(a) * R * v, y = cy + Math.sin(a) * R * v; k ? g.lineTo(x, y) : g.moveTo(x, y); });
        g.closePath(); g.fillStyle = '#22c55e44'; g.fill(); g.strokeStyle = '#22c55e'; g.lineWidth = 2; g.stroke(); g.lineWidth = 1;
      }
      root.querySelectorAll('[data-scn]').forEach((b) => b.addEventListener('click', () => startScn(Number(b.dataset.scn))));
      $('#dd-br-restart').addEventListener('click', () => startScn(st ? st.i : 0));
      startScn(0);
    },
  });
})();
