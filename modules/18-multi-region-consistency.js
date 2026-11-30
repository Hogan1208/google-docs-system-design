/* Module 18 — Multi-Region & Consistency: home regions, edge gateways, Spanner/TrueTime, op-log replication, failover, residency */
(function () {
  const { c, sim } = CA;

  /* ------------------------------------------------------------------ */
  /* Geography + latency model (shared by the labs)                       */
  /* ------------------------------------------------------------------ */
  const REGIONS = [
    { id: 'us-west1', name: 'Oregon', lon: -121.2, lat: 45.6, j: 'US', pair: 'us-east1' },
    { id: 'us-east1', name: 'S. Carolina', lon: -80.0, lat: 33.2, j: 'US', pair: 'us-west1' },
    { id: 'sa-east1', name: 'São Paulo', lon: -46.6, lat: -23.5, j: 'BR', pair: 'us-east1' },
    { id: 'eu-west2', name: 'London', lon: -0.1, lat: 51.5, j: 'UK', pair: 'eu-west1' },
    { id: 'eu-west1', name: 'Belgium', lon: 3.8, lat: 50.4, j: 'EU', pair: 'eu-west3' },
    { id: 'eu-west3', name: 'Frankfurt', lon: 8.7, lat: 50.1, j: 'EU', pair: 'eu-west1' },
    { id: 'asia-south1', name: 'Mumbai', lon: 72.9, lat: 19.1, j: 'IN', pair: 'asia-south2' },
    { id: 'asia-south2', name: 'Delhi', lon: 77.2, lat: 28.6, j: 'IN', pair: 'asia-south1' },
    { id: 'asia-se1', name: 'Singapore', lon: 103.8, lat: 1.35, j: 'SG', pair: 'asia-ne1' },
    { id: 'asia-ne1', name: 'Tokyo', lon: 139.7, lat: 35.7, j: 'JP', pair: 'asia-se1' },
    { id: 'au-se1', name: 'Sydney', lon: 151.2, lat: -33.9, j: 'AU', pair: 'asia-se1' },
  ];
  const RB = {};
  REGIONS.forEach((r) => (RB[r.id] = r));
  const EU_LIKE = { EU: 1 };

  function distKm(a, b) {
    const R = 6371, toR = Math.PI / 180;
    const dLat = (b.lat - a.lat) * toR, dLon = (b.lon - a.lon) * toR;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  /** Modelled RTT: light in fibre ≈ 200 km/ms one way, real routes ≈ 1.45× great-circle, + ~4 ms of hops. */
  function rtt(a, b) {
    if (a === b) return 1;
    return Math.round(4 + distKm(RB[a], RB[b]) * 1.45 / 100);
  }
  const proj = (lon, lat) => [(lon + 180) * 2, (80 - lat) * 2.4];

  const LAND = [
    [[-168, 66], [-140, 70], [-95, 72], [-80, 63], [-60, 55], [-52, 47], [-70, 43], [-76, 35], [-81, 25], [-97, 26], [-97, 18], [-87, 15], [-79, 8], [-90, 14], [-105, 20], [-117, 32], [-124, 40], [-124, 48], [-135, 58], [-150, 60], [-165, 60]],
    [[-79, 8], [-60, 10], [-50, 0], [-35, -7], [-40, -22], [-48, -28], [-58, -38], [-65, -55], [-73, -50], [-71, -30], [-70, -18], [-81, -5]],
    [[-10, 36], [-9, 43], [-2, 44], [-5, 48], [2, 51], [8, 54], [10, 58], [5, 62], [15, 69], [28, 71], [40, 68], [40, 55], [30, 45], [26, 40], [20, 40], [15, 38], [12, 44], [8, 44], [3, 43], [-2, 37]],
    [[-17, 15], [-17, 21], [-10, 30], [-6, 36], [10, 37], [20, 32], [32, 31], [35, 28], [43, 12], [51, 12], [40, -3], [40, -15], [35, -25], [20, -35], [15, -27], [12, -10], [9, 4], [-8, 5]],
    [[28, 41], [40, 42], [48, 30], [56, 25], [60, 25], [67, 24], [72, 20], [77, 8], [80, 15], [88, 22], [92, 22], [98, 16], [103, 1], [104, 10], [109, 12], [107, 20], [118, 24], [122, 31], [121, 40], [127, 38], [130, 43], [141, 46], [140, 53], [155, 59], [163, 61], [178, 65], [180, 70], [140, 73], [100, 77], [70, 73], [60, 68], [40, 68], [40, 55], [30, 45]],
    [[114, -22], [122, -18], [131, -12], [137, -12], [142, -11], [146, -19], [153, -26], [150, -37], [141, -38], [131, -31], [115, -34]],
    [[-5, 50], [1, 51], [0, 53], [-3, 56], [-5, 58], [-6, 55]],
    [[130, 31], [135, 34], [140, 35], [142, 40], [141, 45], [139, 40], [133, 35]],
  ];
  const landSvg = LAND.map((poly) => `<polygon points="${poly.map((p) => proj(p[0], p[1]).join(',')).join(' ')}" class="mr-land"/>`).join('');

  /* ------------------------------------------------------------------ */
  /* Code samples                                                         */
  /* ------------------------------------------------------------------ */
  const CODE = {
    spannerDDL: `
-- S5: Spanner (global, externally consistent). Everything keyed by doc_id is
-- INTERLEAVED under documents so one doc's metadata lives in one split (one Paxos group).
CREATE TABLE documents (
  doc_id        STRING(36)  NOT NULL,
  owner_id      INT64       NOT NULL,
  title         STRING(MAX) NOT NULL,
  home_region   STRING(32)  NOT NULL,      -- where the OT leader + op log live (e.g. 'eu-west1')
  cell_id       STRING(32)  NOT NULL,      -- which S4-sized stack inside that region
  residency     STRING(16),                -- 'EU' | 'US' | NULL  (org policy, enforced on migrate)
  head_rev      INT64       NOT NULL,      -- mirrored from the op log for listing/search (async)
  snapshot_rev  INT64       NOT NULL,
  updated_at    TIMESTAMP   NOT NULL OPTIONS (allow_commit_timestamp = true),
) PRIMARY KEY (doc_id);

CREATE TABLE doc_routes (                  -- the routing / leadership record (replaces Redis leases)
  doc_id           STRING(36) NOT NULL,
  home_region      STRING(32) NOT NULL,
  session_server   STRING(64) NOT NULL,    -- 'eu-west1/cell-3/dss-117'
  epoch            INT64      NOT NULL,    -- owner epoch = fencing token, +1 on every handover
  lease_expires_at TIMESTAMP  NOT NULL,
) PRIMARY KEY (doc_id), INTERLEAVE IN PARENT documents ON DELETE CASCADE;

CREATE TABLE snapshots (
  doc_id STRING(36) NOT NULL, rev INT64 NOT NULL,
  object_key STRING(MAX) NOT NULL,         -- gs://snap-eu-west1/{doc_id}/{rev}.pb.zst (regional bucket!)
  bytes INT64, sha256 BYTES(32),
) PRIMARY KEY (doc_id, rev DESC), INTERLEAVE IN PARENT documents ON DELETE CASCADE;

CREATE TABLE comments (
  doc_id STRING(36) NOT NULL, comment_id STRING(36) NOT NULL, parent_id STRING(36),
  author_id INT64 NOT NULL, anchor JSON NOT NULL, body STRING(MAX) NOT NULL,
  resolved BOOL NOT NULL, created_at TIMESTAMP NOT NULL OPTIONS (allow_commit_timestamp = true),
) PRIMARY KEY (doc_id, comment_id), INTERLEAVE IN PARENT documents ON DELETE CASCADE;

-- user_docs is keyed by user_id (NOT interleaved: different access pattern, "Recent" / "Shared with me")
CREATE TABLE user_docs (
  user_id INT64 NOT NULL, doc_id STRING(36) NOT NULL, role STRING(16) NOT NULL,
  title STRING(MAX), owner_name STRING(MAX), last_opened_at TIMESTAMP,
) PRIMARY KEY (user_id, doc_id);
CREATE INDEX user_docs_recent ON user_docs (user_id, last_opened_at DESC) STORING (title, role);`,
    failoverGo: `
// Leadership handover for one doc, run by the control plane in the *new* region.
// Correctness rests on two rules: (1) the old owner self-fences before its lease expires,
// (2) the new owner waits lease TTL + max clock drift, then wins a CAS on (doc_id, epoch).
func (c *Control) Promote(ctx context.Context, docID, newRegion, server string) (int64, error) {
	var newEpoch int64
	_, err := c.spanner.ReadWriteTransaction(ctx, func(ctx context.Context, tx *spanner.ReadWriteTransaction) error {
		row, err := tx.ReadRow(ctx, "doc_routes", spanner.Key{docID},
			[]string{"epoch", "lease_expires_at", "home_region"})
		if err != nil { return err }
		var epoch int64; var exp time.Time; var home string
		if err := row.Columns(&epoch, &exp, &home); err != nil { return err }

		// Spanner commit timestamps are TrueTime-backed, so "now" is safe to compare.
		if time.Now().Before(exp.Add(c.maxDrift)) {
			return ErrLeaseStillValid // old owner may still be serving: retry later
		}
		newEpoch = epoch + 1
		return tx.BufferWrite([]*spanner.Mutation{
			spanner.Update("doc_routes",
				[]string{"doc_id", "home_region", "session_server", "epoch", "lease_expires_at"},
				[]interface{}{docID, newRegion, server, newEpoch, time.Now().Add(10 * time.Second)}),
		})
	})
	if err != nil { return 0, err }
	// The new owner loads snapshot + op-log tail from ITS region's replica (head = replicated head),
	// writes a {doc_id}#head row with owner_epoch=newEpoch, and only then accepts ops.
	return newEpoch, nil
}

// Old owner side: stop accepting ops *before* the lease ends, measured on the local monotonic clock.
func (s *Session) leaseLoop() {
	for range time.Tick(3 * time.Second) {
		if err := s.renew(); err != nil && time.Until(s.leaseEnd) < s.safetyMargin {
			s.fence() // reject new ops with RETRY_ELSEWHERE, flush nothing new, drop ownership
			return
		}
	}
}`,
    truetimeJava: `
// Spanner-style commit with TrueTime (conceptual; Spanner does this inside the leader).
// TT.now() returns an interval [earliest, latest] guaranteed to contain true time.
Timestamp commit(Txn txn) {
  acquireLocks(txn);                       // 2PL on the participant leaders
  Timestamp s = TT.now().latest;           // pick s >= any time that could already have passed
  paxosReplicate(txn, s);                  // runs IN PARALLEL with the wait below
  while (!TT.after(s)) {                   // commit wait: until TT.now().earliest > s
    sleepMicros(100);                      // expected wait ≈ 2ε (ε ≈ 1–7 ms)
  }
  releaseLocksAndAck(txn);                 // now every later txn, anywhere, gets a larger timestamp
  return s;
}
// Any transaction that starts after this ack picks s2 = TT.now().latest > true time > s.
// => commit order == real-time order ("external consistency"), no matter which datacenter.`,
    homePy: `
from collections import Counter

def choose_home(edits_by_region: Counter, rtt, allowed: set[str], current: str,
                min_gain_ms=50, max_share_current=0.20):
    """Pick the region minimising the edit-weighted median RTT; migrate only with hysteresis."""
    def cost(home):
        samples = sorted((rtt(r, home), n) for r, n in edits_by_region.items())
        half, acc = sum(n for _, n in samples) / 2, 0
        for ms, n in samples:              # weighted median: one far-away user can't drag the doc
            acc += n
            if acc >= half:
                return ms
    candidates = [r for r in allowed]       # residency policy filters FIRST, latency second
    best = min(candidates, key=cost)
    share_current = edits_by_region[current] / max(1, sum(edits_by_region.values()))
    if best != current and cost(current) - cost(best) >= min_gain_ms and share_current < max_share_current:
        return best                          # caller rate-limits: at most one move per doc per 24 h
    return current`,
    bigtableRepl: `
# Op log replication (S5): regional, multi-zone primary + async replica in a paired region.
# Bigtable-style: one instance, clusters in 3 zones of the home region + 1 cluster in the pair.
gcloud bigtable instances create oplog-eu \\
  --display-name="op log EU" \\
  --cluster-config=id=oplog-euw1-b,zone=europe-west1-b,nodes=12 \\
  --cluster-config=id=oplog-euw1-c,zone=europe-west1-c,nodes=12 \\
  --cluster-config=id=oplog-euw1-d,zone=europe-west1-d,nodes=12 \\
  --cluster-config=id=oplog-euw3-a,zone=europe-west3-a,nodes=12    # paired region (async, eventual)

# Writes use a single-cluster routing app profile => one writer per doc, read-your-writes in-region.
gcloud bigtable app-profiles create session-writer --instance=oplog-eu \\
  --route-to=oplog-euw1-b --transactional-writes     # CheckAndMutate on {doc_id}#head allowed
# NOTE: real Bigtable replicates *between clusters* asynchronously; the "sync quorum in-region"
# in our design is the storage layer's own intra-zone/intra-region durability (e.g. Colossus / a
# regional Spanner config). Teams that need RPO 0 across regions use a multi-region Spanner config.`,
  };

  /* ------------------------------------------------------------------ */
  /* Styles (scoped)                                                      */
  /* ------------------------------------------------------------------ */
  const STYLE = `<style>
  .m-multi-region-consistency .mr-map { width: 100%; height: auto; display: block; background: #070b16; border: 1px solid var(--border); border-radius: 8px; }
  .m-multi-region-consistency .mr-land { fill: #15223d; stroke: #22304d; stroke-width: 1; }
  .m-multi-region-consistency .mr-reg { cursor: pointer; }
  .m-multi-region-consistency .mr-reg circle.dot { fill: #334155; stroke: #64748b; stroke-width: 1.5; }
  .m-multi-region-consistency .mr-reg:hover circle.dot { stroke: var(--accent); }
  .m-multi-region-consistency .mr-reg text { fill: #94a3b8; font: 9px ui-monospace, monospace; pointer-events: none; }
  .m-multi-region-consistency .mr-home circle.dot { fill: #eab308; stroke: #fde68a; }
  .m-multi-region-consistency .mr-pair circle.ring { fill: none; stroke: #a78bfa; stroke-dasharray: 3 3; stroke-width: 1.5; }
  .m-multi-region-consistency .mr-user { font: bold 10px ui-sans-serif, system-ui; }
  .m-multi-region-consistency .mr-tbl td, .m-multi-region-consistency .mr-tbl th { padding: 4px 8px; font-size: 0.85em; }
  .m-multi-region-consistency .mr-ok { color: var(--good); } .m-multi-region-consistency .mr-meh { color: var(--warn); } .m-multi-region-consistency .mr-badv { color: var(--bad); }
  .m-multi-region-consistency .mr-regions { display: grid; grid-template-columns: 1fr 210px 1fr; gap: 12px; align-items: stretch; }
  .m-multi-region-consistency .mr-rbox { border: 2px solid var(--border); border-radius: 10px; padding: 10px; background: var(--bg2); min-height: 150px; transition: all .2s; }
  .m-multi-region-consistency .mr-rbox.leader { border-color: #eab308; box-shadow: 0 0 0 3px #eab30833; }
  .m-multi-region-consistency .mr-rbox.dead { border-color: var(--bad); opacity: .55; background: repeating-linear-gradient(45deg, #1a0d14, #1a0d14 8px, #0f172a 8px, #0f172a 16px); }
  .m-multi-region-consistency .mr-rbox.iso { border-color: var(--orange); border-style: dashed; }
  .m-multi-region-consistency .mr-rbox h4 { margin: 0 0 6px; display: flex; justify-content: space-between; }
  .m-multi-region-consistency .mr-tape { display: flex; flex-wrap: wrap; gap: 2px; margin-top: 6px; }
  .m-multi-region-consistency .mr-tape span { width: 14px; height: 14px; border-radius: 3px; display: inline-block; background: #1e293b; }
  .m-multi-region-consistency .mr-tape .rep { background: #16a34a; } .m-multi-region-consistency .mr-tape .risk { background: #eab308; }
  .m-multi-region-consistency .mr-tape .lost { background: #ef4444; } .m-multi-region-consistency .mr-tape .rec { background: #3b82f6; }
  .m-multi-region-consistency .mr-tape .fork { background: #a855f7; } .m-multi-region-consistency .mr-tape .new { background: #22d3ee; }
  .m-multi-region-consistency .mr-mid { display: flex; flex-direction: column; gap: 8px; justify-content: center; font-size: .82em; }
  .m-multi-region-consistency .mr-route { border: 1px solid #334155; border-radius: 8px; padding: 8px; background: #0b1324; font-family: var(--mono); font-size: .8em; }
  .m-multi-region-consistency .mr-link { height: 6px; border-radius: 3px; background: #22c55e; position: relative; overflow: hidden; }
  .m-multi-region-consistency .mr-link.cut { background: #ef4444; }
  .m-multi-region-consistency .mr-link i { position: absolute; top: 0; width: 18px; height: 6px; background: #bbf7d0; animation: mrflow 1s linear infinite; }
  .m-multi-region-consistency .mr-link.cut i { display: none; }
  @keyframes mrflow { from { left: -18px; } to { left: 100%; } }
  .m-multi-region-consistency .mr-legend span { display: inline-flex; align-items: center; gap: 4px; margin-right: 12px; font-size: .8em; }
  .m-multi-region-consistency .mr-legend b { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
  .m-multi-region-consistency .mr-tt { width: 100%; height: auto; background: #070b16; border: 1px solid var(--border); border-radius: 8px; display: block; }
  .m-multi-region-consistency .mr-tt text { font: 10px ui-monospace, monospace; fill: #cbd5e1; }
  .m-multi-region-consistency .mr-verdict { padding: 8px 12px; border-radius: 8px; font-weight: 600; margin-top: 8px; }
  .m-multi-region-consistency .mr-verdict.ok { background: #052e16; border: 1px solid #166534; color: #bbf7d0; }
  .m-multi-region-consistency .mr-verdict.bad { background: #450a0a; border: 1px solid #991b1b; color: #fecaca; }
  .m-multi-region-consistency .mr-phases { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; margin: 10px 0; }
  .m-multi-region-consistency .mr-phase { border: 1px solid var(--border); border-radius: 8px; padding: 6px; font-size: .78em; background: var(--bg2); min-height: 64px; }
  .m-multi-region-consistency .mr-phase.on { border-color: var(--accent); box-shadow: 0 0 0 2px #60a5fa44; }
  .m-multi-region-consistency .mr-phase.done { border-color: var(--good); }
  .m-multi-region-consistency .mr-phase.fail { border-color: var(--bad); }
  .m-multi-region-consistency .mr-phase b { display: block; font-size: 1.05em; margin-bottom: 2px; }
  .m-multi-region-consistency .mr-bars div.bar { display: flex; align-items: center; gap: 8px; font-size: .82em; margin: 3px 0; }
  .m-multi-region-consistency .mr-bars div.bar span.n { width: 130px; }
  .m-multi-region-consistency .mr-bars div.bar span.v { height: 10px; background: var(--accent); border-radius: 3px; }
  .m-multi-region-consistency .mr-log { max-height: 170px; overflow: auto; font-family: var(--mono); font-size: .78em; background: #070b16; border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; margin-top: 8px; }
  @media (max-width: 900px) { .m-multi-region-consistency .mr-regions { grid-template-columns: 1fr; } .m-multi-region-consistency .mr-phases { grid-template-columns: repeat(3, 1fr); } }
  </style>`;

  /* ------------------------------------------------------------------ */
  /* Sections                                                             */
  /* ------------------------------------------------------------------ */
  function sIntro() {
    return `
    <p>At <b>S5</b> (1 B users, 15 M concurrent editors, ~15 M op msgs/s) one region is both a <b>latency problem</b>
    (a keystroke from Sydney to a server in South Carolina is ~230 ms round trip before any work) and a <b>blast-radius problem</b>
    (a region outage = every doc down). This page is about the one idea that makes global collaborative editing tractable:</p>
    ${c.callout('key', 'The S5 rule', `Every doc has exactly <b>one home region</b> where its OT leader (doc session server) and op log live.
      Users anywhere connect to a <b>nearby edge gateway</b>, which forwards to the home region. Only <b>small, global, rarely-written</b>
      data (metadata, ACL tuples, routes) goes in <b>Spanner</b>. Per-keystroke data never pays a global consensus round trip.`)}
    ${c.stats([
      { label: 'concurrent editors (S5)', value: '15 M' },
      { label: 'op msgs/s peak', value: '15 M' },
      { label: 'docs with editors in >1 continent', value: '~3 %', tone: 'warn' },
      { label: 'Sydney ↔ S. Carolina RTT', value: '~230 ms', tone: 'bad' },
      { label: 'in-region zonal quorum', value: '2–5 ms', tone: 'good' },
      { label: 'RPO (async pair)', value: '≈ seconds', tone: 'warn' },
    ])}
    ${c.table(['Data', 'Where it lives at S5', 'Consistency', 'Why'], [
      ['Op log (per keystroke batch)', 'Home region, multi-zone, async copy to paired region', 'Linearizable per doc (single leader + rev CAS)', '15 M writes/s — global consensus per op would add 60–200 ms to every ack'],
      ['Snapshots / history chunks', 'Regional object storage in home region (+ async copy)', 'Immutable, content-addressed', 'Big, cold, rebuildable from op log'],
      ['documents / doc_routes / comments', '<b>Spanner</b> (interleaved by doc_id)', 'External consistency', 'Low write rate, must be globally correct (routing, epochs)'],
      ['ACL relation tuples', 'Zanzibar on Spanner + regional check caches', 'Snapshot reads with zookies', 'New-enemy problem: revocations must be ordered vs. content'],
      ['user_docs (Recent / Shared)', 'Spanner keyed by user_id', 'Async from change stream (seconds)', 'Read-heavy listing, tolerant of small lag'],
      ['Presence / cursors', 'Home region memory only', 'None (ephemeral)', 'Never persisted, never replicated'],
    ])}
    <p class="small muted">Scale lens: S0–S3 are single-region (one AZ → multi-AZ). S4 adds edge gateways but still one region.
    S5 introduces home regions, Spanner, cells and cross-region failover. Neighbours: ownership/epochs inside a region are in
    <a href="#/collab-server-scaling">Collab server scaling</a>; op-log durability in <a href="#/storage-oplog-snapshots">Storage</a>;
    Zanzibar/zookies in <a href="#/permissions-sharing">Permissions</a>.</p>`;
  }

  function sLatency() {
    const pairs = [['us-east1', 'us-west1'], ['us-east1', 'eu-west1'], ['eu-west1', 'asia-south1'], ['us-west1', 'asia-ne1'], ['asia-ne1', 'au-se1'], ['us-east1', 'au-se1'], ['eu-west1', 'au-se1']];
    return `
    <h2>Latency maths: the speed of light is your budget</h2>
    <p>Light in fibre travels ≈ <b>200 km per ms</b>. Real paths are ~1.3–1.6× the great-circle distance, plus router hops.
    So RTT ≈ <span class="mono">distance × 1.45 / 100 + 4 ms</span>. That one formula tells you which designs are even possible.</p>
    ${c.table(['Route', 'Great-circle', 'Modelled RTT', 'What it means for one keystroke'], pairs.map(([a, b]) => {
      const d = Math.round(distKm(RB[a], RB[b])), r = rtt(a, b);
      return [`${RB[a].name} ↔ ${RB[b].name}`, `${sim.fmt(d)} km`, `<b>${r} ms</b>`,
        r < 80 ? '<span class="mr-ok">fine even with a cross-region commit</span>' : r < 160 ? '<span class="mr-meh">OK for propagation, painful as a sync commit</span>' : '<span class="mr-badv">blows the 200 ms ack budget if on the critical path twice</span>'];
    }))}
    ${c.steps([
      { title: 'Local echo — 0 ms', html: 'The client applies the op to its own model first (optimistic). The typist <b>never</b> waits for the network. This is why a home region far away is survivable at all.' },
      { title: 'Ack — user → edge → home → durable → back', html: '<span class="mono">ack ≈ last-mile RTT + RTT(edge, home) + OT (~1 ms) + commit (zonal quorum 2–5 ms, or + RTT(home, pair) if sync cross-region)</span>. Target p99 &lt; 200 ms in-region.' },
      { title: 'Collaborator sees it — one way in, one way out', html: '<span class="mono">see(A→B) ≈ ½·RTT(A, home) + commit + ½·RTT(home, B)</span>. Two collaborators in Tokyo editing a doc homed in Oregon pay a full trans-Pacific RTT to see each other — even though they sit next to each other.' },
      { title: 'Connection setup — where the edge earns its keep', html: 'TCP + TLS 1.3 + WebSocket upgrade = ~3 RTTs. Terminated at a nearby edge: 3 × 20 ms. Terminated in the home region: 3 × 230 ms ≈ 0.7 s <i>before</i> the doc even starts loading. Edges also keep a warm, multiplexed connection pool to every home region.' },
    ])}
    ${c.callout('tip', 'Interview number to remember', 'Cross-continent RTT is <b>100–250 ms</b>. A design that puts one cross-region round trip on the ack path is fine; two is borderline; a global consensus write <i>per keystroke</i> (2 cross-region RTTs for Paxos leader + quorum) is not.')}`;
  }

  function sLabMap() {
    const regs = REGIONS.map((r) => {
      const [x, y] = proj(r.lon, r.lat);
      return `<g class="mr-reg" data-r="${r.id}" transform="translate(${x},${y})"><circle class="ring" r="9" fill="none"/><circle class="dot" r="5"/><text x="8" y="-6">${r.id}</text></g>`;
    }).join('');
    return `
    ${c.lab('World map latency lab — where should this doc live?',
      'Click a region on the map to make it the doc\'s <b>home region</b> (gold). Add collaborators in other regions, switch the op-log replication mode, and watch every user\'s ack and "see others" latency change. Press <b>Type</b> on a row to animate one keystroke batch.',
      `<div class="controls">
        <label>Add collaborator in <select id="mr-add-r">${REGIONS.map((r) => `<option value="${r.id}">${r.id} · ${r.name}</option>`).join('')}</select></label>
        <button class="btn btn-sm" id="mr-add">+ Add</button>
        <label>Replication <select id="mr-rep">
          <option value="async">async to paired region (RPO ≈ lag)</option>
          <option value="sync">sync to paired region (RPO 0)</option>
          <option value="quorum">2-of-3 regions quorum (RPO 0)</option></select></label>
        <label>Last-mile RTT <input type="range" id="mr-lm" min="5" max="80" value="20"><span class="control-val" id="mr-lm-v">20 ms</span></label>
        <label>Repl. lag <input type="range" id="mr-lag" min="50" max="5000" step="50" value="800"><span class="control-val" id="mr-lag-v">800 ms</span></label>
        <label><input type="checkbox" id="mr-edge" checked> terminate at edge</label>
        <button class="btn btn-sm btn-primary" id="mr-best">★ Best home (min worst-case)</button>
        <button class="btn btn-sm" id="mr-best2">Best home (min median)</button>
      </div>
      <svg class="mr-map" id="mr-map" viewBox="0 0 720 340">${landSvg}<g id="mr-lines"></g>${regs}<g id="mr-users"></g><g id="mr-pkts"></g></svg>
      <div id="mr-stats" style="margin-top:8px"></div>
      <div class="table-wrap"><table class="table mr-tbl"><thead><tr><th>User</th><th>Region</th><th>RTT → home</th><th>Ack (p50)</th><th>Worst "sees others"</th><th>Open / reconnect</th><th></th></tr></thead><tbody id="mr-rows"></tbody></table></div>
      <div class="mr-log" id="mr-log"></div>`)}`;
  }

  function sEdge() {
    return `
    <h2>Edge gateways and home regions</h2>
    ${c.diagram(`
 Tokyo user ──TLS 20 ms──► [edge gw asia-ne1] ════ warm mux conns ════╗
 Mumbai user ─TLS 25 ms──► [edge gw asia-south1] ═════════════════════╣
 Paris user ──TLS 10 ms──► [edge gw eu-west1] ════════════════════════╣
                                                                       ▼
                     HOME REGION of doc d123 = eu-west1  (cell-3)
         ┌──────────────────────────────────────────────────────────────┐
         │ doc session server dss-117  (OT leader, epoch 42)            │
         │   ├─ assigns rev, transforms, fans out                       │
         │   └─ commit: CheckAndMutate {d123}#head (rev, epoch 42)      │
         │ op log: 3 zones (b, c, d) sync quorum  ──async──► eu-west3   │
         │ snapshots: gs://snap-euw1/d123/…        ──async──► eu-west3   │
         └──────────────────────────────────────────────────────────────┘
                       ▲ route lookup (cached, watched)
          Spanner (global): doc_routes(d123) = {eu-west1, cell-3/dss-117, epoch 42}`, 'Edges hold sockets and auth; only the home region runs OT. The edge finds the owner via a cached doc_routes lookup and re-resolves on RETRY_ELSEWHERE.')}
    ${c.table(['Choice', 'Option A', 'Option B (S5 default)', 'Why B'], [
      ['Where OT runs', 'Leader per region, merge between regions (multi-master)', '<b>Single leader in home region</b>', 'Jupiter OT needs one total order; multi-master OT across regions = TP2 territory and conflict storms'],
      ['How home is chosen', 'Random / hash', '<b>Creator region, org policy, residency</b>; migrate on sustained drift', '90 % of sessions are single-editor: put the doc next to that editor'],
      ['Who holds the socket', 'Home region directly', '<b>Nearest edge</b>', '3-RTT handshakes and reconnect storms stay local; edge sheds load'],
      ['Routing truth', 'Gossip / DNS', '<b>Spanner doc_routes + edge cache + watch</b>', 'Must agree on one owner and epoch globally'],
    ])}
    ${c.callout('info', 'What about the 97 % of docs that are "local"?', 'Most docs have all editors in one geography. They get in-region latency (ack ~30–60 ms) and never notice multi-region at all. The design is optimised for them; the 3 % of truly global docs pay the cross-region one-way hop, which is still under the 300 ms "see" target for every continent pair except the antipodes.')}`;
  }

  function sSpanner() {
    return `
    <h2>Spanner: TrueTime and external consistency</h2>
    <p>Spanner is where S5 keeps the data that must be <b>globally right</b>: which region and which server own a doc (and with what epoch),
    titles, comments, version names, sharing tuples. It is a Paxos-replicated, sharded SQL database whose trick is <b>TrueTime</b>:
    every server knows the current time as an interval <span class="mono">[earliest, latest]</span>, width 2ε, with ε typically 1–7 ms
    (GPS + atomic clocks per datacenter).</p>
    ${c.steps([
      { title: 'Pick a timestamp', html: 'At commit the leader picks <span class="mono">s = TT.now().latest</span> — a time that is guaranteed to be ≥ true time.' },
      { title: 'Replicate (Paxos) and wait in parallel', html: 'While Paxos replicates the write, the leader performs <b>commit wait</b>: it does not release locks / acknowledge until <span class="mono">TT.now().earliest &gt; s</span> — i.e. until <i>s has definitely passed everywhere</i>. Expected wait ≈ 2ε, usually hidden under the Paxos round trip.' },
      { title: 'External consistency falls out', html: 'Any transaction that starts after T1 is acknowledged picks a timestamp &gt; s1, on any machine on Earth. Commit order = real-time order. Snapshot reads at a timestamp are consistent across all splits without talking to a central sequencer.' },
    ])}
    ${c.code(CODE.truetimeJava, { lang: 'java', title: 'Commit wait (conceptual)' })}
    ${sLabTT()}
    <h3>Why this matters for a Docs system (and why the op log is NOT in global Spanner)</h3>
    ${c.table(['Use', 'Need', 'Spanner feature'], [
      ['Owner handover (<span class="mono">doc_routes.epoch</span>)', 'Exactly one owner per epoch worldwide', 'Read-write txn = linearizable CAS on (doc_id, epoch)'],
      ['"Remove Bob, then paste the salary table"', 'Bob must never see the table (new-enemy problem)', 'ACL change at t1 &lt; content at t2; checks evaluated at a snapshot ≥ content timestamp (zookie)'],
      ['"Recent docs" list after creating a doc', 'Read-your-writes across regions', 'Strong read, or bounded-staleness read with a min timestamp from the client'],
      ['15 M ops/s keystroke log', 'Low latency, per-doc order only', '<b>Not</b> global Spanner: a multi-region commit is 50–150 ms. Use a regional store with a single writer per doc.'],
    ])}
    ${c.code(CODE.spannerDDL, { lang: 'sql', title: 'S5 Spanner schema (metadata plane)' })}
    ${c.callout('warn', 'Interleaving is a locality hint, not magic', '<span class="mono">INTERLEAVE IN PARENT documents</span> stores a doc\'s comments, snapshots pointers and route row physically next to the doc row (same split) — one-split transactions avoid 2PC. But a huge parent (a doc with 200 K comments) makes a hot, big split; Spanner splits on key ranges within the parent only so far. Keep per-doc children bounded or move them to their own table.')}`;
  }

  function sLabTT() {
    return c.lab('TrueTime commit-wait visualiser',
      'Two transactions on two different Spanner servers: <b>T1</b> removes Bob from a doc\'s ACL; <b>T2</b> (started after T1 is acked) adds a secret paragraph. Change the clock uncertainty ε, the clock error of server Q, and turn commit wait off to see how real-time order can break.',
      `<div class="controls">
        <label>ε (uncertainty) <input type="range" id="mr-eps" min="1" max="10" value="4"><span class="control-val" id="mr-eps-v">4 ms</span></label>
        <label>Server Q clock error <input type="range" id="mr-skew" min="-10" max="10" value="-3"><span class="control-val" id="mr-skew-v">-3 ms</span></label>
        <label>Gap T1 ack → T2 start <input type="range" id="mr-gap" min="0" max="10" value="1"><span class="control-val" id="mr-gap-v">1 ms</span></label>
        <label>Paxos replication <input type="range" id="mr-paxos" min="2" max="120" value="8"><span class="control-val" id="mr-paxos-v">8 ms</span></label>
        <label><input type="checkbox" id="mr-cw" checked> commit wait</label>
        <button class="btn btn-sm btn-primary" id="mr-ttrun">▶ Run T1 then T2</button>
      </div>
      <svg class="mr-tt" id="mr-tt" viewBox="0 0 760 230"></svg>
      <div id="mr-ttv"></div>`);
  }

  function sReplication() {
    return `
    <h2>Op-log replication and RPO</h2>
    <p>"An acknowledged op is never lost" has a scope. Inside the home region the ack waits for a <b>zonal quorum</b> (2 of 3 zones),
    so losing a zone or a machine loses nothing. Losing the <b>whole region</b> is different: what was acked but not yet copied to the
    paired region is at risk. That window is the <b>RPO</b>.</p>
    ${c.table(['Mode', 'Ack latency added', 'RPO on region loss', 'Availability when pair is unreachable', 'Who uses it'], [
      ['In-region quorum only + async to pair', '+2–5 ms', '≈ replication lag (typ. 0.2–2 s; spikes to 10 s+)', 'Unaffected', '<b>Default</b> for consumer docs'],
      ['Sync to paired region', '+ RTT(home, pair): +8–30 ms for nearby pairs', '0', 'Writes stall/fail unless you downgrade to async', 'Regulated enterprise docs that pay for it'],
      ['2-of-3 region quorum (Spanner multi-region)', '+ RTT to nearest other voter: +10–60 ms', '0 (tolerates 1 region)', 'Survives one region', 'Metadata, ACLs, routes'],
    ])}
    ${c.stats([
      { label: 'S5 op-log growth/day', value: '~55 TB' },
      { label: 'cross-region repl. bandwidth (avg)', value: '~640 MB/s' },
      { label: 'ops at risk/s of lag (whole region, ~1/6 of traffic)', value: '~0.9 M', tone: 'warn' },
      { label: 'ops at risk per active doc @1 s lag', value: '~1–3', tone: 'good' },
    ])}
    <p class="small muted">Derivation: 55 TB/day ÷ 86 400 s ≈ 640 MB/s average. A region holding ~1/6 of the 15 M/s peak ≈ 2.5 M ops/s, at 0.35 avg/peak ≈ 0.9 M ops/s — that is what 1 s of lag puts at risk if the region vanishes. Per doc it is tiny (1–3 ops), which is why <b>client-assisted recovery</b> works: the authors still have those ops in their tabs.</p>
    ${c.code(CODE.bigtableRepl, { lang: 'bash', title: 'Op-log store layout (illustrative)' })}`;
  }

  function sFailover() {
    return `
    <h2>Region failover with epochs</h2>
    <p>When the home region dies, the doc's leadership must move to the paired region with a <b>new epoch</b>, exactly once, and the old
    leader must be unable to keep writing. Watch every step in the lab: detection, lease expiry, the Spanner CAS that bumps the epoch,
    the new leader starting at the <i>replicated</i> head, and what happens to ops that were acked but not replicated.</p>
    ${c.steps([
      { title: 'Detect (10–30 s)', html: 'Health checks from multiple vantage points + the home region failing to renew leases. Too fast = flapping failovers on a blip; too slow = downtime.' },
      { title: 'Wait out the lease', html: 'The new owner may not start until <span class="mono">lease_expires_at + max_clock_drift</span>. The old owner self-fences <i>before</i> its lease ends using its local monotonic clock. Two independent rules → no overlap.' },
      { title: 'Bump the epoch (Spanner CAS)', html: '<span class="mono">UPDATE doc_routes SET home_region=\'eu-west3\', epoch=epoch+1 WHERE doc_id=@d AND epoch=@seen</span>. Exactly one control plane wins.' },
      { title: 'Start at the replicated head', html: 'The new leader loads snapshot + op tail from <i>its</i> replica: head = last replicated rev (e.g. 1030, while the dead region had acked up to 1042).' },
      { title: 'Clients resync — and help', html: 'Clients reconnect via their edge with <span class="mono">{last_rev: 1042, pending: [...]}</span>. Server head 1030 &lt; 1042 ⇒ "rev went backwards": clients re-submit their own acked-but-missing ops (kept in a short "recently acked" buffer) as new ops, transformed onto 1030. Ops whose authors closed the tab are lost — that is the real RPO.' },
      { title: 'Heal & reconcile', html: 'When the old region returns, its orphaned tail (revs 1031–1042 at epoch 42) must <b>never</b> be merged blindly. It is diffed against the new history; anything not already recovered is surfaced as "unsaved changes recovered" or dropped with an audit record.' },
    ])}
    ${c.code(CODE.failoverGo, { lang: 'go', title: 'Promote with epoch CAS + self-fencing old owner' })}
    ${sLabFailover()}`;
  }

  function sLabFailover() {
    return c.lab('Region failover simulator: epochs, RPO and split brain',
      'A doc homed in <b>eu-west1</b> with editors typing. Its op log replicates to <b>eu-west3</b>. Kill or isolate the home region, fail over, and watch which acknowledged ops survive. Try it with fencing off and partition instead of kill to see split brain.',
      `<div class="controls">
        <label>Edit rate <input type="range" id="mr-f-rate" min="1" max="30" value="6"><span class="control-val" id="mr-f-rate-v">6 ops/s</span></label>
        <label>Repl. lag <input type="range" id="mr-f-lag" min="0" max="5" step="0.25" value="1.5"><span class="control-val" id="mr-f-lag-v">1.5 s</span></label>
        <label>Mode <select id="mr-f-mode"><option value="async">async</option><option value="sync">sync (RPO 0)</option></select></label>
        <label>Detect after <input type="range" id="mr-f-det" min="5" max="60" value="15"><span class="control-val" id="mr-f-det-v">15 s</span></label>
        <label><input type="checkbox" id="mr-f-fence" checked> lease fencing</label>
        <label><input type="checkbox" id="mr-f-auto" checked> auto failover</label>
        <label><input type="checkbox" id="mr-f-replay" checked> client-assisted replay</label>
      </div>
      <div class="controls">
        <button class="btn btn-sm btn-danger" id="mr-f-kill">💥 Kill eu-west1</button>
        <button class="btn btn-sm" id="mr-f-iso">✂ Isolate eu-west1 (partition)</button>
        <button class="btn btn-sm btn-primary" id="mr-f-promote">⇪ Promote eu-west3 now</button>
        <button class="btn btn-sm btn-good" id="mr-f-heal">♻ Heal eu-west1</button>
        <button class="btn btn-sm btn-ghost" id="mr-f-reset">Reset</button>
        <span class="pill" id="mr-f-clock">t = 0.0 s</span>
      </div>
      <div class="mr-regions">
        <div class="mr-rbox" id="mr-f-A"></div>
        <div class="mr-mid">
          <div>op-log replication</div><div class="mr-link" id="mr-f-link"><i></i></div>
          <div class="mr-route" id="mr-f-route"></div>
          <div id="mr-f-clients" class="small"></div>
        </div>
        <div class="mr-rbox" id="mr-f-B"></div>
      </div>
      <div class="mr-legend" style="margin-top:8px"><span><b style="background:#16a34a"></b>acked + replicated</span><span><b style="background:#eab308"></b>acked, NOT yet replicated (at risk)</span><span><b style="background:#ef4444"></b>lost</span><span><b style="background:#3b82f6"></b>recovered by client replay</span><span><b style="background:#a855f7"></b>split-brain fork</span><span><b style="background:#22d3ee"></b>committed by new leader</span></div>
      <div id="mr-f-stats" style="margin-top:8px"></div>
      <div class="mr-log" id="mr-f-log"></div>`);
  }

  function sResidency() {
    return `
    <h2>Data residency and doc migration</h2>
    <p>Residency is a <b>constraint</b>, latency is an <b>objective</b>: first filter the allowed regions by org policy
    (e.g. "EU customer data stays in the EU"), then pick the best one by latency. And residency covers <i>everything</i> derived from
    the doc: op log, snapshots, history chunks, search index shards, backups, thumbnails, export files, even logs that contain content.</p>
    ${c.table(['Artifact', 'Residency-safe placement', 'Easy to forget?'], [
      ['Op log + snapshots + history chunks', 'Home region + paired region <b>inside the same jurisdiction</b> (eu-west1 ↔ eu-west3, not ↔ eu-west2/London)', 'The backup pair is the classic violation'],
      ['Search index (Elasticsearch shard)', 'Per-jurisdiction index clusters', '<b>Yes</b> — the indexer runs off a global Kafka topic'],
      ['Thumbnails / exports / blobs', 'Regional buckets; signed URLs from the home region', 'Yes — CDN caches at the edge (encrypt or no-store)'],
      ['Metadata (title, owner, ACL)', 'Spanner multi-region config scoped to the jurisdiction (e.g. eur3)', 'Titles are content too'],
      ['Edge gateway memory', 'Transient only, TLS-terminated, never persisted', 'Crash dumps & request logs'],
    ])}
    ${c.code(CODE.homePy, { lang: 'python', title: 'Choosing (and re-choosing) a home region' })}
    <h3>Migrating a live doc between regions</h3>
    ${c.diagram(`
 phase:   COPY            CATCH-UP           FREEZE  FLIP           REDIRECT        CLEANUP
 old ──── snapshot@1200 ─► tail 1201..1530 ──► stop  │              old = forwarder  delete after
 home     (bulk, bytes/BW)  (stream, lag↓)    acks  │ epoch 42→43   RETRY_ELSEWHERE  retention + audit
                                             ~0.3 s │ (Spanner txn)
 new  ─────────────────────────────────────────────►│ load head 1531 ─► accept ops at epoch 43
 home                                               │
 clients keep typing locally the whole time; during FREEZE their ops wait as pending (not lost, not rejected).`, 'A doc migration is a planned failover with RPO 0: drain, then flip the epoch.')}
    ${sLabMigrate()}`;
  }

  function sLabMigrate() {
    return c.lab('Residency & live migration planner',
      'Pick a doc, see where its edits come from, choose a target region. The policy check runs first; then run the migration and watch the catch-up lag, freeze window and epoch flip. Make the op rate higher than what the link can stream and see why the copy never converges.',
      `<div class="controls">
        <label>Doc <select id="mr-m-doc">
          <option value="0">Q3 board memo — EU org (policy: EU only), home eu-west1</option>
          <option value="1">Launch plan — US startup (no policy), home us-east1</option>
          <option value="2">APAC sales playbook — global org (no policy), home us-west1</option></select></label>
        <label>Target <select id="mr-m-tgt">${REGIONS.map((r) => `<option value="${r.id}">${r.id} (${r.j})</option>`).join('')}</select></label>
        <button class="btn btn-sm" id="mr-m-suggest">Suggest target</button>
      </div>
      <div class="controls">
        <label>Doc size <input type="range" id="mr-m-size" min="1" max="200" value="40"><span class="control-val" id="mr-m-size-v">40 MB</span></label>
        <label>Op rate <input type="range" id="mr-m-rate" min="1" max="400" value="20"><span class="control-val" id="mr-m-rate-v">20 ops/s</span></label>
        <label>Stream rate <input type="range" id="mr-m-bw" min="20" max="2000" step="20" value="400"><span class="control-val" id="mr-m-bw-v">400 ops/s</span></label>
        <button class="btn btn-sm btn-primary" id="mr-m-run">▶ Migrate</button>
      </div>
      <div class="grid-2">
        <div class="mr-bars" id="mr-m-bars"></div>
        <div id="mr-m-policy"></div>
      </div>
      <div class="mr-phases" id="mr-m-phases"></div>
      <div id="mr-m-stats"></div>
      <div class="mr-log" id="mr-m-log"></div>`);
  }

  function sCells() {
    return `
    <h2>Cells: bounding the blast radius</h2>
    <p>A region at S5 is not one giant system. It is split into <b>cells</b> — each one a complete S4 stack (edge pool, doc session
    servers, op-log tablets, caches) serving a fixed set of docs. A bad deploy, a poison op or a hot-doc meltdown takes out one cell, not
    the region. Docs are assigned to cells by the routing table, not by hash, so a cell can be drained doc-by-doc (same protocol as migration).</p>
    ${c.table(['Knob', 'Typical value', 'Reasoning'], [
      ['Cells per region', '20–50', '~1/6 of 15 M editors per big region ≈ 2.5 M; at 50–100 K editors per cell → 25–50 cells'],
      ['Max blast radius', '2–5 % of a region', 'One cell down ≈ an S3-sized outage, not an S5 one'],
      ['Deploys', 'Canary cell → 1 cell per wave → region → next region', 'Never two regions in the same wave; pairs never together'],
      ['Cross-cell traffic', 'None on the hot path', 'Edges route straight to the owning cell; shared deps (Spanner, Zanzibar) are cached + degradable'],
      ['Cell placement', 'Docs of one org spread over ≥ 2 cells', 'One org\'s outage is partial, not total ("shuffle sharding")'],
    ])}`;
  }

  function sDialogue() {
    return `
    <h2>Deep dive: the multi-region interview</h2>
    ${c.dialogue([
      { who: 'i', text: 'We now have users on every continent. How do you make collaboration fast for everyone?' },
      { who: 'bad', text: 'Run the collab service active-active in every region and replicate the op log with a multi-master database; users always write locally.' },
      { who: 'note', text: 'Sounds global, but OT needs one total order per doc. Multi-master means two regions both assign rev 1031 — now you need cross-region OT (TP2) or a CRDT, plus conflict storms on every concurrent edit.' },
      { who: 'c', text: 'I keep <b>one leader per doc</b> and make the choice of leader location smart. Every doc has a home region — by default the creator\'s region, constrained by residency. Users connect to the nearest edge; the edge forwards to the home region over warm connections. Local echo is 0 ms, so the typist never waits; remote collaborators pay ½ RTT in plus ½ RTT out. Tokyo ↔ Oregon is ~120 ms, so "see" latency is ~130–160 ms — inside the 300 ms target.' },
      { who: 'i', text: 'Two people in Tokyo editing a doc homed in Oregon pay a trans-Pacific round trip to see each other. That\'s silly.' },
      { who: 'c', text: 'Agreed — that is the case for <b>home migration</b>. I track edit share per region over a sliding 7-day window and move the doc when the home region\'s share drops under ~20 % and the edit-weighted median RTT improves by ≥ 50 ms, rate-limited to once a day so it can\'t ping-pong. Migration is a planned failover: copy, catch up, freeze ~300 ms, bump the epoch in Spanner, redirect.' },
      { who: 'i', text: 'Why not just put the op log in Spanner multi-region and be done?' },
      { who: 'c', text: 'Write volume and latency. S5 peaks at 15 M op msgs/s; a multi-region Spanner commit is 50–150 ms and every one of those ops would pay it. The op log only needs <i>per-doc</i> linearizability, which a single writer + CAS on the head row gives me in-region in a few ms. I put Spanner where its guarantees are needed: doc_routes (epochs), ACL tuples (new-enemy problem), metadata.' },
      { who: 'i', text: 'The home region goes down. What exactly is lost?' },
      { who: 'c', text: 'With async replication: ops acked in the last ~lag seconds that hadn\'t reached the pair — typically 1–3 ops per active doc at 1 s lag. Two mitigations: clients keep a "recently acked" buffer and re-submit when they see the server\'s head go <i>backwards</i>, and for docs that need RPO 0 we offer sync replication to a nearby pair for +10–30 ms per ack. I\'d state the RPO honestly in the SLA rather than pretend it is zero.' },
      { who: 'i', text: 'How do you stop the old region from accepting writes if it\'s only partitioned, not dead?' },
      { who: 'c', text: 'Two independent rules. The old owner self-fences: it stops accepting ops when it cannot renew its lease and its local monotonic clock says the lease is within a safety margin of expiry. The new owner only starts after <span class="mono">lease_expires_at + max drift</span> and wins a CAS on the epoch in Spanner. Storage-level fencing (epoch on the head row) still protects each region\'s own log, but because the logs are regional, the lease timing is what prevents two live leaders.' },
      { who: 'good', text: 'Numbers first, single-leader per doc, Spanner only for small global state, an honest RPO, client-assisted recovery, and fencing that works under partition — not just under crash.' },
    ], 'Global collaboration without multi-master')}`;
  }

  function sScenarios() {
    return `
    <h2>Failure scenarios</h2>
    ${c.scenario({
      title: 'Region outage loses "saved" edits',
      severity: 'critical',
      context: 'us-east1 suffers a power + network event. Failover to us-west1 completes in 45 s. Support tickets: "Docs said Saved, and my last paragraph is gone."',
      symptoms: ['After failover, clients report <span class="mono">server head_rev &lt; my last acked rev</span>', 'Spike in "Some changes could not be saved" banners', 'Replication-lag dashboard showed 8 s lag spikes in the hour before (backlog from a compaction job)'],
      rootCause: 'Async cross-region replication with an unbounded lag. The ack only guaranteed in-region durability; the in-flight window (8 s × the doc\'s rate) was lost with the region. "Saved" over-promised.',
      impact: 'Thousands of docs lose seconds of edits; trust damage far greater than the data volume suggests.',
      solutions: [
        { name: 'Client-assisted replay', how: 'Clients keep ops acked in the last 60 s. On resync, if server head &lt; last seen rev, re-submit own missing ops (idempotent by <span class="mono">client_id + client_seq</span>), transformed onto the new head.', pros: ['Recovers almost everything for open tabs', 'No ack latency cost'], cons: ['Ops from closed tabs still lost', 'Must handle others\' lost ops seen by this client (only re-submit your own)'], when: 'Always — it is cheap insurance.' },
        { name: 'Bound the lag (backpressure)', how: 'If replication lag &gt; 2 s for a doc/tablet, slow acks (or switch that tablet to sync) instead of letting the window grow.', pros: ['Makes the RPO a real, alertable number'], cons: ['Ack latency rises during replication trouble'], when: 'You publish an RPO in an SLA.' },
        { name: 'Sync to a nearby pair for opted-in docs', how: 'Ack after the paired region (≤ 30 ms away) persists. Downgrade to async (with an alert) if the pair is unreachable.', pros: ['RPO 0 for docs that need it'], cons: ['+10–30 ms per ack', 'Doubles cross-region write bandwidth cost'], when: 'Regulated / enterprise tier.' },
      ],
      takeaway: 'Define what "Saved" means. In-region durability + async replication has an RPO — measure it, bound it, and let clients refill the gap.',
    })}
    ${c.scenario({
      title: 'Split brain during a partial region partition',
      severity: 'critical',
      context: 'The link between eu-west1 and the rest of the world flaps for 90 s. Local EU users can still reach eu-west1. The control plane in eu-west3 promotes itself after the 15 s detection timeout.',
      symptoms: ['Two session servers both accepting ops for the same doc', 'After heal: the same rev numbers with different contents in the two logs', 'Users in Paris and Berlin see different documents'],
      rootCause: 'The old leader kept serving local clients because nothing told it to stop; the new leader didn\'t wait for the old lease to expire. Regional logs can\'t fence each other, so per-log epoch checks didn\'t help.',
      impact: 'Divergent histories (a correctness incident). Manual reconciliation; some edits lost or duplicated.',
      solutions: [
        { name: 'Lease + self-fencing + wait-out', how: 'Old owner stops accepting ops when it can\'t renew and its lease is within the safety margin. New owner waits TTL + max drift before the epoch CAS.', code: { lang: 'text', code: 'old owner stops at:  lease_end - margin   (local monotonic clock)\nnew owner starts at: lease_end + max_drift (Spanner/TrueTime)\n=> gap of margin + drift with NO leader, never two.' }, pros: ['Correct under partitions, not only crashes'], cons: ['Failover ≥ lease TTL (10 s) of write unavailability'], when: 'Always.' },
        { name: 'Epoch on every downstream write', how: 'Fan-out, snapshots, outbox events all carry the epoch; consumers drop lower epochs.', pros: ['Stale leader\'s side effects are ignored'], cons: ['Every consumer must implement it'], when: 'Always (defence in depth).' },
        { name: 'Majority-quorum failure detection', how: 'Only fail over when probes from ≥ 2 other regions agree the leader is unreachable from clients.', pros: ['Fewer false failovers'], cons: ['Slower detection'], when: 'Flaky long-haul links.' },
      ],
      takeaway: 'Fencing must work for "alive but unreachable". Leases with self-fencing plus an epoch CAS in a globally consistent store is the standard answer.',
    })}
    ${c.scenario({
      title: 'Residency violation via the backup pair',
      severity: 'high',
      context: 'An audit finds EU-policy docs replicated to eu-west2 (London) and their search index in a US cluster.',
      symptoms: ['Pair table maps eu-west1 → eu-west2 for "lowest latency"', 'Indexer consumes a global <span class="mono">doc-changes</span> topic and writes to one global ES cluster', 'Signed export URLs served from a US bucket'],
      rootCause: 'Residency was enforced only on <span class="mono">home_region</span>, not on derived data and replicas.',
      impact: 'Contractual/regulatory breach; forced migration of millions of docs under deadline.',
      solutions: [
        { name: 'Jurisdiction as a first-class field', how: 'Every pipeline (replication, indexing, export, backup) reads <span class="mono">documents.residency</span> and routes to per-jurisdiction infrastructure. Pairs are chosen within the jurisdiction.', pros: ['Systematic'], cons: ['Fewer pair choices; per-jurisdiction capacity'], when: 'Any enterprise product.' },
        { name: 'Policy tests + continuous audit', how: 'A scanner samples artifacts and verifies object location vs policy; CI blocks new pipelines without a residency route.', pros: ['Catches drift'], cons: ['Ongoing cost'], when: 'Always once you sell residency.' },
      ],
      takeaway: 'Residency applies to every copy of the content, including indexes, backups, caches and logs.',
    })}
    ${c.scenario({
      title: 'Migration ping-pong',
      severity: 'medium',
      context: 'A doc with a US team and an India team flips home region twice a day as each team starts work.',
      symptoms: ['Each flip: ~300 ms write freeze + reconnects', 'Migration bandwidth dominated by a few thousand docs', 'Users complain of the "Reconnecting…" banner every morning'],
      rootCause: 'Home choice used the last hour of edits with no hysteresis.',
      impact: 'Avoidable disruption and cost; on bad days, migration overlaps peak and fails mid-flight.',
      solutions: [
        { name: 'Hysteresis + rate limit', how: '7-day window, weighted median RTT, ≥ 50 ms gain, home share &lt; 20 %, max one move per day.', pros: ['Stable'], cons: ['Slow to react to permanent moves'], when: 'Default.' },
        { name: 'Pick the "middle" region', how: 'For bimodal docs minimise the max RTT instead (e.g. europe for US + India).', pros: ['No moves'], cons: ['Everyone pays a bit'], when: 'Persistently multi-continent docs.' },
      ],
      takeaway: 'Placement decisions need damping, like any control loop.',
    })}`;
  }

  function sHard() {
    const qa = [
      ['Why not CRDTs so every region can accept writes locally?', 'You could (that is the local-first model), but you pay in metadata (tombstones, per-char IDs), you lose a central place to enforce ACLs and validate ops before they are visible, and history/undo semantics get harder. With 97 % of docs single-geography and 0 ms local echo, a single leader per doc already gives great UX. Staff answer: single-leader OT per doc + smart placement; CRDT only if offline-first/P2P is a core requirement (see <a href="#/crdts">CRDTs</a>).'],
      ['What exactly is in Spanner vs the regional op log, and what is the write rate of each?', 'Spanner: documents, doc_routes, snapshots pointers, comments, revisions, relation tuples, user_docs. Writes ≈ doc creates + title/ACL/comment changes + route changes + head_rev mirrors (batched every few s) → tens to low hundreds of K/s globally. Op log: ~15 M msgs/s peak, regional. Two orders of magnitude apart — that is the whole argument.'],
      ['How does an edge gateway find the owner, and what if its cache is stale?', 'Cache <span class="mono">doc_routes</span> with a watch/TTL. Every forwarded op carries the epoch the edge believes; the session server rejects mismatches with <span class="mono">RETRY_ELSEWHERE{epoch, server}</span>, and the edge refreshes. Stale cache costs one extra hop, never correctness.'],
      ['Give the failover timeline with numbers.', 'Detection 15 s (3 missed 5 s probes from ≥ 2 vantage points) → wait lease remainder ≤ 10 s + 0.5 s drift → Spanner CAS ~100 ms → load snapshot + tail ~0.5–1.5 s → clients reconnect with jitter over ~10–30 s. Write unavailability ~25–30 s for that doc; reads can continue from the replica in read-only mode meanwhile.'],
      ['Why is commit wait usually free?', 'Commit wait ≈ 2ε ≈ 2–14 ms runs in parallel with Paxos replication, which across zones/regions takes longer. It only shows when Paxos is very fast (single-zone) or ε spikes (clock trouble) — and Spanner then slows commits rather than violating order.'],
      ['A user moves from London to Singapore. What happens to their docs?', 'Nothing immediately: their solo docs keep the London home and they get ~170 ms acks — still with 0 ms local echo. After the 7-day window shows ≥ 80 % edits from Singapore and policy allows it (not EU-residency docs), the migrator moves the active docs; cold docs never move (no point).'],
      ['How do you test region failover without hurting users?', 'Regular game days per cell: drain a cell (planned migration), then hard-kill a canary cell\'s region dependencies with synthetic docs; measure detection time, RPO (via synthetic clients that verify every acked op), and reconnect load. Track "acked op missing after failover" as an SLI that must be 0 for sync docs.'],
      ['How are rev numbers kept gap-free across a failover?', 'They are not continued blindly: the new leader starts at its replicated head (e.g. 1030), so revs 1031+ are reassigned under epoch 43. Rev numbers are only meaningful together with history; the orphaned 1031–1042@42 are reconciled as new ops. Clients detect this because the server says <span class="mono">head=1030, epoch=43</span> while they hold 1042@42.'],
    ];
    return `<h2>Hard follow-up questions</h2>${qa.map(([q, a]) => c.details(q, `<p>${a}</p>`)).join('')}`;
  }

  function sQuiz() {
    return c.quiz([
      { q: 'Why does the S5 design keep the op log out of a global multi-region Spanner config?', options: ['Spanner cannot store binary ops', 'A multi-region commit adds 50–150 ms to every op at 15 M ops/s, while the op log only needs per-doc order', 'Spanner has no transactions', 'Bigtable is cheaper per GB'], answer: 1, explain: 'Per-doc linearizability is achievable in-region with a single writer + CAS on the head row. Global consensus per keystroke would wreck ack latency.' },
      { q: 'Collaborators in Tokyo and Osaka edit a doc homed in us-west1. Roughly how long until one sees the other\'s keystroke?', options: ['~10 ms', '~60 ms', '~120 ms (½ RTT in + ½ RTT out across the Pacific)', '~500 ms'], answer: 2, explain: 'All ops go through the home region. Tokyo ↔ Oregon is ~110–120 ms RTT, so in + out ≈ one RTT plus processing. That is the argument for home migration.' },
      { q: 'With async replication, the home region dies. Which ops are at risk?', options: ['None, all acked ops are durable', 'Unacknowledged ops in client queues', 'Ops acked in-region but not yet copied to the pair (≈ lag × rate)', 'All ops since the last snapshot'], answer: 2, explain: 'Pending client ops are safe (clients retry). Acked-but-unreplicated ops are the RPO window.' },
      { q: 'What does TrueTime commit wait guarantee?', options: ['Lower latency', 'If T2 starts after T1 commits, s2 > s1 everywhere (external consistency)', 'Clocks are perfectly synchronised', 'No aborts'], answer: 1, explain: 'Waiting until TT.now().earliest > s means s has passed on every clock, so any later transaction gets a larger timestamp.' },
      { q: 'During a partition the old leader is alive and reachable by local clients. What prevents split brain?', options: ['The epoch check on the regional head row only', 'Old leader self-fences before lease end; new leader waits lease + drift, then CASes the epoch in Spanner', 'DNS TTL', 'Clients refuse to write'], answer: 1, explain: 'Regional logs cannot fence each other, so the time-based lease rules plus a global epoch CAS are what prevent two live leaders.' },
      { q: 'An EU-policy doc\'s op log is paired to London for lower latency. Problem?', options: ['No, London is close', 'Yes: residency covers replicas/backups; the pair must be inside the jurisdiction', 'Only if the doc is large', 'Only for snapshots'], answer: 1, explain: 'Every copy — replica, backup, index, export — must respect residency.' },
      { q: 'Best signal to trigger a doc\'s home migration?', options: ['Last editor\'s region', 'Sustained (7-day) edit share + ≥ 50 ms median RTT gain, rate-limited', 'Whenever a new collaborator joins', 'Never migrate'], answer: 1, explain: 'Placement needs hysteresis to avoid ping-pong.' },
      { q: 'What does the edge gateway buy you even though OT runs in the home region?', options: ['Nothing', 'Local TLS/WebSocket handshakes, warm multiplexed links, local reconnect storms & load shedding', 'Lower OT CPU', 'Strong consistency'], answer: 1, explain: '3-RTT handshakes and reconnects stay local; the long-haul link is a warm shared pipe.' },
    ]);
  }

  function sTakeaways() {
    return c.takeaways([
      '<b>One leader per doc, smartly placed.</b> Home region by creator/org/residency; edges everywhere; migrate with hysteresis.',
      'Latency budget = physics: RTT ≈ km × 1.45 / 100 + 4 ms. Local echo hides it from the typist; remote users pay ½ RTT in + ½ RTT out.',
      '<b>Spanner for small, global, must-be-right data</b> (routes/epochs, ACLs, metadata); a regional single-writer store for the 15 M/s op log.',
      'TrueTime commit wait (≈ 2ε, overlapped with Paxos) gives external consistency — the basis for zookies and the new-enemy problem.',
      '"Acked" = in-region durable. Cross-region async has an RPO ≈ lag × rate: bound it, alert on it, and let clients replay their recent ops.',
      'Failover = detect → wait out the lease → epoch CAS → start at replicated head → clients resync → reconcile orphans. Fencing must work under partition.',
      'Residency is a constraint on every copy (pairs, indexes, backups, exports); cells bound blast radius inside a region.',
    ]);
  }

  /* ------------------------------------------------------------------ */
  /* Lab 1: world map latency                                             */
  /* ------------------------------------------------------------------ */
  function wireMap(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const NAMES = ['Alice', 'Bob', 'Chen', 'Divya', 'Elena', 'Femi', 'Gabe', 'Hana', 'Ivan', 'Jia', 'Kofi', 'Lena'];
    const COLS = ['#60a5fa', '#f472b6', '#34d399', '#fbbf24', '#a78bfa', '#fb923c', '#22d3ee', '#f87171', '#a3e635', '#e879f9', '#2dd4bf', '#facc15'];
    const st = { home: 'us-east1', users: [], nextName: 0 };
    const log = sim.logger($('#mr-log'));
    const addUser = (r) => {
      if (st.users.length >= 10) { log.log('Max 10 collaborators in this lab (real limit: 100 editors, then viewers).', 'warn'); return; }
      const i = st.nextName++ % NAMES.length;
      st.users.push({ n: NAMES[i], r, col: COLS[i] });
    };
    ['us-east1', 'eu-west1', 'asia-ne1', 'asia-south1'].forEach(addUser);
    const packets = [];

    const P = () => ({ lm: +$('#mr-lm').value, lag: +$('#mr-lag').value, mode: $('#mr-rep').value, edge: $('#mr-edge').checked });
    function voters(home) {
      const pair = RB[home].pair;
      const third = REGIONS.filter((r) => r.id !== home && r.id !== pair).sort((a, b) => rtt(home, a.id) - rtt(home, b.id))[0].id;
      return { pair, third };
    }
    function commitMs(home, mode) {
      const v = voters(home);
      if (mode === 'sync') return 3 + rtt(home, v.pair);
      if (mode === 'quorum') return 3 + Math.min(rtt(home, v.pair), rtt(home, v.third));
      return 3;
    }
    function metrics(home, p) {
      const cm = commitMs(home, p.mode);
      return st.users.map((u) => {
        const r = rtt(u.r, home);
        const ack = p.lm + r + 1 + cm;
        let worst = 0;
        st.users.forEach((v) => { if (v !== u) worst = Math.max(worst, p.lm / 2 + r / 2 + 1 + cm + rtt(home, v.r) / 2 + p.lm / 2); });
        const open = p.edge ? 3 * p.lm + (p.lm + r) + 40 : 3 * (p.lm + r) + (p.lm + r) + 40;
        return { u, r, ack: Math.round(ack), worst: Math.round(worst), open: Math.round(open) };
      });
    }
    const cls = (v, a, b) => (v < a ? 'mr-ok' : v < b ? 'mr-meh' : 'mr-badv');
    const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };

    function render() {
      const p = P();
      $('#mr-lm-v').textContent = p.lm + ' ms';
      $('#mr-lag-v').textContent = sim.fmtMs(p.lag);
      const m = metrics(st.home, p);
      const v = voters(st.home);
      root.querySelectorAll('.mr-reg').forEach((g) => {
        const id = g.dataset.r;
        g.classList.toggle('mr-home', id === st.home);
        g.classList.toggle('mr-pair', p.mode !== 'async' ? id === v.pair || (p.mode === 'quorum' && id === v.third) : id === v.pair);
      });
      const [hx, hy] = proj(RB[st.home].lon, RB[st.home].lat);
      $('#mr-lines').innerHTML = m.map((x) => {
        const [ux, uy] = proj(RB[x.u.r].lon, RB[x.u.r].lat);
        const col = x.ack < 100 ? '#22c55e' : x.ack < 200 ? '#eab308' : '#ef4444';
        return `<line x1="${ux}" y1="${uy}" x2="${hx}" y2="${hy}" stroke="${col}" stroke-width="1.6" stroke-opacity=".7" stroke-dasharray="${x.u.r === st.home ? '0' : '5 3'}"/>`;
      }).join('') + `<line x1="${hx}" y1="${hy}" x2="${proj(RB[v.pair].lon, RB[v.pair].lat)[0]}" y2="${proj(RB[v.pair].lon, RB[v.pair].lat)[1]}" stroke="#a78bfa" stroke-width="1.2" stroke-dasharray="2 3"/>`;
      const per = {};
      $('#mr-users').innerHTML = st.users.map((u) => {
        const k = (per[u.r] = (per[u.r] || 0) + 1);
        const [x, y] = proj(RB[u.r].lon, RB[u.r].lat);
        return `<text class="mr-user" x="${x + 8}" y="${y + 6 + k * 11}" fill="${u.col}">● ${u.n}</text>`;
      }).join('') + `<text x="${hx - 14}" y="${hy - 12}" fill="#fde68a" font-size="12">★</text>`;
      $('#mr-rows').innerHTML = m.map((x, i) => `<tr>
        <td><b style="color:${x.u.col}">${x.u.n}</b></td><td class="mono">${x.u.r}</td><td class="mono">${x.r} ms</td>
        <td class="mono ${cls(x.ack, 100, 200)}">${x.ack} ms</td><td class="mono ${cls(x.worst, 150, 300)}">${st.users.length > 1 ? x.worst + ' ms' : '—'}</td>
        <td class="mono ${cls(x.open, 500, 1500)}">${x.open} ms</td>
        <td><button class="btn btn-xs" data-type="${i}">⌨ Type</button> <button class="btn btn-xs btn-ghost" data-rm="${i}">✕</button></td></tr>`).join('');
      const acks = m.map((x) => x.ack), worst = Math.max(0, ...m.map((x) => x.worst));
      const rate = st.users.length * 1.2;
      const rpo = p.mode === 'async' ? p.lag : 0;
      $('#mr-stats').innerHTML = c.stats([
        { label: 'home region', value: st.home },
        { label: (p.mode === 'async' ? 'async pair' : 'sync voters'), value: p.mode === 'quorum' ? v.pair + ' / ' + v.third : v.pair },
        { label: 'commit (durable) cost', value: commitMs(st.home, p.mode) + ' ms', tone: commitMs(st.home, p.mode) > 40 ? 'warn' : 'good' },
        { label: 'median ack', value: median(acks) + ' ms', tone: median(acks) < 200 ? 'good' : 'bad' },
        { label: 'worst "sees others"', value: st.users.length > 1 ? worst + ' ms' : '—', tone: worst < 300 ? 'good' : 'bad' },
        { label: 'RPO on region loss', value: rpo ? sim.fmtMs(rpo) : '0', tone: rpo ? 'warn' : 'good' },
        { label: 'acked ops at risk (this doc)', value: (rate * rpo / 1000).toFixed(1), tone: rpo ? 'warn' : 'good' },
      ]);
    }

    function best(kind) {
      const p = P();
      let bestId = st.home, bestCost = Infinity;
      REGIONS.forEach((r) => {
        const m = metrics(r.id, p);
        const cost = kind === 'worst' ? Math.max(...m.map((x) => Math.max(x.ack, x.worst))) : median(m.map((x) => x.ack));
        if (cost < bestCost - 0.5) { bestCost = cost; bestId = r.id; }
      });
      log.log(`${kind === 'worst' ? 'Min worst-case' : 'Min median ack'} → home <b>${bestId}</b> (${Math.round(bestCost)} ms). ${kind === 'worst' ? 'Optimises the unluckiest collaborator.' : 'Optimises the typical edit; far-away users pay more.'}`, 'ok');
      st.home = bestId;
      render();
    }

    function typeFrom(i) {
      const u = st.users[i];
      if (!u) return;
      const p = P();
      const scale = 7; // real ms per simulated ms
      const one = (p.lm + rtt(u.r, st.home)) / 2;
      const cm = commitMs(st.home, p.mode);
      const [ux, uy] = proj(RB[u.r].lon, RB[u.r].lat);
      const [hx, hy] = proj(RB[st.home].lon, RB[st.home].lat);
      log.log(`t=0 ms <b style="color:${u.col}">${u.n}</b> types — local echo 0 ms; op batch sent to edge ${u.r}.`, 'info');
      const t0 = performance.now();
      packets.push({ x0: ux, y0: uy, x1: hx, y1: hy, t0, dur: Math.max(60, one * scale), col: u.col, done: () => {
        log.log(`t=${Math.round(one)} ms home ${st.home} transforms + assigns rev; commit ${cm} ms (${p.mode}).`, 'db');
        const t1 = performance.now() + cm * scale;
        packets.push({ x0: hx, y0: hy, x1: ux, y1: uy, t0: t1, dur: Math.max(60, one * scale), col: '#e2e8f0', done: () => log.log(`t=${Math.round(2 * one + cm + 1)} ms ${u.n} receives ack (pending → synchronized).`, 'ok') });
        st.users.forEach((v) => {
          if (v === u) return;
          const out = (p.lm + rtt(st.home, v.r)) / 2;
          const [vx, vy] = proj(RB[v.r].lon, RB[v.r].lat);
          packets.push({ x0: hx, y0: hy, x1: vx + 3, y1: vy + 3, t0: t1, dur: Math.max(60, out * scale), col: u.col, done: () => log.log(`t=${Math.round(one + cm + 1 + out)} ms <b style="color:${v.col}">${v.n}</b> (${v.r}) sees it.`, out + one + cm > 300 ? 'warn' : 'hit') });
        });
      } });
    }

    ctx.interval(() => {
      const now = performance.now();
      let html = '';
      for (let k = packets.length - 1; k >= 0; k--) {
        const pk = packets[k];
        if (now < pk.t0) continue;
        const f = Math.min(1, (now - pk.t0) / pk.dur);
        const x = pk.x0 + (pk.x1 - pk.x0) * f, y = pk.y0 + (pk.y1 - pk.y0) * f;
        html += `<circle cx="${x}" cy="${y}" r="4" fill="${pk.col}" stroke="#0b1020"/>`;
        if (f >= 1) { packets.splice(k, 1); pk.done && pk.done(); }
      }
      const g = $('#mr-pkts');
      if (g) g.innerHTML = html;
    }, 30);

    root.querySelectorAll('.mr-reg').forEach((g) => g.addEventListener('click', () => {
      st.home = g.dataset.r;
      log.log(`Home region set to <b>${st.home}</b> (${RB[st.home].name}). Pair: ${RB[st.home].pair}.`, 'info');
      render();
    }));
    $('#mr-add').addEventListener('click', () => { addUser($('#mr-add-r').value); render(); });
    $('#mr-rows').addEventListener('click', (e) => {
      const t = e.target.closest('button');
      if (!t) return;
      if (t.dataset.type != null) typeFrom(+t.dataset.type);
      if (t.dataset.rm != null) { st.users.splice(+t.dataset.rm, 1); render(); }
    });
    ['#mr-rep', '#mr-lm', '#mr-lag', '#mr-edge'].forEach((s) => $(s).addEventListener('input', render));
    $('#mr-rep').addEventListener('change', () => {
      const p = P();
      log.log(p.mode === 'async' ? 'Async: ack after in-region zonal quorum; pair lags behind → RPO ≈ lag.' : p.mode === 'sync' ? `Sync: ack waits for ${RB[st.home].pair} too (+${rtt(st.home, RB[st.home].pair)} ms). RPO 0.` : 'Quorum: 2 of 3 regions must persist (home + nearest voter). Survives a region, RPO 0.', 'info');
    });
    $('#mr-best').addEventListener('click', () => best('worst'));
    $('#mr-best2').addEventListener('click', () => best('median'));
    render();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 2: region failover with epochs                                   */
  /* ------------------------------------------------------------------ */
  function wireFailover(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const log = sim.logger($('#mr-f-log'));
    const LOCAL_SHARE = 0.4; // share of edits from clients whose nearest edge is the home region
    let S;
    function reset() {
      S = {
        t: 0, acc: 0, rand: sim.rng(7), A: { alive: true, iso: false }, leader: 'A', epoch: 42,
        leaseEnd: 10, logA: [], logB: [], repQ: [], head: 1000, headB: 1000, promoteAt: null, unreach: null,
        pending: 0, lost: 0, rec: 0, forks: 0, unavail: 0, forkPoint: null, degradedWarned: false, fencedLogged: false, waitLogged: false,
      };
      log.clear();
      log.log('Doc d123 homed in <b>eu-west1</b>, epoch 42, op log replicating to eu-west3.', 'info');
    }
    reset();
    const P = () => ({ rate: +$('#mr-f-rate').value, lag: +$('#mr-f-lag').value, mode: $('#mr-f-mode').value, det: +$('#mr-f-det').value, fence: $('#mr-f-fence').checked, auto: $('#mr-f-auto').checked, replay: $('#mr-f-replay').checked });
    const linkUp = () => S.A.alive && !S.A.iso;

    function commitAt(region, local, p) {
      // returns 'ok' | 'pending' | 'fork'
      if (region === 'A') {
        if (!S.A.alive) return 'pending';
        if (S.A.iso && !local) return 'pending';
        const fenced = p.fence && !linkUp() && S.t > S.leaseEnd - 1;
        if (fenced) {
          if (!S.fencedLogged) { log.log(`t=${S.t.toFixed(1)} eu-west1 cannot renew its lease → <b>self-fences</b> (stops acking) 1 s before lease end.`, 'warn'); S.fencedLogged = true; }
          return 'pending';
        }
        if (p.mode === 'sync' && !linkUp()) return 'pending';
        const isFork = S.leader === 'B';
        const e = { rev: isFork ? ++S.forkHead : ++S.head, ep: isFork ? S.epoch - 1 : S.epoch, st: isFork ? 'fork' : 'risk', t: S.t };
        S.logA.push(e);
        if (isFork) { S.forks++; return 'fork'; }
        if (p.mode === 'sync') { e.st = 'rep'; S.logB.push({ rev: e.rev, ep: e.ep, st: 'rep' }); S.headB = e.rev; }
        else S.repQ.push({ e, ready: S.t + p.lag });
        return 'ok';
      }
      // region B (new leader)
      const e = { rev: ++S.head, ep: S.epoch, st: 'new', t: S.t };
      S.logB.push(e);
      if (S.A.alive && !S.A.iso) S.logA.push({ rev: e.rev, ep: e.ep, st: 'new' });
      else if (p.mode === 'sync' && !S.degradedWarned) { log.log('eu-west3 is leader with <b>no reachable pair</b>: running degraded (async/none) — RPO &gt; 0 until eu-west1 heals.', 'warn'); S.degradedWarned = true; }
      return 'ok';
    }

    function promote(p, manual) {
      if (S.leader === 'B') { if (manual) log.log('eu-west3 is already the leader.', 'dim'); return; }
      if (p.fence && S.t < S.leaseEnd + 0.5) {
        if (!S.waitLogged) { log.log(`Promotion requested — waiting for eu-west1's lease to expire (lease_end ${S.leaseEnd.toFixed(1)} s + 0.5 s drift).`, 'warn'); S.waitLogged = true; }
        S.promoteAt = S.leaseEnd + 0.5;
        return;
      }
      S.leader = 'B';
      S.epoch++;
      S.promoteAt = null;
      S.forkPoint = S.headB;
      S.forkHead = S.head; // old leader (if it keeps going) continues numbering from its own head
      const lostOps = S.logA.filter((e) => e.st === 'risk');
      S.repQ = [];
      let recovered = 0;
      lostOps.forEach((e) => {
        if (p.replay && S.rand() < 0.88) { e.st = 'rec'; recovered++; } else { e.st = 'lost'; S.lost++; }
      });
      S.head = S.headB;
      log.log(`t=${S.t.toFixed(1)} <b>Spanner CAS</b>: doc_routes(d123) epoch ${S.epoch - 1} → <b>${S.epoch}</b>, home_region = eu-west3. New leader starts at replicated head <b>${S.headB}</b>.`, 'db');
      if (lostOps.length) {
        log.log(`${lostOps.length} acked-but-unreplicated ops (revs ${lostOps[0].rev}–${lostOps[lostOps.length - 1].rev}) are not in eu-west3.`, 'err');
        if (p.replay) {
          for (let i = 0; i < recovered; i++) { const e = { rev: ++S.head, ep: S.epoch, st: 'rec' }; S.logB.push(e); }
          S.rec += recovered;
          log.log(`Clients saw head go backwards (${lostOps[lostOps.length - 1].rev} → ${S.headB}) and re-submitted their own recent ops: <b>${recovered}</b> recovered, <b>${lostOps.length - recovered}</b> lost (authors closed their tabs).`, recovered ? 'ok' : 'warn');
        } else log.log(`No client replay: all ${lostOps.length} are <b>lost</b> although users saw "Saved".`, 'err');
      } else log.log('Nothing at risk — RPO 0 for this failover.', 'ok');
      if (S.pending) log.log(`Flushing ${S.pending} client-pending ops (never acked, so never lost) to the new leader.`, 'info');
      const pend = S.pending; S.pending = 0;
      for (let i = 0; i < pend; i++) commitAt('B', false, p);
      if (S.A.alive && S.A.iso && !p.fence) log.log('⚠ eu-west1 is alive, isolated and <b>not fenced</b>: its local clients keep writing at epoch 42 → SPLIT BRAIN.', 'err');
    }

    function tick() {
      const p = P();
      const dt = 0.25;
      S.t += dt;
      // lease renewal (needs to reach Spanner majority)
      if (S.leader === 'A' && linkUp()) { S.leaseEnd = S.t + 10; S.fencedLogged = false; }
      // replication
      if (linkUp() && S.leader === 'A') {
        while (S.repQ.length && S.repQ[0].ready <= S.t) {
          const q = S.repQ.shift();
          q.e.st = 'rep';
          S.logB.push({ rev: q.e.rev, ep: q.e.ep, st: 'rep' });
          S.headB = q.e.rev;
        }
      }
      // writes
      S.acc += p.rate * dt;
      let blocked = false;
      while (S.acc >= 1) {
        S.acc -= 1;
        const local = S.rand() < LOCAL_SHARE;
        let r;
        if (S.leader === 'A') r = commitAt('A', local, p);
        else if (local && S.A.alive && S.A.iso) r = p.fence ? 'pending' : commitAt('A', true, p);
        else r = commitAt('B', local, p);
        if (r === 'pending') { S.pending++; blocked = true; }
      }
      if (blocked) S.unavail += dt;
      // detection & auto failover
      if (S.leader === 'A' && !linkUp()) {
        if (S.unreach == null) S.unreach = S.t;
        if (p.auto && S.t - S.unreach >= p.det && S.promoteAt == null) { log.log(`t=${S.t.toFixed(1)} health probes from 2 regions: eu-west1 unreachable for ${p.det} s → auto failover.`, 'warn'); promote(p); }
      } else S.unreach = null;
      if (S.promoteAt != null && S.t >= S.promoteAt) promote(p);
      // flush pending if leader A is healthy again
      if (S.leader === 'A' && linkUp() && S.pending) { const n = S.pending; S.pending = 0; for (let i = 0; i < n; i++) commitAt('A', true, p); log.log(`Leader reachable again: ${n} queued client ops committed.`, 'ok'); }
      if (S.leader === 'B' && S.pending && !(S.A.alive && S.A.iso)) { const n = S.pending; S.pending = 0; for (let i = 0; i < n; i++) commitAt('B', false, p); log.log(`${n} queued client ops committed on eu-west3 (epoch ${S.epoch}).`, 'ok'); }
      draw(p);
    }

    function tape(list) {
      return `<div class="mr-tape">${list.slice(-56).map((e) => `<span class="${e.st}" title="rev ${e.rev} @epoch ${e.ep}"></span>`).join('')}</div>`;
    }
    function draw(p) {
      p = p || P();
      $('#mr-f-rate-v').textContent = p.rate + ' ops/s';
      $('#mr-f-lag-v').textContent = p.lag + ' s';
      $('#mr-f-det-v').textContent = p.det + ' s';
      $('#mr-f-clock').textContent = `t = ${S.t.toFixed(1)} s`;
      const A = $('#mr-f-A'), B = $('#mr-f-B');
      A.className = 'mr-rbox' + (S.leader === 'A' ? ' leader' : '') + (!S.A.alive ? ' dead' : S.A.iso ? ' iso' : '');
      B.className = 'mr-rbox' + (S.leader === 'B' ? ' leader' : '');
      const risk = S.logA.filter((e) => e.st === 'risk').length;
      A.innerHTML = `<h4><span>eu-west1 ${S.leader === 'A' ? '👑 leader' : 'follower'}</span><span class="pill">${!S.A.alive ? 'DOWN' : S.A.iso ? 'ISOLATED' : 'up'}</span></h4>
        <div class="small mono">log head ${S.logA.length ? S.logA[S.logA.length - 1].rev : 1000} · at risk ${risk}</div>${tape(S.logA)}`;
      B.innerHTML = `<h4><span>eu-west3 ${S.leader === 'B' ? '👑 leader' : 'replica'}</span><span class="pill">up</span></h4>
        <div class="small mono">log head ${S.logB.length ? S.logB[S.logB.length - 1].rev : 1000}</div>${tape(S.logB)}`;
      $('#mr-f-link').className = 'mr-link' + (linkUp() ? '' : ' cut');
      $('#mr-f-route').innerHTML = `<div class="dim">Spanner · doc_routes</div>d123 → <b>${S.leader === 'A' ? 'eu-west1' : 'eu-west3'}</b><br>epoch <b>${S.epoch}</b><br>lease_end ${S.leader === 'A' ? S.leaseEnd.toFixed(1) + ' s' : '(new owner)'}`;
      $('#mr-f-clients').innerHTML = `clients pending (unacked, safe): <b>${S.pending}</b>`;
      $('#mr-f-stats').innerHTML = c.stats([
        { label: 'epoch', value: S.epoch },
        { label: 'acked, at risk now', value: risk, tone: risk ? 'warn' : 'good' },
        { label: 'acked ops LOST', value: S.lost, tone: S.lost ? 'bad' : 'good' },
        { label: 'recovered by clients', value: S.rec, tone: S.rec ? 'good' : undefined },
        { label: 'split-brain forked ops', value: S.forks, tone: S.forks ? 'bad' : 'good' },
        { label: 'write-unavailable time', value: S.unavail.toFixed(1) + ' s', tone: S.unavail > 30 ? 'bad' : S.unavail ? 'warn' : 'good' },
      ]);
    }

    $('#mr-f-kill').addEventListener('click', () => { if (!S.A.alive) return; S.A.alive = false; log.log(`t=${S.t.toFixed(1)} 💥 eu-west1 is DOWN. ${S.logA.filter((e) => e.st === 'risk').length} acked ops not yet in eu-west3.`, 'err'); draw(); });
    $('#mr-f-iso').addEventListener('click', () => { if (!S.A.alive || S.A.iso) return; S.A.iso = true; log.log(`t=${S.t.toFixed(1)} ✂ eu-west1 isolated: alive, local EU clients still reach it, but no replication and no Spanner (no lease renewal).`, 'warn'); draw(); });
    $('#mr-f-promote').addEventListener('click', () => promote(P(), true));
    $('#mr-f-heal').addEventListener('click', () => {
      if (S.A.alive && !S.A.iso) return;
      S.A.alive = true; S.A.iso = false;
      if (S.leader === 'B') {
        const orphans = S.logA.filter((e) => e.st === 'fork' || e.st === 'lost' || e.st === 'rec');
        log.log(`t=${S.t.toFixed(1)} ♻ eu-west1 back as <b>follower</b>. Orphaned tail at old epoch: ${orphans.length} ops (${S.forks} split-brain forks). They are diffed against the new history, never merged by rev number; un-recovered content is offered to authors as "recovered changes".`, S.forks ? 'err' : 'warn');
        S.logA = S.logB.map((e) => ({ rev: e.rev, ep: e.ep, st: e.st === 'new' || e.st === 'rec' ? e.st : 'rep' }));
      } else log.log(`t=${S.t.toFixed(1)} ♻ eu-west1 reachable again before failover; lease renews and replication catches up.`, 'ok');
      draw();
    });
    $('#mr-f-reset').addEventListener('click', () => { reset(); draw(); });
    ['#mr-f-rate', '#mr-f-lag', '#mr-f-det'].forEach((s) => $(s).addEventListener('input', () => draw()));
    $('#mr-f-mode').addEventListener('change', () => log.log($('#mr-f-mode').value === 'sync' ? 'Sync mode: every ack waits for eu-west3 (+~9 ms). Nothing is ever "at risk" — but writes stall if the pair is unreachable.' : 'Async mode: ack after in-region quorum; eu-west3 trails by the lag.', 'info'));
    ctx.interval(tick, 100);
    draw();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 3: TrueTime commit wait                                          */
  /* ------------------------------------------------------------------ */
  function wireTT(root, ctx) {
    const $ = (s) => root.querySelector(s);
    let anim = null, cursor = 0;
    const P = () => ({ eps: +$('#mr-eps').value, skew: +$('#mr-skew').value, gap: +$('#mr-gap').value, paxos: +$('#mr-paxos').value, cw: $('#mr-cw').checked });
    function model(p) {
      const t1 = 10, eP = Math.min(2, p.eps);
      const s1 = t1 + eP + p.eps;
      const waitEnd = t1 + 2 * p.eps;               // TT.now().earliest > s1  ⇔  t + eP - eps > s1
      const paxEnd = t1 + p.paxos;
      const ack1 = p.cw ? Math.max(waitEnd, paxEnd) : paxEnd;
      const t2 = ack1 + p.gap;
      const s2 = t2 + p.skew + p.eps;
      const ack2 = t2 + (p.cw ? Math.max(2 * p.eps, p.paxos) : p.paxos);
      return { t1, eP, s1, waitEnd, paxEnd, ack1, t2, s2, ack2, ok: s2 > s1, broken: Math.abs(p.skew) > p.eps };
    }
    function draw(upTo) {
      const p = P();
      $('#mr-eps-v').textContent = p.eps + ' ms';
      $('#mr-skew-v').textContent = (p.skew > 0 ? '+' : '') + p.skew + ' ms';
      $('#mr-gap-v').textContent = p.gap + ' ms';
      $('#mr-paxos-v').textContent = p.paxos + ' ms';
      const m = model(p);
      const tMax = Math.max(m.ack2, m.s2, m.s1) + 6;
      const X = (t) => 90 + (t / tMax) * 650;
      const show = (t) => upTo == null || t <= upTo;
      let g = '';
      // axis
      g += `<line x1="90" y1="205" x2="740" y2="205" stroke="#334155"/>`;
      for (let t = 0; t <= tMax; t += tMax > 60 ? 10 : 5) g += `<line x1="${X(t)}" y1="201" x2="${X(t)}" y2="209" stroke="#475569"/><text x="${X(t) - 6}" y="222">${t}</text>`;
      g += `<text x="6" y="209">true time (ms)</text>`;
      // rows
      g += `<text x="6" y="48" style="fill:#93c5fd">Server P</text><text x="6" y="60" class="dim">T1: remove Bob</text>`;
      g += `<text x="6" y="128" style="fill:#f9a8d4">Server Q</text><text x="6" y="140">T2: add secret</text>`;
      g += `<line x1="90" y1="52" x2="740" y2="52" stroke="#1e293b"/><line x1="90" y1="132" x2="740" y2="132" stroke="#1e293b"/>`;
      if (show(m.t1)) {
        g += `<rect x="${X(m.t1 + m.eP - p.eps)}" y="30" width="${X(m.t1 + m.eP + p.eps) - X(m.t1 + m.eP - p.eps)}" height="10" fill="#1d4ed8" opacity=".6"/><text x="${X(m.t1 + m.eP - p.eps)}" y="26">TT.now() at P = [${m.t1 + m.eP - p.eps}, ${m.t1 + m.eP + p.eps}]</text>`;
        g += `<circle cx="${X(m.t1)}" cy="52" r="4" fill="#93c5fd"/><text x="${X(m.t1) - 10}" y="70">start</text>`;
      }
      if (show(m.t1 + 0.1)) {
        g += `<line x1="${X(m.s1)}" y1="22" x2="${X(m.s1)}" y2="190" stroke="#60a5fa" stroke-dasharray="4 3"/><text x="${X(m.s1) + 3}" y="188" style="fill:#60a5fa">s1=${m.s1}</text>`;
        g += `<rect x="${X(m.t1)}" y="46" width="${X(m.paxEnd) - X(m.t1)}" height="5" fill="#64748b"/><text x="${X(m.t1)}" y="84" class="dim">paxos ${p.paxos} ms</text>`;
        if (p.cw) g += `<rect x="${X(m.t1)}" y="54" width="${X(m.waitEnd) - X(m.t1)}" height="5" fill="#eab308"/><text x="${X(m.t1) + 60}" y="84" style="fill:#eab308">commit wait ≈ 2ε = ${2 * p.eps} ms</text>`;
      }
      if (show(m.ack1)) g += `<circle cx="${X(m.ack1)}" cy="52" r="5" fill="#22c55e"/><text x="${X(m.ack1) + 6}" y="48" style="fill:#86efac">T1 acked @${m.ack1}</text>`;
      if (show(m.t2)) {
        g += `<rect x="${X(m.t2 + p.skew - p.eps)}" y="110" width="${X(m.t2 + p.skew + p.eps) - X(m.t2 + p.skew - p.eps)}" height="10" fill="#be185d" opacity=".6"/><text x="${X(m.t2 + p.skew - p.eps)}" y="106">TT.now() at Q = [${m.t2 + p.skew - p.eps}, ${m.t2 + p.skew + p.eps}]</text>`;
        g += `<circle cx="${X(m.t2)}" cy="132" r="4" fill="#f9a8d4"/><text x="${X(m.t2) - 10}" y="150">start (after T1 ack)</text>`;
        g += `<line x1="${X(m.s2)}" y1="102" x2="${X(m.s2)}" y2="190" stroke="#f472b6" stroke-dasharray="4 3"/><text x="${X(m.s2) + 3}" y="174" style="fill:#f472b6">s2=${m.s2}</text>`;
      }
      if (show(m.ack2)) g += `<circle cx="${X(m.ack2)}" cy="132" r="5" fill="#22c55e"/><text x="${X(m.ack2) + 6}" y="128" style="fill:#86efac">T2 acked</text>`;
      if (upTo == null || upTo >= tMax - 6) {
        if (!m.ok) g += `<rect x="${X(Math.min(m.s1, m.s2))}" y="160" width="${Math.abs(X(m.s1) - X(m.s2))}" height="14" fill="#ef4444" opacity=".35"/><text x="${X(Math.min(m.s1, m.s2))}" y="198" style="fill:#fca5a5">snapshot reads here see T2 but not T1</text>`;
      }
      if (upTo != null) g += `<line x1="${X(Math.min(upTo, tMax))}" y1="14" x2="${X(Math.min(upTo, tMax))}" y2="205" stroke="#f97316" stroke-width="1.5"/>`;
      $('#mr-tt').innerHTML = g;
      const v = $('#mr-ttv');
      if (m.broken) v.innerHTML = `<div class="mr-verdict bad">Q's clock error (${p.skew} ms) is outside ±ε — TrueTime's contract is broken. Real Spanner servers whose clocks drift beyond ε evict themselves (time masters + Marzullo checks).</div>`;
      else if (m.ok) v.innerHTML = `<div class="mr-verdict ok">✓ External consistency: T2 started after T1 was acked and got s2 = ${m.s2} &gt; s1 = ${m.s1}. Any snapshot that contains the secret also contains "Bob removed". ${p.cw ? `Commit latency = max(paxos ${p.paxos}, 2ε ${2 * p.eps}) = ${m.ack1 - m.t1} ms — ${p.paxos >= 2 * p.eps ? 'the wait was fully hidden under Paxos.' : 'here the wait is visible because Paxos is faster than 2ε.'}` : 'Lucky: Paxos took longer than the clock uncertainty, so order held anyway.'}</div>`;
      else v.innerHTML = `<div class="mr-verdict bad">✗ Order violated: T2 began after T1 was acked, yet s2 = ${m.s2} &lt; s1 = ${m.s1}. A reader at timestamp ${m.s2}…${m.s1 - 1} sees the secret paragraph while Bob is still on the ACL — the <b>new-enemy problem</b>. Turn commit wait back on.</div>`;
    }
    $('#mr-ttrun').addEventListener('click', () => {
      if (anim) clearInterval(anim);
      const m = model(P());
      const tMax = Math.max(m.ack2, m.s2, m.s1) + 6;
      cursor = 0;
      anim = ctx.interval(() => {
        cursor += tMax / 60;
        draw(cursor);
        if (cursor >= tMax) { clearInterval(anim); anim = null; draw(null); }
      }, 30);
    });
    ['#mr-eps', '#mr-skew', '#mr-gap', '#mr-paxos', '#mr-cw'].forEach((s) => $(s).addEventListener('input', () => draw(null)));
    $('#mr-cw').addEventListener('change', () => draw(null));
    draw(null);
  }

  /* ------------------------------------------------------------------ */
  /* Lab 4: residency & migration                                         */
  /* ------------------------------------------------------------------ */
  function wireMigrate(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const log = sim.logger($('#mr-m-log'));
    const DOCS = [
      { name: 'Q3 board memo', home: 'eu-west1', policy: 'EU', edits: { 'eu-west1': 30, 'eu-west3': 50, 'eu-west2': 12, 'us-east1': 8 } },
      { name: 'Launch plan', home: 'us-east1', policy: null, edits: { 'us-west1': 70, 'us-east1': 18, 'eu-west1': 12 } },
      { name: 'APAC sales playbook', home: 'us-west1', policy: null, edits: { 'asia-se1': 45, 'au-se1': 25, 'asia-ne1': 20, 'us-west1': 10 } },
    ];
    const PH = [['COPY', 'snapshot + history to target'], ['CATCH-UP', 'stream op tail, lag ↓'], ['FREEZE', 'pause acks, drain'], ['FLIP', 'epoch +1 in Spanner'], ['REDIRECT', 'clients reconnect'], ['CLEANUP', 'old copies → GC']];
    let run = null;
    const doc = () => DOCS[+$('#mr-m-doc').value];
    const allowed = (d) => REGIONS.filter((r) => !d.policy || r.j === d.policy || (d.policy === 'EU' && EU_LIKE[r.j]));
    function wMedian(d, home) {
      const s = Object.entries(d.edits).map(([r, n]) => [rtt(r, home), n]).sort((a, b) => a[0] - b[0]);
      const half = s.reduce((a, x) => a + x[1], 0) / 2;
      let acc = 0;
      for (const [ms, n] of s) { acc += n; if (acc >= half) return ms; }
      return 0;
    }
    function phases(cur, state) {
      $('#mr-m-phases').innerHTML = PH.map(([n, d], i) => `<div class="mr-phase ${i < cur ? 'done' : i === cur ? (state === 'fail' ? 'fail' : 'on') : ''}"><b>${i + 1}. ${n}</b>${d}</div>`).join('');
    }
    function render() {
      const d = doc(), tgt = $('#mr-m-tgt').value;
      $('#mr-m-size-v').textContent = $('#mr-m-size').value + ' MB';
      $('#mr-m-rate-v').textContent = $('#mr-m-rate').value + ' ops/s';
      $('#mr-m-bw-v').textContent = $('#mr-m-bw').value + ' ops/s';
      const tot = Object.values(d.edits).reduce((a, b) => a + b, 0);
      $('#mr-m-bars').innerHTML = `<div class="small muted">Edit share by region (7 days) · RTT to current home <b>${d.home}</b> → target <b>${tgt}</b></div>` +
        Object.entries(d.edits).sort((a, b) => b[1] - a[1]).map(([r, n]) => `<div class="bar"><span class="n mono">${r}</span><span class="v" style="width:${(n / tot) * 160}px"></span><span class="mono small">${Math.round((n / tot) * 100)}% · ${rtt(r, d.home)} → ${rtt(r, tgt)} ms</span></div>`).join('');
      const ok = allowed(d).some((r) => r.id === tgt);
      const pairOk = !d.policy || RB[RB[tgt].pair].j === d.policy;
      const gain = wMedian(d, d.home) - wMedian(d, tgt);
      const share = (d.edits[d.home] || 0) / tot;
      $('#mr-m-policy').innerHTML = c.table(['Check', 'Result'], [
        ['Residency policy', d.policy ? `${d.policy} only → target ${RB[tgt].j}: ${ok ? '<span class="mr-ok">allowed</span>' : '<span class="mr-badv">BLOCKED</span>'}` : '<span class="dim">none</span>'],
        ['Target\'s backup pair', `${RB[tgt].pair} (${RB[RB[tgt].pair].j}) ${pairOk ? '<span class="mr-ok">✓</span>' : '<span class="mr-badv">✗ leaves jurisdiction</span>'}`],
        ['Edit-weighted median RTT', `${wMedian(d, d.home)} ms → ${wMedian(d, tgt)} ms (${gain >= 0 ? '−' : '+'}${Math.abs(gain)} ms)`],
        ['Hysteresis (gain ≥ 50 ms, home share &lt; 20 %)', gain >= 50 && share < 0.2 ? '<span class="mr-ok">worth moving</span>' : `<span class="mr-meh">not worth it (gain ${gain} ms, home share ${Math.round(share * 100)} %)</span>`],
      ]);
      if (!run) phases(-1);
    }
    function suggest() {
      const d = doc();
      const best = allowed(d).filter((r) => !d.policy || RB[r.pair].j === d.policy).sort((a, b) => wMedian(d, a.id) - wMedian(d, b.id))[0];
      $('#mr-m-tgt').value = best.id;
      log.log(`Suggested <b>${best.id}</b>: lowest edit-weighted median RTT (${wMedian(d, best.id)} ms) among ${d.policy ? d.policy + '-only' : 'all'} regions with an in-jurisdiction pair.`, 'ok');
      render();
    }
    function start() {
      if (run) return;
      const d = doc(), tgt = $('#mr-m-tgt').value;
      const size = +$('#mr-m-size').value, rate = +$('#mr-m-rate').value, bw = +$('#mr-m-bw').value;
      log.clear();
      if (tgt === d.home) { log.log('Target equals current home — nothing to do.', 'dim'); return; }
      if (!allowed(d).some((r) => r.id === tgt)) { phases(0, 'fail'); log.log(`Policy check failed: "${d.name}" is ${d.policy}-only; ${tgt} is in ${RB[tgt].j}. Migration refused before any byte moves.`, 'err'); return; }
      const R = rtt(d.home, tgt);
      const copyRate = 100; // MB/s cross-region bulk copy
      const st = { ph: 0, t: 0, copied: 0, lag: 0, frozenMs: 0, epoch: 42, startRev: 1200 };
      log.log(`Migrating "${d.name}" ${d.home} → ${tgt} (RTT ${R} ms). Snapshot @rev ${st.startRev}.`, 'info');
      run = ctx.interval(() => {
        const dt = 0.2;
        st.t += dt;
        if (st.ph === 0) {
          st.copied += copyRate * dt; st.lag += rate * dt;
          if (st.copied >= size) { st.ph = 1; log.log(`t=${st.t.toFixed(1)} s COPY done (${size} MB). Op tail behind: ${Math.round(st.lag)} ops.`, 'db'); }
        } else if (st.ph === 1) {
          st.lag = Math.max(0, st.lag + (rate - bw) * dt);
          if (st.lag <= bw * 0.2) { st.ph = 2; log.log(`t=${st.t.toFixed(1)} s CATCH-UP converged: lag ${Math.round(st.lag)} ops (&lt; 200 ms of streaming).`, 'ok'); }
          else if (st.t > 40) { phases(1, 'fail'); log.log(`CATCH-UP never converges: incoming ${rate} ops/s ≥ stream ${bw} ops/s. Fix: batch/compress the tail, raise stream rate, or migrate off-peak. Aborted — old home still authoritative, no harm done.`, 'err'); clearInterval(run); run = null; return; }
        } else if (st.ph === 2) {
          st.frozenMs = Math.round((st.lag / bw) * 1000 + R + 40);
          log.log(`FREEZE: old leader stops acking; ${Math.round(rate * st.frozenMs / 1000)} client ops wait as <i>pending</i> for ~${st.frozenMs} ms (drain ${Math.round(st.lag)} ops + 1 RTT + Spanner commit).`, 'warn');
          st.ph = 3;
        } else if (st.ph === 3) {
          log.log(`FLIP: Spanner txn — doc_routes epoch ${st.epoch} → ${st.epoch + 1}, home_region = ${tgt}; documents.home_region updated in the same txn.`, 'db');
          st.ph = 4;
        } else if (st.ph === 4) {
          log.log(`REDIRECT: old leader answers RETRY_ELSEWHERE{${tgt}, epoch ${st.epoch + 1}}; edges refresh routes; clients resend pending ops. Median RTT ${wMedian(d, d.home)} → ${wMedian(d, tgt)} ms.`, 'ok');
          st.ph = 5;
        } else if (st.ph === 5) {
          log.log(`CLEANUP: old region keeps a read-only copy for 7 days (rollback), then deletes op log/snapshots${d.policy ? ' and writes a residency audit record' : ''}. Total ${st.t.toFixed(1)} s, write freeze ${st.frozenMs} ms.`, 'ok');
          $('#mr-m-stats').innerHTML = c.stats([
            { label: 'total migration time', value: st.t.toFixed(1) + ' s' },
            { label: 'write freeze', value: st.frozenMs + ' ms', tone: st.frozenMs < 1000 ? 'good' : 'warn' },
            { label: 'ops queued at clients', value: Math.round(rate * st.frozenMs / 1000) },
            { label: 'acked ops lost', value: '0', tone: 'good' },
            { label: 'epoch', value: `${st.epoch} → ${st.epoch + 1}` },
          ]);
          d.home = tgt;
          st.ph = 6; phases(6); clearInterval(run); run = null; render(); return;
        }
        phases(st.ph);
        $('#mr-m-stats').innerHTML = c.stats([
          { label: 'elapsed', value: st.t.toFixed(1) + ' s' },
          { label: 'copied', value: Math.min(size, Math.round(st.copied)) + ' / ' + size + ' MB' },
          { label: 'tail lag', value: Math.round(st.lag) + ' ops', tone: st.ph === 1 && rate >= bw ? 'bad' : undefined },
        ]);
      }, 100);
    }
    $('#mr-m-doc').addEventListener('change', () => { $('#mr-m-tgt').value = doc().home; render(); });
    $('#mr-m-tgt').addEventListener('change', render);
    ['#mr-m-size', '#mr-m-rate', '#mr-m-bw'].forEach((s) => $(s).addEventListener('input', render));
    $('#mr-m-suggest').addEventListener('click', suggest);
    $('#mr-m-run').addEventListener('click', start);
    $('#mr-m-tgt').value = doc().home;
    render();
  }

  CA.register({
    id: 'multi-region-consistency',
    section: 'global',
    order: 180,
    title: 'Multi-Region & Consistency',
    level: 'Expert',
    minutes: 40,
    labs: 4,
    tags: ['multi-region', 'home region', 'spanner', 'truetime', 'replication', 'rpo', 'failover', 'epochs', 'data residency', 'cells'],
    summary: 'One leader per doc, smartly placed: home regions, edge gateways, Spanner/TrueTime for global metadata, op-log RPO, region failover with epochs, residency and live doc migration.',
    render(root, ctx) {
      root.innerHTML = STYLE + sIntro() + sLatency() + sLabMap() + sEdge() + sSpanner() + sReplication() + sFailover() + sResidency() + sCells() + sDialogue() + sScenarios() + sHard() + sQuiz() + sTakeaways();
      wireMap(root, ctx);
      wireTT(root, ctx);
      wireFailover(root, ctx);
      wireMigrate(root, ctx);
    },
  });
})();
