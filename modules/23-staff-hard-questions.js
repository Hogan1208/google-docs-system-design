(function () {
  const { c, sim } = CA;
  /* Q(area, difficulty, question, mustHit[], modelAnswerHtml, traps[], followUpChain[[q, a]], links[]) */
  const QS = [];
  const Q = (a, d, q, m, ans, t, f, l) => QS.push({ a, d, q, m, ans, t, f, l });
  const AREAS = [
    ['req', 'Requirements & estimation'],
    ['api', 'API & protocol'],
    ['ot', 'Operational transformation'],
    ['crdt', 'CRDTs'],
    ['collab', 'Collab tier & ownership'],
    ['store', 'Op log & snapshots'],
    ['db', 'Database at every stage'],
    ['rt', 'Real-time & presence'],
    ['off', 'Offline editing'],
    ['hist', 'History & undo'],
    ['acl', 'Permissions & sharing'],
    ['plat', 'Comments, search & notifications'],
    ['big', 'Rich text & large docs'],
    ['region', 'Multi-region'],
    ['rel', 'Reliability & operations'],
    ['org', 'Cost, rollout & org'],
  ];

  /* ---------------- Requirements & estimation ---------------- */
  Q('req', 'Hard', `Estimate peak op messages per second and op-log growth per day for Google Docs at full scale. Which design decision does it force?`,
    [`Peak concurrent editors (~15 M) as the base, not DAU`, `Batching: 1–1.5 op msgs/s per active editor`, `Op-log growth ≈ peak × 0.35 × 86,400 × 120 B ≈ 55 TB/day`, `Per-doc rate is tiny → partition by doc, serialise within doc`, `Volume forces snapshots, compaction, tiering`],
    `<p>Base on <b>concurrent editors</b>: ~15 M at peak (250 M DAU). Clients batch keystrokes every 100–200 ms and people type ~30% of the time → <b>1–1.5 op msgs/s</b> per active editor → <b>~15 M msgs/s</b> peak. Storage: 15 M × 0.35 (avg/peak) × 86,400 × 120 B ≈ <b>55 TB/day</b> before compaction.</p>
    <p>Decisions: the fleet number partitions perfectly by <code>doc_id</code>; the per-doc number (~5–15 ops/s for the p99 doc) means one owner can serialise each doc. 55 TB/day forces snapshots, 30-day hot retention and compaction into history chunks.</p>`,
    [`Using 5 chars/s × users (forgets batching)`, `Stopping at the fleet number without the per-doc insight`],
    [[`Why 0.35 for average/peak?`, `Diurnal curve: traffic over a day averages roughly a third of the peak hour. It's an assumption — say it out loud and move on.`], [`What would change if clients didn't batch?`, `5 msgs/s per typist instead of ~1.5: 3–4× the message rate, socket CPU and op-log rows. Batching is a 3× cost lever.`], [`Is 55 TB/day the storage bill?`, `No — ×3 for replication, minus compaction (~10× after 30 days). Steady-state hot storage is ~30 days × 55 TB × 3 ≈ 5 PB.`]],
    ['requirements-estimation', 'storage-oplog-snapshots']);
  Q('req', 'Staff', `How many concurrent connections do you need to hold at peak, and how many gateway machines? Size for the bad day, not the average.`,
    [`Editors + viewers ≈ 40–50 M sockets`, `500 K–1 M sockets per gateway node → 50–100 nodes`, `Headroom for zone loss (N+1 per zone)`, `Size for reconnect handshake rate (TLS CPU), not just count`],
    `<p>15 M editors plus viewers and idle open tabs → <b>~40–50 M sockets</b>. A tuned gateway (epoll, small buffers ~10–20 KB/socket) holds <b>500 K–1 M</b> → 50–100 nodes steady state. Then the bad day: lose a zone and a third of sockets reconnect. 15 M reconnects spread over 60 s = <b>250 K TLS handshakes/s</b>; at ~2–5 K full handshakes/s/core that's ~100 cores just for TLS. So size for handshakes (session resumption helps a lot) and keep ~1.5× headroom → ~150 nodes globally.</p>`,
    [`Sizing on steady state only`, `Putting sockets on the OT servers at this scale`],
    [[`How do you spread the reconnects?`, `Server sends jittered reconnect hints; clients use full-jitter exponential backoff; gateways admit handshakes with a token bucket.`], [`Why not keep sockets on the session servers?`, `Then a session-server deploy drops millions of sockets, and connection count limits OT capacity. Separating them (S4) lets each scale on its own resource.`]],
    ['requirements-estimation', 'realtime-sync-presence']);
  Q('req', 'Staff', `1 M doc opens per second at peak. What does each open cost and how do you keep p99 under 1.5 s?`,
    [`Open = metadata + ACL check + snapshot + op tail`, `~100 KB snapshot → ~100 GB/s if uncached`, `Snapshot every 500 ops bounds the tail (~60 KB)`, `Recent-snapshot cache; owner already has open docs in memory`, `Viewport-first loading for big docs`],
    `<p>Each open: metadata row + ACL check (cached Zanzibar), latest snapshot (~100 KB rich model) and ops after it (≤ 500 × 120 B ≈ 60 KB). Uncached that's ~100+ GB/s of reads and 1 M GCS GETs/s. So: (1) if the doc is already open, the owner serves its in-memory model; (2) a regional recent-snapshot cache absorbs hot docs; (3) snapshots every 500 ops or 60 s idle keep the tail short; (4) send the viewport first and stream the rest. Budget: ~50 ms ACL+metadata, ~100–200 ms snapshot, ~50 ms tail → p50 ≪ 500 ms.</p>`,
    [`Replaying the whole op log on open`, `Ignoring that most opens hit already-open docs`],
    [[`What's the cache hit rate you'd expect?`, `Doc popularity is Zipfian and most opens are of recently edited docs — 80–90% is reasonable for a recent-snapshot cache; measure it.`], [`What if the snapshot is stale by 10 K ops?`, `The compaction job is behind; the owner should snapshot on load when the tail exceeds a threshold, and we alert on tail length p99.`]],
    ['storage-oplog-snapshots', 'rich-text-large-docs']);
  Q('req', 'Hard', `Why cap a doc at ~100 simultaneous editors, and what happens to the 101st person?`,
    [`One sequencer per doc must keep up`, `Transform work and fan-in scale with concurrent editors`, `101st joins as viewer (read-only, batched updates)`, `Viewers use a separate fan-out path`],
    `<p>All ops for a doc go through one owner. Transform cost grows with concurrency (each incoming op is transformed against ops it missed), and so do broadcasts and presence. 100 editors × ~1.5 ops/s = 150 ops/s — trivially safe for one process, with room for bursts. The 101st person joins as a <b>viewer</b>: they get ops via the fan-out tier, maybe in 200 ms batches, and see a "too many editors" banner. They become an editor when a slot frees.</p>`,
    [`"We never need limits"`, `Sharding a single doc across servers`],
    [[`Could you shard one doc by section?`, `Possible (per-section sequencers), but cross-section ops (moves, global find-replace) need coordination. Not worth it for a doc with ≤ 100 editors.`], [`What metric would make you raise the cap?`, `Owner CPU and ack p99 for the hottest docs. If at 100 editors we're at 10% CPU, the cap is product-driven, not technical.`]],
    ['requirements-estimation', 'realtime-sync-presence']);
  Q('req', 'Hard', `You have 5 minutes for requirements. What do you scope in, out, and which non-functionals do you state?`,
    [`Core: create/open/list, real-time co-editing, presence, comments, history, sharing, offline`, `Out: Sheets/Slides, layout engine, billing`, `Per-path NFRs: 0 ms echo, ack p99 < 200 ms, collaborator p50 < 100 ms`, `Acked op never lost; 99.99% editing; degrade not fail`, `State a time plan`],
    `<p>In: create/open/list ("Recent", "Shared with me"), real-time co-editing, presence, comments/suggestions, version history, sharing with roles, offline. Secondary: search, images, export. Out: Sheets/Slides, layout internals, billing. NFRs per path: <b>0 ms local echo</b>, <b>ack p99 &lt; 200 ms</b> in-region, collaborator sees edits p50 &lt; 100 ms / p99 &lt; 300 ms cross-continent, <b>acked op never lost</b>, 99.99% editing with degradation to read-only/offline queue, doc open p50 &lt; 500 ms. Then: "5 scope, 5 numbers, 5 API, 10 design, rest deep dives".</p>`,
    [`Asking ten questions and assuming nothing`, `One availability number for everything`],
    [[`Why "degrade, not fail"?`, `Because users can keep typing locally; a read-only or queued mode loses no work. Hard errors lose trust and data.`], [`Which NFR is hardest?`, `"Acked op never lost" combined with sub-200 ms ack — it forces a synchronous multi-zone write on every op.`]],
    ['requirements-estimation']);

  /* ---------------- API & protocol ---------------- */
  Q('api', 'Hard', `Design the client↔server editing protocol. Why does each op carry base_rev, client_id and client_seq?`,
    [`WebSocket messages: open, op, ack, op broadcast, presence, resync`, `base_rev = last server rev the client had applied`, `Server transforms against (base_rev, head]`, `(client_id, client_seq) unique → idempotent retries`, `One op in flight per client (Jupiter)`],
    `<p>Client → server: <code>open{doc_id, last_rev}</code>, <code>op{client_id, client_seq, base_rev, op}</code>, <code>presence{cursor}</code>. Server → client: <code>ack{client_seq, rev}</code>, <code>op{rev, author, op}</code>, <code>presence</code>, <code>resync{from_rev}</code>. <b>base_rev</b> tells the server which ops the client had seen, so it transforms against exactly <code>(base_rev, head]</code>. <b>client_id</b> (per tab) + <b>client_seq</b> make the op idempotent: a retry hits <code>UNIQUE(doc_id, client_id, client_seq)</code>. Jupiter keeps one op in flight per client; the rest are buffered and composed.</p>`,
    [`Using timestamps for order`, `No idempotency key — retries duplicate text`],
    [[`Why one op in flight?`, `It keeps the client's state machine simple: the server only ever transforms against a known base, and the client only needs one pending + one buffer.`], [`Doesn't that limit throughput?`, `No — the buffer composes everything typed while waiting into one op, so throughput is one op per RTT per client, which is plenty.`]],
    ['api-data-model', 'operational-transformation']);
  Q('api', 'Hard', `The client sends an op, the server commits it, and the ack is lost. What happens?`,
    [`Client times out / reconnects and re-sends the same op`, `Server finds (client_id, client_seq) already committed`, `Server re-sends the original ack with the original rev`, `No double-apply; client's state machine continues`],
    `<p>The client doesn't know whether the op landed, so after reconnect (<code>open{last_rev}</code>) it re-sends the pending op with the <b>same client_seq</b>. The server's unique key <code>(doc_id, client_id, client_seq)</code> detects the duplicate and replies with the <b>original ack</b> (<code>rev=121</code>). Meanwhile the resync stream includes rev 121 itself — the client recognises its own op by client_id/seq and treats it as the ack.</p>`,
    [`"Retry with a new id"`, `"Use exactly-once delivery from the network"`],
    [[`How long must the server remember client_seqs?`, `Only the latest seq per client_id per doc matters (seqs are monotonic). Keep it in the head row/owner memory and in the op rows themselves.`], [`What if the client reloads and loses its client_id?`, `New tab → new client_id. Ops the old tab never got acked are in IndexedDB with the old id and are re-sent with it.`]],
    ['api-data-model', 'offline-editing-sync']);
  Q('api', 'Staff', `Why must revisions be gap-free per doc? Why not use timestamps or UUIDs?`,
    [`Rev = position in the total order; transforms need "everything after base_rev"`, `Gap detection: client knows it missed something`, `Timestamps collide and skew; UUIDs don't order`, `Head row CAS on head_rev = rev − 1 enforces gap-free`],
    `<p>A revision is the op's position in the doc's total order. The server transforms against "all ops after base_rev" and a client resyncs with "everything after last_rev" — both need a dense sequence so <b>gaps are detectable</b> (received 121 then 123 → ask for 122). Timestamps collide and skew across servers; UUIDs don't order. The commit <code>WHERE head_rev = rev − 1</code> enforces density.</p>`,
    [`"Timestamps are fine with NTP"`, `Forgetting that a gap means a lost op`],
    [[`What if a rev write is orphaned?`, `Readers trust only ops ≤ head_rev; an orphan above head is overwritten by the real owner.`], [`Isn't a per-doc counter a bottleneck?`, `It's per doc, held by one owner, at ~10 ops/s — no.`]],
    ['api-data-model', 'storage-oplog-snapshots']);
  Q('api', 'Staff', `What does an op look like, and how do you represent formatting and compose ops?`,
    [`Retain / insert / delete components spanning the doc`, `Attributes on retain/insert (bold, link)`, `Compose: merge consecutive ops into one`, `Ops are invertible for undo`],
    `<p>A linear op walks the doc: <code>[{"r":120},{"i":"hello"},{"d":3}]</code> — retain 120, insert "hello", delete 3. Formatting = retain with attributes: <code>{"r":5,"a":{"bold":true}}</code>; insert can carry attributes too. <b>Compose</b> merges two sequential ops into one (used for the client buffer and for history grouping). Each op is <b>invertible</b> if deletes record the deleted content — needed for undo and for restore.</p>`,
    [`Positional ops without length → can't validate`, `No attribute model`],
    [[`Why record deleted content?`, `To invert the op for undo and to rebuild history without the snapshot.`], [`How do you validate an op?`, `Its base length must equal the doc length at base_rev; the gateway also checks sizes and attribute schema.`]],
    ['api-data-model', 'operational-transformation']);
  Q('api', 'Staff', `When does the server send "resync" instead of just broadcasting ops, and when does it reject an op outright?`,
    [`Resync when the client's last_rev is behind (reconnect, gap)`, `Resync from snapshot when too far behind / beyond compaction horizon`, `Reject: no permission, invalid op, doc too large, rate limited`, `Error codes are machine-actionable`],
    `<p><b>Resync</b> when the client is behind: on reconnect (<code>last_rev</code> &lt; head) the server streams ops after last_rev; if that's beyond the hot horizon or more than ~10 K ops, it sends a fresh snapshot and the client rebases its pending ops. <b>Reject</b> with a code when the op can't be accepted: <code>PERMISSION_DENIED</code> (role changed → client goes read-only), <code>INVALID_OP</code> (length mismatch → client resyncs), <code>DOC_TOO_LARGE</code>, <code>RATE_LIMITED</code> (retry after), <code>NOT_OWNER</code> (gateway re-routes).</p>`,
    [`One generic error`, `Silently dropping ops`],
    [[`What should the client do on INVALID_OP?`, `Assume its state diverged: resync from snapshot, rebase pending ops, report telemetry — it indicates a bug.`]],
    ['api-data-model', 'realtime-sync-presence']);

  /* ---------------- OT ---------------- */
  Q('ot', 'Hard', `Two users insert at the same position concurrently. How does OT decide the order, and why must the rule be deterministic?`,
    [`Tie-break by a deterministic rule (e.g. server order or site id)`, `Both sides must apply the same rule`, `Otherwise texts diverge ("ab" vs "ba")`, `In Jupiter the server's order is the natural tie-break`],
    `<p>Alice inserts "a" at 5 and Bob inserts "b" at 5. Transforming one against the other must place them in the same order on both sides. A deterministic tie-break — the op the server sequenced first goes first (or a site-id comparison) — gives "ab" everywhere. If each side preferred its own op, Alice gets "ab" and Bob "ba": divergence.</p>`,
    [`"It doesn't matter which goes first"`, `Using wall-clock time`],
    [[`Does the user notice the tie-break?`, `Rarely — both see each other's character appear next to theirs. What they'd notice is divergence.`]],
    ['operational-transformation']);
  Q('ot', 'Staff', `Explain TP1 and TP2. Why does a central server let you ignore TP2?`,
    [`TP1: o1 ∘ T(o2,o1) = o2 ∘ T(o1,o2)`, `TP2: transforming a third op along different paths gives the same result`, `TP2 is needed when sites transform in different orders (P2P)`, `Central server imposes one order → only TP1 needed`],
    `<p><b>TP1</b>: for concurrent o1, o2, applying o1 then o2 transformed by o1 equals applying o2 then o1 transformed by o2. <b>TP2</b>: transforming o3 against o1-then-o2' equals against o2-then-o1' — required when different sites transform along different paths, as in peer-to-peer OT. Many published algorithms broke on TP2. In <b>Jupiter/client–server OT</b> the server defines a single order and each client only transforms against the server's sequence, so only TP1 is needed.</p>`,
    [`Reciting the formulas without the consequence`, `Claiming OT is "proven incorrect" in general`],
    [[`What does that cost you?`, `The server is on the critical path: no convergence without it. That's fine for a cloud service and wrong for P2P.`], [`How do you test TP1?`, `Property-based: random docs, random concurrent pairs, apply both orders, assert equality — millions of cases in CI.`]],
    ['operational-transformation', 'crdts']);
  Q('ot', 'Staff', `Walk me through the Jupiter client state machine.`,
    [`Synchronized: no pending ops`, `Awaiting ack: one op in flight`, `Awaiting with buffer: in-flight + composed buffer`, `Incoming server op transformed against in-flight and buffer`, `On ack: buffer becomes in-flight`],
    `<p><b>Synchronized</b>: local = server at rev N. User types → send op, go to <b>awaiting ack</b>. More typing → compose into a <b>buffer</b> (<b>awaiting with buffer</b>). When a server op arrives, transform it against in-flight then buffer, apply the result locally, and transform in-flight and buffer against it too. On <b>ack</b>: in-flight is done; if there's a buffer, send it (base = new rev) and it becomes in-flight; else back to synchronized.</p>`,
    [`Sending every keystroke without waiting`, `Forgetting to transform the buffer`],
    [[`What happens to cursor positions?`, `They're transformed through the same ops, so your cursor and others' stay on the right characters.`]],
    ['operational-transformation']);
  Q('ot', 'Staff', `A client reconnects 5,000 revisions behind with 200 pending ops. What's the cost and how do you bound it?`,
    [`Server transforms pending against missed ops: ~5,000 × 200 pair transforms`, `Compose missed ops into one before transforming`, `Threshold → snapshot + rebase on the client`, `Do heavy rebases off the hot owner loop`],
    `<p>Naively 5,000 × 200 = 1 M transform steps — tens to hundreds of ms on the owner, blocking other users. Fixes: <b>compose</b> the 5,000 missed ops into one (cheap, linear), then transform the client's composed pending op against it — O(doc ops) not O(N×M). Beyond a threshold (e.g. &gt; 10 K ops or older than the hot horizon) send a snapshot and let the <b>client</b> rebase. Do large rebases in a worker, not on the owner's event loop.</p>`,
    [`Transforming op-by-op on the owner thread`, `Rejecting the client's ops`],
    [[`Does composing lose anything?`, `Authorship and per-op history, but the rebase only needs the net effect; history keeps the originals.`]],
    ['operational-transformation', 'offline-editing-sync']);
  Q('ot', 'Hard', `Alice bolds a range while Bob italicises an overlapping range; and both set the same text's colour to different values. Result?`,
    [`Different attributes commute — both apply`, `Same attribute, different values: deterministic winner (server order)`, `Ranges transform like positions`, `Mention user-visible effect`],
    `<p>Bold and italic are different keys, so both apply to the overlap — order doesn't matter. Same key with different values (red vs blue) is a true conflict: the later op in server order wins on the overlap (deterministic last-writer-wins per attribute), both clients converge. Ranges are transformed through inserts/deletes like positions.</p>`,
    [`"Merge the colours"`, `Ignoring range transformation`],
    [[`Could you surface the conflict?`, `Usually not worth it for formatting; it is for suggestions, which are explicit.`]],
    ['operational-transformation', 'rich-text-large-docs']);
  Q('ot', 'Senior Staff', `How do you convince yourself — and keep convinced in production — that every client converges?`,
    [`Property-based fuzzing of transform/apply in CI`, `Model-check small cases exhaustively`, `Production checksums at rev N from clients and owner`, `Snapshot+replay invariant in compaction`, `Alert and auto-resync on mismatch`],
    `<p>Pre-production: <b>property tests</b> (random docs, random concurrent op pairs incl. attributes, assert TP1 and identity laws) and <b>exhaustive model checking</b> for tiny docs. In production: owners broadcast a checksum at rev N every few hundred ops; clients compare and report mismatches → auto-resync + alert with the op range. Compaction recomputes snapshot+replay and compares with the stored snapshot. Divergence becomes a measured SLI, not a rumour.</p>`,
    [`"Our unit tests pass"`, `No production signal`],
    [[`A mismatch fires once a day. What now?`, `Capture op ranges, replay offline, minimise to a failing pair, add it to the fuzz corpus, fix, ship behind a transform version flag.`]],
    ['operational-transformation', 'reliability-observability']);

  /* ---------------- CRDT ---------------- */
  Q('crdt', 'Staff', `How does a sequence CRDT (RGA / YATA) identify characters, and what is the interleaving anomaly?`,
    [`Each char gets a unique ID (clientID, clock)`, `Inserted relative to neighbours (origin left/right)`, `Deterministic ordering of concurrent siblings`, `Interleaving: concurrent multi-char inserts can mix`, `YATA/Fugue reduce interleaving`],
    `<p>Every inserted item gets an ID <code>(clientID, clock)</code> and records its left (and in YATA, right) origin. Concurrent inserts at the same spot are ordered by a deterministic rule on IDs, so all replicas agree. <b>Interleaving</b>: Alice types "cat" and Bob "dog" at the same spot; some algorithms produce "cdaotg". YATA (Yjs) and newer ones (Fugue) avoid most interleaving by using both origins.</p>`,
    [`"CRDTs use timestamps"`, `Not knowing interleaving exists`],
    [[`Why does Yjs memory stay small for typing?`, `Consecutive inserts by one client merge into one item (a run), so IDs are amortised.`]],
    ['crdts']);
  Q('crdt', 'Staff', `Why are tombstones needed, and why is garbage-collecting them hard?`,
    [`Deleted items stay as position anchors for concurrent inserts`, `Removing them breaks ops that reference them`, `Safe GC needs causal stability: all replicas have seen the delete`, `Offline replicas block GC → snapshot cut-offs`],
    `<p>A concurrent insert may reference a deleted character as its origin. If that item vanished, the insert couldn't be placed. So deletes leave <b>tombstones</b>. You can only drop one when <b>every replica</b> has seen the delete (causal stability). A laptop offline for a month blocks that. Practical systems GC content but keep IDs, or set a cut-off: replicas older than N days must resync from a snapshot.</p>`,
    [`"Just delete them after a day"`, `Ignoring offline replicas`],
    [[`How does the server know what replicas have seen?`, `Version vectors / state vectors per replica; take the minimum across active ones.`]],
    ['crdts', 'offline-editing-sync']);
  Q('crdt', 'Hard', `Estimate CRDT metadata overhead versus an OT text model for a 100 K-character doc.`,
    [`OT: ~text size (+ attributes)`, `CRDT: text + IDs/origins per item + tombstones`, `Run merging makes sequential typing cheap`, `Scattered edits and deletes inflate it (10×+)`],
    `<p>OT model ≈ 100 KB text + attributes ≈ 130 KB. A Yjs-style CRDT for the same text: if typed in long runs, items are few and overhead ~1.5–3×. With heavy scattered editing and 50% of inserted text later deleted, you may have ~200 K inserted chars in tens of thousands of items at ~20–30 B each → 0.5–1 MB+, i.e. 5–10×, and it grows with history until GC.</p>`,
    [`"CRDTs are always 10× bigger"`, `"No overhead"`],
    [[`Does it matter for the server?`, `It matters for snapshot size, doc open bandwidth and mobile memory — less for server CPU.`]],
    ['crdts']);
  Q('crdt', 'Senior Staff', `Product wants end-to-end encrypted docs. Would you move Docs to a CRDT? How?`,
    [`E2E means the server can't read or transform ops`, `CRDT for E2E docs; server relays/stores encrypted updates`, `Keep ordering/durability/fencing on server`, `Separate doc type; features lost (server search, previews)`, `Key management & sharing`],
    `<p>For E2E docs, yes: the server can't transform ciphertext, so clients must merge — a CRDT (Yjs). The server still authenticates, orders and durably stores <b>encrypted updates</b> (the op log and fencing survive), but server-side features go away or move client-side: search, previews, export, suggestions-on-server. Make it a <b>separate doc type</b> rather than migrating everything; keys are per-doc, wrapped per member, and sharing = re-wrapping keys. Revocation means rotating the doc key.</p>`,
    [`Migrating all docs to CRDT`, `Forgetting what features break`],
    [[`How do you snapshot an E2E doc?`, `A client with the key produces an encrypted snapshot and uploads it; the server stores it opaquely.`]],
    ['crdts', 'permissions-sharing']);
  Q('crdt', 'Staff', `In a CRDT system, how do you enforce that a viewer cannot edit?`,
    [`Merging is local, so enforcement must be at the relay/storage`, `Authenticate every update; drop updates from non-editors`, `Clients reject unsigned/unauthorised updates`, `Revocation: rotate keys or refuse new updates`],
    `<p>Anyone holding the doc state can generate valid CRDT updates locally. So enforcement sits where updates are exchanged: the sync server authenticates each update's sender and drops it unless they're an editor; peers that receive updates directly verify signatures against the ACL. A malicious viewer can edit their own copy but can't propagate it.</p>`,
    [`"CRDTs don't need permissions"`],
    [[`And in P2P without a server?`, `Signed updates + a replicated ACL (itself a CRDT) — much harder; edge cases with concurrent revocation.`]],
    ['crdts', 'permissions-sharing']);

  /* ---------------- Collab tier ---------------- */
  Q('collab', 'Hard', `How do you ensure exactly one server sequences a document? Why both a lease and an epoch?`,
    [`Placement via consistent hashing/routing`, `Owner lease with TTL (e.g. 10 s, renew 3 s)`, `Monotonic owner epoch as fencing token`, `Store checks epoch on every commit`, `Lease alone fails on pauses`],
    `<p>Consistent hashing proposes an owner; an <b>owner lease</b> (S2: <code>SET doc:owner:{doc} collab-3|epoch=42 NX PX 10000</code>, renewed every 3 s) grants it. The lease prevents most double-ownership, but a paused owner can't know its lease expired. So each grant bumps a <b>monotonic epoch</b>, and every op commit is conditional: <code>CheckAndMutate(head WHERE owner_epoch=42 AND head_rev=120)</code>. A zombie's write fails at the store.</p>`,
    [`"Redis lock" alone`, `Checking the lease in the owner before writing (TOCTOU)`],
    [[`Where does the epoch come from?`, `A strongly consistent counter — the routing row or the head row — never a cache that can lose it.`], [`What does the zombie do after rejection?`, `Drops in-memory state, closes sockets, clients reconnect to the real owner.`]],
    ['collab-server-scaling']);
  Q('collab', 'Staff', `Redis fails over and the replica didn't have the latest lease key. What can go wrong and how do you design against it?`,
    [`Async replication loses the key → second owner acquires lease`, `Two owners briefly`, `Epoch must come from a durable, consistent source`, `Store fencing prevents forked log`, `Move routing to Spanner/etcd at S4`],
    `<p>Redis replication is async: after failover the new primary may not have <code>doc:owner:d1</code>, so another server acquires it — two owners. If the epoch also lived in Redis it could even repeat. Design: the epoch is incremented in the <b>durable head row/routing store</b>, and commits are fenced there, so the stale owner's commits fail. At S4 move <code>doc_routes</code> to a strongly consistent store.</p>`,
    [`"Redis is reliable enough"`, `Using Redlock as a correctness guarantee`],
    [[`Is Redlock enough?`, `Not for correctness under pauses/clock jumps — still needs fencing at the resource.`]],
    ['collab-server-scaling', 'reliability-observability']);
  Q('collab', 'Staff', `Consistent hashing vs an explicit routing table for doc → server. When do you switch?`,
    [`Hashing: no lookup, but membership churn moves docs and can't target hot docs`, `Routing table: explicit, supports moves/draining/hot-doc placement`, `Table needs strongly consistent store + caches`, `S2 hashing, S4 routing table`],
    `<p>Consistent hashing needs no lookup and spreads docs evenly, but every membership change remaps ~1/N of docs, it can't place a hot doc on a bigger box, and draining is awkward. An explicit <code>doc_routes(doc_id, session_server, epoch, lease_expires_at)</code> lets you move docs deliberately, drain servers and pin hot docs — at the cost of a strongly consistent store and gateway caches with invalidation (a stale cache just gets <code>NOT_OWNER</code> and re-reads). Switch around S4.</p>`,
    [`Treating them as mutually exclusive`, `No plan for stale routing caches`],
    [[`How do gateways learn of moves?`, `Watch/subscribe on route changes plus NOT_OWNER redirects as the safety net.`]],
    ['collab-server-scaling']);
  Q('collab', 'Staff', `One session server is at 90% CPU because of a few hot docs. How do you rebalance without dropping edits?`,
    [`Detect per-doc load (ops/s, viewers)`, `Move doc: new owner loads, old flushes, epoch+1, clients redirect`, `~300 ms blip, no lost ops (pending queues + idempotency)`, `Move viewers to fan-out tier first`],
    `<p>First, take viewer fan-out off the owner (fan-out tier). Then move docs: pick a target, the target preloads the snapshot, the old owner stops accepting, flushes, and the controller CASes <code>doc_routes</code> to the target with <b>epoch+1</b>. Clients get a redirect, reconnect with <code>last_rev</code>, re-send pending ops idempotently. A ~300 ms pause, no loss. Rate-limit moves to avoid oscillation.</p>`,
    [`Restarting the server`, `Moving without epoch bump`],
    [[`How do you avoid flapping?`, `Hysteresis and a minimum residency time per doc.`]],
    ['collab-server-scaling']);
  Q('collab', 'Hard', `Why split edge gateways from doc session servers at stage 4?`,
    [`Different resources: sockets/TLS vs CPU/memory for OT`, `Deploying OT servers shouldn't drop sockets`, `Gateways scale with users, session servers with active docs`, `Gateways do auth, rate limits, presence coalescing`],
    `<p>Sockets are a memory/TLS/handshake problem that scales with <b>connected users</b>; OT is a CPU/memory problem that scales with <b>active docs</b>. Mixed, a session-server deploy drops millions of sockets and connection limits cap OT capacity. Gateways (500 K–1 M sockets each) handle TLS, auth, rate limits and presence coalescing, and forward ops by <code>doc_routes</code>. Moving a doc becomes a server-side re-route — the client socket stays up.</p>`,
    [`"For security"`, `No mention of deploys`],
    [[`What's the cost?`, `An extra hop (~1 ms in-zone) and a routing cache to keep correct.`]],
    ['collab-server-scaling', 'realtime-sync-presence']);
  Q('collab', 'Senior Staff', `You deploy 300 session servers weekly. Design the rollout so users barely notice.`,
    [`Graceful drain: handoff per doc with epoch+1`, `Rate-limited: a few % of docs per second`, `Gateways keep sockets; re-route server-side`, `Canary + automatic gates (ack p99, reconnects, divergence)`, `Version skew: transform versions compatible`],
    `<p>With gateways holding sockets, a drain is server-side: per doc, flush, release, target takes epoch+1, gateway re-routes — clients see a ~300 ms ack delay, not a reconnect. Drain a few % of docs per second; canary one cell first; gates on ack p99, NOT_OWNER rate, resync rate and divergence checksums; auto-pause on regression. Old and new servers must speak the same op/transform version — new transform logic ships dark behind a per-doc version flag.</p>`,
    [`Rolling restart in batches of 10%`, `Ignoring version skew`],
    [[`What if the new version has a transform bug?`, `Docs it touched are tagged with the version; roll back the flag, and divergence checks trigger resyncs for those docs.`]],
    ['collab-server-scaling', 'reliability-observability']);

  /* ---------------- Op log & snapshots ---------------- */
  Q('store', 'Hard', `In what order do you write, ack and broadcast an op, and why?`,
    [`Transform + assign rev`, `Durable multi-zone write (fenced)`, `Then ack author and broadcast`, `Broadcast before commit → collaborators may apply a lost op`, `Presence is the exception`],
    `<p>Transform → assign rev → <b>durable, fenced write</b> (multi-zone) → <b>ack</b> author → <b>broadcast</b>. If we broadcast first and the write fails or the owner dies, collaborators have applied an op that isn't in the log; anyone opening the doc later sees different text. The write costs ~5–10 ms in-region — cheap insurance. Presence is broadcast immediately because it's never persisted.</p>`,
    [`Ack on receipt`, `Broadcast first "for latency"`],
    [[`Can you pipeline?`, `Yes — group commit: while one write is in flight, buffer the next ops and commit them together.`]],
    ['storage-oplog-snapshots']);
  Q('store', 'Hard', `Design the snapshot policy. What does it do to doc-open cost?`,
    [`Snapshot every ~500 ops or 60 s idle`, `Open = snapshot + ops after it`, `Tail bounded to ~60 KB`, `Snapshots in object storage with pointer rows`, `Bigger docs: snapshot more often / chunked`],
    `<p>The owner writes a snapshot every <b>500 ops or after 60 s idle</b> to <code>gs://snapshots/{doc_id}/{rev}.pb.zst</code> with a pointer row <code>snapshots(doc_id, rev, object_key, bytes)</code>. Open = read latest snapshot + scan ops after it: ≤ 500 × 120 B ≈ 60 KB. Without snapshots, opening a 3-year-old doc would replay millions of ops. Huge docs snapshot by op <i>bytes</i> rather than count, and store chunked snapshots for viewport-first loads.</p>`,
    [`Snapshot on every op`, `Never snapshot`],
    [[`Who writes snapshots if the owner crashes?`, `The next owner on load if the tail is long; and a background compactor for idle docs.`]],
    ['storage-oplog-snapshots']);
  Q('store', 'Staff', `How do you reduce write amplification on the op log without hurting latency?`,
    [`Batch per doc (group commit ~10–100 ms)`, `Client-side batching 100–200 ms`, `Compression of ops`, `One head-row CAS per batch`, `Trade: slight latency for throughput`],
    `<p>Clients already batch keystrokes every 100–200 ms. The owner adds <b>group commit</b>: ops arriving while a write is in flight are committed together with one head-row CheckAndMutate. That turns N row writes + N CAS into N rows + 1 CAS, and at busy docs N rows into one batch mutation. Compress ops (~120 B stored). Cost: a few ms extra latency for some ops — invisible behind local echo.</p>`,
    [`Batching for seconds`, `Dropping durability to go faster`],
    [[`Where is the amplification worst?`, `Small ops with big per-row overhead (indexes in Postgres, replication); batching fixes both.`]],
    ['storage-oplog-snapshots']);
  Q('store', 'Staff', `Search, notifications and thumbnails need every change. Outbox or change stream? How do you avoid losing events?`,
    [`Dual-write to DB and Kafka loses events`, `Outbox row in same transaction + relay`, `Or CDC/change stream from the op log`, `At-least-once → idempotent consumers keyed by (doc_id, rev)`, `Debounce for search`],
    `<p>Writing the DB and then Kafka can lose the event if the process dies in between. Options: <b>outbox</b> — insert an <code>outbox</code> row in the same metadata transaction and relay it to Kafka; or a <b>change stream</b> (Bigtable change streams / CDC) from the op log. Both are at-least-once, so consumers are idempotent by <code>(doc_id, rev)</code>. Topic <code>doc-changes</code> keyed by doc_id keeps per-doc order. The search indexer debounces ~30 s per doc.</p>`,
    [`Publish to Kafka from the owner "after commit" without outbox`, `Exactly-once claims`],
    [[`Why key by doc_id?`, `Per-doc ordering in one partition; consumers can coalesce per doc.`]],
    ['storage-oplog-snapshots', 'search-indexing']);
  Q('store', 'Senior Staff', `55 TB/day can't stay hot. Design retention, compaction and tiering — and the exceptions.`,
    [`Hot ops 30 days in Bigtable`, `Compact older ops into history_chunks in GCS`, `History coarsened to author × 5-minute groups`, `Named versions kept`, `Legal hold / retention policies exempt`, `Cost numbers`],
    `<p>Keep ops hot in Bigtable for <b>30 days</b> (recent undo/history, offline rebase). A compactor folds older ranges into <code>history_chunks(doc_id, from_rev, to_rev, object_key)</code> in GCS and coarsens history to "author × 5-minute" groups; named versions are pinned. Hot footprint drops ~10×, and object storage is several times cheaper per TB. <b>Exceptions</b>: docs under legal hold or with org retention rules are not coarsened, chunks get retention locks. Deletions after trash (30 days) purge chunks and snapshots — except under hold.</p>`,
    [`Deleting old ops entirely`, `Forgetting compliance`],
    [[`What breaks if compaction lags?`, `Hot storage grows and offline rebase windows widen — alert on compaction backlog in days.`]],
    ['storage-oplog-snapshots', 'version-history-undo']);

  /* ---------------- Database at every stage ---------------- */
  Q('db', 'Hard', `Show me the stage-0 schema and explain precisely why it fails — before any load problem.`,
    [`documents(id, owner_id, title, content, version, updated_at)`, `Save = UPDATE content (whole doc)`, `Last-writer-wins clobbers concurrent edits`, `Version check only turns it into "reload" errors`, `Failure is semantic, not scale`],
    `<p><code>documents(id, owner_id, title, content TEXT, version INT, updated_at)</code> plus <code>users</code>. Save: <code>UPDATE documents SET content=$1, version=version+1 WHERE id=$2 [AND version=$3]</code>. Two people editing: the second save overwrites the first — <b>last-writer-wins</b> silently loses work. With the version check, the second save fails with "someone else edited, reload" — still not collaboration. Postgres handles 2 saves/s easily; the failure is semantic.</p>`,
    [`Saying "it breaks at scale"`, `Proposing sharding as the fix`],
    [[`What's the minimal change to fix it?`, `Store ops, not documents: an append-only op log with a server-assigned rev and transform — stage 1.`]],
    ['database-at-every-stage', 'scaling-journey']);
  Q('db', 'Hard', `Write the stage-1 commit for an op. Why is the UPDATE conditional?`,
    [`INSERT INTO doc_operations (doc_id, rev, …) with rev = head_rev+1`, `UPDATE documents SET head_rev=$rev WHERE id=$doc AND head_rev=$rev-1`, `Same transaction`, `0 rows → someone else committed → abort`, `Becomes the fencing hook later`],
    `<p>In one transaction: <code>INSERT INTO doc_operations(doc_id, rev, author_id, client_id, client_seq, op) VALUES (…, $rev, …)</code> and <code>UPDATE documents SET head_rev=$rev, updated_at=now() WHERE id=$doc AND head_rev=$rev-1</code>. If 0 rows update, another writer won — roll back. The PK <code>(doc_id, rev)</code> also rejects a duplicate rev. With one server it's defence in depth; at stage 2 we append <code>AND owner_epoch=$mine</code> and it becomes the fence.</p>`,
    [`Reading head_rev then writing without a condition`, `Relying only on an app-level lock`],
    [[`Isn't the PK enough?`, `The PK stops duplicates; the conditional update also stops gaps and makes the commit point explicit on the documents row.`]],
    ['database-at-every-stage']);
  Q('db', 'Staff', `Stage 2: 30 K op msgs/s, ~110 GB/day on one Postgres. What breaks, what are the cheap fixes, and when do they stop working?`,
    [`WAL volume, index size beyond RAM, autovacuum on hot tables`, `Hash-partition doc_operations (16)`, `Batch per doc, snapshots to object storage`, `Replicas for cold reads; Redis for presence/leases`, `Single-writer ceiling → plan stage 3`],
    `<p>Pain: 30 K inserts/s with two indexes each, WAL and replication traffic, the <code>(doc_id, rev)</code> index outgrowing RAM, vacuum on a hot table, and "Recent" queries competing. Cheap fixes: <code>PARTITION BY HASH (doc_id)</code> into 16, group commit per doc, snapshots out to object storage, 2 read replicas for list/metadata, <code>user_recent_docs</code> with <code>(user_id, last_opened_at DESC)</code>, Redis for presence and leases. That buys ~2–3×; it can't lift the single-primary write ceiling, so start stage 3.</p>`,
    [`Read replicas for a write problem`, `Jumping straight to a rewrite`],
    [[`Why hash and not range partitions by date?`, `Writes for one doc must stay together for prefix reads; date partitions put all current writes in one partition.`]],
    ['database-at-every-stage']);
  Q('db', 'Staff', `Design the Bigtable schema for the op log, including the commit point.`,
    [`Table doc_ops, row key {doc_id}#{rev zero-padded 20}`, `Family o: author, client_id, client_seq, op, ts`, `{doc_id}#head row with head_rev, owner_epoch`, `CheckAndMutate on head = commit + fence`, `Orphan rows above head ignored`],
    `<p>Row key <code>{doc_id}#{rev:020d}</code>: random doc_id spreads writes across tablets; zero-padding sorts revs so open is a prefix scan from <code>snapshot_rev+1</code>. Column family <code>o</code>: <code>author, client_id, client_seq, op, ts</code>. Row <code>{doc_id}#head</code> holds <code>head_rev, owner_epoch</code>. Commit: write op row(s), then <b>CheckAndMutate</b> head: if <code>owner_epoch=42 AND head_rev=120</code> set <code>head_rev=121</code>. Readers trust ops ≤ head_rev; a deposed owner's orphan row is overwritten by the real owner.</p>`,
    [`Timestamp-first keys`, `Non-padded revs`, `No commit point`],
    [[`How do you dedupe client_seq without a secondary index?`, `The owner keeps the latest seq per client in memory and in the head row; on load it rebuilds from the tail.`]],
    ['database-at-every-stage', 'storage-oplog-snapshots']);
  Q('db', 'Staff', `Model the same op log in Cassandra. What's different?`,
    [`PRIMARY KEY ((doc_id, bucket), rev)`, `bucket = rev / 10000 bounds partition size`, `Head row via LWT IF head_rev=? AND epoch=?`, `LWT = Paxos, ~4 RTTs — OK at per-doc rates`, `Batching reduces LWT count`],
    `<p><code>CREATE TABLE doc_ops (doc_id uuid, bucket int, rev bigint, author bigint, client_id text, client_seq int, op blob, ts timestamp, PRIMARY KEY ((doc_id, bucket), rev))</code> with <code>bucket = rev / 10000</code> so a busy doc's partition stays bounded (~1.2 MB per bucket). Head: <code>UPDATE doc_head SET head_rev=121 WHERE doc_id=? IF head_rev=120 AND owner_epoch=42</code>. LWT runs Paxos (~4 round trips) — fine at ~10 ops/s per doc, and batching makes it one LWT per batch.</p>`,
    [`Unbounded partitions per doc`, `LWT on every keystroke without batching`],
    [[`Open spans buckets?`, `Compute buckets from snapshot_rev to head_rev and query them in order — usually one or two.`]],
    ['database-at-every-stage']);
  Q('db', 'Staff', `Why two shard keys — doc_id for documents and user_id for user_docs? How do you keep them consistent?`,
    [`Per-doc access (open, share, comments) → doc_id`, `Per-user listing ("Recent", "Shared with me") → user_id`, `user_docs maintained async from change stream`, `Read-your-writes for creator (sync write or client merge)`, `Repair/backfill job`],
    `<p>Doc-centric queries want one shard per doc; "my docs" wants one shard per user. One key forces scatter-gather over 64 shards for the other. So <code>user_docs(user_id, doc_id, role, title, owner_name, last_opened_at)</code> lives in a keyspace sharded by <code>user_id</code>, updated from <code>doc-changes</code>/<code>acl-changes</code>. Lag is seconds. For read-your-writes, the API writes the creator's row synchronously on create, or the client merges its own new doc into the list. A reconciliation job repairs drift.</p>`,
    [`Global secondary index with synchronous cross-shard writes`, `Ignoring staleness`],
    [[`A share is revoked — the doc still shows in the list. Problem?`, `Listing is advisory; open always does an authoritative ACL check. The row disappears seconds later.`]],
    ['database-at-every-stage', 'permissions-sharing']);
  Q('db', 'Senior Staff', `At stage 5 you use Spanner. What goes in, how is it laid out, and what stays out?`,
    [`documents with home_region, cell_id`, `Children INTERLEAVE IN PARENT documents`, `ACL tuples, doc_routes`, `Op log stays regional (not global commits)`, `Placement for residency`],
    `<p>In: <code>documents(doc_id, …, home_region, cell_id)</code> with <code>comments</code>, <code>doc_revisions</code>, <code>snapshots</code>, <code>blobs</code> <b>interleaved</b> under it, so one doc's rows are co-located and transactions stay local; Zanzibar relation tuples; <code>doc_routes</code>; <code>user_docs</code> keyed by user. Placement policies pin EU orgs' rows to EU. Out: the op log — 15 M ops/s through global commits would add latency and cost for nothing, since one region writes each doc. It lives in a regional multi-zone store.</p>`,
    [`Everything in Spanner`, `Not knowing interleaving`],
    [[`Why external consistency for ACLs?`, `So "remove Bob, then add secret text" is never seen in the wrong order — the new-enemy problem.`]],
    ['database-at-every-stage', 'multi-region-consistency']);
  Q('db', 'Senior Staff', `Migrate the op log from Postgres to Bigtable with zero downtime and a rollback plan.`,
    [`Dual-write with Postgres as source of truth`, `Idempotent backfill by (doc_id, rev)`, `Per-doc checksum verification`, `Flip reads then source of truth per doc at a rev boundary`, `Rollback per doc; keep Postgres read-only`],
    `<p>(1) Owners dual-write ops (Postgres authoritative). (2) Backfill history per doc, idempotent by <code>(doc_id, rev)</code>. (3) Verify: checksum of text at rev N from both. (4) Flip reads per doc behind a flag, 1% → 100%. (5) Flip source of truth per doc on its next ownership change — the new owner starts fencing on Bigtable's head row. (6) Stop Postgres writes, keep read-only for 30 days. Per-doc single ownership makes each cutover exact and reversible.</p>`,
    [`Big-bang cutover`, `No verification`],
    [[`How do you detect a mismatch during dual-write?`, `Shadow-read compare on open; mismatches counted per doc, auto-excluded from cutover.`]],
    ['database-at-every-stage']);

  /* ---------------- Real-time & presence ---------------- */
  Q('rt', 'Hard', `WebSocket, long-polling (BrowserChannel), or SSE for the editing channel?`,
    [`Bidirectional, low-latency → WebSocket`, `Fallback to long-poll for hostile proxies`, `SSE is server→client only`, `Heartbeats and resume with last_rev`],
    `<p>Editing is bidirectional with small, frequent messages, so <b>WebSocket</b> is the default. Some corporate proxies break WebSockets; Google historically used <b>BrowserChannel</b> (long-polling with streaming) as a fallback. SSE works for viewers (server→client) but ops upstream would need separate POSTs. Whatever the transport, the protocol is transport-agnostic: heartbeats every ~15–30 s, and resume with <code>last_rev</code>.</p>`,
    [`"WebSocket always works"`, `No heartbeat`],
    [[`How do you detect a dead socket?`, `App-level heartbeat both ways; miss 2 → reconnect.`]],
    ['realtime-sync-presence']);
  Q('rt', 'Hard', `Design presence (live cursors). Why keep it out of the op log?`,
    [`Ephemeral, high-frequency, worthless after ~1 s`, `Coalesce to ≤ 10 updates/s/user`, `Owner memory / Redis hash with TTL 30 s`, `Transform cursor positions through ops`, `Drop under load first`],
    `<p>Cursor moves happen many times per second and matter only now. Logging them would multiply op-log volume and pollute history. Presence lives in memory (S2: Redis <code>presence:{doc_id}</code> hash, TTL 30 s), updates are <b>coalesced to ≤ 10/s/user</b> at the gateway and batched per ~100 ms. Cursor positions are transformed through incoming ops so they stay on the right character. Under load, presence is shed first.</p>`,
    [`Persisting cursors`, `Broadcasting every mouse move`],
    [[`10 K viewers — show their cursors?`, `No: show editors' cursors only, and a viewer count.`]],
    ['realtime-sync-presence']);
  Q('rt', 'Staff', `An all-hands doc: 100 editors and 10 K viewers. Do the fan-out maths and design it.`,
    [`100 × 1.5 ops/s = 150 ops/s`, `× 10 K viewers = 1.5 M msgs/s`, `Owner publishes once; relay tree fans out`, `Viewers get batched updates (~200 ms)`, `Joins from snapshot cache`],
    `<p>150 ops/s × 10 K = <b>1.5 M deliveries/s</b>, plus presence. The owner can't do that. It publishes each op (or a 100–200 ms batch) once to a <b>fan-out tier</b>: relays subscribe per doc, each serving ~1 K viewers via their gateways. Viewers get batched updates; editors keep keystroke latency. Joins (10 K in a minute ≈ 170/s) come from the recent-snapshot cache plus a short tail.</p>`,
    [`Adding more owners for the doc`, `Treating viewers like editors`],
    [[`What if 1 M viewers (a public doc)?`, `Two-level relay tree, or publish periodic snapshots to a CDN and stream only deltas.`]],
    ['realtime-sync-presence', 'collab-server-scaling']);
  Q('rt', 'Staff', `A client on a bad network can't keep up with broadcasts. What do you do?`,
    [`Per-connection send queue with a bound`, `Coalesce/compose queued ops`, `Drop presence first`, `If too far behind: disconnect → resync from last_rev`, `Never block the owner on a slow client`],
    `<p>Each socket has a bounded send buffer at the gateway. When it fills: drop presence updates, <b>compose</b> queued ops into one, and if it's still behind (e.g. &gt; 1 MB or &gt; 5 s), close it with a "resync" code — the client reconnects with <code>last_rev</code> and catches up from the log. The owner publishes once and never waits on any single client.</p>`,
    [`Unbounded buffers`, `Slowing the whole doc down`],
    [[`How does that look to the user?`, `A brief "catching up" indicator; their own typing isn't affected.`]],
    ['realtime-sync-presence', 'reliability-observability']);
  Q('rt', 'Staff', `A gateway with 800 K sockets crashes. What happens next and how do you keep it from cascading?`,
    [`800 K clients reconnect at once`, `TLS handshake CPU + resync reads spike`, `Full-jitter backoff, server reconnect hints`, `Handshake admission control; session resumption`, `Resync cheap: last_rev + owner memory`],
    `<p>800 K clients reconnect within seconds: TLS handshakes and resync requests spike on the remaining gateways and owners. Mitigations: clients use <b>full-jitter exponential backoff</b> (first retry 0–1 s, then wider); gateways admit handshakes via a token bucket and support TLS session resumption; resync is cheap because owners have the doc in memory and clients send <code>last_rev</code>. Capacity: N+1 gateways per zone sized for handshake rate.</p>`,
    [`Fixed retry intervals`, `Every client re-fetching the full doc`],
    [[`Can the server help spread load?`, `Yes — on planned drains it sends each client a randomised reconnect-after delay.`]],
    ['realtime-sync-presence', 'reliability-observability']);

  /* ---------------- Offline ---------------- */
  Q('off', 'Hard', `Design offline editing: storage, queueing, and what happens on reconnect.`,
    [`IndexedDB: snapshot + pending ops + base_rev`, `Local echo; ops queued with client_id/client_seq`, `Reconnect: open{last_rev}, receive missed ops`, `Transform pending against missed; re-send idempotently`, `Limits and conflict copy`],
    `<p>The client stores the doc snapshot, <code>base_rev</code> and a <b>pending op queue</b> (with client_id/client_seq) in IndexedDB. Edits apply locally. On reconnect: <code>open{doc, last_rev}</code> → server streams missed ops → client transforms its pending ops against them (or the server does) → re-sends; duplicates are caught by client_seq. Bound it: past ~10 K missed ops or the hot horizon, rebase on a fresh snapshot; if the doc was deleted or access revoked, save a copy.</p>`,
    [`Overwriting server copy with the offline copy`, `No limit on divergence`],
    [[`Which side transforms?`, `Either works; doing it on the client offloads the owner for large rebases.`]],
    ['offline-editing-sync']);
  Q('off', 'Staff', `A user edits offline; meanwhile their access was revoked. They reconnect. What happens?`,
    [`Server checks ACL on reconnect and every op`, `Ops rejected with PERMISSION_DENIED`, `Client keeps local copy; offers "save as new doc" if policy allows`, `Domain policies may forbid export`, `Audit`],
    `<p>On <code>open</code> the server checks the ACL: the user is now viewer or nothing. Pending ops are rejected with <code>PERMISSION_DENIED</code>. The client must not lose the user's work silently: it shows "you no longer have edit access" and, if org policy allows, offers to save the offline changes as a new private doc. If policy forbids (e.g. DLP), the local copy is discarded and the event audited.</p>`,
    [`Accepting ops because they were made while access was valid`, `Silently dropping`],
    [[`Should edits made before revocation be accepted?`, `No — authorization is checked at commit time; otherwise revocation is meaningless for offline users.`]],
    ['offline-editing-sync', 'permissions-sharing']);
  Q('off', 'Hard', `The doc was deleted (trashed) while a user was offline. What do you do with their edits?`,
    [`Trash is soft delete (30 days)`, `Reject ops on trashed doc with a specific code`, `Offer restore (if owner) or save as copy`, `Purged docs: copy only`],
    `<p>Trash is a soft delete (<code>deleted_at</code>, 30 days). On reconnect the server returns <code>DOC_TRASHED</code>: owners get "restore and apply your changes", others get "save your changes as a copy". If the doc was purged, only "save as copy" remains. Never resurrect silently.</p>`,
    [`Recreating the doc automatically`],
    [[`What if legal hold applies?`, `The doc isn't purged; restore follows normal ACL rules.`]],
    ['offline-editing-sync']);
  Q('off', 'Staff', `Where do you draw the line on offline divergence, and what does the user see past it?`,
    [`Thresholds: missed ops, age vs hot horizon, size of pending`, `Below: automatic rebase`, `Above: rebase off-thread or conflict copy`, `Explain in UI; never lose work`],
    `<p>Automatic rebase while missed ops ≤ ~10 K and the base is inside the 30-day hot horizon. Beyond that, compacted history no longer has every op, so we rebase against a snapshot diff off-thread; if intent can't be preserved (e.g. the paragraph was deleted and rewritten), create a <b>conflict copy</b> with the user's version and a banner linking both. Telemetry tracks how often it happens; if often, raise thresholds.</p>`,
    [`No limit`, `Silent discard`],
    [[`Why does compaction matter here?`, `Coarsened history loses per-op granularity needed to transform precisely.`]],
    ['offline-editing-sync', 'storage-oplog-snapshots']);

  /* ---------------- History & undo ---------------- */
  Q('hist', 'Hard', `Build the version-history panel from the op log.`,
    [`Group ops by author and time window`, `doc_revisions for named versions`, `Render a version = snapshot + replay`, `Coarsen past 30 days`, `Precompute for big docs`],
    `<p>History entries = ops grouped by <b>author × time window</b> (e.g. 5-minute sessions). Named versions are rows in <code>doc_revisions(doc_id, rev, name, created_by)</code>. To show rev N: nearest snapshot ≤ N + replay ops up to N. Past 30 days, ops are in history chunks and granularity is coarser. For big docs precompute snapshots at group boundaries so browsing is fast.</p>`,
    [`Storing a full copy per keystroke`],
    [[`How do you show who wrote what?`, `Attribute spans by replaying with authors attached — expensive, so compute on demand and cache.`]],
    ['version-history-undo']);
  Q('hist', 'Hard', `User restores version 37. Why not just reset the doc to that content?`,
    [`Restore = new op(s) that transform current → v37`, `Collaborators stay in sync via normal broadcast`, `History stays append-only and auditable`, `Undoable`],
    `<p>Rewriting history would invalidate every client's state, comments anchored to later revs, and audit. Instead compute the diff from current content to v37 and commit it as a <b>new op</b> (or a few), broadcast normally. Everyone converges, comments re-anchor, the restore appears in history and can itself be undone.</p>`,
    [`Truncating the op log`],
    [[`Size of that op for a big doc?`, `Diff-based, so proportional to changes, not doc size; chunk it if huge.`]],
    ['version-history-undo']);
  Q('hist', 'Staff', `Implement Ctrl+Z when several people are editing.`,
    [`Per-user undo stack of inverse ops`, `Transform inverse forward against later ops`, `Send as a new op`, `Becomes no-op if target text gone`, `Redo similarly`],
    `<p>Each client keeps an undo stack of the <b>inverses</b> of its own ops (grouped by typing bursts). On undo, transform the inverse against every op committed after the original (others' and your own later ones), then send it as a new op. If Bob deleted the text you inserted, your inverse collapses to a no-op. Global undo (reverting others' changes) is deliberately not offered.</p>`,
    [`Undoing the latest op in the doc regardless of author`],
    [[`Why group by bursts?`, `Users expect undo to remove a word or sentence, not one batch of 3 characters.`]],
    ['version-history-undo', 'operational-transformation']);
  Q('hist', 'Staff', `Diff two revisions of a 1 M-character doc quickly for "compare versions".`,
    [`Compose ops between revs instead of text diff`, `Or chunked/rolling-hash diff`, `Myers diff is O(ND) — fine when D small`, `Run in worker; cache`],
    `<p>If both revs are in the hot window, <b>compose</b> the ops between them into one op — that <i>is</i> the diff, linear in ops. Otherwise, materialise both and run a diff on paragraph/chunk hashes first, then a character-level Myers diff (O(N·D)) inside changed chunks only. Run it in a worker and cache by (doc, rev1, rev2).</p>`,
    [`Character-level diff of 1 M chars on the request thread`],
    [[`What if D is huge (rewrite)?`, `Bail out to "document largely rewritten" with paragraph-level changes.`]],
    ['version-history-undo', 'rich-text-large-docs']);

  /* ---------------- Permissions ---------------- */
  Q('acl', 'Staff', `Model sharing with Zanzibar-style relation tuples. How do folders and groups work?`,
    [`Tuples (namespace, object, relation, subject)`, `('doc','d123','editor','user:42')`, `Parent: ('doc','d123','parent','folder:f9')`, `Groups via usersets: group:eng#member`, `Rewrite rules: editor ⊂ commenter ⊂ viewer`],
    `<p>Tuples like <code>('doc','d123','editor','user:42')</code>, <code>('doc','d123','parent','folder:f9')</code>, <code>('folder','f9','viewer','group:eng#member')</code>. Namespace config says viewer includes commenter includes editor includes owner, and that doc viewers include parent folder viewers. <code>check(user:7, viewer, doc:d123)</code> walks the graph; results are cached. Link sharing = <code>('doc','d123','viewer','anyone_with_link')</code> plus a token.</p>`,
    [`A flat ACL table only`, `Copying folder ACLs to every doc`],
    [[`Deep folder trees make checks slow?`, `Cache, denormalise hot paths (Leopard-style index for groups), and bound depth.`]],
    ['permissions-sharing']);
  Q('acl', 'Senior Staff', `Explain the new-enemy problem and how zookies solve it.`,
    [`Remove Bob, then add sensitive content`, `Stale ACL read lets Bob see new content`, `Zookie = consistency token from the content write`, `ACL check must be at least as fresh as the zookie`, `Relies on external consistency (Spanner)`],
    `<p>Alice removes Bob, then adds secret text. If an ACL check for Bob uses a replica that hasn't seen the removal, Bob sees the secret. Zanzibar's fix: content writes carry a <b>zookie</b> — a snapshot timestamp at least as new as the latest ACL change. Checks for that content are evaluated at a snapshot ≥ the zookie. Spanner's external consistency makes timestamps meaningful globally.</p>`,
    [`"Cache with short TTL"`],
    [[`How does this map to live sessions?`, `Revocation also pushes a kill to Bob's open sockets; the zookie protects reads that race with it.`]],
    ['permissions-sharing', 'multi-region-consistency']);
  Q('acl', 'Staff', `Bob's edit access is removed while he has the doc open. What happens within a second?`,
    [`ACL change event (acl-changes topic) → owner/gateways`, `Owner rejects Bob's next op`, `Socket downgraded to viewer or closed`, `Pending ops rejected with PERMISSION_DENIED`, `Check on every op, cached with invalidation`],
    `<p>The ACL write emits to <code>acl-changes</code>; the doc's owner subscribes and invalidates its cached check for Bob. Bob's next op is rejected; the owner pushes a role change so his client goes read-only (or closes the socket if he lost view access). Belt and braces: every op is checked against a cached ACL with a short TTL, so even a missed event is bounded.</p>`,
    [`Checking ACL only at connect time`],
    [[`What about Bob's unsent typing?`, `Client shows "access changed"; offers copy if policy allows.`]],
    ['permissions-sharing']);
  Q('acl', 'Hard', `"Anyone with the link can view." How do you make it safe?`,
    [`Unguessable token (≥ 128 bits) in URL`, `Tuple + token check`, `Domain restriction option`, `Revocable: rotate token`, `Rate-limit and audit; not indexed by search`],
    `<p>The link carries an unguessable token (≥ 128 bits). The tuple says "anyone_with_link has viewer", and the check also validates the token. Options: restrict to the org's domain, require sign-in, rotate the token to revoke. Rate-limit and audit access; don't index link-only docs in other users' search unless opened.</p>`,
    [`Using sequential doc IDs as the secret`],
    [[`User shares the link on a public forum. Mitigation?`, `Owner rotates link; admins can disable public links per domain.`]],
    ['permissions-sharing']);
  Q('acl', 'Staff', `Every op needs an ACL check. How do you keep it under a millisecond?`,
    [`Owner caches (user, doc) → role`, `Invalidate on acl-changes`, `Check once per session + on change, not RPC per op`, `Zanzibar cache for cold checks`, `Fail closed vs fail static trade-off`],
    `<p>The owner checks at open and caches <code>(user, doc) → role</code> in memory; each op is a hash lookup. The cache is invalidated by <code>acl-changes</code> events and has a short TTL as a backstop. Cold checks go to the Zanzibar service (cached, ~ms). If the authz service is down: existing sessions keep cached roles (fail static) for a bounded time; new opens fail closed.</p>`,
    [`RPC per keystroke`, `Infinite cache`],
    [[`Why fail static for existing sessions?`, `Availability for editors already authorised, bounded by TTL; new access is the risky path.`]],
    ['permissions-sharing', 'reliability-observability']);

  /* ---------------- Comments, search, notifications ---------------- */
  Q('plat', 'Staff', `Comments are anchored to text ranges. How do anchors survive edits?`,
    [`Anchor = {start_rev, start, end}`, `Transform the range through later ops`, `Store re-anchored position lazily`, `Deleted text → orphaned/"original text deleted"`],
    `<p>A comment stores <code>anchor{start_rev, start, end}</code>. To display it at head, transform the range through every op after start_rev — exactly like a cursor. Persist the re-anchored range periodically so you don't replay months of ops. If the anchored text is deleted, the comment is shown as "original text was deleted" with the quote kept.</p>`,
    [`Anchoring by character offset only`],
    [[`Thousands of comments in one doc?`, `The owner keeps anchors in memory and transforms them with each op — cheap.`]],
    ['comments-suggestions-notifications']);
  Q('plat', 'Staff', `How does suggestion mode work in an OT system?`,
    [`Suggestions are ops with a "suggested" attribute/author`, `Rendered as tracked changes`, `Accept = op that removes the marker`, `Reject = inverse op`, `Transform like normal ops`],
    `<p>A suggestion is a normal op whose inserted text carries an attribute <code>suggestion:{id, author}</code>, and deletes are marked rather than applied. They transform like any op, so they stay correct under concurrent editing. <b>Accept</b> = op that strips the marker (or applies the delete); <b>reject</b> = op that removes the suggested insert. Notifications and comments hang off the suggestion id.</p>`,
    [`A separate document copy per suggestion`],
    [[`Two suggestions overlap?`, `Both exist as marked ranges; accepting one transforms the other.`]],
    ['comments-suggestions-notifications']);
  Q('plat', 'Senior Staff', `Full-text search over only the docs a user can access. Filter at query time or per-user indexes?`,
    [`Index docs once with acl_principals[]`, `Query filter: user + groups + domain`, `Per-user index explodes with sharing fan-out`, `Large groups: expand at query time`, `Post-filter with authoritative check`],
    `<p>Index each doc once with <code>acl_principals[]</code> (users, groups, domain, anyone). At query time expand the user to principals (user id, their groups, domain) and filter. Per-user indexes duplicate a doc for every reader — a doc shared with a 100 K-person domain becomes 100 K copies. Group membership changes don't touch the doc index. Because the index lags (~30 s), post-filter top results with an authoritative ACL check.</p>`,
    [`Per-user indexes`, `Trusting the index for security`],
    [[`User is in 5,000 groups?`, `Cap expansion, or use a Leopard-style flattened membership index.`]],
    ['search-indexing', 'permissions-sharing']);
  Q('plat', 'Hard', `How fresh should search be, and how do you avoid re-indexing a doc on every keystroke?`,
    [`Debounce per doc (~30 s)`, `Consume doc-changes keyed by doc_id`, `Index from snapshot/materialised text, not ops`, `Title changes faster`, `Freshness SLO`],
    `<p>The indexer consumes <code>doc-changes</code> (keyed by doc_id), debounces ~30 s per doc, then reads the latest text and upserts. 1 M edits/s become a few thousand index updates/s. Title and sharing changes take a fast path. SLO: 95% of edits searchable within 1 minute.</p>`,
    [`Index every op`],
    [[`Index lag spikes to 10 minutes?`, `Scale consumers per partition; prioritise recently opened docs.`]],
    ['search-indexing']);
  Q('plat', 'Hard', `Design @mention notifications so people aren't spammed.`,
    [`Mention parsed from comment/op → notifications topic`, `Dedupe by (user, doc, thread)`, `Digest window; skip if user is viewing the doc`, `Respect ACL (mentioned user may lack access → share prompt)`],
    `<p>Comment service emits to <code>comment-events</code>; a notification service resolves mentions, checks the mentioned user's access (no access → prompt the author to share), dedupes by <code>(user, doc, thread)</code>, suppresses if the user is currently in the doc (presence), and batches into a digest (e.g. 10 min) for email. Idempotent sends keyed by event id.</p>`,
    [`Email per comment`],
    [[`At-least-once delivery from Kafka?`, `Store sent keys with TTL to dedupe.`]],
    ['comments-suggestions-notifications']);

  /* ---------------- Rich text & large docs ---------------- */
  Q('big', 'Staff', `A 1 M-character doc opens slowly. Diagnose and fix.`,
    [`Measure: snapshot size, tail length, render time`, `Chunked snapshots; viewport first`, `Snapshot by bytes for big docs`, `Rope/piece table on server`, `Virtualised client rendering`],
    `<p>Break it down: fetch (snapshot ~5–10 MB rich model?), tail replay (long tail?), parse, layout. Fixes: <b>chunked snapshots</b> and send the viewport first; snapshot by op bytes so the tail is short; serve from the recent-snapshot cache; server holds the model in a <b>rope/piece table</b> so apply/transform is O(log n). Client: virtualised rendering and lazy images.</p>`,
    [`"Raise the limit / bigger machines"`],
    [[`Does doc size affect OT cost?`, `Barely — transforms depend on concurrent ops, apply cost on the data structure.`]],
    ['rich-text-large-docs']);
  Q('big', 'Hard', `How do images in docs work?`,
    [`Upload to object storage via signed URL`, `blobs(id, doc_id, object_key, sha256, bytes, mime)`, `Doc holds embed op with blob id`, `Serve via CDN with short-lived signed URLs (ACL)`, `Dedupe by sha256`],
    `<p>Client asks for an upload URL, PUTs the image to object storage, and inserts an embed op referencing <code>blob_id</code>. <code>blobs(id, doc_id, object_key, sha256, bytes, mime)</code> tracks it. Reads go through a CDN with short-lived signed URLs issued after an ACL check. Dedupe by sha256; thumbnails generated async from the change stream.</p>`,
    [`Base64 images inside ops`],
    [[`Image deleted from doc — delete blob?`, `Only after history no longer references it (or retention expires).`]],
    ['rich-text-large-docs']);
  Q('big', 'Hard', `Export to PDF/DOCX at scale.`,
    [`Async job: queue + worker pool`, `Render from snapshot at rev N`, `Result in object storage, signed URL`, `Idempotent by (doc, rev, format)`, `Isolate heavy renders`],
    `<p>Export is CPU-heavy and spiky, so it's a job: API enqueues <code>(doc_id, rev, format)</code>, workers render from the snapshot at that rev, write the file to object storage and notify the client with a signed URL. Cache by (doc, rev, format). Sandboxed workers with time and memory limits; huge docs go to a separate pool.</p>`,
    [`Rendering on the session server`],
    [[`Fonts and layout parity?`, `Same layout engine as the client, server-side; that's the hard part and out of scope here.`]],
    ['rich-text-large-docs']);
  Q('big', 'Staff', `Linear (runs + attributes) vs tree document model. Which and why?`,
    [`Linear: simple OT, positions are offsets`, `Tree: natural for tables/lists, harder transforms`, `Hybrid: linear text with structural markers`, `Trade-off: transform complexity vs structure`],
    `<p>A <b>linear</b> model (text with attribute runs and special characters for paragraph breaks, table cells) keeps OT simple — every position is an offset. A <b>tree</b> model (paragraphs, tables, cells) matches structure but needs tree OT (move, split, merge), which is much harder. Most editors use linear with structural markers; Docs-like systems do too. Tables are where it hurts.</p>`,
    [`Choosing a tree without discussing transform complexity`],
    [[`How do you transform "split cell"?`, `As inserted markers plus attribute changes in the linear model.`]],
    ['rich-text-large-docs', 'api-data-model']);

  /* ---------------- Multi-region ---------------- */
  Q('region', 'Staff', `How do you choose and change a doc's home region?`,
    [`Default creator region, constrained by org policy`, `Track where edit traffic comes from`, `Migrate when e.g. 80% for 7 days elsewhere`, `Migration: catch up op log in target, epoch+1 handoff`, `Residency overrides`],
    `<p>Default: the creator's region, constrained by org policy/residency. A job tracks edit traffic per doc; if, say, 80% of edits for 7 days come from another region (and policy allows), migrate: replicate snapshot + op log to the target, catch up the tail, then a normal ownership handoff with <b>epoch+1</b> to an owner in the target. Clients notice a ~300 ms blip.</p>`,
    [`Moving on every request`, `Ignoring residency`],
    [[`Collaborators in two continents equally?`, `Pick the one minimising p99 for editors, or keep the current one — avoid flapping.`]],
    ['multi-region-consistency']);
  Q('region', 'Staff', `The home region is lost. State RPO and RTO and the failover steps.`,
    [`Zone loss RPO 0 (sync 3 zones)`, `Region loss RPO = async lag (seconds)`, `RTO: decision minutes + per-doc seconds`, `Routing store reassigns with epoch+1`, `Clients re-send unacked; sync commit option`],
    `<p>Op log: sync quorum across 3 zones (zone loss RPO 0), async to the paired region (region loss RPO ≈ lag, seconds). Steps: declare region down (automated with human confirm) → Spanner <code>doc_routes</code> reassigns docs to the paired region with epoch+1 → new owners load snapshot + replicated tail → clients reconnect and re-send pending ops. RTO: a few minutes for the decision, seconds per doc. Enterprise opt-in: synchronous cross-region commit, RPO 0, +60–100 ms per op.</p>`,
    [`Claiming RPO 0 with async`],
    [[`Paired region capacity?`, `Provision headroom (≤ 50% if 1:1), or shed viewers/new opens first.`]],
    ['multi-region-consistency', 'reliability-observability']);
  Q('region', 'Senior Staff', `An EU customer needs data residency. Enumerate everything that must stay in the EU.`,
    [`Op log + replica, snapshots, blobs`, `Metadata/ACL rows (Spanner placement)`, `Search index, caches, backups`, `Logs/analytics with content`, `Edge gateways forward only`],
    `<p>Primary: op log and its async replica, snapshots, history chunks, blobs — all in EU regions. Metadata and ACL tuples: Spanner placement restricted to EU. Derived: search index shards, notification payloads, thumbnails, export files, caches, backups, and any logs or analytics containing content. Edge gateways outside the EU may terminate TLS but must not persist content. Enforce via <code>home_region</code> policy and data-classification checks in pipelines.</p>`,
    [`Only the primary DB`],
    [[`An EU user travels to the US?`, `They connect to a US edge; content flows to EU home; nothing persisted in the US.`]],
    ['multi-region-consistency']);
  Q('region', 'Senior Staff', `What are cells and how would you size them?`,
    [`Cell = independent S4 stack (gateways, session servers, stores)`, `Docs assigned to cells → bounded blast radius`, `Size by failure impact and ops capacity`, `Cell router; migrations between cells`, `Deploy cell by cell`],
    `<p>A cell is a full, independent stack (gateways, session servers, op-log store, caches) serving a subset of docs. A bad deploy, poison op or overload hits one cell, not the region. Size so a cell is big enough to be efficient but small enough that losing it is acceptable — e.g. ≤ 5% of users per cell, ~1 M concurrent editors. A thin global router maps <code>doc → cell</code> (in <code>documents.cell_id</code>); deploys proceed cell by cell.</p>`,
    [`Cells = regions`],
    [[`Cross-cell features?`, `Search and listing are global services reading from all cells' change streams.`]],
    ['multi-region-consistency', 'reliability-observability']);
  Q('region', 'Hard', `Do the latency maths for a Sydney editor on a us-east doc.`,
    [`Local echo 0 ms`, `Sydney edge → us-east RTT ~200 ms`, `Ack ~220 ms; NY collaborator sees ~120 ms`, `Within 300 ms cross-continent p99?`, `Warm long-haul connections`],
    `<p>Typing: 0 ms locally. Op travels Sydney → us-east: ~100 ms one way (RTT ~200 ms) over a warm backbone connection from the Sydney edge, + a few ms to commit → <b>ack ≈ 210–230 ms</b>. A NY collaborator sees it ~100 ms after commit + ~10 ms local → ~120 ms. Sydney sees NY's keystrokes ~100 ms + ~10 ms after commit. Inside the 300 ms target, though cursors may feel slightly laggy.</p>`,
    [`Ignoring local echo`],
    [[`How would you improve it for an all-Sydney team?`, `Migrate the doc's home region to Australia.`]],
    ['multi-region-consistency']);

  /* ---------------- Reliability ---------------- */
  Q('rel', 'Staff', `A poison op crashes every owner that loads the doc. Walk through detection, mitigation and prevention.`,
    [`Crash loop follows the doc across failovers`, `Detect: same doc_id in crash reports`, `Quarantine: read-only from last good snapshot`, `Fix: replay in sandbox, patch or skip with audit`, `Prevent: validate at gateway, fuzz`],
    `<p>Symptom: owners crash, the doc fails over, the next owner crashes — it walks through the fleet. Detect: correlate crashes by <code>doc_id</code> (N crashes in 5 min). Mitigate: mark the doc quarantined in <code>doc_routes</code> (read-only from the last good snapshot), so it stops killing servers. Fix: replay snapshot + ops in a sandbox to find the op, patch the bug or skip that op with an audit record. Prevent: schema/bounds validation at the gateway, fuzzing of apply/transform.</p>`,
    [`Restarting servers`, `Not isolating the doc`],
    [[`Collateral docs on crashing servers?`, `They fail over each time — cells and quarantine limit the blast radius.`]],
    ['reliability-observability']);
  Q('rel', 'Senior Staff', `How do you know, in production, that no acknowledged op was ever lost?`,
    [`Client tracks acked revs; server compares on reopen`, `Gap detection on rev sequences`, `Audit job: ack logs vs op log`, `Checksums at rev`, `SLI for durability`],
    `<p>Make it measurable: clients remember the last acked rev per doc; on reopen, if the server's head is lower, that's a durability violation — report it. Owners log (doc, rev) acks to a sampled audit stream; a job verifies each exists in the op log. Rev sequences must be gap-free. Track "acked-but-missing ops" as an SLI with target 0 and page on any occurrence.</p>`,
    [`Assuming replication guarantees it`],
    [[`Async region failover will trip this. Then?`, `Expected and bounded: report per incident with count; it validates the stated RPO.`]],
    ['reliability-observability']);
  Q('rel', 'Staff', `Under overload, what do you shed first and what do you protect last?`,
    [`Shed: presence for viewers, thumbnails, search freshness, exports`, `Then new doc opens / viewers`, `Protect: existing editors' ops and acks`, `Read-only mode before failure`, `Priority classes at gateway`],
    `<p>Order: (1) background work — thumbnails, exports, search indexing lag; (2) presence (cursors) frequency, then viewers' presence entirely; (3) viewer fan-out batching longer; (4) new opens/joins with "try again" (or read-only from cache); last (5) existing editors' ops. Degrade to read-only or offline-queue mode rather than error. Gateways tag priority classes and enforce them.</p>`,
    [`Uniform rate limiting`],
    [[`How do clients behave in read-only mode?`, `Keep typing into the local queue if offline mode is allowed; sync when restored.`]],
    ['reliability-observability']);
  Q('rel', 'Staff', `Define SLOs for editing and the alerts on them.`,
    [`Ack latency p99 < 200 ms in-region`, `Op success ratio 99.99%`, `Propagation p50 < 100 ms`, `Doc open p99 < 1.5 s`, `Multi-window burn-rate alerts`],
    `<p>SLIs: op ack latency (p99 &lt; 200 ms), op success ratio (99.99% of valid ops acked), propagation latency (p50 &lt; 100 ms), doc-open latency (p99 &lt; 1.5 s), durability (acked-but-lost = 0). Alerts: multi-window burn rate (e.g. 1 h and 6 h) on the error budget, plus specific canaries — rejected-epoch writes (split brain), divergence checksum mismatches, resync rate.</p>`,
    [`CPU alerts as SLOs`],
    [[`Why measure from the client?`, `Server metrics miss gateway and network issues users feel.`]],
    ['reliability-observability']);
  Q('rel', 'Senior Staff', `A bug corrupted snapshots for 2 hours. How do you recover?`,
    [`Op log is the source of truth`, `Identify affected (doc, rev) range by version tag`, `Rebuild snapshots by replay from last good snapshot`, `Verify checksums; invalidate caches`, `Clients resync`],
    `<p>Snapshots are derived; the op log is truth. Tag snapshots with the writer version, find those written by the bad build, mark them invalid, and rebuild each by replaying ops from the previous good snapshot. Verify with checksums, purge caches, and force resync for clients that opened from bad snapshots. If ops themselves were corrupted, restore from op-log backups plus replay — that's why backups and invariant checks matter.</p>`,
    [`Restoring yesterday's database backup`],
    [[`How do you find affected clients?`, `Open logs: (client, doc, snapshot rev) during the window.`]],
    ['reliability-observability', 'storage-oplog-snapshots']);

  /* ---------------- Cost, rollout, org ---------------- */
  Q('org', 'Senior Staff', `What are the biggest cost drivers and levers?`,
    [`Op-log storage (55 TB/day raw ×3)`, `Sockets/gateways`, `Session server memory/CPU`, `Doc-open bandwidth`, `Levers: batching, compaction, tiering, caching`],
    `<p>Drivers: (1) op log — 55 TB/day raw, ×3 replicated, 30 days hot ≈ 5 PB hot; (2) gateways for 40–50 M sockets; (3) session servers; (4) doc-open reads (~100 GB/s uncached). Levers: client batching (3× fewer messages), group commit, compaction/tiering (~10× hot storage), snapshot cache (cuts open bandwidth by the hit rate), presence coalescing, and cheaper storage tiers for history.</p>`,
    [`Ignoring storage`],
    [[`Which lever first?`, `Measure — usually compaction/tiering, because storage grows forever.`]],
    ['storage-oplog-snapshots', 'scaling-journey']);
  Q('org', 'Senior Staff', `You need to change the transform function. How do you roll it out safely?`,
    [`Transform version per doc`, `All participants of a doc use the same version`, `Shadow: compute both, compare`, `Ramp by cells; divergence SLI as gate`, `Rollback flag`],
    `<p>Version the transform logic and pin it <b>per doc</b> (in the head row or session): a doc's owner and clients must agree. Ship the new version dark; in shadow mode owners compute both and compare results on real ops. Then enable for new docs in one cell, watch divergence checksums and crash rates, ramp cell by cell. Rollback = flip the flag; docs migrate on next ownership change.</p>`,
    [`Deploying to all clients and servers at once`],
    [[`Old mobile clients?`, `Server negotiates version at open; old clients stay on old version until updated.`]],
    ['operational-transformation', 'reliability-observability']);
  Q('org', 'Senior Staff', `How would you split this system across teams?`,
    [`Editor client`, `Real-time/collab (gateways, session servers)`, `Storage (op log, snapshots, compaction)`, `Identity & sharing (Zanzibar)`, `Platform features: comments, search, notifications`, `Contracts: op format, change stream`],
    `<p>Teams around stable interfaces: <b>Editor client</b> (model, OT client, offline); <b>Collab infra</b> (gateways, session servers, routing, fan-out); <b>Storage</b> (op log, snapshots, compaction, backups); <b>Identity & sharing</b> (ACL/Zanzibar); <b>Platform features</b> (comments, search, notifications, export). Contracts: the op format + protocol, and the <code>doc-changes</code> stream. The op format needs a cross-team owner because it's the hardest thing to change.</p>`,
    [`One team per microservice`],
    [[`Who owns convergence bugs?`, `Client + collab jointly, via the shared fuzz suite.`]],
    ['real-world-architectures']);
  Q('org', 'Senior Staff', `Five engineers, six months, launch a Docs competitor. What do you build, simplify and skip?`,
    [`Build: owner + fencing, op log, snapshots, ACL enforcement, resync`, `Simplify: single region, sharded Postgres, no fan-out tier`, `Skip: suggestions, DOCX import, cross-region sync`, `Convergence fuzzer week one`, `Cap viewers`],
    `<p>Correctness first: single owner per doc with fencing, op log + snapshots, ACL on every op, reconnect/resync, offline queue (short). Simplify: one region multi-zone, Postgres partitioned/sharded by doc for everything, Redis for routing+presence, viewers capped. Skip: suggestion mode, DOCX import, cells, cross-region commit, ACL-aware search (title search only). Week one: the convergence fuzzer and the chaos test that kills owners.</p>`,
    [`Building the S5 architecture`],
    [[`What metric tells you it's time for stage 3?`, `Primary write saturation and op-log size growth vs vacuum time.`]],
    ['scaling-journey', 'real-world-architectures']);

  /* ---------------- Flashcards (Lab 1): SM-2-lite ---------------- */
  const FC_KEY = 'gdocs-sd-flashcards';
  const MIN = 60000, DAY = 86400000;
  const emptyFc = () => ({ cards: {}, log: { again: 0, hard: 0, good: 0, easy: 0 } });
  function fcLoad() {
    try {
      const s = JSON.parse(localStorage.getItem(FC_KEY) || 'null');
      if (s && s.cards) return Object.assign(emptyFc(), s);
    } catch (e) { /* ignore */ }
    return emptyFc();
  }
  function fcSave(s) {
    try { localStorage.setItem(FC_KEY, JSON.stringify(s)); } catch (e) { /* ignore */ }
  }
  function schedule(st, grade, now) {
    const s = st ? Object.assign({}, st) : { ivl: 0, ease: 2.5, reps: 0, lapses: 0 };
    if (grade === 'again') {
      if (s.reps > 0) s.lapses++;
      s.ease = Math.max(1.3, s.ease - 0.2);
      s.ivl = 0;
      s.due = now + (s.reps > 0 ? 10 * MIN : MIN);
    } else if (grade === 'hard') {
      s.ease = Math.max(1.3, s.ease - 0.15);
      if (s.ivl < 1) { s.ivl = 0; s.due = now + 10 * MIN; } else { s.ivl = Math.max(1, s.ivl * 1.2); s.due = now + s.ivl * DAY; }
    } else if (grade === 'good') {
      s.ivl = s.ivl < 1 ? 1 : s.ivl * s.ease;
      s.due = now + s.ivl * DAY;
    } else {
      s.ease += 0.15;
      s.ivl = s.ivl < 1 ? 4 : s.ivl * s.ease * 1.3;
      s.due = now + s.ivl * DAY;
    }
    s.reps++;
    s.last = now;
    return s;
  }
  function human(ms) {
    if (ms < 60 * MIN) return Math.max(1, Math.round(ms / MIN)) + 'm';
    if (ms < DAY) return Math.round(ms / (60 * MIN)) + 'h';
    const d = ms / DAY;
    return d < 30 ? Math.round(d) + 'd' : (d / 30).toFixed(1) + 'mo';
  }

  /* ---------------- coverage keywords (Lab 3) ---------------- */
  const STOP = 'the and for with from that this into than then not are was were per each over under only also when what which your have does done their them they there about after before just like most more less very same other both some such must make made used uses using one two all any can its it\'s via e.g e.g. i.e'.split(' ');
  function kws(s) {
    const out = [];
    String(s).toLowerCase().replace(/<[^>]+>/g, ' ').replace(/[^a-z0-9%.+]+/g, ' ').split(' ').forEach((w) => {
      w = w.replace(/^\.+|\.+$/g, '');
      if (w.length >= 3 && STOP.indexOf(w) < 0 && out.indexOf(w) < 0) out.push(w);
    });
    return out;
  }
  function stem(w) {
    if (w.length > 5) { const m = w.match(/^(.{4,}?)(ing|ed|es|s)$/); if (m) return m[1]; }
    return w;
  }
  function coverage(text, must) {
    const t = ' ' + String(text).toLowerCase().replace(/[^a-z0-9%.+]+/g, ' ') + ' ';
    return must.map((m) => {
      const k = kws(m);
      const hit = k.filter((w) => t.indexOf(' ' + stem(w)) >= 0);
      const need = Math.max(1, Math.ceil(k.length * 0.4));
      return { m, k, hit, ok: hit.length >= need };
    });
  }

  const L = (id) => `<a href="#/${id}">${id}</a>`;
  const DIFFS = ['Hard', 'Staff', 'Senior Staff'];
  const diffCls = (d) => (d === 'Hard' ? 'hq-d1' : d === 'Staff' ? 'hq-d2' : 'hq-d3');
  const areaName = (k) => AREAS.find((a) => a[0] === k)[1];
  QS.forEach((x, i) => { x.id = 'Q' + (i + 1); });

  function chainDialogue(x) {
    const lines = [{ who: 'i', text: x.q }, { who: 'c', text: x.m.slice(0, 3).join('; ') + '…' }];
    x.f.forEach(([fq, fa]) => { lines.push({ who: 'i', text: fq }); lines.push({ who: 'c', text: fa }); });
    lines.push({ who: 'bad', text: 'Weak path: ' + x.t[0] + '.' });
    lines.push({ who: 'note', text: 'Each follow-up probes one level deeper. Two crisp answers in a row usually ends the chain; a vague one invites three more.' });
    return c.dialogue(lines);
  }

  function card(x) {
    return `<div class="hq-card" id="hq-${x.id}" data-area="${x.a}" data-diff="${x.d}" data-text="${c.esc((x.id + ' ' + x.q + ' ' + x.m.join(' ') + ' ' + x.f.map((p) => p[0]).join(' ')).toLowerCase())}">
      <div class="hq-head"><span class="mono hq-num">${x.id}</span><span class="pill ${diffCls(x.d)}">${x.d}</span><span class="small muted">${areaName(x.a)}</span></div>
      <p class="hq-q">${x.q}</p>
      <div class="hq-must"><b>A staff answer must hit:</b><ul>${x.m.map((m) => `<li>${m}</li>`).join('')}</ul></div>
      ${c.details('Model answer', x.ans)}
      ${c.details('Explain like an interviewer — follow-up chain', chainDialogue(x))}
      <div class="hq-tf"><b class="hq-bad">Common traps:</b> ${x.t.join(' · ')}</div>
      <p class="small muted">Review: ${x.l.map(L).join(' · ')}</p>
    </div>`;
  }

  CA.register({
    id: 'staff-hard-questions',
    section: 'interview',
    order: 230,
    title: 'Staff-Level Hard Questions (with Model Answers)',
    level: 'Expert',
    minutes: 120,
    labs: 3,
    tags: ['interview', 'staff', 'questions', 'flashcards', 'spaced repetition', 'follow-ups', 'OT', 'CRDT', 'database'],
    summary: QS.length + ' hard Google Docs questions across 16 areas — must-hit points, model answers, traps and interviewer follow-up chains — plus spaced-repetition flashcards, a follow-up chain drill and an answer coverage checker.',
    render(root, ctx) {
      const counts = AREAS.map(([k, n]) => [`<a href="#" data-goto="hq-sec-${k}">${n}</a>`, String(QS.filter((x) => x.a === k).length), DIFFS.map((d) => QS.filter((x) => x.a === k && x.d === d).length).join(' / ')]);
      const sections = AREAS.map(([k, n]) => `<section class="hq-sec" id="hq-sec-${k}" data-area="${k}">
        <h3 class="hq-area-h">${n}</h3>
        ${QS.filter((x) => x.a === k).map(card).join('')}
      </section>`).join('');
      const areaOpts = AREAS.map(([k, n]) => `<option value="${k}">${n}</option>`).join('');
      const diffOpts = DIFFS.map((d) => `<option>${d}</option>`).join('');
      const qOpts = QS.map((x) => `<option value="${x.id}">${x.id} · ${c.esc(x.q.slice(0, 70))}${x.q.length > 70 ? '…' : ''}</option>`).join('');

      root.innerHTML = `
<style>
.m-staff-hard-questions .hq-card { border: 1px solid var(--border); border-radius: 12px; padding: 12px 16px; margin: 14px 0; background: var(--bg2); }
.m-staff-hard-questions .hq-head { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.m-staff-hard-questions .hq-num { color: var(--accent); font-weight: 700; }
.m-staff-hard-questions .hq-q { font-weight: 700; font-size: 1.05em; margin: 8px 0; }
.m-staff-hard-questions .hq-must ul { margin: 4px 0 8px; }
.m-staff-hard-questions .hq-tf { font-size: 0.92em; margin: 8px 0 4px; }
.m-staff-hard-questions .hq-bad { color: var(--bad); }
.m-staff-hard-questions .hq-d1 { background: #1e3a5f; } .m-staff-hard-questions .hq-d2 { background: #4c1d95; } .m-staff-hard-questions .hq-d3 { background: #7c2d12; }
.m-staff-hard-questions .hq-filter { position: sticky; top: 0; z-index: 3; background: var(--bg); padding: 8px 0; border-bottom: 1px solid var(--border); }
.m-staff-hard-questions .hq-hidden { display: none; }
.m-staff-hard-questions .hq-area-h { margin-top: 26px; border-bottom: 1px solid var(--border); padding-bottom: 4px; }
.m-staff-hard-questions .fc-card { border: 1px solid var(--border); border-radius: 14px; padding: 18px; min-height: 160px; background: var(--bg2); }
.m-staff-hard-questions .fc-front { font-size: 1.1em; font-weight: 700; }
.m-staff-hard-questions .fc-back { margin-top: 12px; border-top: 1px dashed var(--border); padding-top: 10px; }
.m-staff-hard-questions .fc-grades button { min-width: 110px; }
.m-staff-hard-questions .ch-box { border: 1px solid var(--border); border-radius: 12px; padding: 14px; background: var(--bg2); min-height: 120px; }
.m-staff-hard-questions .ch-step { border-left: 3px solid var(--accent); padding: 6px 10px; margin: 8px 0; background: var(--panel2); border-radius: 0 8px 8px 0; }
.m-staff-hard-questions .ch-step.nailed { border-left-color: var(--good); }
.m-staff-hard-questions .ch-step.partial { border-left-color: var(--warn); }
.m-staff-hard-questions .ch-step.miss { border-left-color: var(--bad); }
.m-staff-hard-questions .ch-meter { height: 14px; border-radius: 7px; background: var(--panel2); overflow: hidden; border: 1px solid var(--border); }
.m-staff-hard-questions .ch-meter > div { height: 100%; background: linear-gradient(90deg, var(--bad), var(--warn), var(--good)); width: 0; transition: width .3s; }
.m-staff-hard-questions #cv-text { width: 100%; min-height: 150px; background: var(--bg); color: inherit; border: 1px solid var(--border); border-radius: 8px; padding: 10px; font: inherit; box-sizing: border-box; }
.m-staff-hard-questions .cv-row { display: flex; gap: 8px; align-items: flex-start; padding: 4px 0; border-bottom: 1px dashed var(--border); }
.m-staff-hard-questions .cv-row .cv-k { font-size: 0.82em; color: var(--muted, #94a3b8); }
.m-staff-hard-questions .cv-ok { color: var(--good); } .m-staff-hard-questions .cv-no { color: var(--bad); }
.m-staff-hard-questions mark { background: rgba(34,197,94,.25); color: inherit; border-radius: 3px; }
</style>
<p class="lead">These are the questions that separate staff from senior on "Design Google Docs": open-ended, full of trade-offs, and followed by a chain of "why?" and "what if?". Each one lists the points a staff answer must hit, a model answer, the traps, and the follow-up chain an interviewer would actually run. Practise out loud. Then drill with spaced-repetition flashcards, the follow-up chain drill and the coverage checker.</p>

<h2>How to use this bank</h2>
${c.callout('tip', 'Answer before you peek', 'Read the question, give yourself 3 minutes, answer out loud or in bullets. Then open the model answer and score yourself against the must-hit list. Hit fewer than 3 of 5? Grade the card <b>Again</b> in the flashcards.')}
${c.table(['Area', 'Questions', 'Hard / Staff / Senior Staff'], counts)}
${c.callout('info', 'What makes an answer "staff"', 'Numbers that drive decisions (15 M ops/s, 55 TB/day, 150 ops/s per hot doc). Named trade-offs, with when you\'d pick the other side (OT vs CRDT, Bigtable vs Spanner). The failure modes and how you detect them (fencing, divergence checksums, poison ops). How you roll it out and operate it. Who else is affected. A senior answer is usually correct; a staff answer is correct <i>and</i> shows judgement about cost, risk and sequencing.')}
${c.steps([
  { title: 'Restate and scope', html: '"So the goal is X under Y; I\'ll assume Z." Ten seconds that keep you from answering the wrong question.' },
  { title: 'Quantify', html: 'Name the number that makes it hard — fleet-wide and per-doc — and what it forces.' },
  { title: 'Mechanism + invariant', html: 'The core mechanism, then the invariant that makes it correct: one owner per doc, epoch-fenced commit, idempotent (client_id, client_seq), TP1.' },
  { title: 'Failure modes', html: 'What breaks, how you detect it, how it degrades (read-only, offline queue) instead of failing.' },
  { title: 'Operate and roll out', html: 'SLIs and alerts, migration or rollout plan, teams involved.' },
])}

<h2>Question bank (${QS.length} questions)</h2>
<div class="hq-bank">
<div class="hq-filter controls">
  <label>Area <select id="hq-area"><option value="">All areas</option>${areaOpts}</select></label>
  <label>Difficulty <select id="hq-diff"><option value="">All</option>${diffOpts}</select></label>
  <label>Search <input id="hq-search" type="search" placeholder="e.g. fencing, zookie, Bigtable, 10K viewers"></label>
  <button class="btn btn-sm" id="hq-expand">Expand all answers</button>
  <span class="pill" id="hq-count">${QS.length} shown</span>
</div>
${sections}
</div>

<h2>Live Lab 1 — Spaced-repetition flashcards</h2>
${c.lab('Flashcard trainer', 'Every question is a card. Answer out loud, reveal, grade yourself honestly. An SM-2-style scheduler decides when you see the card again: <b>Again</b> brings it back in a minute, <b>Easy</b> pushes it out by days. Progress is saved in this browser (localStorage key <code>gdocs-sd-flashcards</code>).', `
  <div class="controls">
    <label>Area <select id="fc-area"><option value="">All</option>${areaOpts}</select></label>
    <label>Difficulty <select id="fc-diff"><option value="">All</option>${diffOpts}</select></label>
    <label><input type="checkbox" id="fc-ahead"> Study ahead (ignore due dates)</label>
    <button class="btn btn-sm" id="fc-skip">Time travel +1 day</button>
    <button class="btn btn-sm btn-danger" id="fc-reset">Reset progress</button>
  </div>
  ${c.stats([{ label: 'Cards in filter', value: '0', id: 'fc-total' }, { label: 'Due now', value: '0', id: 'fc-due', tone: 'warn' }, { label: 'New', value: '0', id: 'fc-new' }, { label: 'Learning', value: '0', id: 'fc-learn' }, { label: 'Mature (≥21d)', value: '0', id: 'fc-mature', tone: 'good' }, { label: 'Retention', value: '—', id: 'fc-ret' }])}
  <div class="fc-card" id="fc-card"></div>
  <div class="controls fc-grades" id="fc-grades"><button class="btn" id="fc-show">Show answer (Space)</button>${['again', 'hard', 'good', 'easy'].map((k, i) => `<button class="btn${k === 'again' ? ' btn-danger' : k === 'good' ? ' btn-primary' : ''}" id="fc-g-${k}" data-grade="${k}" style="display:none">${i + 1}. ${k}</button>`).join('')}</div>
  <canvas id="fc-chart" height="150" style="width:100%"></canvas>
  <p class="small muted">The chart shows how many cards in the current filter sit in each interval bucket. Keyboard: <b>Space</b> reveals; <b>1–4</b> grades (while the lab has focus).</p>
`)}

<h2>Live Lab 2 — Explain like an interviewer: follow-up chain drill</h2>
${c.lab('Follow-up chain drill', 'Interviewers rarely stop at your first answer. Pick a question (or roll a random one). Answer the opener, then the follow-ups one at a time: think or say your answer, reveal the model answer, and grade yourself <b>Nailed</b> / <b>Partial</b> / <b>Missed</b>. The depth meter shows how far down the chain you held up. Two misses in a row and the interviewer moves on — that\'s what a "lacks depth" note looks like.', `
  <div class="controls">
    <label>Question <select id="ch-q">${qOpts}</select></label>
    <button class="btn btn-sm" id="ch-rand">🎲 Random Staff+ question</button>
    <button class="btn btn-sm btn-primary" id="ch-start">Start chain</button>
  </div>
  ${c.stats([{ label: 'Depth reached', value: '0', id: 'ch-depth' }, { label: 'Chain score', value: '0%', id: 'ch-score' }, { label: 'Signal', value: '—', id: 'ch-level' }, { label: 'Chains done', value: '0', id: 'ch-done' }])}
  <div class="ch-meter"><div id="ch-bar"></div></div>
  <div class="ch-box" id="ch-box"><p class="muted">Press <b>Start chain</b>.</p></div>
  <div class="controls" id="ch-acts"><button class="btn" id="ch-show">Reveal model answer</button><button class="btn btn-primary" id="ch-g2" data-cg="2">✅ Nailed</button><button class="btn" id="ch-g1" data-cg="1">🟡 Partial</button><button class="btn btn-danger" id="ch-g0" data-cg="0">❌ Missed</button><button class="btn btn-sm" id="ch-again">Retry this chain</button><button class="btn btn-sm" id="ch-next">Next random</button></div>
`)}

<h2>Live Lab 3 — Answer coverage checker</h2>
${c.lab('Coverage checker', 'Type your answer to a question in 3 minutes. The checker matches it against the must-hit points using keywords (crude but honest: if you never said "epoch", you didn\'t mention fencing). It shows which points you covered, which you missed, and highlights the words that counted. Use <b>Load a weak sample</b> to see what a typical senior answer scores.', `
  <div class="controls">
    <label>Question <select id="cv-q">${qOpts}</select></label>
    <button class="btn btn-sm" id="cv-start">▶ Start 3-min timer</button>
    <button class="btn btn-sm" id="cv-sample">Load a weak sample</button>
    <button class="btn btn-sm btn-primary" id="cv-check">Check coverage</button>
    <button class="btn btn-sm" id="cv-clear">Clear</button>
  </div>
  <p id="cv-prompt" class="hq-q"></p>
  ${c.stats([{ label: 'Time left', value: '3:00', id: 'cv-time' }, { label: 'Must-hit covered', value: '—', id: 'cv-cov' }, { label: 'Words', value: '0', id: 'cv-words' }, { label: 'Verdict', value: '—', id: 'cv-verdict' }])}
  <textarea id="cv-text" placeholder="Write your answer here: mechanism, invariant, numbers, failure modes, rollout…"></textarea>
  <div id="cv-out"></div>
`)}

<h2>How hard questions go wrong</h2>
${c.scenario({
  title: 'Answering the fencing question with "we use a distributed lock"',
  severity: 'high',
  context: 'Asked how two collab servers are prevented from both owning a doc, the candidate says "Redis lock with a TTL" and stops.',
  symptoms: ['No mention of epochs or a commit-time check', 'Cannot explain a GC pause outliving the TTL', 'Interviewer\'s next three questions all probe the same gap'],
  rootCause: 'Treating a lease as a correctness mechanism. A lock decides who <i>should</i> write; only a fenced commit (CheckAndMutate on the head row with owner_epoch) decides who <i>can</i>.',
  impact: 'Strong "lacks depth on failure modes" note — the single most common down-level on this question.',
  solutions: [
    { name: 'Lease + epoch + conditional commit', how: 'Lease (TTL 10 s, renew 3 s) for routing; epoch incremented on every takeover; every commit conditional on epoch.', pros: ['Correct under pauses and partitions'], cons: ['Needs a store with CAS'], when: 'Always.' },
    { name: 'Name the failure you\'re defending against', how: 'Say "a 15 s GC pause" out loud before the interviewer does.', pros: ['Shows you\'ve run this in production'], cons: [], when: 'Any single-owner design.' },
  ],
  takeaway: 'Locks are optimisations; fencing at the storage commit is the guarantee.',
})}
${c.scenario({
  title: 'Great OT answer, no numbers',
  severity: 'medium',
  context: 'Candidate explains transform and TP1 beautifully, but when asked "how many ops per second does one doc see?" guesses "a lot".',
  symptoms: ['No per-doc vs fleet distinction', 'Proposes sharding one doc across servers', 'Over-engineers for an imaginary hot doc'],
  rootCause: 'Skipping estimation; never deriving that the hottest doc is ~150 ops/s, which one process handles trivially.',
  impact: '"Strong theory, weak judgement" — the design isn\'t grounded.',
  solutions: [
    { name: 'Two numbers', how: 'Fleet: ~15 M op msgs/s (partition by doc). Per doc: ≤ 100 editors × 1.5 = 150 ops/s (one owner is plenty).', pros: ['Justifies the whole architecture'], cons: [], when: 'In the first 10 minutes.' },
  ],
  takeaway: 'Every staff design rests on one or two numbers you said out loud.',
})}
${c.scenario({
  title: 'Residency answered with "pin the database to the EU"',
  severity: 'medium',
  context: 'A legal/compliance follow-up; the candidate only moves the primary database.',
  symptoms: ['Search index, backups, export files and logs still in the US', 'No mention of async replica location', 'No enforcement mechanism'],
  rootCause: 'Thinking of data as "the DB" instead of every derived copy.',
  impact: 'Compliance failure in real life; "missing breadth" in the interview.',
  solutions: [
    { name: 'Enumerate copies', how: 'Primary, replica, snapshots, blobs, index, caches, backups, logs, exports — each with a home_region policy.', pros: ['Complete'], cons: ['Some features (global search) need per-region variants'], when: 'Any residency or deletion question.' },
  ],
  takeaway: 'For data questions, list every copy of the data, including derived ones.',
})}

<h2>An interviewer chain, start to finish</h2>
${c.dialogue([
  { who: 'i', text: 'How do you make sure an acknowledged edit is never lost?' },
  { who: 'c', text: 'The owner acks only after the op is durably appended — a multi-zone quorum write to the op log, conditional on owner_epoch and head_rev. So an ack means the op survives losing a zone.' },
  { who: 'i', text: 'And if the owner crashes between the write and the ack?' },
  { who: 'c', text: 'The client never got the ack, so it re-sends with the same (client_id, client_seq) to the new owner. The new owner sees it\'s already committed at rev N and acks with N — no duplicate.' },
  { who: 'i', text: 'How does the new owner know that? It just loaded the doc.' },
  { who: 'c', text: 'It rebuilds the last client_seq per client from the op-log tail on load — the tail is short because we snapshot every 500 ops. For long-idle clients it falls back to a lookup by (client_id, client_seq) in the tail window.' },
  { who: 'good', text: 'Three answers, each one level deeper, each with a mechanism. The interviewer stops probing and moves on: that is the "depth" signal.' },
  { who: 'bad', text: 'Weak path: "we use Kafka so nothing gets lost" — the next question ("when do you ack?") exposes that the ack happens before durability.' },
])}

<h2>Hard follow-ups about the bank itself</h2>
${c.details('"You have 45 minutes. Which of these 81 should you actually be ready for?"', '<p>The core path is always asked: estimation (Q1–Q3), the protocol (API), OT or CRDT with a pushback, single owner + fencing, op log + snapshots, and one database question. Then one or two of: multi-region, permissions, offline, 10 K viewers. Drill the core to "Easy" and the rest to "Good".</p>')}
${c.details('"The model answer differs from what I\'d do. Am I wrong?"', '<p>Not necessarily. These answers are one defensible design consistent with the course numbers. Interviewers reward a different choice that is justified with numbers and trade-offs, and penalise a matching choice that isn\'t. If you pick CRDTs, own the costs (tombstones, metadata, ACL enforcement) and say what would change your mind.</p>')}
${c.details('"How do I know I\'m ready?"', '<p>When you can finish three random follow-up chains in Lab 2 with no misses, and Lab 3 shows ≥ 4 of 5 must-hits on Staff questions within 3 minutes. Then run the mock simulator under time pressure.</p>')}

<h2>Check yourself</h2>
${c.quiz([
  { q: 'A deposed owner (stale epoch) tries to commit after a GC pause. What stops it?', options: ['The Redis lock expired', 'CheckAndMutate on the {doc_id}#head row requires owner_epoch to match, so its commit fails', 'Clients ignore it', 'The load balancer'], answer: 1, explain: 'Only a conditional write at the storage commit point is a guarantee; the lease is just routing.' },
  { q: 'Why is the Bigtable row key {doc_id}#{rev zero-padded to 20}?', options: ['Compression', 'Random doc_id spreads load; padded revs sort numerically so open is a prefix scan from snapshot_rev+1', 'Bigtable requires 20 digits', 'For TTLs'], answer: 1, explain: 'Without padding "10" sorts before "9"; without doc_id first, writes would hotspot.' },
  { q: 'An all-hands doc: 100 editors × 1.5 ops/s, 10 K viewers. Broadcast deliveries per second?', options: ['150', '15 K', '1.5 M', '150 M'], answer: 2, explain: '150 ops/s × 10 K = 1.5 M/s — hence a fan-out tier and batched viewer updates.' },
  { q: 'Restoring an old version should be implemented as…', options: ['Truncating the op log', 'A new op that transforms current content into the old version', 'Copying the old snapshot over the head', 'A new document'], answer: 1, explain: 'History stays append-only; collaborators converge via normal broadcast; the restore is undoable.' },
  { q: 'The new-enemy problem is solved by…', options: ['Shorter cache TTLs', 'Evaluating ACL checks at a snapshot at least as fresh as the content\'s zookie', 'Encrypting docs', 'Checking ACLs only at open'], answer: 1, explain: 'Zanzibar ties content versions to ACL snapshot times via zookies.' },
  { q: 'EU residency: which is easiest to forget?', options: ['The op log', 'Derived copies: search index, backups, exports, logs', 'The documents table', 'Snapshots'], answer: 1, explain: 'Derived data counts too.' },
  { q: 'Under overload, which should you shed last?', options: ['Presence', 'Viewer fan-out', 'Search indexing', 'Existing editors\' ops and acks'], answer: 3, explain: 'Protect the core write path; degrade everything else first.' },
])}

${c.takeaways([
  'Staff answers = mechanism + invariant + numbers + failure modes + rollout/operations + people.',
  'Correctness lives in the epoch-fenced, conditional commit on the head row; leases and locks only route.',
  'Know the two scale numbers: ~15 M op msgs/s fleet-wide, ~150 ops/s for the hottest doc.',
  'Every follow-up chain goes one level deeper; answer with a mechanism each time, not an adjective.',
  'For data questions, enumerate every copy — including derived ones — before answering.',
])}
`;

      const $ = (s) => root.querySelector(s);
      const setStat = (id, v) => { const el = root.querySelector('#' + id + ' .stat-value'); if (el) el.textContent = v; };

      /* ---------- question bank filter ---------- */
      const fArea = $('#hq-area'), fDiff = $('#hq-diff'), fSearch = $('#hq-search');
      function applyFilter() {
        const a = fArea.value, d = fDiff.value, s = fSearch.value.trim().toLowerCase();
        let n = 0;
        root.querySelectorAll('.hq-card').forEach((el) => {
          const ok = (!a || el.dataset.area === a) && (!d || el.dataset.diff === d) && (!s || el.dataset.text.indexOf(s) >= 0);
          el.classList.toggle('hq-hidden', !ok);
          if (ok) n++;
        });
        root.querySelectorAll('.hq-sec').forEach((sec) => sec.classList.toggle('hq-hidden', !sec.querySelector('.hq-card:not(.hq-hidden)')));
        $('#hq-count').textContent = n + ' shown';
      }
      fArea.addEventListener('change', applyFilter);
      fDiff.addEventListener('change', applyFilter);
      fSearch.addEventListener('input', applyFilter);
      let expanded = false;
      $('#hq-expand').addEventListener('click', (e) => {
        expanded = !expanded;
        root.querySelectorAll('.hq-sec .hq-card > details').forEach((d) => { d.open = expanded; });
        e.target.textContent = expanded ? 'Collapse all answers' : 'Expand all answers';
      });
      root.querySelectorAll('[data-goto]').forEach((a) => a.addEventListener('click', (e) => {
        e.preventDefault();
        const t = root.querySelector('#' + a.dataset.goto);
        if (t && t.scrollIntoView) t.scrollIntoView({ behavior: 'smooth' });
      }));

      /* ---------- flashcards ---------- */
      let fc = fcLoad();
      let offset = 0, cur = null, revealed = false, resetArmed = false;
      const now = () => Date.now() + offset;
      function pool() {
        const a = $('#fc-area').value, d = $('#fc-diff').value;
        return QS.filter((x) => (!a || x.a === a) && (!d || x.d === d));
      }
      function nextCard() {
        const p = pool(), t = now();
        const due = p.filter((x) => fc.cards[x.id] && fc.cards[x.id].due <= t).sort((x, y) => fc.cards[x.id].due - fc.cards[y.id].due);
        if (due.length) return due[0];
        const fresh = p.filter((x) => !fc.cards[x.id]);
        if (fresh.length) return fresh[0];
        if ($('#fc-ahead').checked) return p.slice().sort((x, y) => fc.cards[x.id].due - fc.cards[y.id].due)[0] || null;
        return null;
      }
      function fcStats() {
        const p = pool(), t = now();
        let due = 0, nw = 0, learn = 0, mature = 0;
        const b = [0, 0, 0, 0, 0, 0];
        p.forEach((x) => {
          const s = fc.cards[x.id];
          if (!s) { nw++; b[0]++; return; }
          if (s.due <= t) due++;
          if (s.ivl < 1) { learn++; b[1]++; } else if (s.ivl < 3) b[2]++; else if (s.ivl < 7) b[3]++; else if (s.ivl < 21) b[4]++; else { mature++; b[5]++; }
        });
        const lg = fc.log, tot = lg.again + lg.hard + lg.good + lg.easy;
        setStat('fc-total', p.length); setStat('fc-due', due); setStat('fc-new', nw); setStat('fc-learn', learn); setStat('fc-mature', mature);
        setStat('fc-ret', tot ? Math.round(((tot - lg.again) / tot) * 100) + '%' : '—');
        sim.barChart($('#fc-chart'), { labels: ['new', 'learning', '1–3d', '3–7d', '7–21d', '21d+'], values: b, colors: ['#64748b', '#f59e0b', '#38bdf8', '#818cf8', '#a78bfa', '#22c55e'], fmt: (v) => String(Math.round(v)) });
      }
      function fcButtons(shown, empty) {
        $('#fc-show').style.display = shown || empty ? 'none' : '';
        root.querySelectorAll('[data-grade]').forEach((b) => { b.style.display = shown ? '' : 'none'; });
      }
      $('#fc-show').addEventListener('click', reveal);
      root.querySelectorAll('[data-grade]').forEach((b) => b.addEventListener('click', () => grade(b.dataset.grade)));
      function fcRender() {
        cur = nextCard();
        revealed = false;
        const box = $('#fc-card');
        if (!cur) {
          box.innerHTML = '<p class="fc-front">🎉 Nothing due in this filter.</p><p class="muted">Come back later, change the filter, tick "Study ahead", or use "Time travel" to simulate tomorrow.</p>';
          fcButtons(false, true);
          fcStats();
          return;
        }
        const st = fc.cards[cur.id];
        box.innerHTML = `<div class="small muted"><span class="mono">${cur.id}</span> · ${areaName(cur.a)} · ${cur.d} · ${st ? 'review #' + (st.reps + 1) : 'new card'}</div><p class="fc-front">${cur.q}</p><div id="fc-back"></div>`;
        fcButtons(false, false);
        fcStats();
      }
      function reveal() {
        if (!cur || revealed) return;
        revealed = true;
        $('#fc-back').innerHTML = `<div class="fc-back"><b>Must hit:</b><ul>${cur.m.map((m) => `<li>${m}</li>`).join('')}</ul>${c.details('Full model answer', cur.ans)}<p class="small"><b>Traps:</b> ${cur.t.join(' · ')}</p></div>`;
        if (CA.hydrate) CA.hydrate($('#fc-back'));
        const t = now(), st = fc.cards[cur.id];
        ['again', 'hard', 'good', 'easy'].forEach((k, i) => { $('#fc-g-' + k).textContent = (i + 1) + '. ' + k[0].toUpperCase() + k.slice(1) + ' · ' + human(schedule(st, k, t).due - t); });
        fcButtons(true, false);
      }
      function grade(g) {
        if (!cur || !revealed) return;
        fc.cards[cur.id] = schedule(fc.cards[cur.id], g, now());
        fc.log[g]++;
        fcSave(fc);
        fcRender();
      }
      ['#fc-area', '#fc-diff', '#fc-ahead'].forEach((s) => $(s).addEventListener('change', fcRender));
      $('#fc-skip').addEventListener('click', () => { offset += DAY; fcRender(); });
      $('#fc-reset').addEventListener('click', (e) => {
        if (!resetArmed) {
          resetArmed = true;
          e.target.textContent = 'Click again to confirm';
          ctx.timeout(() => { resetArmed = false; e.target.textContent = 'Reset progress'; }, 3000);
          return;
        }
        resetArmed = false;
        e.target.textContent = 'Reset progress';
        fc = emptyFc();
        offset = 0;
        fcSave(fc);
        fcRender();
      });
      const labEl = $('#fc-card').closest('.lab') || $('#fc-card').parentElement;
      labEl.setAttribute('tabindex', '0');
      labEl.addEventListener('keydown', (e) => {
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
        if (e.key === ' ') { e.preventDefault(); reveal(); } else if (revealed && e.key.length === 1 && '1234'.indexOf(e.key) >= 0) grade(['again', 'hard', 'good', 'easy'][+e.key - 1]);
      });
      fcRender();

      /* ---------- follow-up chain drill ---------- */
      const ch = { x: null, step: 0, shown: false, grades: [], done: 0 };
      const chRng = sim.rng(2301);
      function chSteps(x) {
        return [[x.q, '<b>Must hit:</b> ' + x.m.join(' · ')]].concat(x.f.map(([q, a]) => [q, a]));
      }
      function chLevel() {
        const g = ch.grades;
        if (!g.length) return '—';
        const pct = g.reduce((s, v) => s + v, 0) / (2 * g.length);
        const depth = g.filter((v) => v > 0).length;
        if (pct >= 0.85 && depth >= 2) return 'Staff+';
        if (pct >= 0.6) return 'Staff (borderline)';
        if (pct >= 0.35) return 'Senior';
        return 'Not yet';
      }
      function chDraw() {
        const box = $('#ch-box');
        if (!ch.x) return;
        const steps = chSteps(ch.x);
        const g = ch.grades;
        const cls = ['miss', 'partial', 'nailed'];
        let h = `<div class="small muted"><span class="mono">${ch.x.id}</span> · ${areaName(ch.x.a)} · ${ch.x.d}</div>`;
        for (let i = 0; i < ch.step && i < steps.length; i++) {
          h += `<div class="ch-step ${cls[g[i]]}"><b>${i === 0 ? 'Opener' : 'Follow-up ' + i}:</b> ${steps[i][0]}<div class="small">${steps[i][1]}</div></div>`;
        }
        const missesInRow = g.length >= 2 && g[g.length - 1] === 0 && g[g.length - 2] === 0;
        const over = ch.step >= steps.length || missesInRow;
        if (!over) {
          h += `<div class="ch-step"><b>${ch.step === 0 ? 'Opener' : 'Follow-up ' + ch.step}:</b> ${steps[ch.step][0]}${ch.shown ? `<div class="small">${steps[ch.step][1]}</div>` : '<div class="small muted">Answer out loud first…</div>'}</div>`;
          chBtns(ch.shown ? ['ch-g2', 'ch-g1', 'ch-g0'] : ['ch-show']);
        } else {
          h += `<div class="callout ${missesInRow ? 'warn' : 'good'}" style="padding:8px 12px;margin-top:8px"><b>${missesInRow ? 'Interviewer moves on after two misses in a row.' : 'Chain complete.'}</b> Signal: ${chLevel()}. ${missesInRow ? 'Review ' + ch.x.l.map(L).join(', ') + ' and retry.' : ''}</div>`;
          chBtns(['ch-again', 'ch-next']);
          if (!ch.counted) { ch.counted = true; ch.done++; }
        }
        box.innerHTML = h;
        const pct = g.length ? Math.round((g.reduce((s, v) => s + v, 0) / (2 * g.length)) * 100) : 0;
        const depth = g.filter((v) => v > 0).length;
        setStat('ch-depth', depth + ' / ' + steps.length);
        setStat('ch-score', pct + '%');
        setStat('ch-level', chLevel());
        setStat('ch-done', ch.done);
        $('#ch-bar').style.width = Math.round((depth / steps.length) * 100) + '%';
      }
      function chBtns(on) { ['ch-show', 'ch-g2', 'ch-g1', 'ch-g0', 'ch-again', 'ch-next'].forEach((id) => { $('#' + id).style.display = on.indexOf(id) >= 0 ? '' : 'none'; }); }
      chBtns([]);
      const chOver = () => { const g = ch.grades; return !ch.x || ch.step >= chSteps(ch.x).length || (g.length >= 2 && g[g.length - 1] === 0 && g[g.length - 2] === 0); };
      $('#ch-show').addEventListener('click', () => { if (!chOver()) { ch.shown = true; chDraw(); } });
      root.querySelectorAll('[data-cg]').forEach((b) => b.addEventListener('click', () => { if (chOver() || !ch.shown) return; ch.grades.push(+b.dataset.cg); ch.step++; ch.shown = false; chDraw(); }));
      $('#ch-again').addEventListener('click', () => { if (ch.x) chStart(ch.x); });
      $('#ch-next').addEventListener('click', () => chRandom());
      function chStart(x) {
        ch.x = x; ch.step = 0; ch.shown = false; ch.grades = []; ch.counted = false;
        $('#ch-q').value = x.id;
        chDraw();
      }
      function chRandom() {
        const p = QS.filter((x) => x.d !== 'Hard');
        chStart(p[Math.floor(chRng() * p.length)]);
      }
      $('#ch-start').addEventListener('click', () => chStart(QS.find((x) => x.id === $('#ch-q').value)));
      $('#ch-rand').addEventListener('click', chRandom);

      /* ---------- coverage checker ---------- */
      let cvLeft = 180, cvTimer = null;
      const cvQ = () => QS.find((x) => x.id === $('#cv-q').value) || QS[0];
      const fmtT = (s) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      function cvPrompt() { $('#cv-prompt').innerHTML = cvQ().q; $('#cv-out').innerHTML = ''; setStat('cv-cov', '—'); setStat('cv-verdict', '—'); }
      function cvWords() { const t = $('#cv-text').value.trim(); setStat('cv-words', t ? t.split(/\s+/).length : 0); }
      function cvCheck() {
        const x = cvQ();
        const r = coverage($('#cv-text').value, x.m);
        const n = r.filter((v) => v.ok).length;
        setStat('cv-cov', n + ' / ' + r.length);
        setStat('cv-verdict', n >= r.length - 1 ? 'Staff ✅' : n >= Math.ceil(r.length / 2) ? 'Senior 🟡' : 'Gaps ❌');
        $('#cv-out').innerHTML = r.map((v) => `<div class="cv-row"><span class="${v.ok ? 'cv-ok' : 'cv-no'}">${v.ok ? '✓' : '✗'}</span><div>${v.m}<div class="cv-k">keywords: ${v.k.map((w) => v.hit.indexOf(w) >= 0 ? '<mark>' + c.esc(w) + '</mark>' : c.esc(w)).join(' ')}</div></div></div>`).join('')
          + (n < r.length ? c.details('Model answer', x.ans) : '');
        if (CA.hydrate) CA.hydrate($('#cv-out'));
      }
      $('#cv-q').addEventListener('change', cvPrompt);
      $('#cv-text').addEventListener('input', cvWords);
      $('#cv-check').addEventListener('click', cvCheck);
      $('#cv-clear').addEventListener('click', () => { $('#cv-text').value = ''; cvWords(); cvPrompt(); });
      $('#cv-sample').addEventListener('click', () => {
        const x = cvQ();
        $('#cv-text').value = 'I would ' + x.m[0].toLowerCase() + '. It should be scalable and highly available, so we add caching and replicas. ' + (x.m[2] ? 'Also ' + x.m[2].toLowerCase() + '.' : '');
        cvWords();
        cvCheck();
      });
      $('#cv-start').addEventListener('click', (e) => {
        if (cvTimer) { cvTimer(); cvTimer = null; e.target.textContent = '▶ Start 3-min timer'; return; }
        cvLeft = 180;
        setStat('cv-time', fmtT(cvLeft));
        e.target.textContent = '⏸ Stop timer';
        const id = ctx.interval(() => {
          cvLeft--;
          setStat('cv-time', fmtT(Math.max(0, cvLeft)));
          if (cvLeft <= 0) { cvTimer(); cvTimer = null; e.target.textContent = '▶ Start 3-min timer'; cvCheck(); }
        }, 1000);
        cvTimer = () => clearInterval(id);
      });
      $('#cv-q').value = 'Q' + (QS.findIndex((x) => x.a === 'collab') + 1);
      $('#ch-q').value = $('#cv-q').value;
      cvPrompt();
    },
  });
})();
