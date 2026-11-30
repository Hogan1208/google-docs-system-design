(function () {
  const { c, sim } = CA;
  const L = (id, t) => `<a href="#/${id}">${t || id}</a>`;

  const PROMPTS = [
    { key: 'docs', title: 'Design Google Docs', ask: 'Design a collaborative document editor like Google Docs: many people edit the same document at once, see each other\'s cursors, and never lose work.',
      numbers: '250 M DAU, ~15 M concurrent editors at peak, ~15 M op msgs/s after client batching, ~120 B/op → ~55 TB/day of op log before compaction, 1 M doc opens/s, ≤ 100 editors per doc, ack p99 &lt; 200 ms.',
      must: ['Per-path NFRs: 0 ms local echo, ack p99 < 200 ms, acked op never lost', 'Fleet vs per-doc numbers (15 M ops/s vs ~150 ops/s for the hottest doc)', 'Protocol with base_rev, client_id, client_seq; one op in flight', 'OT with a central sequencer (or CRDT with a justified reason)', 'Single owner per doc: lease + epoch + conditional commit on the head row', 'Op log + snapshots every 500 ops / 60 s idle; open = snapshot + tail', 'Gateways separate from session servers; fan-out for viewers'],
      deep: ['OT vs CRDT', 'Ownership & failover', 'Storage per stage', 'Multi-region'], links: ['operational-transformation', 'collab-server-scaling', 'storage-oplog-snapshots', 'database-at-every-stage'] },
    { key: 'offline', title: 'Design offline-first editing for Docs', ask: 'Users edit on planes and trains for hours, then reconnect. Design offline editing so nothing is lost and documents still converge.',
      numbers: 'Offline sessions up to days; pending queue can be thousands of ops; hot op log retained 30 days; doc snapshot ~100 KB typical, up to MBs for 1 M-char docs.',
      must: ['IndexedDB: snapshot + base_rev + pending queue with client_id/client_seq', 'Reconnect: open{last_rev}, missed ops, transform pending, idempotent re-send', 'Divergence limits and conflict copies', 'Access revoked / doc trashed while offline', 'Why OT vs CRDT matters more offline'],
      deep: ['Rebase algorithm', 'Limits & UX', 'Permissions on reconnect'], links: ['offline-editing-sync', 'crdts', 'operational-transformation'] },
    { key: 'history', title: 'Design version history & restore', ask: 'Design version history for Docs: see who changed what, name versions, restore any version — on documents with years of edits.',
      numbers: '55 TB/day raw ops; 30 days hot then compacted into history_chunks; snapshots every 500 ops; named versions in doc_revisions.',
      must: ['History = op log grouped by author × time', 'Render rev N = nearest snapshot + replay', 'Restore = new op, never rewrite the log', 'Compaction/tiering and coarser old history', 'Per-user undo with transformed inverses'],
      deep: ['Compaction', 'Restore semantics', 'Diffing big docs'], links: ['version-history-undo', 'storage-oplog-snapshots'] },
    { key: 'sharing', title: 'Design sharing & permissions for Docs', ask: 'Design sharing: owners, editors, commenters, viewers; groups and folders; link sharing; access changes must take effect on open sessions immediately.',
      numbers: 'Billions of docs, tens of billions of ACL tuples; checks on every open (1 M/s) and every op (15 M/s, mostly cached); revocation visible within ~1 s.',
      must: ['Zanzibar-style tuples with usersets and parent folders', 'New-enemy problem and zookies', 'Per-op enforcement via cached role + acl-changes invalidation', 'Link sharing tokens, domain restriction', 'Fail-static vs fail-closed when authz is down'],
      deep: ['Consistency of checks', 'Live revocation', 'ACL-aware search'], links: ['permissions-sharing', 'search-indexing'] },
    { key: 'comments', title: 'Design comments, suggestions & notifications', ask: 'Design comments anchored to text, suggestion mode, @mentions and notifications for Docs.',
      numbers: 'Thousands of comments in busy docs; notifications at millions/hour; email digests; anchors must survive concurrent edits.',
      must: ['Anchors = ranges transformed through ops', 'Suggestions as attributed ops; accept/reject as ops', 'Mentions → event stream → dedupe/digest, presence-aware', 'ACL check for mentioned user', 'Idempotent delivery'],
      deep: ['Anchor transforms', 'Suggestion mode in OT', 'Notification pipeline'], links: ['comments-suggestions-notifications', 'operational-transformation'] },
    { key: 'db', title: 'Evolve Docs storage from 1 user to 1 B', ask: 'Start with a single server and a "Save" button. Walk the database design through each stage to Google scale.',
      numbers: 'S0 ~2 saves/s; S1 ~1 K ops/s; S2 ~30 K op msgs/s (~110 GB/day); S3 64 Vitess shards; S4 Bigtable/Spanner; S5 multi-region with cells.',
      must: ['S0 whole-doc overwrite → last-writer-wins', 'S1 op log + conditional head_rev update', 'S2 partitions, batching, snapshots out, Redis for leases/presence', 'S3 shard by doc_id; user_docs by user_id', 'S4 Bigtable row key + CheckAndMutate head row; Spanner for metadata/ACL', 'S5 home region, async replica, residency'],
      deep: ['Shard keys', 'Online migration', 'Head row as fence'], links: ['database-at-every-stage', 'scaling-journey', 'multi-region-consistency'] },
  ];

  /* Phase plan for 45 min; scaled proportionally for 60. */
  const PHASES = [
    { key: 'scope', name: 'Requirements & scope', min: 5, say: 'Let\'s start. What would you like to clarify?', produce: ['In/out of scope stated, not asked', 'NFRs per path: local echo, ack p99, propagation, durability', 'Limits: ≤ 100 editors, 10 K viewers, 1.02 M chars'] },
    { key: 'est', name: 'Estimates', min: 4, say: 'What numbers will drive the design?', produce: ['~15 M op msgs/s fleet; ~150 ops/s hottest doc', '~55 TB/day op log; 1 M opens/s', 'One decision per number'] },
    { key: 'api', name: 'API & data model', min: 5, say: 'What does the client–server protocol look like? What do you store?', produce: ['open / op / ack / broadcast / resync with base_rev, client_seq', 'documents, doc_operations, snapshots, acl', 'Op-log row key and commit point'] },
    { key: 'hld', name: 'High-level design', min: 9, say: 'Walk me through the architecture — follow one keystroke.', produce: ['Client → gateway → doc owner → op log → broadcast', 'Snapshots, routing store, fan-out', 'Name the invariant: one sequencer per doc'] },
    { key: 'deep', name: 'Deep dives', min: 17, say: 'Let\'s go deeper. Where are the hard parts?', produce: ['Propose 2 dives: OT/CRDT and ownership/failover', 'Fencing with epochs and conditional commit', 'Storage per stage; multi-region if time'] },
    { key: 'wrap', name: 'Wrap-up: risks & evolution', min: 5, say: 'A few minutes left. What would you do next?', produce: ['Top 3 risks with detection', 'What changes at 10× / multi-region', '60-second summary'] },
  ];

  const CURVEBALLS = [
    { key: 'viewers', text: '"10 K people just opened the same doc — an all-hands agenda. What happens?"', cat: ['scaling', 'deep'],
      strong: '<p>Separate editors from viewers. Cap editors at ~100; everyone else joins read-only. Fan-out maths: 100 editors × 1.5 ops/s = 150 ops/s × 10 K viewers = <b>1.5 M deliveries/s</b> — not the owner\'s job. The owner publishes each op (or 100–200 ms batches) once to a <b>fan-out tier</b>; relays (~1 K viewers each) push via gateways. Joins come from the recent-snapshot cache plus a short tail, not the owner. Presence: show editors\' cursors, a viewer count. Shed viewer presence first under load.</p>' },
    { key: 'region', text: '"The doc\'s home region just went down. Walk me through the next five minutes."', cat: ['failure', 'deep'],
      strong: '<p>Op log is quorum-written across 3 zones in-region, async-replicated to a paired region (RPO ≈ seconds). Detection → automated proposal → human confirm (avoid flapping). Spanner <code>doc_routes</code> reassigns docs to the paired region with <b>epoch+1</b>; new owners load snapshot + replicated tail; clients reconnect with <code>last_rev</code> and re-send unacked ops (idempotent by client_seq). Ops acked but not yet replicated may be lost — that\'s the stated RPO; offer synchronous cross-region commit (+60–100 ms) to customers who need RPO 0. Paired region needs headroom; shed viewers and new opens first.</p>' },
    { key: 'legal', text: '"Legal puts a hold on a set of docs: no edit may ever be deleted, including history. How does the design change?"', cat: ['tradeoffs', 'ops'],
      strong: '<p>Legal hold is a retention override, not an edit freeze. Mark docs with a <code>legal_hold</code> flag (in documents and as a policy in the compaction/purge jobs). Effects: compaction must not coarsen or drop history for held docs (keep raw ops or a lossless archive); trash purge, user "delete forever" and version-history pruning are blocked; backups retained; audit log of access. Edits continue normally. Export for eDiscovery comes from the op log at specific revs. Cost: held docs keep full history — track it per org.</p>' },
    { key: 'bigdoc', text: '"A customer has a 1 M-character document and says opening and typing are slow."', cat: ['scaling', 'deep'],
      strong: '<p>Measure first: snapshot size, tail length, parse/layout time, per-op apply cost. Server: hold the model in a <b>rope/piece table</b> (O(log n) apply), snapshot by bytes so the tail stays short, chunked snapshots. Client: viewport-first load, virtualised rendering, lazy images. OT cost depends on concurrency, not doc size. Enforce the 1.02 M-char limit with a friendly error; suggest splitting.</p>' },
    { key: 'gc', text: '"The doc owner freezes for 15 seconds in a GC pause, then wakes up. What happens to its writes?"', cat: ['failure', 'deep'],
      strong: '<p>Lease TTL is 10 s, renewed every 3 s, so after 10 s another server takes over with <b>epoch+1</b> and starts committing. When the old owner wakes, its commit is a CheckAndMutate on the <code>{doc_id}#head</code> row requiring <code>owner_epoch = old</code> — it fails. The old owner discovers it\'s deposed, drops the doc and closes its sockets; clients reconnect to the new owner and re-send unacked ops (deduped by client_seq). No fork, no lost acked ops. The lease is routing; the conditional commit is correctness.</p>' },
    { key: 'hot', text: '"Bigtable reports one hot tablet that\'s throttling writes. Is your row key wrong?"', cat: ['scaling', 'deep'],
      strong: '<p>Row key <code>{doc_id}#{rev:020d}</code> spreads docs randomly, so one hot tablet means one (or a few) very hot docs, or sequential doc IDs. Check: are doc IDs random? If a single doc is hot, it\'s bounded (~150 ops/s) — client batching and group commit cut writes; Bigtable will split the tablet by load. If IDs are sequential, that\'s a bug: hash-prefix or use random IDs. Also check compaction jobs scanning hot ranges.</p>' },
    { key: 'revoke', text: '"An admin revokes a user\'s access while they\'re actively typing. What do they see within one second?"', cat: ['deep', 'tradeoffs'],
      strong: '<p>ACL write emits to <code>acl-changes</code>; the doc owner invalidates its cached role for that user; the next op is rejected with <code>PERMISSION_DENIED</code> and the owner pushes a role change — the client goes read-only (or closes if view access is gone). Belt and braces: role cache has a short TTL. Unsent typing: show "access changed"; offer a private copy only if org policy allows. New-enemy: content added after revocation is never sent to them.</p>' },
    { key: 'offline3', text: '"A user was offline for three days with 4,000 pending ops; the doc got 50,000 ops meanwhile."', cat: ['deep', 'failure'],
      strong: '<p>Still within the 30-day hot horizon, so missed ops exist. But 4 K × 50 K transforms is heavy: do the rebase on the client (or a worker), not the owner\'s hot path — fetch a fresh snapshot, transform the pending ops against the composed missed ops (compose first to shrink), then send as a batch. If intent can\'t be preserved (paragraph deleted and rewritten), create a conflict copy with a banner. Never silently drop. Telemetry on how often it happens.</p>' },
    { key: 'poison', text: '"Every collab server that loads one particular doc crashes."', cat: ['failure', 'ops'],
      strong: '<p>Poison op: the crash follows the doc across failovers. Detect: same doc_id in N crash reports in minutes. Mitigate: quarantine in <code>doc_routes</code> — read-only from last good snapshot — so it stops killing servers. Fix: replay snapshot + ops in a sandbox to find the op; patch apply/transform or skip it with an audit record. Prevent: validate ops at the gateway, fuzz apply/transform, cells to bound blast radius.</p>' },
    { key: 'storm', text: '"After a gateway deploy, 2 M clients reconnect at once and session servers are melting."', cat: ['failure', 'scaling'],
      strong: '<p>Drains should send jittered reconnect hints; clients use full-jitter backoff. Now: admission-control handshakes at gateways (token bucket), TLS session resumption, and make resync cheap — clients send <code>last_rev</code>, owners have docs in memory, so it\'s a short tail not a full open. Shed presence and viewers first. Afterwards: deploy gateways in smaller waves per cell; alert on resync rate.</p>' },
    { key: 'eu', text: '"A large EU customer requires all their document data to stay in the EU."', cat: ['tradeoffs', 'ops'],
      strong: '<p>Set <code>home_region</code> by org policy; owners only in EU; async replica in a second EU region. Spanner placement pins metadata/ACL rows. Enumerate derived copies: snapshots, history chunks, blobs, search index shards, caches, backups, exports, notification payloads, logs with content. Non-EU edges may terminate TLS but not persist. Trade-off: EU-only failover pair, latency for non-EU collaborators.</p>' },
    { key: 'cost', text: '"Finance wants a 30% infrastructure cost cut next quarter. What do you change?"', cat: ['tradeoffs', 'scaling'],
      strong: '<p>Attribute cost first. Biggest: op-log storage (55 TB/day ×3), gateways, session servers, open bandwidth. Levers: client batching (3× fewer messages), group commit, faster compaction/tiering of history (~10× hot storage), snapshot cache hit rate, presence coalescing, right-sizing failover headroom. Don\'t cut: multi-zone durability for acked ops. Ship each lever behind a flag with SLO guardrails.</p>' },
    { key: 'crdt', text: '"Your PM read a blog post and wants to switch to CRDTs. Convince them — either way."', cat: ['tradeoffs', 'comms'],
      strong: '<p>Ask what problem they want solved. If it\'s offline-first or peer-to-peer, CRDTs help. Our model is server-authoritative with per-op ACLs and a central owner, where OT is simpler and lighter: no tombstones, no per-character IDs (memory 2–10×), compact history. A migration would touch every client, the op format and storage. Proposal: prototype Yjs for a new offline-heavy surface, measure memory and load time on our biggest docs, decide with data.</p>' },
    { key: 'e2e', text: '"Security asks for end-to-end encryption: the server must never see document text."', cat: ['tradeoffs', 'deep'],
      strong: '<p>The server can no longer transform ops, build snapshots, index for search, render exports or check content policy. So: a CRDT (clients merge), server is an encrypted relay + store of ordered ciphertext; snapshots produced by clients; search only on-device; key management with per-doc keys wrapped per member, rotated on revocation. Big product trade-offs — offer as an opt-in mode for high-sensitivity docs, not the default.</p>' },
    { key: 'kafka', text: '"The change-stream cluster (Kafka/Pub/Sub) is down. What still works?"', cat: ['failure', 'hld'],
      strong: '<p>Editing must not depend on it: keystroke → owner → op-log commit → broadcast via gateways is synchronous and Kafka-free. Degrades: search indexing lag, notifications, user_docs listing updates, thumbnails, analytics. Use an outbox / the op log itself as the source; consumers resume from offsets/revs when it recovers. Watch for a thundering-herd replay; rate-limit consumers.</p>' },
    { key: 'snap', text: '"A bad release wrote corrupted snapshots for two hours."', cat: ['failure', 'ops'],
      strong: '<p>Snapshots are derived; the op log is truth. Tag snapshots with writer version; mark the bad ones invalid; rebuild by replaying from the previous good snapshot; verify checksums; purge caches; force resync for clients that opened from bad snapshots (from open logs). Prevent: snapshot checksum = replay checksum verification in canary; staged rollout by cell.</p>' },
  ];

  const RUBRIC = [
    { key: 'scope', name: 'Scoping & requirements', w: 8, items: [
      ['Stated in/out of scope within ~5 minutes (assumed, didn\'t interrogate)', 'requirements-estimation'],
      ['NFRs per path: local echo, ack p99, propagation, "acked op never lost"', 'requirements-estimation'],
      ['Stated limits: ≤ 100 editors, viewers, 1.02 M chars', 'rich-text-large-docs'],
    ] },
    { key: 'est', name: 'Estimation', w: 8, items: [
      ['Fleet number (~15 M op msgs/s) and per-doc number (~150 ops/s)', 'requirements-estimation'],
      ['Op-log growth (~55 TB/day) → snapshots, compaction, tiering', 'storage-oplog-snapshots'],
      ['Derived a design decision from a number', 'requirements-estimation'],
    ] },
    { key: 'api', name: 'Protocol & data model', w: 8, items: [
      ['Ops carry base_rev, client_id, client_seq (idempotent, one in flight)', 'api-data-model'],
      ['Op-log schema with a commit point (head row / conditional update)', 'database-at-every-stage'],
      ['Two shard keys: doc_id for docs, user_id for listings', 'database-at-every-stage'],
    ] },
    { key: 'hld', name: 'High-level design', w: 12, items: [
      ['Followed one keystroke end to end', 'high-level-architecture'],
      ['Gateways separate from session servers; routing store', 'collab-server-scaling'],
      ['Async work off the hot path (search, notifications via change stream)', 'high-level-architecture'],
    ] },
    { key: 'deep', name: 'Deep-dive depth', w: 16, items: [
      ['Proposed the deep dives yourself', 'deep-dive-interviews', true],
      ['OT vs CRDT with a justified choice and its costs', 'operational-transformation'],
      ['Single owner + lease + epoch + conditional commit (fencing)', 'collab-server-scaling'],
      ['Went two levels deeper under pushback with mechanisms', 'staff-hard-questions'],
    ] },
    { key: 'tradeoffs', name: 'Trade-offs', w: 12, items: [
      ['Compared ≥ 2 options with when you\'d pick each', 'crdts'],
      ['Database choice per stage, with what breaks next', 'database-at-every-stage'],
      ['Discussed cost explicitly', 'staff-hard-questions', true],
    ] },
    { key: 'failure', name: 'Failure modes', w: 12, items: [
      ['Owner crash / GC pause with recovery and no forks', 'collab-server-scaling'],
      ['Overload: shedding order, reconnect storms, backpressure', 'reliability-observability'],
      ['Region loss with stated RPO/RTO', 'multi-region-consistency'],
    ] },
    { key: 'scaling', name: 'Scaling', w: 8, items: [
      ['10 K viewers via a fan-out tier', 'realtime-sync-presence'],
      ['Large docs (1 M chars) and hot tablets', 'rich-text-large-docs'],
      ['Multi-region home region + residency', 'multi-region-consistency'],
    ] },
    { key: 'ops', name: 'Operability & rollout', w: 8, items: [
      ['SLIs/SLOs (ack p99, durability, divergence) and alerts', 'reliability-observability'],
      ['Safe rollout of transform/storage changes (version per doc, shadow, cells)', 'staff-hard-questions', true],
      ['Team/ownership boundaries or migration plan', 'real-world-architectures', true],
    ] },
    { key: 'comms', name: 'Communication & leadership', w: 8, items: [
      ['Stated a time plan and stayed roughly on it', 'mock-interview-simulator'],
      ['Checked in at transitions', 'mock-interview-simulator'],
      ['Handled curveballs calmly as failure/capacity analysis', 'deep-dive-interviews'],
      ['Closed with a crisp summary of risks and next steps', 'mock-interview-simulator'],
    ] },
  ];

  const NOTES_KEY = 'gdocs-sd-mock-notes';
  const HIST_KEY = 'gdocs-sd-mock-history';
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } };
  const mmss = (s) => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  function rubricScore(checked) {
    let total = 0;
    const per = {};
    RUBRIC.forEach((cat) => {
      const got = cat.items.filter((_, i) => checked[cat.key + ':' + i]).length;
      per[cat.key] = got / cat.items.length;
      total += cat.w * per[cat.key];
    });
    const ss = [];
    RUBRIC.forEach((cat) => cat.items.forEach((it, i) => { if (it[2]) ss.push(!!checked[cat.key + ':' + i]); }));
    const ssHit = ss.filter(Boolean).length;
    const score = Math.round(total);
    let level;
    if (score >= 85 && ssHit >= 3) level = 'Senior Staff signals';
    else if (score >= 70) level = 'Staff';
    else if (score >= 50) level = 'Senior';
    else level = 'Below senior bar';
    return { score, per, level, ssHit, ssTotal: ss.length };
  }

  const QUIZ = [
    { q: 'At minute 10 of a 45-minute interview you should have finished…', options: ['The high-level diagram', 'Scope and the numbers that drive the design', 'Both deep dives', 'The API'], answer: 1, explain: 'Scope by ~5, numbers by ~9–10; diagram done by ~23; deep dives from there.' },
    { q: '"10 K people open the same doc." The first thing to say is…', options: ['Add more owners for the doc', 'Separate editors (≤ 100) from viewers, and do the fan-out maths: 150 ops/s × 10 K = 1.5 M deliveries/s', 'Switch to CRDTs', 'Put the doc in a CDN'], answer: 1, explain: 'Bound the problem, quantify, then introduce a fan-out tier.' },
    { q: 'An owner wakes from a 15 s GC pause (lease TTL 10 s). What stops its stale write?', options: ['It checks the clock', 'CheckAndMutate on the head row requiring its old epoch fails', 'Clients refuse it', 'Nothing'], answer: 1, explain: 'Fencing at the storage commit point.' },
    { q: 'Region loss with async replication: honest RPO statement?', options: ['Zero', 'A few seconds of acked ops may be lost; sync cross-region commit (+60–100 ms) is an opt-in', 'Hours', 'Undefined'], answer: 1, explain: 'Async replication lag is the RPO.' },
    { q: 'A legal hold means…', options: ['Freeze all edits', 'Retention override: no compaction loss, no purge, audit — edits continue', 'Delete history', 'Move the doc to another region'], answer: 1, explain: 'Legal hold preserves, it doesn\'t freeze.' },
    { q: 'Curveballs are best answered as…', options: ['A new design from scratch', 'Failure-mode or capacity analysis: what works, what degrades, detection, mitigation, trade-off', 'A request to skip', 'A promise to look it up'], answer: 1, explain: 'The interviewer is probing robustness, not restarting the interview.' },
    { q: 'Which rubric category usually carries the most weight at staff level?', options: ['Scoping', 'Deep-dive depth', 'Estimation', 'Communication'], answer: 1, explain: 'Depth, trade-offs and failure modes carry the most weight.' },
    { q: 'You\'re 6 minutes over on the high-level design. Best move?', options: ['Keep going until done', 'Say so, summarise in a sentence, propose the deep dives', 'Skip to wrap-up', 'Ask the interviewer what to do'], answer: 1, explain: 'Own the clock: signpost and move to where the signal is.' },
  ];

  CA.register({
    id: 'mock-interview-simulator',
    section: 'interview',
    order: 240,
    title: 'Timed Mock Interview Simulator',
    level: 'Expert',
    minutes: 75,
    labs: 3,
    tags: ['interview', 'mock', 'timer', 'rubric', 'curveballs', 'staff', 'calibration'],
    summary: 'A timed 45/60-minute "Design Google Docs" mock with 6 prompts, phase timers, ' + CURVEBALLS.length + ' random curveballs (10 K viewers, region down, legal hold, 1 M-char doc…), autosaved notes, a weighted staff rubric with saved history, and a 60-second curveball drill.',
    render(root, ctx) {
      const savedNotes = lsGet(NOTES_KEY, '');
      root.innerHTML = `
<style>
.m-mock-interview-simulator .mk-grid { display: grid; grid-template-columns: 1.3fr 1fr; gap: 14px; }
@media (max-width: 900px) { .m-mock-interview-simulator .mk-grid { grid-template-columns: 1fr; } }
.m-mock-interview-simulator .mk-panel { border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px; background: var(--bg2); }
.m-mock-interview-simulator .mk-clock { font-family: var(--mono); font-size: 2.2em; font-weight: 800; letter-spacing: 0.04em; }
.m-mock-interview-simulator .mk-over { color: var(--bad); }
.m-mock-interview-simulator .mk-meter { height: 8px; border-radius: 4px; background: var(--panel2); overflow: hidden; margin: 6px 0; border: 1px solid var(--border); }
.m-mock-interview-simulator .mk-meter > div { height: 100%; background: var(--accent); width: 0; }
.m-mock-interview-simulator .mk-tl { display: flex; height: 22px; border-radius: 6px; overflow: hidden; border: 1px solid var(--border); margin: 8px 0 4px; position: relative; }
.m-mock-interview-simulator .mk-tl span { display: flex; align-items: center; justify-content: center; font-size: 0.7em; color: #e2e8f0; border-right: 1px solid var(--bg); white-space: nowrap; overflow: hidden; }
.m-mock-interview-simulator .mk-tl .mk-now { position: absolute; top: 0; bottom: 0; width: 2px; background: #fff; }
.m-mock-interview-simulator .mk-tl .mk-cbmark { position: absolute; top: -2px; font-size: 0.75em; transform: translateX(-50%); }
.m-mock-interview-simulator .mk-phases { list-style: none; padding: 0; margin: 8px 0; }
.m-mock-interview-simulator .mk-phases li { display: grid; grid-template-columns: 22px 1fr 110px; gap: 6px; padding: 4px 6px; border-radius: 6px; font-size: 0.9em; }
.m-mock-interview-simulator .mk-phases li.cur { background: #12203d; font-weight: 700; }
.m-mock-interview-simulator .mk-phases li.done { opacity: 0.6; }
.m-mock-interview-simulator .mk-cb { border: 1px solid var(--warn); border-radius: 10px; padding: 10px 12px; margin: 8px 0; background: #2a2108; }
.m-mock-interview-simulator .mk-say { font-style: italic; padding: 8px 10px; border-left: 3px solid var(--accent2); background: #1a1530; border-radius: 0 8px 8px 0; margin: 8px 0; }
.m-mock-interview-simulator textarea#mk-notes { width: 100%; min-height: 280px; font-family: var(--mono); font-size: 0.85em; box-sizing: border-box; background: var(--bg); color: inherit; border: 1px solid var(--border); border-radius: 8px; padding: 8px; }
.m-mock-interview-simulator .rb-cat { border: 1px solid var(--border); border-radius: 10px; padding: 8px 12px; margin: 8px 0; }
.m-mock-interview-simulator .rb-cat label { display: flex; gap: 8px; align-items: flex-start; margin: 4px 0; }
.m-mock-interview-simulator .rb-head { display: flex; justify-content: space-between; font-weight: 700; }
.m-mock-interview-simulator .rb-ss { font-size: 0.75em; color: var(--accent2); margin-left: 4px; }
.m-mock-interview-simulator .cd-big { font-size: 1.1em; font-weight: 700; margin: 8px 0; }
.m-mock-interview-simulator .rb-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 0 14px; }
@media (max-width: 900px) { .m-mock-interview-simulator .rb-cols { grid-template-columns: 1fr; } }
</style>
<p class="lead">Reading about interviews won't get you through one; practising under a clock will. This simulator gives you a Google Docs prompt, a phase plan and a running timer, and the interviewer interrupts with curveballs — "10 K people open the same doc", "the region is down", "legal hold", "1 M-character doc". Afterwards you score yourself on a weighted staff rubric, and your results are saved in this browser. Talk out loud, sketch on paper, type key decisions into the notes.</p>

<h2>How to run a mock</h2>
${c.steps([
  { title: 'Pick a prompt and a length', html: '45 minutes is the common slot; 60 gives room for a third deep dive. Start with <b>Design Google Docs</b>, then the variants.' },
  { title: 'Talk, don\'t type', html: 'Speak every decision out loud as if an interviewer were there. Notes are for numbers, schemas and the diagram — not prose.' },
  { title: 'Move phases yourself', html: 'Press <b>Next phase</b> when you hit the exit criteria. The phase bar turns amber then red when you overrun.' },
  { title: 'Answer curveballs before revealing', html: 'When a curveball lands, answer in ≤ 2 minutes, then reveal the strong response and compare.' },
  { title: 'Score honestly, then review', html: 'Tick only what you actually <i>said</i>. The rubric tells you which modules to revisit.' },
])}

<h2>Live Lab 1 — Timed mock interview</h2>
${c.lab('Mock interview simulator', 'Choose a prompt (or Random), 45 or 60 minutes, and how many curveballs. Press Start. Curveballs arrive at random times after the first third. Use the speed control to preview the flow quickly; use 1× for real practice. Notes autosave locally.', `
  <div class="controls">
    <label>Prompt <select id="mk-prompt"><option value="random">🎲 Random</option>${PROMPTS.map((p) => `<option value="${p.key}">${p.title}</option>`).join('')}</select></label>
    <label>Duration <select id="mk-dur"><option value="45" selected>45 min</option><option value="60">60 min</option></select></label>
    <label>Curveballs <select id="mk-cbn"><option value="0">0</option><option value="1">1</option><option value="2" selected>2</option><option value="3">3</option><option value="4">4</option></select></label>
    <label>Speed <select id="mk-speed"><option value="1" selected>1× (real)</option><option value="10">10×</option><option value="60">60×</option><option value="300">300× (demo)</option></select></label>
  </div>
  <div class="controls">
    <button class="btn btn-primary" id="mk-start">▶ Start</button>
    <button class="btn" id="mk-next" disabled>Next phase ⏭</button>
    <button class="btn btn-sm" id="mk-skip" disabled>+1 min</button>
    <button class="btn btn-sm" id="mk-cbnow" disabled>⚡ Curveball now</button>
    <button class="btn btn-sm btn-danger" id="mk-end" disabled>End interview</button>
    <button class="btn btn-sm" id="mk-reset">Reset</button>
  </div>
  <div class="mk-grid">
    <div>
      <div class="mk-panel" id="mk-promptcard"><p class="muted">Press Start to draw a prompt.</p></div>
      <div class="mk-panel" style="margin-top:12px">
        <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px">
          <div><div class="small muted">Time remaining</div><div class="mk-clock" id="mk-clock">45:00</div></div>
          <div style="text-align:right"><div class="small muted">Current phase</div><div id="mk-phase-name"><b>—</b></div><div class="mono small" id="mk-phase-time">0:00 / 0:00</div></div>
        </div>
        <div class="mk-tl" id="mk-tl"></div>
        <div class="mk-meter"><div id="mk-bar-phase"></div></div>
        <div id="mk-status" class="small" style="margin-top:6px"></div>
        <ul class="mk-phases" id="mk-phases"></ul>
      </div>
      <div class="mk-panel" style="margin-top:12px">
        <b>Interviewer</b>
        <div id="mk-say" class="mk-say">…</div>
        <div id="mk-produce"></div>
        <div id="mk-curveballs"></div>
      </div>
    </div>
    <div class="mk-panel">
      <div style="display:flex;justify-content:space-between;align-items:center"><b>Your notes</b><span class="small muted" id="mk-saved">${savedNotes ? 'restored from last session' : 'autosaves locally'}</span></div>
      <textarea id="mk-notes" placeholder="Scope, numbers, protocol, schema, components, deep-dive bullets…">${c.esc(savedNotes)}</textarea>
      <div class="controls" style="margin:6px 0 0"><button class="btn btn-sm" id="mk-tmpl">Insert phase template</button><button class="btn btn-sm" id="mk-clear">Clear notes</button></div>
    </div>
  </div>
  <div id="mk-summary"></div>
`)}

<h2>Live Lab 2 — Staff rubric self-assessment</h2>
${c.lab('Score yourself honestly', 'Tick only what you actually did out loud — not what you know. Categories are weighted the way staff panels usually weigh them: deep-dive depth, trade-offs and failure modes count most. Items marked <span class="rb-ss">◆ senior-staff signal</span> separate Staff from Senior Staff. <b>Save result</b> stores the score (with the last timed run) in localStorage key <code>gdocs-sd-mock-history</code>.', `
  <div class="rb-cols" id="rb-cats">${RUBRIC.map((cat) => `<div class="rb-cat"><div class="rb-head"><span>${cat.name}</span><span class="mono small">w ${cat.w} · <span id="rb-pct-${cat.key}">0%</span></span></div>${cat.items.map((it, i) => `<label><input type="checkbox" id="rb-${cat.key}-${i}" data-rb="${cat.key}:${i}"> <span>${it[0]}${it[2] ? '<span class="rb-ss">◆ senior-staff signal</span>' : ''}</span></label>`).join('')}</div>`).join('')}</div>
  ${c.stats([{ label: 'Score', value: '0', id: 'rb-score' }, { label: 'Level calibration', value: '—', id: 'rb-level' }, { label: 'Senior-staff signals', value: '0', id: 'rb-ss' }, { label: 'Saved attempts', value: '0', id: 'rb-n' }])}
  <canvas id="rb-chart" height="170" style="width:100%"></canvas>
  <div id="rb-recs"></div>
  <div class="controls"><button class="btn btn-primary" id="rb-save">Save result to history</button><button class="btn btn-sm" id="rb-clear">Clear checkboxes</button><button class="btn btn-sm" id="rb-hclear">Clear history</button></div>
  <canvas id="rb-trend" height="140" style="width:100%"></canvas>
  <div id="rb-hist"></div>
`)}

<h2>Live Lab 3 — 60-second curveball drill</h2>
${c.lab('Curveball drill', 'Interviewers test adaptability by changing the problem mid-stream. Draw a curveball and answer out loud before the 60-second countdown ends: what still works, what breaks, how you detect it, how you mitigate, the trade-off. Then reveal the strong response and grade yourself. Filter by category to target weak spots.', `
  <div class="controls">
    <label>Category <select id="cd-cat"><option value="">All</option><option value="failure">Failure</option><option value="scaling">Scaling</option><option value="tradeoffs">Trade-offs</option><option value="deep">Deep</option><option value="ops">Ops & compliance</option></select></label>
    <button class="btn btn-primary" id="cd-draw">Draw curveball</button>
    <button class="btn btn-sm" id="cd-reveal" disabled>Reveal strong response</button>
    <span class="pill" id="cd-timer">60s</span>
    <button class="btn btn-sm btn-primary" id="cd-yes" data-cd="1" disabled>Nailed it</button><button class="btn btn-sm" id="cd-no" data-cd="0" disabled>Partially / missed</button>
    <span class="small muted" id="cd-tally">0 drilled · 0 nailed</span>
  </div>
  <div id="cd-card"><p class="muted">No curveball yet.</p></div>
`)}

<h2>The curveball deck</h2>
<p>All ${CURVEBALLS.length} curveballs the simulator can throw, with what each one is really testing. Read them <i>after</i> you've tried a few runs.</p>
${c.table(['Curveball', 'What it tests'], CURVEBALLS.map((x) => [x.text, x.cat.join(', ')]))}

<h2>What senior vs. staff interviewers expect</h2>
${c.table(['Dimension', 'Senior', 'Staff', 'Senior Staff'], [
  ['Scoping', 'Asks good clarifying questions', 'States assumptions, sets NFRs per path (echo, ack, durability), sets the agenda', 'Spots the unstated requirement (offline, residency, legal hold) and the business risk'],
  ['Estimation', 'Computes ops/s and storage', 'Uses fleet vs per-doc numbers to justify one owner per doc and snapshots', 'Turns numbers into cost and capacity strategy (headroom, tiering)'],
  ['Design', 'Correct diagram', 'Invariant named (one sequencer per doc), sync vs async edges, ownership', 'Shapes the design for team boundaries and evolution S0 → S5'],
  ['Depth', 'Explains OT', 'Fencing with epochs, TP1, idempotent client_seq — two levels under pushback', 'Connects depth to systemic risk (poison ops, divergence detection, cells)'],
  ['Trade-offs', 'Lists pros/cons', 'Picks OT or CRDT, says when they\'d switch, quantifies', 'Weighs product, cost and org — and what not to build'],
  ['Failure modes', 'Mentions replicas', 'GC pause, region loss with RPO/RTO, reconnect storms', 'Designs degradation modes and blast-radius limits'],
  ['Communication', 'Responds', 'Drives, checks in, manages time', 'Makes the interviewer\'s job easy; disagrees gracefully'],
])}

<h2>Time management</h2>
${c.table(['Phase', '45 min', '60 min', 'Exit criterion (move on when…)'], PHASES.map((p) => [p.name, p.min + ' min', Math.round((p.min * 60) / 45) + ' min', p.produce[0]]))}
${c.callout('key', 'Checkpoints that save interviews', 'At <b>minute 10</b>: numbers done. At <b>minute 23</b>: diagram done, deep dives proposed. At <b>minute 40</b>: summarising. If you\'re behind, say so and cut: "In the interest of time I\'ll skip presence details and go to ownership and failover."')}

<h2>How to drive the interview</h2>
${c.dialogue([
  { who: 'i', text: 'Design Google Docs.' },
  { who: 'c', text: 'Plan: ~5 minutes scope, 4 on numbers, 5 on protocol and data, 9 on the architecture, then two deep dives — I\'d propose OT-vs-CRDT and collab-server ownership and failover — and a quick wrap-up. OK?' },
  { who: 'good', text: 'Sets the agenda, proposes deep dives early, invites redirection.' },
  { who: 'i', text: 'Sure, but I care more about storage than the algorithm.' },
  { who: 'c', text: 'Then I\'ll keep OT to two minutes and make the op log, snapshots and database per stage the first deep dive.' },
  { who: 'note', text: 'Adapting without fuss is itself a signal. Serve the interviewer\'s goal.' },
  { who: 'bad', text: '"Do we need comments? Suggestions? Images? Tables? Offline? Version history? Mobile?" — seven questions, no assumptions.' },
  { who: 'good', text: 'Better: "I\'ll assume real-time co-editing, presence, comments, history and sharing; offline and search are secondary; Sheets is out."' },
], 'Opening the interview')}

<h2>Where mock interviews go wrong</h2>
${c.scenario({
  title: 'The curveball derails the whole design',
  severity: 'high',
  context: 'At minute 30: "The home region just went down." The candidate starts redesigning for active-active multi-master editing.',
  symptoms: ['Panic redesign', 'Deep dive abandoned', 'No statement of what still works'],
  rootCause: 'Treating a failure probe as a new problem.',
  impact: 'Loses 10 minutes and signals brittleness.',
  solutions: [
    { name: 'Triage the blast radius', how: '"Op log is quorum across 3 zones, async to a paired region. Docs re-home with epoch+1; RPO is seconds; clients re-send unacked ops."', pros: ['Shows the design anticipated it'], cons: ['Needs a design that actually did'], when: 'Any "X is down" curveball.' },
  ],
  takeaway: 'Answer curveballs as failure analysis: what works, what degrades, how it recovers.',
})}
${c.scenario({
  title: 'You disagree with the interviewer',
  severity: 'medium',
  context: 'The interviewer insists a Redis lock is enough to guarantee one owner per doc.',
  symptoms: ['Temptation to argue', 'Or to cave and drop fencing'],
  rootCause: 'They may be testing whether you can hold a position respectfully.',
  impact: 'Caving loses depth; arguing loses collaboration.',
  solutions: [
    { name: 'Acknowledge, then give a concrete failure', how: '"The lock works normally. The failure is a 15 s GC pause: the lock expires, a new owner starts, the old one wakes and commits. A conditional commit on owner_epoch closes that. Happy to keep the lock for routing."', pros: ['Precise, respectful'], cons: [], when: 'Technical disagreement.' },
  ],
  takeaway: 'Disagree with a specific failure scenario and an offer that combines both views.',
})}
${c.scenario({
  title: 'Out of time before the deep dives',
  severity: 'high',
  context: 'At minute 35 the candidate is still drawing boxes for comments, search and thumbnails.',
  symptoms: ['No time check at minute 23', 'Every feature drawn at equal depth', 'No invariant named'],
  rootCause: 'Breadth-first without a plan; never prioritised the core write path.',
  impact: '"Couldn\'t get deep" — the most common staff no-hire.',
  solutions: [
    { name: 'Core path first, features as boxes', how: 'Draw the keystroke path in detail; comments/search/notifications are one box fed by the change stream.', pros: ['Leaves 15+ minutes for depth'], cons: ['Interviewer may ask about a feature — answer briefly'], when: 'Every time.' },
    { name: 'Use the simulator\'s phase bar', how: 'Practise until you hit the minute-23 checkpoint without looking.', pros: ['Builds the habit'], cons: [], when: 'Before the real interview.' },
  ],
  takeaway: 'Breadth is a box; depth is where the level is decided.',
})}

<h2>Hard follow-ups about practising</h2>
${c.details('"How many mocks before the real thing?"', '<p>Three to five full timed runs, with at least two curveballs each, plus the drill until you nail ~70% of curveballs. More valuable: one mock with a real person who pushes back.</p>')}
${c.details('"The rubric says Staff but I don\'t feel ready."', '<p>Self-scoring is generous. Re-score your notes the next day, and only tick an item if you can point to where in the notes you said it. Ask a peer to score you blind.</p>')}
${c.details('"What if the interviewer asks for something not on the prompt list?"', '<p>The same skeleton works: scope → numbers → protocol/data → keystroke path → two deep dives → risks. Docs-family variants (Sheets, Slides, Notion, Figma) reuse ~80% of this design; say what changes (cell dependencies, object trees, canvas ops).</p>')}

<h2>Check yourself</h2>
${c.quiz(QUIZ)}

${c.takeaways([
  'State a time plan in the first minute; check yourself at minutes 10, 23 and 40.',
  'Propose the deep dives yourself — OT/CRDT and ownership/failover are where Docs staff signal lives.',
  'Answer curveballs as failure or capacity analysis, with numbers.',
  'Score yourself on the weighted rubric; depth, trade-offs and failure modes carry the most weight.',
  'Track your history: you want three runs in a row at Staff before the real interview.',
])}
`;

      const $ = (s) => root.querySelector(s);
      const setStat = (id, v) => { const el = root.querySelector('#' + id + ' .stat-value'); if (el) el.textContent = v; };
      const PCOL = ['#38bdf8', '#818cf8', '#a78bfa', '#22c55e', '#f59e0b', '#f472b6'];

      /* ---------- notes ---------- */
      const notes = $('#mk-notes');
      notes.addEventListener('input', () => { lsSet(NOTES_KEY, notes.value); $('#mk-saved').textContent = 'saved ✓'; });
      $('#mk-tmpl').addEventListener('click', () => {
        const p = S.prompt ? S.prompt.title : 'Prompt';
        notes.value = (notes.value ? notes.value + '\n\n' : '') + ['# ' + p].concat(PHASES.map((ph) => '\n## ' + ph.name + '\n- ')).join('\n');
        lsSet(NOTES_KEY, notes.value);
        $('#mk-saved').textContent = 'saved ✓';
      });
      $('#mk-clear').addEventListener('click', () => { notes.value = ''; lsSet(NOTES_KEY, ''); $('#mk-saved').textContent = 'cleared'; });

      /* ---------- timer engine ---------- */
      const S = { running: false, started: false, ended: false, elapsed: 0, total: 2700, phases: [], idx: 0, phaseStart: 0, actual: [], curve: [], fired: [], prompt: null, rng: sim.rng((Date.now() % 100000) + 1) };
      function setButtons() {
        $('#mk-start').textContent = !S.started ? '▶ Start' : S.running ? '⏸ Pause' : '▶ Resume';
        $('#mk-start').disabled = S.ended;
        ['#mk-next', '#mk-skip', '#mk-cbnow', '#mk-end'].forEach((s) => { $(s).disabled = !S.started || S.ended; });
        ['#mk-prompt', '#mk-dur', '#mk-cbn'].forEach((s) => { $(s).disabled = S.started && !S.ended; });
      }
      function planPhases() { S.total = +$('#mk-dur').value * 60; S.phases = PHASES.map((p) => Object.assign({}, p, { target: (p.min / 45) * S.total })); }
      function begin() {
        planPhases();
        const pv = $('#mk-prompt').value;
        S.prompt = pv === 'random' ? PROMPTS[Math.floor(S.rng() * PROMPTS.length)] : PROMPTS.find((p) => p.key === pv);
        S.elapsed = 0; S.idx = 0; S.phaseStart = 0; S.actual = []; S.fired = []; S.ended = false;
        const n = +$('#mk-cbn').value;
        const pool = CURVEBALLS.map((x) => ({ x, r: S.rng() })).sort((a, b) => a.r - b.r).slice(0, n).map((o) => o.x);
        S.curve = pool.map((cb, i) => ({ cb, at: S.total * (0.33 + (0.57 * (i + S.rng() * 0.8)) / Math.max(1, n)), fired: false })).sort((a, b) => a.at - b.at);
        const P = S.prompt;
        $('#mk-promptcard').innerHTML = `<div class="small muted">Prompt</div><div class="cd-big">${P.title}</div><p>${P.ask}</p>
          ${c.details('Numbers to anchor on (open only if stuck)', `<p>${P.numbers}</p>`)}
          ${c.details('After the interview: what a strong answer covers', `<ul>${P.must.map((m) => `<li>${c.esc(m)}</li>`).join('')}</ul><p><b>Likely deep dives:</b> ${P.deep.join(' · ')}</p><p class="small">Review: ${P.links.map((l) => L(l)).join(' · ')}</p>`)}`;
        if (CA.hydrate) CA.hydrate($('#mk-promptcard'));
        $('#mk-curveballs').innerHTML = '';
        $('#mk-summary').innerHTML = '';
        S.started = true; S.running = true;
        showPhase(); setButtons(); draw();
      }
      function showPhase() {
        const ph = S.phases[S.idx];
        $('#mk-say').textContent = '"' + ph.say + '"';
        $('#mk-produce').innerHTML = `<div class="small"><b>Produce in this phase:</b><ul>${ph.produce.map((x) => `<li>${x}</li>`).join('')}</ul></div>`;
      }
      function nextPhase() {
        if (!S.started || S.ended) return;
        S.actual[S.idx] = S.elapsed - S.phaseStart;
        if (S.idx >= S.phases.length - 1) { end('phases'); return; }
        S.idx++;
        S.phaseStart = S.elapsed;
        showPhase(); draw();
      }
      function fire(item) {
        item.fired = true;
        S.fired.push({ cb: item.cb, t: S.elapsed });
        $('#mk-curveballs').insertAdjacentHTML('afterbegin', `<div class="mk-cb" data-cb="${item.cb.key}"><div class="small mono">⚡ curveball at ${mmss(S.elapsed)} · tests ${item.cb.cat.join(', ')}</div><b>Interviewer: ${item.cb.text}</b>${c.details('Reveal a strong response (answer out loud first)', item.cb.strong)}</div>`);
        if (CA.hydrate) CA.hydrate($('#mk-curveballs').firstElementChild);
      }
      function injectNow() {
        if (!S.started || S.ended) return;
        const pending = S.curve.find((x) => !x.fired);
        if (pending) { pending.at = S.elapsed; fire(pending); draw(); return; }
        const used = new Set(S.fired.map((f) => f.cb.key));
        const avail = CURVEBALLS.filter((x) => !used.has(x.key));
        if (avail.length) { const it = { cb: avail[Math.floor(S.rng() * avail.length)], at: S.elapsed, fired: false }; S.curve.push(it); fire(it); draw(); }
      }
      function advance(sec) {
        if (!S.started || S.ended) return;
        S.elapsed += sec;
        S.curve.forEach((x) => { if (!x.fired && S.elapsed >= x.at) fire(x); });
        if (S.elapsed >= S.total) { S.elapsed = S.total; end('time'); return; }
        draw();
      }
      function end(reason) {
        if (S.ended) return;
        if (S.actual[S.idx] == null) S.actual[S.idx] = S.elapsed - S.phaseStart;
        S.ended = true; S.running = false;
        draw(); setButtons();
        const rows = S.phases.map((p, i) => {
          const a = S.actual[i];
          const diff = a == null ? null : a - p.target;
          return [p.name, mmss(p.target), a == null ? '<span class="muted">not reached</span>' : mmss(a), diff == null ? '—' : diff > 60 ? `<span class="bad">+${mmss(diff)} over</span>` : diff < -120 ? `<span class="warn">−${mmss(-diff)} (rushed?)</span>` : '<span class="good">on target</span>'];
        });
        const reached = S.actual.filter((a) => a != null).length;
        $('#mk-summary').innerHTML = `${c.callout(reason === 'time' ? 'warn' : 'info', reason === 'time' ? '⏰ Time is up' : 'Interview ended', `You used ${mmss(S.elapsed)} of ${mmss(S.total)} and reached ${reached}/${S.phases.length} phases; ${S.fired.length} curveball(s) were thrown. Now score yourself in <b>Live Lab 2</b>.`)}
          ${c.table(['Phase', 'Target', 'Actual', 'Verdict'], rows)}
          ${reached < S.phases.length ? c.callout('tip', 'You ran out of time', 'Usually too long on scope or the diagram. Check yourself at minutes 10 and 23.') : ''}`;
        S.lastResult = { prompt: S.prompt.title, dur: S.total / 60, reached, curveballs: S.fired.length };
      }
      function draw() {
        $('#mk-clock').textContent = mmss(S.total - S.elapsed);
        const phs = S.phases.length ? S.phases : PHASES.map((p) => Object.assign({}, p, { target: (p.min / 45) * S.total }));
        $('#mk-tl').innerHTML = phs.map((p, i) => `<span style="width:${(p.target / S.total) * 100}%;background:${PCOL[i]}${i === S.idx && S.started ? '' : '99'}">${p.key}</span>`).join('')
          + `<div class="mk-now" style="left:${Math.min(100, (S.elapsed / S.total) * 100)}%"></div>`
          + S.curve.map((x) => `<div class="mk-cbmark" style="left:${(x.at / S.total) * 100}%">${x.fired ? '⚡' : ''}</div>`).join('');
        if (!S.phases.length) return;
        const ph = S.phases[S.idx];
        const pe = S.elapsed - S.phaseStart;
        const over = pe > ph.target;
        $('#mk-phase-name').innerHTML = `<b>${S.idx + 1}. ${ph.name}</b>`;
        $('#mk-phase-time').textContent = mmss(pe) + ' / ' + mmss(ph.target);
        $('#mk-phase-time').classList.toggle('mk-over', over);
        const bar = $('#mk-bar-phase');
        bar.style.width = Math.min(100, (pe / ph.target) * 100) + '%';
        bar.style.background = over ? 'var(--bad)' : pe > ph.target * 0.8 ? 'var(--warn)' : '';
        let cum = 0, expected = S.phases.length - 1;
        for (let i = 0; i < S.phases.length; i++) { cum += S.phases[i].target; if (S.elapsed < cum) { expected = i; break; } }
        const st = $('#mk-status');
        if (S.ended) st.innerHTML = '<span class="muted">Interview over.</span>';
        else if (over) st.innerHTML = `<span class="bad">⚠ Over by ${mmss(pe - ph.target)}. Say: "In the interest of time, let me move on to ${S.phases[Math.min(S.idx + 1, S.phases.length - 1)].name.toLowerCase()}."</span>`;
        else if (expected > S.idx) st.innerHTML = `<span class="warn">Behind schedule: by the clock you should be in "${S.phases[expected].name}".</span>`;
        else st.innerHTML = '<span class="good">On schedule.</span>';
        $('#mk-phases').innerHTML = S.phases.map((p, i) => `<li class="${i < S.idx ? 'done' : i === S.idx ? 'cur' : ''}"><span>${i < S.idx ? '✓' : i === S.idx ? '▶' : '·'}</span><span>${p.name}</span><span class="mono">${i < S.idx ? mmss(S.actual[i]) + ' / ' : ''}${mmss(p.target)}</span></li>`).join('');
      }
      function reset() {
        Object.assign(S, { running: false, started: false, ended: false, elapsed: 0, idx: 0, phaseStart: 0, actual: [], curve: [], fired: [], phases: [], prompt: null, lastResult: S.lastResult });
        S.total = +$('#mk-dur').value * 60;
        $('#mk-promptcard').innerHTML = '<p class="muted">Press Start to draw a prompt.</p>';
        $('#mk-curveballs').innerHTML = '';
        $('#mk-summary').innerHTML = '';
        $('#mk-say').textContent = '…';
        $('#mk-produce').innerHTML = '';
        $('#mk-phases').innerHTML = '';
        $('#mk-phase-name').innerHTML = '<b>—</b>';
        $('#mk-phase-time').textContent = '0:00 / 0:00';
        $('#mk-status').innerHTML = '';
        $('#mk-bar-phase').style.width = '0%';
        draw(); setButtons();
      }
      $('#mk-start').addEventListener('click', () => {
        if (!S.started) begin();
        else if (!S.ended) { S.running = !S.running; setButtons(); }
      });
      $('#mk-next').addEventListener('click', nextPhase);
      $('#mk-skip').addEventListener('click', () => advance(60));
      $('#mk-cbnow').addEventListener('click', injectNow);
      $('#mk-end').addEventListener('click', () => end('manual'));
      $('#mk-reset').addEventListener('click', reset);
      $('#mk-dur').addEventListener('change', () => { if (!S.started) { S.total = +$('#mk-dur').value * 60; draw(); } });
      ctx.interval(() => { if (S.running && !S.ended) advance(0.25 * +$('#mk-speed').value); }, 250);
      reset();

      /* ---------- rubric + history ---------- */
      const HIST = () => { try { return JSON.parse(lsGet(HIST_KEY, '[]')) || []; } catch (e) { return []; } };
      function checkedMap() {
        const m = {};
        root.querySelectorAll('[data-rb]').forEach((b) => { if (b.checked) m[b.dataset.rb] = true; });
        return m;
      }
      function rbUpdate() {
        const chk = checkedMap();
        const r = rubricScore(chk);
        setStat('rb-score', r.score + ' / 100');
        setStat('rb-level', r.level);
        setStat('rb-ss', r.ssHit + ' / ' + r.ssTotal);
        RUBRIC.forEach((cat) => { $('#rb-pct-' + cat.key).textContent = Math.round(r.per[cat.key] * 100) + '%'; });
        sim.barChart($('#rb-chart'), { labels: RUBRIC.map((x) => x.key), values: RUBRIC.map((x) => Math.round(r.per[x.key] * 100)), yMax: 100, colors: RUBRIC.map((x) => (r.per[x.key] >= 0.67 ? '#22c55e' : r.per[x.key] >= 0.34 ? '#eab308' : '#ef4444')), fmt: (v) => Math.round(v) + '%' });
        const miss = {};
        RUBRIC.forEach((cat) => cat.items.forEach((it, i) => {
          if (!chk[cat.key + ':' + i]) { miss[it[1]] = miss[it[1]] || { w: 0, why: [] }; miss[it[1]].w += cat.w / cat.items.length; miss[it[1]].why.push(it[0]); }
        }));
        const recs = Object.entries(miss).sort((a, b) => b[1].w - a[1].w).slice(0, 6);
        $('#rb-recs').innerHTML = recs.length ? `<h3>Recommended review (highest weight first)</h3>${c.table(['Module', 'Points lost', 'Because you missed'], recs.map(([m, v]) => [L(m), v.w.toFixed(1), v.why.join('; ')]))}` : c.callout('tip', 'Full marks', 'Every item ticked. Would the interviewer agree? Try a harder prompt with 4 curveballs.');
        return r;
      }
      function histRender() {
        const h = HIST();
        setStat('rb-n', h.length);
        $('#rb-hist').innerHTML = h.length ? `<h3>Your history</h3>${c.table(['When', 'Prompt', 'Duration', 'Phases', 'Curveballs', 'Score', 'Level'], h.slice().reverse().map((x) => [x.when, c.esc(x.prompt), x.dur ? x.dur + ' min' : '—', x.reached != null ? x.reached + '/' + PHASES.length : '—', String(x.curveballs != null ? x.curveballs : '—'), String(x.score), x.level]))}` : '<p class="small muted">No saved attempts yet.</p>';
        const data = h.map((x) => x.score);
        const n = Math.max(2, data.length);
        sim.lineChart($('#rb-trend'), { series: [{ name: 'score', color: '#38bdf8', data: data.length ? data : [0] }, { name: 'staff bar (70)', color: '#22c55e', data: Array(n).fill(70) }], yMax: 100, yLabel: 'score', xLabel: 'attempt' });
      }
      root.querySelectorAll('[data-rb]').forEach((b) => b.addEventListener('change', rbUpdate));
      $('#rb-clear').addEventListener('click', () => { root.querySelectorAll('[data-rb]').forEach((b) => { b.checked = false; }); rbUpdate(); });
      $('#rb-save').addEventListener('click', () => {
        const r = rbUpdate();
        const lr = S.lastResult || {};
        const h = HIST();
        h.push({ when: new Date().toISOString().slice(0, 16).replace('T', ' '), prompt: lr.prompt || (S.prompt ? S.prompt.title : '(no timed run)'), dur: lr.dur, reached: lr.reached, curveballs: lr.curveballs, score: r.score, level: r.level });
        lsSet(HIST_KEY, JSON.stringify(h.slice(-30)));
        histRender();
      });
      $('#rb-hclear').addEventListener('click', () => { lsSet(HIST_KEY, '[]'); histRender(); });
      rbUpdate();
      histRender();

      /* ---------- curveball drill ---------- */
      const D = { cur: null, left: 0, n: 0, nailed: 0, revealed: false, last: '' };
      const drillRng = sim.rng(2424);
      function tally() { $('#cd-tally').textContent = D.n + ' drilled · ' + D.nailed + ' nailed'; }
      function draw2() {
        const cat = $('#cd-cat').value;
        const pool = CURVEBALLS.filter((x) => !cat || x.cat.indexOf(cat) >= 0);
        let k, tries = 0;
        do { k = pool[Math.floor(drillRng() * pool.length)]; tries++; } while (k.key === D.last && pool.length > 1 && tries < 20);
        D.last = k.key;
        D.cur = k; D.left = 60; D.revealed = false;
        $('#cd-card').innerHTML = `<div class="mk-cb"><div class="small mono">tests ${k.cat.join(', ')}</div><b>Interviewer: ${k.text}</b><p class="small muted">Answer out loud now: what still works, what breaks, how you detect it, how you mitigate, the trade-off.</p></div>`;
        $('#cd-reveal').disabled = false;
        root.querySelectorAll('[data-cd]').forEach((x) => { x.disabled = true; });
        $('#cd-timer').textContent = '60s';
      }
      function reveal2() {
        if (!D.cur || D.revealed) return;
        D.revealed = true;
        $('#cd-reveal').disabled = true;
        $('#cd-card').insertAdjacentHTML('beforeend', `<div class="mk-panel"><b>Strong response</b>${D.cur.strong}<p class="small muted">Did you hit the main points? Grade yourself with the buttons above.</p></div>`);
        root.querySelectorAll('[data-cd]').forEach((x) => { x.disabled = false; });
      }
      root.querySelectorAll('[data-cd]').forEach((b) => b.addEventListener('click', () => {
        D.n++; if (b.dataset.cd === '1') D.nailed++;
        tally();
        root.querySelectorAll('[data-cd]').forEach((x) => { x.disabled = true; });
      }));
      $('#cd-draw').addEventListener('click', draw2);
      $('#cd-reveal').addEventListener('click', reveal2);
      ctx.interval(() => {
        if (D.cur && !D.revealed && D.left > 0) {
          D.left--;
          $('#cd-timer').textContent = D.left + 's';
          if (D.left === 0) reveal2();
        }
      }, 1000);
    },
  });
})();
