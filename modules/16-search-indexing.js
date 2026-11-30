/* Module 16 — Search & Indexing: change stream → debouncer → indexer, inverted index, ACL-aware search, Recent / Shared with me */
(function () {
  const { c, sim } = CA;

  const CODE = {
    outbox: `
-- S3: the op commit and the "something changed" event commit in ONE shard-local transaction (outbox pattern).
-- The op itself lives in Bigtable; the SQL shard only bumps metadata + writes the outbox row.
BEGIN;
UPDATE documents SET head_rev = $rev, updated_at = now()
 WHERE id = $doc AND head_rev = $rev - 1 AND owner_epoch = $epoch;     -- fenced (see module 07)
INSERT INTO outbox (aggregate_id, type, payload)
VALUES ($doc, 'doc.edited', jsonb_build_object('rev', $rev, 'author', $uid, 'ts', now()));
COMMIT;
-- A relay (Debezium / custom tailer) publishes outbox rows to Kafka topic doc-changes, key = doc_id,
-- then deletes them. Same key → same partition → per-doc ordering is preserved for every consumer.`,
    goDebounce: `
// Search indexer front half: consume doc-changes, collapse bursts per doc, emit reindex jobs.
// quiet = 5s (flush after the user pauses), maxWait = 30s (never stale longer than this while typing).
type pending struct {
	firstEdit time.Time // oldest edit not yet searchable -> freshness clock starts here
	lastEdit  time.Time
	headRev   int64
}

type Debouncer struct {
	quiet, maxWait time.Duration
	mu             sync.Mutex
	docs           map[string]*pending // bounded: only docs edited in the last maxWait
	out            chan<- ReindexJob
}

func (d *Debouncer) OnChange(ev ChangeEvent) {
	d.mu.Lock()
	defer d.mu.Unlock()
	p, ok := d.docs[ev.DocID]
	if !ok {
		p = &pending{firstEdit: ev.Ts}
		d.docs[ev.DocID] = p
	}
	p.lastEdit = ev.Ts
	if ev.Rev > p.headRev {
		p.headRev = ev.Rev
	}
}

// Tick runs every 500 ms. Kafka offsets are committed only up to the oldest
// still-pending event, so a crash re-reads (at-least-once) instead of losing edits.
func (d *Debouncer) Tick(now time.Time) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for id, p := range d.docs {
		if now.Sub(p.lastEdit) >= d.quiet || now.Sub(p.firstEdit) >= d.maxWait {
			d.out <- ReindexJob{DocID: id, MinRev: p.headRev, Since: p.firstEdit}
			delete(d.docs, id)
		}
	}
}`,
    pyIndexer: `
# Search indexer back half: turn a reindex job into ONE Elasticsearch document write.
# Idempotent + order-safe: ES external versioning = head_rev, so a slow, older job can never
# overwrite a newer one (it gets a 409 version_conflict, which we treat as success).
def handle(job):
    meta = docs_shard(job.doc_id).fetch_one(
        "SELECT title, owner_id, head_rev, updated_at, deleted_at FROM documents WHERE id = %s",
        job.doc_id)
    if meta is None or meta.deleted_at:
        es.delete(index="docs", id=job.doc_id, ignore=[404])   # trashed docs leave search
        return
    text = text_projection.get(job.doc_id, at_least_rev=job.min_rev)  # snapshot + tail, plain text only
    principals = authz.expand_doc_principals(job.doc_id)  # ['user:42','group:eng@acme.com','domain:acme.com']
    es.index(
        index="docs", id=job.doc_id,
        version=meta.head_rev, version_type="external",
        routing=tenant_of(meta.owner_id),                      # see section 7
        document={
            "title": meta.title, "body": text[:1_020_000],
            "acl_principals": principals, "owner": meta.owner_id,
            "updated_at": meta.updated_at, "head_rev": meta.head_rev,
        })
    metrics.freshness_lag.observe(time.time() - job.since)   # the SLO you page on`,
    esMapping: `
PUT /docs-v7
{
  "settings": {
    "number_of_shards": 64, "number_of_replicas": 1,
    "refresh_interval": "5s",
    "analysis": {
      "analyzer": {
        "doc_text":    { "tokenizer": "standard", "filter": ["lowercase", "asciifolding", "english_stemmer"] },
        "title_prefix":{ "tokenizer": "standard", "filter": ["lowercase", "edge_2_15"] }
      },
      "filter": {
        "english_stemmer": { "type": "stemmer", "language": "light_english" },
        "edge_2_15":       { "type": "edge_ngram", "min_gram": 2, "max_gram": 15 }
      }
    }
  },
  "mappings": {
    "_routing": { "required": true },
    "properties": {
      "title":          { "type": "text", "analyzer": "doc_text",
                          "fields": { "prefix": { "type": "text", "analyzer": "title_prefix", "search_analyzer": "standard" } } },
      "body":           { "type": "text", "analyzer": "doc_text", "index_options": "positions" },
      "acl_principals": { "type": "keyword" },
      "owner":          { "type": "keyword" },
      "updated_at":     { "type": "date" },
      "head_rev":       { "type": "long", "index": false }
    }
  }
}
POST /_aliases { "actions": [ { "add": { "index": "docs-v7", "alias": "docs" } } ] }`,
    esQuery: `
GET /docs/_search?routing=acme.com
{
  "size": 10,
  "query": {
    "function_score": {
      "query": {
        "bool": {
          "must":   [{ "multi_match": { "query": "q3 roadmap", "fields": ["title^3", "title.prefix^2", "body"] } }],
          "filter": [{ "terms": { "acl_principals": ["user:42", "group:eng@acme.com", "group:all-staff@acme.com", "domain:acme.com"] } }]
        }
      },
      "functions": [
        { "gauss": { "updated_at": { "origin": "now", "scale": "30d", "decay": 0.5 } }, "weight": 1 }
      ],
      "boost_mode": "multiply"
    }
  },
  "highlight": { "fields": { "body": { "fragment_size": 120, "number_of_fragments": 1 } } }
}`,
    javaRecheck: `
// Defense in depth: the index ACL may lag a revocation by seconds. Re-check ONLY the page we show.
List<Hit> page = es.search(query, /* size */ 15);           // over-fetch a little
CheckResult[] ok = authz.bulkCheck(                          // ONE Zanzibar RPC, ~3-5 ms p50
    page.stream().map(h -> new CheckRequest("doc:" + h.docId(), "viewer", "user:" + userId))
        .toList(),
    Consistency.atLeastAsFresh(zookieFromSession));          // no "new enemy": see the revocation
List<Hit> visible = new ArrayList<>();
for (int i = 0; i < page.size() && visible.size() < 10; i++) {
  if (ok[i].allowed()) visible.add(page.get(i));
  else staleAclCounter.increment();                          // alert if this is ever non-trivial
}
return visible;  // the snippet/highlight is computed only for visible hits`,
    sqlRecentS1: `
-- S0/S1: "Recent" = docs I own, newest first. Index-only, fine for 100 K docs.
SELECT id, title, updated_at FROM documents
 WHERE owner_id = $me AND deleted_at IS NULL
 ORDER BY updated_at DESC LIMIT 50;                 -- uses documents_owner_recent

-- S1: "Shared with me" = join through doc_acl. Needs ACL principal index.
CREATE INDEX doc_acl_principal ON doc_acl (principal_type, principal_id, doc_id);
SELECT d.id, d.title, d.updated_at, a.role
  FROM doc_acl a JOIN documents d ON d.id = a.doc_id
 WHERE ((a.principal_type = 'user'  AND a.principal_id = $me)
     OR (a.principal_type = 'group' AND a.principal_id = ANY($my_groups)))
   AND a.role <> 'owner' AND d.deleted_at IS NULL
 ORDER BY d.updated_at DESC LIMIT 50;               -- sort AFTER the join: reads every share row`,
    sqlRecentS3: `
-- S3+: user_docs keyspace, sharded by user_id (Vitess vindex = hash(user_id)).
CREATE TABLE user_docs (
  user_id        BIGINT NOT NULL,
  doc_id         UUID   NOT NULL,
  role           TEXT   NOT NULL,           -- owner | editor | commenter | viewer
  via            TEXT   NOT NULL,           -- direct | group:<id> | link_opened
  title          TEXT   NOT NULL,           -- denormalised: list pages need no doc-shard reads
  owner_name     TEXT,
  shared_at      TIMESTAMPTZ,
  last_opened_at TIMESTAMPTZ,
  doc_updated_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, doc_id)
);
CREATE INDEX ud_recent ON user_docs (user_id, last_opened_at DESC);
CREATE INDEX ud_shared ON user_docs (user_id, shared_at DESC) WHERE role <> 'owner';

-- Recent: ONE shard, one index range, 50 rows.
SELECT doc_id, title, owner_name, last_opened_at FROM user_docs
 WHERE user_id = $me ORDER BY last_opened_at DESC LIMIT 50;
-- Shared with me: ONE shard, partial index, 50 rows.
SELECT doc_id, title, owner_name, shared_at FROM user_docs
 WHERE user_id = $me AND role <> 'owner' ORDER BY shared_at DESC LIMIT 50;`,
    goFanout: `
// acl-changes consumer → user_docs. Group shares are expanded HERE (async), not at read time.
func (c *Fanout) OnAclChange(ev AclChange) error {
	switch ev.Subject.Type {
	case "user":
		return c.userDocs.Upsert(ev.Subject.ID, ev.DocID, ev.Role, "direct", ev.Ts)
	case "group":
		// group of 40 K → 40 K upserts, batched 500 per shard RPC, rate-limited per doc
		return c.authz.ExpandMembers(ev.Subject, func(batch []UserID) error {
			return c.userDocs.BulkUpsert(batch, ev.DocID, ev.Role, "group:"+ev.Subject.ID, ev.Ts)
		})
	case "domain", "anyone":
		return nil // never fanned out: these docs show up in search (via principal), not in "Shared with me"
	}
	return nil
}`,
  };

  CA.register({
    id: 'search-indexing',
    section: 'platform',
    order: 160,
    title: 'Search & Indexing',
    level: 'Expert',
    minutes: 70,
    labs: 4,
    tags: ['search', 'elasticsearch', 'inverted index', 'BM25', 'debounce', 'change stream', 'ACL', 'zanzibar', 'user_docs', 'freshness'],
    summary: 'Full-text search over 20 B docs where every result must be one YOU may see: change stream → debouncer → indexer, inverted index and ranking, the three ways to make search ACL-aware (and how each one leaks, lags or explodes), and why "Recent" / "Shared with me" are not search at all.',
    render(root, ctx) {
      root.innerHTML = RENDER_HTML();
      wireIndexingLab(root, ctx);
      wireInvertedLab(root, ctx);
      wireAclLab(root, ctx);
      wirePlanLab(root, ctx);
    },
  });

  /* ------------------------------------------------------------------ */
  /* Page HTML                                                          */
  /* ------------------------------------------------------------------ */
  function RENDER_HTML() {
    return `
<style>
  .m-search-indexing .si-docs { display:grid; grid-template-columns:repeat(auto-fill, 14px); gap:3px; padding:8px; background:#070b16; border:1px solid var(--border); border-radius:8px; min-height:40px; }
  .m-search-indexing .si-docs i { width:14px; height:14px; border-radius:3px; background:#1e293b; display:block; transition:background .15s; }
  .m-search-indexing .si-docs i.t { background:#3b82f6; }
  .m-search-indexing .si-docs i.p { background:#eab308; }
  .m-search-indexing .si-docs i.q { background:#ef4444; }
  .m-search-indexing .si-docs i.ok { background:#22c55e; }
  .m-search-indexing .si-legend { display:flex; flex-wrap:wrap; gap:14px; font-size:12px; color:var(--muted); margin:6px 0; }
  .m-search-indexing .si-legend b { display:inline-block; width:11px; height:11px; border-radius:3px; margin-right:5px; vertical-align:-1px; }
  .m-search-indexing .si-pipe { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin:10px 0; }
  .m-search-indexing .si-pipe .node { min-width:118px; }
  .m-search-indexing .si-pipe .arr { color:var(--dim); font-size:18px; }
  .m-search-indexing .si-pipe .node .v { font-family:var(--mono); font-size:15px; font-weight:700; }
  .m-search-indexing .si-charts canvas { height:180px; }
  .m-search-indexing #si-log, .m-search-indexing #sa-log { height:120px; }
  .m-search-indexing .ix-docs { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:10px; }
  .m-search-indexing .ix-docs textarea { width:100%; height:70px; resize:vertical; font-size:12.5px; }
  .m-search-indexing .ix-docs input[type=text] { width:100%; font-weight:600; margin-bottom:4px; }
  .m-search-indexing .ix-doc { background:#070b16; border:1px solid var(--border); border-radius:8px; padding:8px; }
  .m-search-indexing .ix-doc .meta { font-size:11.5px; color:var(--muted); margin-top:3px; }
  .m-search-indexing .tok { display:inline-block; margin:2px; padding:1px 7px; border-radius:6px; background:#1e3a8a66; border:1px solid #1d4ed8; font-family:var(--mono); font-size:12px; }
  .m-search-indexing .tok.drop { background:#3f1d1d; border-color:#7f1d1d; text-decoration:line-through; color:#fca5a5; }
  .m-search-indexing .tok.stem { background:#3b2f0b; border-color:#a16207; }
  .m-search-indexing .ix-post { max-height:260px; overflow:auto; }
  .m-search-indexing .ix-post table td, .m-search-indexing .ix-post table th { padding:3px 8px; font-size:12.5px; }
  .m-search-indexing .ix-post tr.hl td { background:#1e3a8a55; }
  .m-search-indexing .res { display:grid; grid-template-columns:28px 1fr auto auto; gap:8px; align-items:center; padding:6px 8px; border-bottom:1px solid #16213a; font-size:13.5px; }
  .m-search-indexing .res.leak { background:#450a0a; border-left:3px solid var(--bad); }
  .m-search-indexing .res.caught { background:#1c1a05; border-left:3px solid var(--warn); }
  .m-search-indexing .res .rk { font-family:var(--mono); color:var(--dim); }
  .m-search-indexing .res .why { font-size:11.5px; color:var(--muted); font-family:var(--mono); }
  .m-search-indexing mark { background:#a16207; color:#fff; border-radius:3px; padding:0 2px; }
  .m-search-indexing .sa-box { background:#070b16; border:1px solid var(--border); border-radius:8px; padding:6px; min-height:120px; }
  .m-search-indexing .sa-timer { font-family:var(--mono); font-size:13px; padding:6px 10px; border-radius:8px; background:#16213a; display:inline-block; }
  .m-search-indexing .sa-timer.hot { background:#7f1d1d; color:#fecaca; }
  .m-search-indexing .plan { display:flex; flex-direction:column; gap:6px; margin:8px 0; }
  .m-search-indexing .plan .pstep { display:grid; grid-template-columns:200px 1fr 110px; gap:10px; align-items:center; font-size:13px; }
  .m-search-indexing .plan .bar { height:14px; border-radius:4px; background:#1e293b; overflow:hidden; }
  .m-search-indexing .plan .bar span { display:block; height:100%; background:var(--accent); }
  .m-search-indexing .plan .bar span.bad { background:var(--bad); }
  .m-search-indexing .plan .bar span.warn { background:var(--warn); }
  .m-search-indexing .verdict { font-weight:700; padding:6px 10px; border-radius:8px; display:inline-block; margin-top:6px; }
  .m-search-indexing .verdict.good { background:#14532d; color:#bbf7d0; }
  .m-search-indexing .verdict.warn { background:#713f12; color:#fde68a; }
  .m-search-indexing .verdict.bad { background:#7f1d1d; color:#fecaca; }
  @media (max-width: 900px) { .m-search-indexing .ix-docs { grid-template-columns:1fr; } .m-search-indexing .plan .pstep { grid-template-columns:1fr; } }
</style>

<h2>1. What "search" means in Docs — and the numbers</h2>
<p>Three different features hide behind the search box. Only one of them is real full-text search.</p>
${c.table(['Feature', 'Question it answers', 'Served by', 'Freshness need'], [
  ['<b>Full-text search</b>', '"which docs that <i>I can see</i> mention <code>q3 roadmap</code>?"', 'Inverted index (Elasticsearch / custom) fed by the change stream', 'seconds–1 min'],
  ['<b>Title-as-you-type</b>', '"docs whose title starts with <code>proj</code>"', 'Same index, edge n-gram field on <code>title</code> (or <code>user_docs</code> prefix scan)', '&lt; 10 s'],
  ['<b>Recent / Shared with me</b>', '"my 50 most recently opened / shared-to-me docs"', '<code>user_docs</code> rows sharded by <code>user_id</code> — <b>not</b> the search index', '&lt; 2 s (users notice)'],
])}
${c.stats([
  { label: 'Docs to index at S5', value: '20 B+', tone: 'warn' },
  { label: 'Op msgs/s at S5 (never index per op!)', value: '15 M', tone: 'bad' },
  { label: 'Reindex jobs/s at S5 (30 s debounce)', value: '~250 K', tone: 'warn' },
  { label: 'Freshness SLO: edit → searchable', value: 'p99 < 60 s', tone: 'good' },
  { label: 'Revoked doc shown in results', value: '0 (ever)', tone: 'good' },
])}
<p>Where the numbers come from (DESIGN.md units: avg snapshot ≈ 30 KB text, active docs ≈ 0.75 × concurrent editors because 90 % of sessions have one editor):</p>
${c.table(['Stage', 'Docs', 'Active docs (peak)', 'Reindex/s upper bound (1 per 30 s per active doc)', 'Index ingest', 'Index size (≈ 0.5 × raw text, ×2 replicas)', 'Search QPS (peak, incl. type-ahead)', 'What you run'], [
  ['S0', '1 K', '~8', '—', '—', '30 MB raw', '~1', '<code>ILIKE</code> — honestly fine'],
  ['S1', '100 K', '~375', '~12', '0.4 MB/s', '~3 GB', '~5', 'Postgres <code>tsvector</code> + GIN index'],
  ['S2', '20 M', '~15 K', '~500', '15 MB/s', '~600 GB', '~200', 'first Elasticsearch cluster (6–10 data nodes)'],
  ['S3', '500 M', '~225 K', '~7.5 K', '225 MB/s', '~15 TB', '~2 K', 'ES, 64+ primary shards, Kafka-fed indexer fleet'],
  ['S4', '5 B', '~2.25 M', '~75 K', '2.2 GB/s', '~150 TB', '~15 K', 'many clusters routed by tenant; hot/cold tiers'],
  ['S5', '20 B+', '~11 M', '~250–375 K', '~8–11 GB/s', '~600 TB', '~50 K', 'per-region index for docs homed there (residency)'],
])}
${c.callout('key', 'The one sentence to say in the interview', 'Search is a <b>derived, eventually-consistent read model</b> built from the change stream. It may be a minute stale on <i>content</i>, but it must <b>never</b> be stale in a way that shows a doc to someone who lost access — so ACL freshness gets a different mechanism from content freshness.')}

<h2>2. Mock interview: "Add search to Docs"</h2>
${c.dialogue([
  { who: 'i', text: 'Users want to search the text of all docs they can access. Design it.' },
  { who: 'bad', text: 'Every time an op commits, send the doc to Elasticsearch. Filter results by owner_id = me.' },
  { who: 'note', text: 'Two fatal mistakes. Per-op indexing is 15 M writes/s of 30 KB documents (ES re-indexes the <i>whole</i> doc on every update). And owner_id ignores everything shared with you — 60–70 % of what people search for in a company.' },
  { who: 'c', text: 'Let me separate the problem. Content changes arrive at 15 M op msgs/s, but search only needs a doc to be searchable within ~a minute. So I take the <b>doc-changes</b> Kafka stream (from the outbox, keyed by doc_id), <b>debounce per doc</b> — flush after 5 s of quiet, or at most every 30 s while someone keeps typing — and the indexer rebuilds the doc\'s plain text at that revision and writes it once. That turns ~50–100 op messages into one index write.' },
  { who: 'i', text: 'Why not index the op deltas instead of the whole doc? Less data.' },
  { who: 'c', text: 'Inverted indexes are immutable segments; an "update" in Lucene is delete + re-add of the whole document, and token positions shift after every insert anyway. Delta indexing buys nothing at the index, and costs complexity. What I <i>do</i> avoid is reading the full op log: the indexer reads a <b>plain-text projection</b> (latest snapshot + tail), and for 1 M-char docs I index in chunks (section 8).' },
  { who: 'i', text: 'Fine. Now: I can only see results I have access to. How?' },
  { who: 'c', text: 'Three options with real trade-offs: post-filter with an authz check, index the ACL principals and filter in the query, or a per-user index. At our scale I index <code>acl_principals[]</code> (user, group and domain ids — <i>not</i> expanded group members), expand the searcher into ~5–50 principals at query time, and filter. ACL changes go through a separate, fast <b>acl-changes</b> path with seconds of lag. And because "seconds" is not zero, I re-check the 10 results I am about to show with one bulk Zanzibar call at the session\'s zookie. Index filter for recall and speed, authz re-check for correctness.' },
  { who: 'good', text: 'Names the leak window explicitly and closes it with a cheap, bounded check (10 docs, one RPC), instead of pretending the index is authoritative.' },
  { who: 'i', text: 'Why not just post-filter? Zanzibar is fast.' },
  { who: 'c', text: 'Selectivity. A new employee can see maybe 0.01 % of the matches for "roadmap" across the company. Post-filtering means paging through thousands of ACL-blind hits, checking each, and either timing out or returning 2 results out of 10. I will show it in a lab. Post-filter is right only when the user can see most of the corpus — e.g. a small team instance.' },
  { who: 'i', text: 'And "Recent" — is that a search query?' },
  { who: 'c', text: 'No. It is the most-loaded page in the product and must be &lt; 200 ms and exact. It is a <code>user_docs</code> table sharded by user_id, maintained from the same change streams: one shard, one index range scan, 50 rows. Search is the wrong tool for it — it is eventually consistent and scatter-gathers.' },
])}

<h2>3. The indexing pipeline: change stream → debouncer → indexer</h2>
${c.diagram(`
 collab / doc session server                 SQL shard (doc_id)                    Kafka
 ┌─────────────────────────┐  commit op    ┌──────────────────────────┐ relay  ┌──────────────────────┐
 │ OT engine assigns rev   │ ────────────▶ │ UPDATE documents head_rev│ ─────▶ │ doc-changes (key doc)│──┐
 └─────────────────────────┘ (+ Bigtable)  │ INSERT INTO outbox  (tx) │        │ acl-changes (key doc)│─┐│
                                           └──────────────────────────┘        └──────────────────────┘ ││
   ┌─────────────────────────────────────────────────────────────────────────────────────────────────────┘│
   │  FAST PATH (ACL): no debounce, partial update of acl_principals, target < 5 s                        │
   │                                                                                                       │
   │   ┌───────────────┐  jobs   ┌───────────────────┐  bulk  ┌──────────────────────┐                    │
   └──▶│ ACL updater   │────────▶│                   │───────▶│ Elasticsearch "docs" │◀── search API ◀───┘
       └───────────────┘         │  Indexer workers  │        │ (alias → docs-v7)    │    (+ authz re-check)
   ┌───────────────┐  jobs      │  text projection, │        └──────────────────────┘
   │  Debouncer    │──────────▶ │  version=head_rev │
   │ quiet 5 s     │            └───────────────────┘
   │ maxWait 30 s  │◀── doc-changes (SLOW PATH: content)
   └───────────────┘
`, 'Two paths into one index: content is debounced (cheap, ~1 min stale is fine), ACL changes are not (security).')}
${c.steps([
  { title: 'Commit + outbox (same transaction)', html: 'The fenced <code>head_rev</code> update and an <code>outbox</code> row commit together on the doc\'s SQL shard. No dual-write race: if the op committed, the event exists.' },
  { title: 'Relay → Kafka, key = doc_id', html: 'All events for one doc land in one partition, in order. 400 K events/s at S3 is fine for Kafka (~200 partitions).' },
  { title: 'Debounce per doc', html: 'Collapse bursts: flush 5 s after the last edit, or 30 s after the first unindexed edit. Memory = only docs edited in the last 30 s (~225 K entries at S3 ≈ 20 MB).' },
  { title: 'Indexer builds the text at head_rev', html: 'Reads the plain-text projection (not the op log), title, metadata and ACL principals. One ES <code>index</code> call with <code>version=head_rev</code>, <code>version_type=external</code> — older jobs lose, retries are harmless.' },
  { title: 'Refresh → searchable', html: 'ES makes new segments visible every <code>refresh_interval</code> (5 s here; 1 s default costs more merges). Freshness lag = debounce wait + queue wait + refresh.' },
])}
${c.tabs([
  { label: 'Outbox (SQL)', html: c.code(CODE.outbox, { lang: 'sql', title: 'Op commit + outbox row in one transaction' }) },
  { label: 'Debouncer (Go)', html: c.code(CODE.goDebounce, { lang: 'go', title: 'Per-doc quiet + maxWait debouncer' }) },
  { label: 'Indexer (Python)', html: c.code(CODE.pyIndexer, { lang: 'python', title: 'Idempotent, order-safe reindex' }) },
])}
${c.lab('Indexing pipeline: edits → change stream → debouncer → indexer', 'Each square is an active doc. Blue = someone is typing, yellow = edits waiting in the debouncer, red = queued for the indexer, green flash = just became searchable. Try "index every op", then switch back to quiet + maxWait. Then shrink indexer capacity or fire the Monday-9am burst and watch freshness lag explode.', `
<div class="controls">
  <label>Mode <select id="si-mode">
    <option value="every">Index every op (no debounce)</option>
    <option value="quiet">Quiet period only (trailing)</option>
    <option value="both" selected>Quiet + max-wait</option>
  </select></label>
  <label>Quiet <input type="range" id="si-quiet" min="1" max="30" value="5"> <span class="control-val" id="si-quiet-v">5 s</span></label>
  <label>Max wait <input type="range" id="si-max" min="5" max="120" value="30"> <span class="control-val" id="si-max-v">30 s</span></label>
  <label>Active docs <input type="range" id="si-docs" min="20" max="400" value="160"> <span class="control-val" id="si-docs-v">160</span></label>
  <label>Indexer capacity <input type="range" id="si-cap" min="1" max="60" value="12"> <span class="control-val" id="si-cap-v">12/s</span></label>
  <label>Scale to <select id="si-stage"><option>S2</option><option selected>S3</option><option>S4</option><option>S5</option></select></label>
  <button class="btn btn-sm" id="si-burst">☕ Monday 9 am burst</button>
  <button class="btn btn-sm btn-danger" id="si-outage">💥 Indexer outage 20 s</button>
  <button class="btn btn-sm btn-ghost" id="si-reset">Reset</button>
</div>
<div class="si-legend"><span><b style="background:#1e293b"></b>idle, searchable</span><span><b style="background:#3b82f6"></b>typing</span><span><b style="background:#eab308"></b>debouncing</span><span><b style="background:#ef4444"></b>queued</span><span><b style="background:#22c55e"></b>indexed</span></div>
<div class="si-docs" id="si-grid"></div>
<div class="si-pipe">
  <div class="node"><span class="small muted">op msgs/s</span><span class="v" id="si-n-ops">0</span></div><span class="arr">→</span>
  <div class="node"><span class="small muted">in debouncer</span><span class="v" id="si-n-deb">0</span></div><span class="arr">→</span>
  <div class="node" id="si-node-q"><span class="small muted">index queue</span><span class="v" id="si-n-q">0</span></div><span class="arr">→</span>
  <div class="node"><span class="small muted">reindex/s</span><span class="v" id="si-n-idx">0</span></div><span class="arr">→</span>
  <div class="node"><span class="small muted">ops per write</span><span class="v" id="si-n-red">–</span></div>
</div>
${c.stats([
  { label: 'Freshness lag p50 (edit → searchable)', value: '–', id: 'si-s-p50' },
  { label: 'Freshness lag p99', value: '–', id: 'si-s-p99' },
  { label: 'At scale: reindex/s', value: '–', id: 'si-s-rate' },
  { label: 'At scale: ingest', value: '–', id: 'si-s-mb' },
  { label: 'At scale: indexing cores', value: '–', id: 'si-s-cost' },
])}
<div class="grid-2 si-charts"><canvas id="si-c-q"></canvas><canvas id="si-c-lag"></canvas></div>
<div id="si-log"></div>
`)}
<p class="small muted">Model: each doc alternates typing bursts (~20 s) and pauses (~45 s) — people type ~30 % of the time — sending ~4 op msgs/s while typing (≈ 1.2/s on average, as in DESIGN.md). Sim time runs 5× real time. Scaling: (reindex rate per active doc in the sim) × (active docs at the stage) × 30 KB; ≈ 150 full-doc reindexes/s per indexing core incl. analysis + merges; $0.04 per core-hour.</p>

<h2>4. The inverted index: tokenization and ranking</h2>
<p>An inverted index maps <b>term → posting list</b> (doc ids, term frequency, positions). A query intersects posting lists and scores the survivors. Everything you choose at <i>index</i> time (analyzer) decides what can be found at <i>query</i> time.</p>
${c.table(['Analyzer step', 'Example', 'Why', 'Cost / gotcha'], [
  ['Tokenize', '<code>Q3-roadmap.docx</code> → <code>q3</code>, <code>roadmap</code>, <code>docx</code>', 'words are the unit of matching', 'CJK has no spaces → needs a dictionary / bigram tokenizer per language'],
  ['Lowercase + ASCII-fold', '<code>Résumé</code> → <code>resume</code>', 'users don\'t type accents or caps', 'none worth mentioning'],
  ['Stop words', 'drop <code>the, a, to, and</code>', 'smaller postings', 'breaks phrase search for "to be or not to be" — modern engines often keep them'],
  ['Stemming', '<code>indexing, indexed</code> → <code>index</code>', 'recall', 'over-stemming: <code>university / universe</code> → <code>univers</code>'],
  ['Edge n-grams (title only)', '<code>roadmap</code> → <code>ro, roa, road, …</code>', 'search-as-you-type on titles', '5–10× more terms: never on the 1 M-char body'],
])}
<p><b>Ranking</b> = text relevance × product signals. BM25 for relevance: rare terms (high IDF) matter more, repeated terms saturate (k1 ≈ 1.2), long docs are normalised (b ≈ 0.75). Then multiply by signals only Docs knows: title match, <i>recently modified</i>, <i>opened by me</i>, owner is a frequent collaborator. In Drive-like products the personal signals usually beat pure text relevance.</p>
${c.code(`score(doc, q) = Σ_t∈q  IDF(t) · tf(t,doc)·(k1+1) / ( tf(t,doc) + k1·(1 − b + b·|doc|/avgdl) )
IDF(t)        = ln( 1 + (N − df(t) + 0.5) / (df(t) + 0.5) )
final         = (bm25_body + 3·bm25_title) × recency_decay(updated_at, half-life 30 d) × (1 + 0.5·opened_by_me)`, { lang: 'text', title: 'BM25 + Docs signals (what the lab computes)' })}
${c.lab('Inverted index builder: tokenize, post, rank', 'Edit any doc and watch the posting lists rebuild. Toggle stemming / stop words / title n-grams and see index size change. Search with words or a "quoted phrase" (uses positions). Click a term row to highlight it.', `
<div class="ix-docs" id="ix-docs"></div>
<div class="controls">
  <label><input type="checkbox" id="ix-lower" checked> lowercase + fold</label>
  <label><input type="checkbox" id="ix-stop" checked> stop words</label>
  <label><input type="checkbox" id="ix-stem" checked> stemming</label>
  <label><input type="checkbox" id="ix-ngram"> title edge n-grams</label>
  <label>Show tokens of <select id="ix-show"><option value="0">doc 1</option><option value="1">doc 2</option><option value="2">doc 3</option><option value="3">doc 4</option></select></label>
</div>
<div id="ix-tokens" class="sa-box" style="min-height:60px"></div>
${c.stats([
  { label: 'Distinct terms', value: '–', id: 'ix-s-terms' },
  { label: 'Postings (term, doc)', value: '–', id: 'ix-s-post' },
  { label: 'Positions stored', value: '–', id: 'ix-s-pos' },
  { label: 'Avg doc length (tokens)', value: '–', id: 'ix-s-avg' },
])}
<div class="controls">
  <label>Query <input type="text" id="ix-q" value="roadmap indexing" style="width:260px"></label>
  <button class="btn btn-primary btn-sm" id="ix-search">Search</button>
  <button class="btn btn-sm btn-ghost" id="ix-phrase">Try "search indexing"</button>
  <label><input type="checkbox" id="ix-recency" checked> recency boost</label>
  <label><input type="checkbox" id="ix-mine" checked> opened-by-me boost</label>
</div>
<div class="grid-2">
  <div><div class="small muted">Posting lists (term → doc:tf [positions])</div><div class="ix-post" id="ix-post"></div></div>
  <div><div class="small muted">Results (score breakdown)</div><div class="sa-box" id="ix-results"></div></div>
</div>
`)}

<h2>5. ACL-aware search: the hard part</h2>
<p>Every result must pass <code>check(doc, viewer, user)</code>. The index has 20 B docs; you can see maybe 2 K of them. There are three ways to combine the two.</p>
${c.table(['', 'A. Post-filter', 'B. Index ACL principals (filter in query)', 'C. Per-user index'], [
  ['How', 'ACL-blind search, then Zanzibar-check each hit, page until 10 pass', 'store <code>acl_principals[]</code> = user / group / domain ids on each doc; query with a <code>terms</code> filter of the searcher\'s principals', 'one posting set per user (Gmail-style): a doc is indexed once per user who can see it'],
  ['Query cost', 'bad when selectivity is low: thousands of checks', 'one query, filter is a cached bitset', 'cheapest: small index, no filter'],
  ['Write cost of a share', '0', '1 partial reindex of the doc', '<b>N writes</b> for a group / domain of N users'],
  ['Revocation correctness', 'exact (check is live)', 'stale for <i>ACL lag</i> seconds → <b>leak window</b>', 'stale for fan-out time → leak window'],
  ['Recall', 'returns &lt; 10 when the cap is hit', 'exact (vs indexed ACL)', 'exact'],
  ['Breaks at', 'large corpus + low selectivity', 'users in 1000s of groups (huge terms filter), nested groups', 'domain-wide shares in a 100 K-person company'],
  ['Use', 'small tenants, final re-check of a page', '<b>default</b> at S3+', 'personal content with few sharers'],
])}
${c.callout('warn', 'Index principals, not people', 'Store <code>group:eng@acme.com</code> on the doc, <b>not</b> the 4 000 members of eng. Membership changes then touch zero docs: the searcher\'s principal set is expanded at query time (Zanzibar <code>lookup-subjects</code> in reverse — "which groups am I in", cached ~30 s, nested groups flattened, capped at ~1 000 with an overflow path).')}
${c.tabs([
  { label: 'ES query with ACL filter', html: c.code(CODE.esQuery, { lang: 'json', title: 'GET /docs/_search — principals filter + recency' }) },
  { label: 'Authz re-check (Java)', html: c.code(CODE.javaRecheck, { lang: 'java', title: 'Close the leak window: re-check the page' }) },
  { label: 'Index mapping', html: c.code(CODE.esMapping, { lang: 'json', title: 'docs index: analyzers, keyword ACL field, alias' }) },
])}
${c.lab('ACL-aware search: post-filter vs index principals vs per-user index', 'A 3 000-doc company corpus. Search as different users with each strategy and compare latency, recall and write cost. Then press "Revoke Bob from Reorg plan" and search as Bob before the ACL lag expires: a red row is a <b>leak</b>. Tick the authz re-check to close it.', `
<div class="controls">
  <label>User <select id="sa-user">
    <option value="alice">alice (eng lead, 40 groups)</option>
    <option value="bob" selected>bob (eng)</option>
    <option value="carol">carol (sales)</option>
    <option value="newhire">newhire (day 1)</option>
  </select></label>
  <label>Strategy <select id="sa-strat">
    <option value="post">A. Post-filter</option>
    <option value="acl" selected>B. Index principals</option>
    <option value="peruser">C. Per-user index</option>
  </select></label>
  <label>Query <select id="sa-q"><option value="reorg" selected>reorg</option><option value="roadmap">roadmap</option><option value="budget">budget</option><option value="offsite">offsite</option></select></label>
  <button class="btn btn-primary btn-sm" id="sa-search">🔍 Search</button>
</div>
<div class="controls">
  <label>ACL index lag <input type="range" id="sa-lag" min="2" max="60" value="20"> <span class="control-val" id="sa-lag-v">20 s</span></label>
  <label><input type="checkbox" id="sa-recheck"> re-check top 10 with authz</label>
  <label>Domain size <input type="range" id="sa-domain" min="1000" max="100000" step="1000" value="20000"> <span class="control-val" id="sa-domain-v">20 K</span></label>
  <button class="btn btn-sm btn-danger" id="sa-revoke">⛔ Revoke Bob from "Reorg plan"</button>
  <button class="btn btn-sm" id="sa-share">🌐 Share "All-hands notes" with domain</button>
  <button class="btn btn-sm btn-ghost" id="sa-reset">Reset</button>
  <span class="sa-timer" id="sa-timer">no pending ACL change</span>
</div>
${c.stats([
  { label: 'Query latency', value: '–', id: 'sa-s-lat' },
  { label: 'Candidates / authz checks', value: '–', id: 'sa-s-cand' },
  { label: 'Results (of 10 wanted)', value: '–', id: 'sa-s-found' },
  { label: 'Leaks shown', value: '0', id: 'sa-s-leak' },
  { label: 'Index entries at 20 B docs (C: one per doc × user)', value: '–', id: 'sa-s-entries' },
  { label: 'Writes for last share', value: '–', id: 'sa-s-wamp' },
])}
<div class="sa-box" id="sa-results"></div>
<div id="sa-log"></div>
`)}
${c.dialogue([
  { who: 'i', text: 'Alice removes Bob from the doc at 10:00:00. At 10:00:03 Bob searches. What does he see?' },
  { who: 'bad', text: 'The ACL update goes through Kafka to the index, which is near-real-time, so he will not see it.' },
  { who: 'c', text: 'With strategy B alone he <i>can</i> see the title and a snippet until the acl-changes path lands — that is typically 1–5 s, and minutes if the indexer is backlogged. Two fixes together: ACL changes skip the debouncer and are a tiny partial update on a dedicated, over-provisioned consumer; and the search API re-checks the page with Zanzibar at a zookie at least as fresh as the revocation. Bob\'s session got that zookie when the ACL change committed, so the check is guaranteed to see it — no new-enemy problem.' },
  { who: 'i', text: 'Re-checking costs latency. Is it worth it?' },
  { who: 'c', text: 'It is one batched RPC for ~15 ids — ~3–5 ms p50 against a ~40 ms search. And it lets me relax the index ACL SLO from "never stale" (impossible) to "usually seconds" (cheap). I alert if the re-check ever drops more than a handful of results per minute — that means the fast path is broken.' },
  { who: 'good', text: 'Treats the index as a hint and authz as the truth, quantifies the cost, and turns the residual risk into a metric.' },
])}

<h2>6. "Recent" and "Shared with me": not search at all</h2>
<p>These lists are the home page of the product — opened far more often than search — and must be exact and fast. They are <b>per-user lists</b>, so the data must be <b>sharded by user</b>, while documents are sharded by doc. The bridge is an async, denormalised <code>user_docs</code> table.</p>
${c.table(['Stage', 'Where the list comes from', 'Query shape', 'Breaks when'], [
  ['S0', '<code>documents (owner_id, updated_at DESC)</code>', 'one index range, 50 rows', 'there is no sharing yet — fine'],
  ['S1–S2', '<code>doc_acl</code> join <code>documents</code> + <code>user_recent_docs</code>', 'principal index → join → sort', 'group shares: OR over 40 groups, sort after join, 60 K-share users'],
  ['S3', '<code>user_docs</code> keyspace sharded by <code>user_id</code>, fed by doc-changes + acl-changes', 'single shard, single index range', 'fan-out of a 40 K-member group share (bounded, async)'],
  ['S4', 'same + cache of page 1 per user (TTL 30 s, invalidated on write)', 'cache hit ~1 ms', 'cache stampede after a deploy → request coalescing'],
  ['S5', '<code>user_docs</code> in Spanner keyed by <code>user_id</code> (user\'s home region)', 'one split read, stale-read 10 s OK', 'cross-region docs: title may lag by seconds — acceptable'],
])}
${c.tabs([
  { label: 'S0–S2 SQL', html: c.code(CODE.sqlRecentS1, { lang: 'sql', title: 'Early stages: owner index, then the ACL join' }) },
  { label: 'S3+ user_docs', html: c.code(CODE.sqlRecentS3, { lang: 'sql', title: 'user_docs sharded by user_id' }) },
  { label: 'Fan-out (Go)', html: c.code(CODE.goFanout, { lang: 'go', title: 'acl-changes → user_docs (group expansion)' }) },
])}
${c.callout('tip', 'Domain and "anyone with link" shares never fan out', 'A doc shared with <code>domain:acme.com</code> (100 K people) does <b>not</b> write 100 K <code>user_docs</code> rows and does not appear in everyone\'s "Shared with me" — exactly like Google Drive. It is findable through search (the <code>domain:</code> principal), and lands in your <code>user_docs</code> with <code>via=link_opened</code> the first time you open it.')}
${c.lab('Query plans for Recent, Shared with me and search — at every stage', 'Pick a stage and a query, then switch between a typical user and a power user (60 K docs, 400 groups). The bars show rows / entries touched per step; the verdict says whether it meets the &lt; 200 ms list-page budget.', `
<div class="controls">
  <label>Stage <select id="sq-stage"><option>S0</option><option>S1</option><option selected>S2</option><option>S3</option><option>S4</option><option>S5</option></select></label>
  <label>Query <select id="sq-query">
    <option value="recent">Recent (50)</option>
    <option value="shared" selected>Shared with me (50)</option>
    <option value="prefix">Title starts with "proj"</option>
    <option value="fts">Full-text "q3 roadmap"</option>
  </select></label>
  <label>User <select id="sq-user"><option value="typical">typical (300 docs, 15 groups)</option><option value="power">power user (60 K docs, 400 groups)</option></select></label>
</div>
<div id="sq-sql"></div>
<div class="plan" id="sq-plan"></div>
<div id="sq-verdict"></div>
${c.stats([
  { label: 'Shards / nodes touched', value: '–', id: 'sq-s-shards' },
  { label: 'Rows / entries read', value: '–', id: 'sq-s-rows' },
  { label: 'Estimated p99', value: '–', id: 'sq-s-lat' },
  { label: 'Consistency', value: '–', id: 'sq-s-cons' },
])}
`)}

<h2>7. Scaling the index from S1 to S5</h2>
${c.table(['Decision', 'Option', 'Trade-off', 'Pick'], [
  ['Shard key', '<code>hash(doc_id)</code>', 'perfectly even, but every query scatter-gathers to all 64+ shards → p99 = slowest shard', 'small clusters'],
  ['', '<b>routing = tenant</b> (domain / consumer bucket)', 'an enterprise query hits 1 shard; most shares are intra-tenant. Hot tenant (200 K-person company) gets its own index', '<b>S3+</b>'],
  ['Replicas', '1 replica per shard', 'search QPS scales with replicas; each replica re-indexes everything (doubles indexing CPU)', 'add replicas for read-heavy tenants only'],
  ['Refresh interval', '1 s vs 5–30 s', 'faster freshness ⇄ many tiny segments, merge storms', '5 s; 30 s for cold tier'],
  ['Huge docs', 'index body as one field', '1 M chars → 1 MB doc reindexed every 30 s while edited', 'split into <b>chunks</b> (~50 KB) as child docs; reindex only changed chunks; title/ACL on parent'],
  ['Cold docs', 'all 20 B docs on SSD', '70 % of docs not opened in a year', 'hot (edited &lt; 90 d) SSD tier, cold tier on cheap nodes / searchable snapshots'],
  ['Residency', 'one global index', 'EU docs must not be indexed outside the EU', 'index lives in the doc\'s <b>home region</b>; global search fans out to ≤ 2–3 regions you have docs in'],
])}
${c.steps([
  { title: 'Mapping change? Never reindex in place.', html: 'Create <code>docs-v8</code> with the new analyzer, dual-write from the indexer (both versions), backfill from snapshots (20 B docs ≈ days at ~200 K docs/s), compare result quality on shadow traffic, then flip the <code>docs</code> alias atomically. Roll back = flip back.' },
  { title: 'Backfill is a separate, lower-priority consumer', html: 'Live edits keep their freshness SLO; the backfill reads <code>documents</code> by shard range, rate-limited per ES node; it uses the same <code>version=head_rev</code> so it can never overwrite a fresher live write.' },
  { title: 'Deletes and trash', html: '<code>deleted_at</code> set → event → index delete (fast path, like ACL). Restore from trash → reindex. Purge after 30 days → tombstone-free.' },
])}

<h2>8. What breaks</h2>
${c.scenario({
  title: 'Revoked user still finds the doc (and reads its snippet)',
  severity: 'critical',
  context: 'HR removes a manager from "Reorg plan (draft)". The acl-changes consumer is 4 minutes behind because it shares the indexer fleet with a content backfill.',
  symptoms: ['Security report: "I can still see the title and first lines of a doc I was removed from"', 'acl-changes consumer lag graph at minutes, not seconds', 'No authz errors anywhere — every component "worked"'],
  rootCause: 'The search API trusted <code>acl_principals</code> in the index as authoritative; ACL updates were queued behind slow content reindexes.',
  impact: 'Confidential data disclosure (titles and snippets are content). Compliance incident; trust in sharing is the product.',
  solutions: [
    { name: 'Re-check the page with authz', how: 'Over-fetch ~15, one Zanzibar bulk check at the session zookie, drop failures, compute snippets only after the check.', code: { code: CODE.javaRecheck, lang: 'java', title: 'Re-check' }, pros: ['Closes the window regardless of index lag', '~3–5 ms per query'], cons: ['If many results fail you return &lt; 10 (fine: it should be rare)'], when: 'Always. This is the correctness layer.' },
    { name: 'Separate ACL fast path', how: 'Dedicated consumer group on <code>acl-changes</code>, partial update of <code>acl_principals</code> only, no debounce, its own capacity and lag SLO (p99 &lt; 5 s).', pros: ['Leak window small even before re-check', 'Content backlog cannot delay security'], cons: ['Second pipeline to run'], when: 'S3+' },
    { name: 'Revocation hint cache', how: 'On revoke, put <code>(user, doc)</code> in a short-TTL deny cache checked by the search API until the index catches up.', pros: ['Cheap'], cons: ['Group-membership revocations are hard to express'], when: 'Belt-and-braces for direct user removals.' },
  ],
  takeaway: 'The index is a recall/speed structure. Authorization is decided by the authz system on the results you actually show.',
})}
${c.scenario({
  title: 'Freshness collapses on Monday at 9 am',
  severity: 'high',
  context: 'Active docs triple in 20 minutes. Indexers were sized for the weekly average.',
  symptoms: ['"I just wrote it and search can\'t find it" tickets', 'Index queue depth grows linearly; freshness p99 goes 40 s → 25 min', 'ES bulk rejections (429) and merge throttling'],
  rootCause: 'Indexing capacity below peak reindex rate; no backpressure-aware batching; refresh interval 1 s causing merge storms.',
  impact: 'Search feels broken for a whole region\'s morning; no data loss (Kafka retains).',
  solutions: [
    { name: 'Adaptive debounce', how: 'Raise maxWait from 30 s to 120 s when queue lag &gt; threshold: the same edits produce up to 4× fewer reindexes. Titles still go through the fast path.', pros: ['Self-healing, no new hardware'], cons: ['Content staleness grows during the peak'], when: 'Always on as a safety valve.' },
    { name: 'Autoscale indexers on lag', how: 'Scale on consumer lag (seconds), not CPU. Pre-scale before known peaks.', pros: ['Holds the SLO'], cons: ['ES itself must absorb it: shards are the real ceiling'], when: 'S3+' },
    { name: 'Bulk + longer refresh', how: '<code>_bulk</code> of 5–15 MB, <code>refresh_interval</code> 5–30 s during backlog.', pros: ['2–5× indexing throughput'], cons: ['Freshness floor rises'], when: 'During backlog.' },
  ],
  takeaway: 'Freshness lag = debounce wait + queue wait + refresh. Watch it as an SLO and make debounce adaptive.',
})}
${c.scenario({
  title: 'One 1 M-char doc eats an indexer core',
  severity: 'medium',
  context: 'A 900-page shared runbook is edited all day by 40 people.',
  symptoms: ['Indexer p99 job time 4 s; one partition always lagging', 'ES segment merges dominated by one doc\'s versions'],
  rootCause: 'Every 30 s the whole 1 MB doc is re-analysed and re-written; all of it goes to one partition (key = doc_id).',
  impact: 'Head-of-line blocking for every other doc on that Kafka partition.',
  solutions: [
    { name: 'Chunked indexing', how: 'Index the body as ~50 KB chunk child-docs keyed <code>{doc_id}#{chunk}</code>; the text projection reports which chunks changed since the last indexed rev; reindex only those.', pros: ['~20× less work for huge docs'], cons: ['Phrase match across chunk borders (overlap chunks by 200 chars)'], when: 'Docs &gt; 200 KB text.' },
    { name: 'Size-aware debounce', how: 'maxWait grows with size (30 s small, 5 min for 1 M chars).', pros: ['Trivial'], cons: ['Huge docs are staler'], when: 'Immediately.' },
  ],
  takeaway: 'Cost per reindex scales with doc size; debounce and chunk by size, not just by time.',
})}
${c.scenario({
  title: 'Per-user index melts when a doc is shared with the whole company',
  severity: 'high',
  context: 'An early design indexed each doc once per user who can see it. The CEO shares "All-hands notes" with domain:acme.com (120 K employees).',
  symptoms: ['120 K index writes for one click; fan-out queue hours behind', 'Index size grows by the doc size × 120 K', 'Every later edit to the doc re-fans-out'],
  rootCause: 'Write amplification = number of users who can see the doc. Domain and large-group shares make it unbounded.',
  impact: 'Index pipeline unusable for everyone; storage cost explosion.',
  solutions: [
    { name: 'Index principals (strategy B)', how: 'Store <code>domain:acme.com</code> once on the doc; expand the searcher at query time.', pros: ['Share = 1 write'], cons: ['Query-time principal expansion; needs re-check'], when: 'Default.' },
    { name: 'Hybrid', how: 'Per-user postings only for private docs + small direct shares (&lt; 50 users); principals for everything else; merge at query time.', pros: ['Fast personal search'], cons: ['Two indexes to keep coherent'], when: 'Huge consumer user base with mostly private docs.' },
  ],
  takeaway: 'Never let a single ACL change cost O(users). Index the principal, expand the searcher.',
})}

<h2>9. Hard follow-up questions</h2>
${c.details('Why not Postgres full-text search forever?', '<p>It is great at S1 (<code>tsvector</code> + GIN, synchronous, transactional, no pipeline). It breaks because GIN updates on a hot, frequently updated table cause write amplification (pending list flushes), the OLTP primary pays for search CPU, and at S3 docs are sharded by <code>doc_id</code> across 64 shards so every search would scatter-gather to all of them. Move search to a derived store when indexing cost starts showing up in commit latency.</p>')}
${c.details('A user is in 3 000 groups (nested). How does the principals filter behave?', '<p>A 3 000-term <code>terms</code> filter is still a bitset OR, but it costs ~ms per shard and it is cached poorly. Mitigations: flatten nested groups in the authz service, drop groups that own zero docs in this tenant (keep a per-tenant "groups that appear in any ACL" set — usually a small fraction), cap at ~1 000 and run an overflow query, and cache the expanded principal set per user for ~30 s (a membership <i>removal</i> is still caught by the re-check).</p>')}
${c.details('How do you avoid indexing an older revision over a newer one?', '<p>Two jobs for the same doc can race (retry + new job). Use ES <b>external versioning</b> with <code>version = head_rev</code>: a write with a lower version gets <code>409 version_conflict</code>, which the indexer treats as success. Kafka keying by <code>doc_id</code> keeps order inside one consumer, but rebalances and retries break that — the version check is the real guarantee.</p>')}
${c.details('"Anyone with the link" docs — searchable?', '<p>Not globally: that would turn search into a discovery tool for links people meant to keep semi-private. A link-shared doc becomes searchable for you after you open it (it gets a <code>user_docs</code> row with <code>via=link_opened</code>; personal search merges those). Do <i>not</i> append openers to <code>acl_principals</code> — a viral doc would get 1 M principals.</p>')}
${c.details('What is the freshness SLO and how do you measure it end to end?', '<p>Measure from the commit timestamp of the oldest unindexed op to the ES refresh that made it visible: the indexer records <code>since</code> per job, and a canary writes a unique token into a test doc every minute and searches for it (black-box probe). Page on canary p99 &gt; 2 min; ticket on indexer lag &gt; 60 s.</p>')}
${c.details('Search over comments and suggestions?', '<p>Separate child docs (<code>{doc_id}#comment#{id}</code>) indexed from <code>comment-events</code>, inheriting the parent ACL (commenters see comments; viewers may not). Suggested text is indexed only for users with edit/comment rights — model it as a different principal field.</p>')}
${c.details('How big is the per-region index at S5 and what does it cost?', '<p>~600 TB with one replica globally; split across ~6 home regions ≈ 100 TB each. With 4 TB usable per data node that is ~25–30 hot nodes per region for the hot 30 %, plus cold tier on object-storage-backed searchable snapshots. Indexing at ~300 K reindex/s ÷ ~150 per core ≈ 2 000 cores ≈ $2 K/day — small next to the collab tier, but only because of the debouncer (per-op indexing would be ~100 K cores).</p>')}

${c.quiz([
  { q: 'Why does the indexer debounce per doc instead of indexing every op?', options: ['ES cannot accept small writes', 'An ES update rewrites the whole doc; ~50–100 ops collapse into one write and minute-level freshness is enough', 'Kafka cannot keep op order', 'To save Bigtable reads only'], answer: 1, explain: 'Lucene updates are delete + re-add of the full doc. Debouncing turns 15 M op msgs/s into ~250 K reindex/s at S5.' },
  { q: 'Why does a pure trailing (quiet-period) debounce need a max-wait?', options: ['It does not', 'A doc that is edited continuously would never flush and never become searchable', 'To reduce memory', 'To keep Kafka order'], answer: 1, explain: 'Continuous typing keeps resetting the quiet timer. maxWait bounds staleness.' },
  { q: 'What should be stored in acl_principals for a doc shared with group eng (4 000 members)?', options: ['4 000 user ids', 'group:eng@acme.com', 'Nothing — post-filter instead', 'The owner only'], answer: 1, explain: 'Index the principal; expand the searcher\'s groups at query time. Membership changes then touch zero docs.' },
  { q: 'Post-filtering is a good default when…', options: ['the user can see a small fraction of the corpus', 'the user can see most of the matching docs (small tenant)', 'the corpus is 20 B docs', 'ACL changes are frequent'], answer: 1, explain: 'Low selectivity means paging through thousands of ACL-blind hits; high selectivity makes post-filter cheap and exact.' },
  { q: 'A revocation reached authz but not yet the index. What prevents a leak?', options: ['Kafka exactly-once', 'Re-checking the shown page with authz at a zookie at least as fresh as the revocation', 'A shorter refresh_interval', 'Per-user indexes'], answer: 1, explain: 'The index is a hint; authz is the truth for what you display.' },
  { q: 'Where should "Recent" be served from at S3?', options: ['Elasticsearch sorted by last_opened', 'A scatter-gather over 64 doc shards', 'user_docs sharded by user_id, index (user_id, last_opened_at DESC)', 'Bigtable op log'], answer: 2, explain: 'Per-user list → shard by user. One shard, one index range, 50 rows.' },
  { q: 'Two reindex jobs for the same doc race. How do you ensure the newer revision wins?', options: ['Last write wins is fine', 'ES external versioning with version = head_rev', 'Sleep before writing', 'Single-threaded indexer'], answer: 1, explain: 'A lower version write gets 409 and is ignored.' },
  { q: 'Changing the analyzer (e.g. adding a stemmer) at S4 should be done by…', options: ['Updating the mapping in place', 'Building docs-v8, dual-writing, backfilling, validating, then flipping the alias', 'Deleting the index on a quiet night', 'Rebuilding on read'], answer: 1, explain: 'Alias swap gives zero downtime and instant rollback.' },
])}
${c.takeaways([
  'Search is a <b>derived read model</b> fed by the outbox → Kafka change stream; never index per op — debounce per doc (quiet 5 s + max-wait 30 s).',
  'Freshness lag = debounce + queue + refresh. Make it an SLO, make debounce <b>adaptive</b>, measure with a canary.',
  'ACL-aware search: index <b>principals</b> (user/group/domain), expand the searcher at query time, and <b>re-check the shown page</b> with authz. ACL changes take a fast path, separate from content.',
  'Post-filter only for high selectivity; per-user indexes explode on domain shares.',
  '"Recent" / "Shared with me" are <b>per-user lists</b> → <code>user_docs</code> sharded by <code>user_id</code>, fed asynchronously; domain/link shares never fan out.',
  'Shard the index by tenant, chunk huge docs, tier cold docs, keep the index in the doc\'s home region, and change mappings by alias swap.',
])}
`;
  }

  /* ------------------------------------------------------------------ */
  /* Lab 1 — indexing pipeline                                          */
  /* ------------------------------------------------------------------ */
  function wireIndexingLab(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const log = sim.logger($('#si-log'), { max: 60 });
    const grid = $('#si-grid');
    const MAXD = 400, DT = 0.5; // sim seconds per 100 ms tick (5x)
    const ACTIVE = { S2: 15e3, S3: 225e3, S4: 2.25e6, S5: 11e6 };
    for (let i = 0; i < MAXD; i++) grid.appendChild(document.createElement('i'));
    const cells = grid.children;
    let rand, docs, queue, qHead, t, budget, burstUntil, outageUntil, opsWin, enqWin, doneWin, lagWin, qSeries, p50Series, p99Series, lastWarn;
    const expo = (mean) => -Math.log(1 - rand()) * mean;
    function reset() {
      rand = sim.rng(16);
      docs = [];
      for (let i = 0; i < MAXD; i++) {
        const typing = rand() < 0.3;
        docs.push({ typing, left: expo(typing ? 20 : 45), first: null, last: 0, queued: false, flash: 0 });
      }
      queue = []; qHead = 0; t = 0; budget = 0; burstUntil = -1; outageUntil = -1;
      opsWin = []; enqWin = []; doneWin = []; lagWin = []; qSeries = []; p50Series = []; p99Series = []; lastWarn = -99;
      log.clear();
      log.log('Pipeline running. Default: quiet 5 s + max-wait 30 s debounce.', 'info');
    }
    const val = (id) => Number($(id).value);
    function sync() {
      $('#si-quiet-v').textContent = val('#si-quiet') + ' s';
      $('#si-max-v').textContent = val('#si-max') + ' s';
      $('#si-docs-v').textContent = val('#si-docs');
      $('#si-cap-v').textContent = val('#si-cap') + '/s';
      const m = $('#si-mode').value;
      $('#si-quiet').disabled = m === 'every';
      $('#si-max').disabled = m !== 'both';
    }
    ['#si-quiet', '#si-max', '#si-docs', '#si-cap', '#si-mode', '#si-stage'].forEach((id) => $(id).addEventListener('input', sync));
    $('#si-mode').addEventListener('change', () => {
      sync();
      const m = $('#si-mode').value;
      // drop docs' pending state so the new mode starts clean
      docs.forEach((d) => { d.first = null; });
      log.log('Mode → <b>' + $('#si-mode').selectedOptions[0].textContent + '</b>', m === 'every' ? 'warn' : 'info');
    });
    $('#si-burst').onclick = () => { burstUntil = t + 30; log.log('☕ Monday 9 am: 2.5× more docs start typing for 30 s (sim).', 'warn'); };
    $('#si-outage').onclick = () => { outageUntil = t + 20; log.log('💥 Indexer fleet down for 20 s (sim). Kafka keeps the events; queue grows.', 'err'); };
    $('#si-reset').onclick = () => reset();
    const winRate = (arr, span) => { while (arr.length && arr[0] < t - span) arr.shift(); return arr.length / span; };
    const pctl = (arr, p) => { if (!arr.length) return 0; const s = arr.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
    function enqueue(i, since, coalesce) {
      const d = docs[i];
      if (coalesce && d.queued) return;
      d.queued = true;
      queue.push({ i, since });
      enqWin.push(t);
    }
    function step() {
      t += DT;
      const mode = $('#si-mode').value, quiet = val('#si-quiet'), maxW = val('#si-max');
      const burst = t < burstUntil;
      const n = Math.min(MAXD, Math.round(val('#si-docs') * (burst ? 2.5 : 1)));
      for (let i = 0; i < n; i++) {
        const d = docs[i];
        d.left -= DT;
        if (d.left <= 0) { d.typing = !d.typing; d.left = expo(d.typing ? 20 : (burst ? 8 : 45)); }
        if (burst && !d.typing && rand() < 0.05) { d.typing = true; d.left = expo(20); }
        const nOps = d.typing ? Math.floor(4 * DT) + (rand() < (4 * DT) % 1 ? 1 : 0) : 0;
        for (let o = 0; o < nOps; o++) {
          opsWin.push(t);
          d.last = t;
          if (mode === 'every') enqueue(i, t, false);
          else if (d.first == null) d.first = t;
        }
        if (mode !== 'every' && d.first != null) {
          const fire = t - d.last >= quiet || (mode === 'both' && t - d.first >= maxW);
          if (fire) { enqueue(i, d.first, true); d.first = null; }
        }
        if (d.flash > 0) d.flash -= DT;
      }
      // indexer
      const cap = t < outageUntil ? 0 : val('#si-cap');
      budget = Math.min(budget + cap * DT, cap * DT * 2 + 1);
      while (budget >= 1 && qHead < queue.length) {
        const job = queue[qHead++];
        budget -= 1;
        docs[job.i].queued = false;
        docs[job.i].flash = 1.5;
        doneWin.push(t);
        lagWin.push({ t, lag: t - job.since });
      }
      if (qHead > 5000) { queue = queue.slice(qHead); qHead = 0; }
      while (lagWin.length && lagWin[0].t < t - 60) lagWin.shift();
    }
    function render() {
      const n = Math.min(MAXD, Math.round(val('#si-docs') * (t < burstUntil ? 2.5 : 1)));
      let deb = 0;
      for (let i = 0; i < MAXD; i++) {
        const d = docs[i], el = cells[i];
        if (i >= n) { el.style.display = 'none'; continue; }
        el.style.display = '';
        if (d.first != null) deb++;
        const cls = d.flash > 0 ? 'ok' : d.queued ? 'q' : d.first != null ? 'p' : d.typing ? 't' : '';
        if (el.className !== cls) el.className = cls;
      }
      const qd = queue.length - qHead;
      const ops = winRate(opsWin, 10), enq = winRate(enqWin, 10), done = winRate(doneWin, 10);
      $('#si-n-ops').textContent = ops.toFixed(0);
      $('#si-n-deb').textContent = deb;
      $('#si-n-q').textContent = sim.fmt(qd);
      $('#si-n-idx').textContent = done.toFixed(1);
      $('#si-n-red').textContent = enq > 0 ? (ops / enq).toFixed(1) + '×' : '–';
      $('#si-node-q').className = 'node ' + (qd > 300 ? 'down' : qd > 60 ? 'busy' : 'up');
      const lags = lagWin.map((x) => x.lag);
      const oldest = qd > 0 ? t - queue[qHead].since : 0;
      const p50 = pctl(lags, 0.5), p99 = Math.max(pctl(lags, 0.99), oldest);
      const set = (id, v, tone) => { const el = $(id); el.querySelector('.stat-value').textContent = v; el.className = 'stat' + (tone ? ' stat-' + tone : ''); };
      set('#si-s-p50', lags.length ? p50.toFixed(1) + ' s' : '–', p50 > 30 ? 'bad' : p50 > 15 ? 'warn' : 'good');
      set('#si-s-p99', lags.length ? p99.toFixed(1) + ' s' : '–', p99 > 60 ? 'bad' : p99 > 35 ? 'warn' : 'good');
      const stage = $('#si-stage').value;
      const perDoc = n ? enq / n : 0;
      const rate = perDoc * ACTIVE[stage];
      const cores = rate / 150;
      set('#si-s-rate', sim.fmt(Math.round(rate)) + '/s', $('#si-mode').value === 'every' ? 'bad' : '');
      set('#si-s-mb', sim.fmtBytes(rate * 30e3) + '/s');
      set('#si-s-cost', sim.fmt(Math.ceil(cores)) + ' cores', cores > 20000 ? 'bad' : ''); $('#si-s-cost .stat-label').textContent = 'At scale: indexing cores (≈ $' + sim.fmt(Math.round(cores * 0.04 * 24)) + '/day)';
      qSeries.push(qd); p50Series.push(p50); p99Series.push(p99);
      [qSeries, p50Series, p99Series].forEach((s) => { if (s.length > 150) s.shift(); });
      sim.lineChart($('#si-c-q'), { series: [{ name: 'index queue depth (jobs)', color: sim.colors.miss, data: qSeries }], xLabel: 'last 75 s (sim)' });
      sim.lineChart($('#si-c-lag'), { series: [{ name: 'freshness p50 (s)', color: sim.colors.hit, data: p50Series }, { name: 'p99 incl. oldest queued (s)', color: sim.colors.db, data: p99Series }], fmtY: (v) => v.toFixed(0) + 's' });
      if (p99 > 60 && t - lastWarn > 15) { lastWarn = t; log.log('🚨 Freshness SLO breached: p99 ' + p99.toFixed(0) + ' s > 60 s (queue ' + qd + ')', 'err'); }
    }
    reset(); sync();
    let k = 0;
    ctx.interval(() => { step(); if (++k % 2 === 0) render(); }, 100);
  }

  /* ------------------------------------------------------------------ */
  /* Lab 2 — inverted index builder                                     */
  /* ------------------------------------------------------------------ */
  function wireInvertedLab(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const DOCS = [
      { t: 'Q3 Roadmap — Docs Search', b: 'Roadmap for Q3: ship search indexing, debounce reindexing to 30 seconds and add ACL filtering. Search quality review on Friday.', days: 2, mine: true },
      { t: 'Offsite planning', b: 'Team offsite in Lisbon. Agenda: roadmap review, hiring plan and the budget. Book flights before Friday.', days: 20, mine: false },
      { t: 'Indexing design notes', b: 'The indexer consumes doc-changes from Kafka. Reindexing a doc writes the whole document; deleted docs are removed from the index. Search indexing lag is measured by a canary.', days: 5, mine: true },
      { t: 'Budget 2027', b: 'Budget for search infrastructure: Elasticsearch clusters, indexing workers and storage. Roadmap items need budget approval.', days: 60, mine: false },
    ];
    const STOP = new Set('a an and are as at be before by for from in is it of on or the to with this that need'.split(' '));
    const box = $('#ix-docs');
    box.innerHTML = DOCS.map((d, i) => `<div class="ix-doc"><input type="text" id="ix-t${i}" value="${c.esc(d.t)}"><textarea id="ix-b${i}">${c.esc(d.b)}</textarea><div class="meta">doc ${i + 1} · updated ${d.days} d ago · ${d.mine ? 'opened by me' : 'never opened by me'}</div></div>`).join('');
    const opts = () => ({ lower: $('#ix-lower').checked, stop: $('#ix-stop').checked, stem: $('#ix-stem').checked, ngram: $('#ix-ngram').checked });
    function stem(w) {
      if (w.length > 5 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
      if (w.length > 6 && w.endsWith('ing')) return w.slice(0, -3);
      if (w.length > 5 && w.endsWith('ed')) return w.slice(0, -2);
      if (w.length > 4 && /(ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
      if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
      return w;
    }
    function analyzeWord(raw, o) {
      let w = raw;
      if (o.lower) w = w.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      if (o.stop && STOP.has(w.toLowerCase())) return { raw, term: null, drop: true };
      const s = o.stem ? stem(w) : w;
      return { raw, term: s, stemmed: s !== w };
    }
    const words = (text) => text.match(/[\p{L}\p{N}]+/gu) || [];
    function tokens(text, o) {
      let pos = 0;
      return words(text).map((raw) => { const a = analyzeWord(raw, o); if (!a.drop) a.pos = pos++; return a; });
    }
    let idx, hlTerm = null;
    function build() {
      const o = opts();
      idx = { body: new Map(), title: new Map(), prefix: new Map(), len: [], tlen: [], docs: [] };
      const add = (map, term, d, pos) => {
        if (!map.has(term)) map.set(term, new Map());
        const m = map.get(term);
        if (!m.has(d)) m.set(d, []);
        m.get(d).push(pos);
      };
      for (let d = 0; d < DOCS.length; d++) {
        const title = $('#ix-t' + d).value, body = $('#ix-b' + d).value;
        idx.docs.push({ title, body });
        const bt = tokens(body, o).filter((x) => !x.drop), tt = tokens(title, o).filter((x) => !x.drop);
        bt.forEach((x) => add(idx.body, x.term, d, x.pos));
        tt.forEach((x) => add(idx.title, x.term, d, x.pos));
        if (o.ngram) tt.forEach((x) => { const w = x.raw.toLowerCase(); for (let g = 2; g <= Math.min(15, w.length); g++) add(idx.prefix, w.slice(0, g), d, x.pos); });
        idx.len.push(bt.length); idx.tlen.push(tt.length);
      }
      // stats
      const terms = new Set([...idx.body.keys(), ...idx.title.keys(), ...[...idx.prefix.keys()].map((k) => '›' + k)]);
      let posts = 0, poss = 0;
      [idx.body, idx.title, idx.prefix].forEach((m) => m.forEach((dm) => { posts += dm.size; dm.forEach((p) => (poss += p.length)); }));
      const setS = (id, v) => ($(id).querySelector('.stat-value').textContent = v);
      setS('#ix-s-terms', terms.size); setS('#ix-s-post', posts); setS('#ix-s-pos', poss);
      setS('#ix-s-avg', (idx.len.reduce((a, b) => a + b, 0) / DOCS.length).toFixed(1));
      // token chips
      const sd = Number($('#ix-show').value);
      const chips = (txt, label) => '<div class="small muted" style="margin:4px 0 2px">' + label + '</div>' + tokens(txt, o).map((x) => x.drop ? `<span class="tok drop">${c.esc(x.raw)}</span>` : `<span class="tok${x.stemmed ? ' stem' : ''}" title="pos ${x.pos}">${c.esc(x.term)}<sub class="dim"> ${x.pos}</sub></span>`).join('');
      $('#ix-tokens').innerHTML = chips($('#ix-t' + sd).value, 'title →') + chips($('#ix-b' + sd).value, 'body → (struck = stop word, amber = stemmed, small number = position)');
      renderPostings();
      search();
    }
    function renderPostings() {
      const qTerms = new Set(queryTerms().flat());
      const rows = [];
      const fmtList = (dm, tag) => [...dm.entries()].map(([d, p]) => `${tag}d${d + 1}:${p.length} [${p.slice(0, 4).join(',')}${p.length > 4 ? '…' : ''}]`).join(' ');
      const all = new Set([...idx.body.keys(), ...idx.title.keys()]);
      [...all].sort((a, b) => ((idx.body.get(b) || new Map()).size + (idx.title.get(b) || new Map()).size) - ((idx.body.get(a) || new Map()).size + (idx.title.get(a) || new Map()).size) || a.localeCompare(b)).forEach((term) => {
        const b = idx.body.get(term), ti = idx.title.get(term);
        const df = new Set([...(b ? b.keys() : []), ...(ti ? ti.keys() : [])]).size;
        rows.push(`<tr data-term="${c.esc(term)}" class="${qTerms.has(term) || term === hlTerm ? 'hl' : ''}"><td class="mono">${c.esc(term)}</td><td>${df}</td><td class="mono small">${ti ? fmtList(ti, 'T:') + ' ' : ''}${b ? fmtList(b, '') : ''}</td></tr>`);
      });
      if (idx.prefix.size) rows.push(`<tr><td colspan="3" class="small warn">+ ${idx.prefix.size} title edge-n-gram terms (title.prefix field), e.g. ${[...idx.prefix.keys()].slice(0, 8).map(c.esc).join(', ')} …</td></tr>`);
      $('#ix-post').innerHTML = `<table class="table"><thead><tr><th>term</th><th>df</th><th>postings (T: = title)</th></tr></thead><tbody>${rows.slice(0, 90).join('')}</tbody></table>`;
    }
    function queryTerms() {
      const o = Object.assign(opts(), { stop: true });
      const q = $('#ix-q').value, out = [];
      const re = /"([^"]+)"|(\S+)/g;
      let m;
      while ((m = re.exec(q))) {
        const grp = words(m[1] || m[2]).map((w) => analyzeWord(w, o)).filter((x) => !x.drop).map((x) => x.term);
        if (grp.length) out.push(m[1] ? Object.assign(grp, { phrase: true }) : grp);
      }
      return out;
    }
    function bm25(map, lens, term, d) {
      const pm = map.get(term);
      if (!pm || !pm.has(d)) return 0;
      const N = DOCS.length, df = pm.size, tf = pm.get(d).length;
      const avg = lens.reduce((a, b) => a + b, 0) / N || 1;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      return idf * (tf * 2.2) / (tf + 1.2 * (1 - 0.75 + 0.75 * lens[d] / avg));
    }
    function hasPhrase(map, terms, d) {
      const first = map.get(terms[0]);
      if (!first || !first.has(d)) return false;
      return first.get(d).some((p) => terms.every((t, k) => { const pm = map.get(t); return pm && pm.has(d) && pm.get(d).includes(p + k); }));
    }
    function search() {
      const groups = queryTerms();
      const recency = $('#ix-recency').checked, mine = $('#ix-mine').checked;
      const rawQ = $('#ix-q').value.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
      const res = [];
      for (let d = 0; d < DOCS.length; d++) {
        let body = 0, title = 0, pre = 0, ok = groups.length > 0, any = false;
        for (const g of groups) {
          if (g.phrase && !(hasPhrase(idx.body, g, d) || hasPhrase(idx.title, g, d))) { ok = false; break; }
          for (const t of g) { const b = bm25(idx.body, idx.len, t, d), ti = bm25(idx.title, idx.tlen, t, d); body += b * (g.phrase ? 1.5 : 1); title += ti; if (b || ti) any = true; }
        }
        if (opts().ngram) rawQ.forEach((w) => { if (idx.prefix.has(w) && idx.prefix.get(w).has(d)) { pre += 0.6; any = true; } });
        if (!ok || !any) continue;
        const text = body + 3 * title + 2 * pre;
        const rec = recency ? Math.pow(0.5, DOCS[d].days / 30) : 1;
        const me = mine && DOCS[d].mine ? 1.5 : 1;
        res.push({ d, text, body, title, pre, rec, me, score: text * rec * me });
      }
      res.sort((a, b) => b.score - a.score);
      const qset = new Set(groups.flat());
      const o = opts();
      const hl = (txt) => txt.split(/([\p{L}\p{N}]+)/u).map((part, i) => {
        if (i % 2 === 0) return c.esc(part);
        const a = analyzeWord(part, Object.assign({}, o, { stop: true }));
        return a.term && qset.has(a.term) ? `<mark>${c.esc(part)}</mark>` : c.esc(part);
      }).join('');
      $('#ix-results').innerHTML = res.length ? res.map((r, i) => `<div class="res"><span class="rk">#${i + 1}</span><div><b>${hl(idx.docs[r.d].title)}</b><div class="small muted">${hl(idx.docs[r.d].body.slice(0, 260))}</div><div class="why">body ${r.body.toFixed(2)} + 3×title ${r.title.toFixed(2)}${r.pre ? ' + 2×prefix ' + r.pre.toFixed(1) : ''} = ${r.text.toFixed(2)} × recency ${r.rec.toFixed(2)} × mine ${r.me}</div></div><span class="mono">${r.score.toFixed(2)}</span><span></span></div>`).join('') : '<div class="muted small" style="padding:10px">No results. (Phrase queries need the words adjacent; stop words are skipped in both index and query.)</div>';
      renderPostings();
    }
    box.addEventListener('input', () => build());
    ['#ix-lower', '#ix-stop', '#ix-stem', '#ix-ngram', '#ix-show'].forEach((id) => $(id).addEventListener('change', build));
    ['#ix-recency', '#ix-mine'].forEach((id) => $(id).addEventListener('change', search));
    $('#ix-search').onclick = search;
    $('#ix-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') search(); });
    $('#ix-phrase').onclick = () => { $('#ix-q').value = '"search indexing"'; search(); };
    $('#ix-post').addEventListener('click', (e) => { const tr = e.target.closest('tr[data-term]'); if (tr) { hlTerm = tr.dataset.term; renderPostings(); } });
    build();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 3 — ACL-aware search                                           */
  /* ------------------------------------------------------------------ */
  function wireAclLab(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const log = sim.logger($('#sa-log'), { max: 60 });
    const GROUP_SIZE = { 'group:eng': 4000, 'group:sales': 2500, 'group:eng-leads': 200, 'group:all-staff': 0, 'group:design': 300, 'group:finance': 150, 'group:hr': 80 };
    const USERS = {
      alice: ['user:alice', 'group:eng', 'group:eng-leads', 'group:all-staff', 'domain:acme.com'].concat(Array.from({ length: 36 }, (_, i) => 'group:misc' + i)),
      bob: ['user:bob', 'group:eng', 'group:all-staff', 'domain:acme.com'],
      carol: ['user:carol', 'group:sales', 'group:all-staff', 'domain:acme.com'],
      newhire: ['user:newhire', 'domain:acme.com'],
    };
    const TERMS = { reorg: 0.03, roadmap: 0.08, budget: 0.06, offsite: 0.04 };
    const NAMES = { reorg: ['Reorg FAQ', 'Org changes', 'Team reorg notes'], roadmap: ['Roadmap', 'H2 roadmap', 'Platform roadmap', 'Q3 roadmap'], budget: ['Budget', 'FY27 budget', 'Team budget'], offsite: ['Offsite agenda', 'Offsite logistics'] };
    let docs, timers, leaks, lastShare;
    function build() {
      const r = sim.rng(1616);
      docs = [];
      const pick = (a) => a[Math.floor(r() * a.length)];
      for (let i = 0; i < 3000; i++) {
        const terms = Object.keys(TERMS).filter((k) => r() < TERMS[k]);
        if (!terms.length) terms.push('other');
        const owner = 'user:u' + Math.floor(r() * 400);
        const acl = [owner];
        const x = r();
        if (x < 0.55) { /* private */ } else if (x < 0.80) {
          const k = 1 + Math.floor(r() * 3);
          for (let j = 0; j < k; j++) acl.push(r() < 0.06 ? pick(['user:alice', 'user:bob', 'user:carol']) : 'user:u' + Math.floor(r() * 400));
        } else if (x < 0.92) acl.push(pick(['group:eng', 'group:eng', 'group:sales', 'group:eng-leads', 'group:design', 'group:finance', 'group:hr']));
        else acl.push('domain:acme.com');
        const t0 = terms[0] === 'other' ? 'Notes' : pick(NAMES[terms[0]]);
        docs.push({ id: 'd' + i, title: t0 + ' #' + i, terms: new Set(terms), score: r(), acl: acl.slice(), idx: acl.slice(), pu: acl.slice() });
      }
      docs.push({ id: 'reorg', title: '🔒 Reorg plan (draft)', terms: new Set(['reorg', 'roadmap', 'budget']), score: 1.5, acl: ['user:alice', 'user:bob', 'group:eng-leads'], idx: ['user:alice', 'user:bob', 'group:eng-leads'], pu: ['user:alice', 'user:bob', 'group:eng-leads'] });
      docs.push({ id: 'allhands', title: '📣 All-hands notes', terms: new Set(['roadmap', 'offsite', 'budget']), score: 1.4, acl: ['user:carol'], idx: ['user:carol'], pu: ['user:carol'] });
      docs.sort((a, b) => b.score - a.score);
    }
    const can = (list, user) => list.some((p) => USERS[user].includes(p));
    const byId = (id) => docs.find((d) => d.id === id);
    function audience(list) {
      return list.reduce((s, p) => s + (p.startsWith('user:') ? 1 : p.startsWith('domain:') ? Number($('#sa-domain').value) : (GROUP_SIZE[p] || 300)), 0);
    }
    function setStat(id, v, tone) { const el = $(id); el.querySelector('.stat-value').textContent = v; el.className = 'stat' + (tone ? ' stat-' + tone : ''); }
    function renderTimer() {
      const live = timers.filter((x) => x.until > Date.now());
      const el = $('#sa-timer');
      if (!live.length) { el.className = 'sa-timer'; el.textContent = 'no pending ACL change'; return; }
      el.className = 'sa-timer hot';
      el.textContent = live.map((x) => x.label + ': ' + Math.ceil((x.until - Date.now()) / 1000) + ' s').join(' · ');
    }
    function search() {
      const user = $('#sa-user').value, strat = $('#sa-strat').value, q = $('#sa-q').value, recheck = $('#sa-recheck').checked;
      const matches = docs.filter((d) => d.terms.has(q));
      const truthVisible = matches.filter((d) => can(d.acl, user)).length;
      const principals = USERS[user].length;
      let shown = [], cand = 0, checks = 0, lat = 0, note = '';
      if (strat === 'post') {
        let pages = 0;
        for (let i = 0; i < matches.length && shown.length < 10 && pages < 30; i += 10) {
          pages++;
          matches.slice(i, i + 10).forEach((d) => { cand++; checks++; if (can(d.acl, user) && shown.length < 10) shown.push({ d, state: 'ok' }); });
        }
        lat = 18 + pages * 14;
        note = pages >= 30 ? 'hit the 30-page cap (' + cand + ' candidates) → incomplete results' : pages + ' ES pages + ' + pages + ' bulk authz checks';
      } else {
        const view = strat === 'acl' ? 'idx' : 'pu';
        const want = recheck ? 15 : 10;
        const hits = matches.filter((d) => can(d[view], user)).slice(0, want);
        cand = hits.length;
        hits.forEach((d) => {
          const real = can(d.acl, user);
          if (recheck) { checks++; if (!real) shown.push({ d, state: 'caught' }); else if (shown.filter((s) => s.state === 'ok').length < 10) shown.push({ d, state: 'ok' }); } else shown.push({ d, state: real ? 'ok' : 'leak' });
        });
        lat = strat === 'acl' ? 28 + principals * 0.15 + (recheck ? 4 : 0) : 9 + (recheck ? 4 : 0);
        note = strat === 'acl' ? 'terms filter over ' + principals + ' principals' : 'one per-user posting set (no filter)';
      }
      const okCount = shown.filter((s) => s.state === 'ok').length;
      const newLeaks = shown.filter((s) => s.state === 'leak').length;
      leaks += newLeaks;
      setStat('#sa-s-lat', Math.round(lat) + ' ms', lat > 200 ? 'bad' : lat > 60 ? 'warn' : 'good');
      setStat('#sa-s-cand', cand + ' / ' + checks, checks > 100 ? 'bad' : '');
      setStat('#sa-s-found', okCount + ' / ' + Math.min(10, truthVisible), okCount < Math.min(10, truthVisible) ? 'warn' : 'good');
      setStat('#sa-s-leak', String(leaks), leaks ? 'bad' : 'good');
      const avgAud = docs.reduce((s, d) => s + audience(d.acl), 0) / docs.length;
      setStat('#sa-s-entries', strat === 'peruser' ? sim.fmt(20e9 * avgAud) : '20 B', strat === 'peruser' ? 'bad' : 'good');
      $('#sa-results').innerHTML = (shown.length ? shown : []).map((s, i) => `<div class="res ${s.state === 'leak' ? 'leak' : s.state === 'caught' ? 'caught' : ''}"><span class="rk">${s.state === 'caught' ? '✕' : '#' + (i + 1)}</span><div><b>${c.esc(s.d.title)}</b><div class="why">indexed ACL: ${c.esc((strat === 'peruser' ? s.d.pu : s.d.idx).join(', '))}</div></div><span>${s.state === 'leak' ? '<span class="pill pill-db">LEAK — no access</span>' : s.state === 'caught' ? '<span class="pill pill-miss">dropped by re-check</span>' : '<span class="pill pill-hit">allowed</span>'}</span><span class="mono small">${s.d.id}</span></div>`).join('') || '<div class="muted small" style="padding:10px">No results.</div>';
      log.log(`${user} · ${strat} · "${q}": ${okCount} shown (truly visible matches: ${truthVisible} of ${matches.length}) · ${Math.round(lat)} ms · ${note}${newLeaks ? ' · <b>' + newLeaks + ' LEAK</b>' : ''}`, newLeaks ? 'err' : okCount < Math.min(10, truthVisible) ? 'warn' : 'ok');
    }
    function revoke() {
      const d = byId('reorg');
      if (!d.acl.includes('user:bob')) { log.log('Bob is already removed.', 'dim'); return; }
      d.acl = d.acl.filter((p) => p !== 'user:bob');
      log.log('⛔ Alice removes Bob from "Reorg plan". Zanzibar tuple deleted now; search index updates in ' + $('#sa-lag').value + ' s.', 'warn');
      const lag = Number($('#sa-lag').value) * 1000;
      timers.push({ label: 'index ACL catches up', until: Date.now() + lag });
      ctx.timeout(() => { d.idx = d.idx.filter((p) => p !== 'user:bob'); log.log('✅ acl-changes applied to the index (B is now correct).', 'ok'); }, lag);
      const fan = lag + 500;
      timers.push({ label: 'per-user index', until: Date.now() + fan });
      ctx.timeout(() => { d.pu = d.pu.filter((p) => p !== 'user:bob'); log.log('✅ per-user index entry deleted (C is now correct).', 'ok'); }, fan);
    }
    function share() {
      const d = byId('allhands');
      if (d.acl.includes('domain:acme.com')) { log.log('Already shared with the domain.', 'dim'); return; }
      const n = Number($('#sa-domain').value);
      d.acl.push('domain:acme.com');
      const lag = Number($('#sa-lag').value) * 1000;
      const fanMs = Math.round((n / 5000) * 1000); // per-user fan-out at 5 K writes/s
      lastShare = { A: 0, B: 1, C: n };
      setStat('#sa-s-wamp', 'A: 0 · B: 1 · C: ' + sim.fmt(n), n > 10000 ? 'warn' : '');
      log.log(`🌐 Carol shares "All-hands notes" with domain:acme.com (${sim.fmt(n)} people). Index writes → A: 0, B: 1 partial update, C: ${sim.fmt(n)} postings (~${(fanMs / 1000).toFixed(0)} s at 5 K writes/s).`, 'info');
      timers.push({ label: 'B index sees share', until: Date.now() + lag });
      ctx.timeout(() => { d.idx.push('domain:acme.com'); log.log('B: doc now carries domain:acme.com → searchable by everyone in acme.', 'ok'); }, lag);
      timers.push({ label: 'C fan-out', until: Date.now() + lag + fanMs });
      ctx.timeout(() => { d.pu.push('domain:acme.com'); log.log('C: fan-out of ' + sim.fmt(n) + ' per-user entries finished.', 'ok'); }, lag + fanMs);
    }
    function reset() { build(); timers = []; leaks = 0; lastShare = null; log.clear(); setStat('#sa-s-leak', '0', 'good'); setStat('#sa-s-wamp', '–'); $('#sa-results').innerHTML = ''; log.log('Corpus: 3 002 docs, 400 users, ACLs: 55 % private, 25 % direct shares, 12 % group, 8 % domain.', 'info'); search(); }
    $('#sa-lag').addEventListener('input', () => ($('#sa-lag-v').textContent = $('#sa-lag').value + ' s'));
    $('#sa-domain').addEventListener('input', () => ($('#sa-domain-v').textContent = sim.fmt(Number($('#sa-domain').value))));
    ['#sa-user', '#sa-strat', '#sa-q', '#sa-recheck'].forEach((id) => $(id).addEventListener('change', search));
    $('#sa-search').onclick = search;
    $('#sa-revoke').onclick = revoke;
    $('#sa-share').onclick = share;
    $('#sa-reset').onclick = reset;
    ctx.interval(renderTimer, 250);
    reset();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 4 — query plans for Recent / Shared with me / search           */
  /* ------------------------------------------------------------------ */
  function wirePlanLab(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const U = { typical: { owned: 300, shares: 400, groups: 15, opened: 900 }, power: { owned: 60000, shares: 150000, groups: 400, opened: 90000 } };
    function plan(stage, q, u) {
      const n = Number(stage[1]);
      const P = (sql, lang, steps, shards, cons, extra) => Object.assign({ sql, lang, steps, shards, cons }, extra || {});
      const S = (name, rows, ms) => ({ name, rows, ms });
      if (q === 'recent') {
        if (n === 0) return P("SELECT id, title, updated_at FROM documents\n WHERE owner_id = $me ORDER BY updated_at DESC LIMIT 50;", 'sql', [S('Index scan documents_owner_recent', 50, 1), S('Heap fetch 50 rows', 50, 1)], 1, 'strong (one DB)');
        if (n === 1) return P("SELECT id, title, updated_at FROM documents WHERE owner_id = $me\nUNION ALL\nSELECT d.id, d.title, d.updated_at FROM doc_acl a JOIN documents d ON d.id = a.doc_id\n WHERE a.principal_type='user' AND a.principal_id = $me AND a.role <> 'owner'\nORDER BY updated_at DESC LIMIT 50;", 'sql', [S('Owner index range', u.owned, u.owned * 0.004), S('doc_acl principal index', u.shares, u.shares * 0.004), S('Nested-loop join documents', u.shares, u.shares * 0.01), S('Sort all, keep 50', u.owned + u.shares, (u.owned + u.shares) * 0.002)], 1, 'strong', { note: '"Recent" = modified, not opened — no per-user open history yet' });
        if (n === 2) return P("SELECT r.doc_id, d.title, r.last_opened_at\n  FROM user_recent_docs r JOIN documents d ON d.id = r.doc_id\n WHERE r.user_id = $me ORDER BY r.last_opened_at DESC LIMIT 50;   -- on primary (read-your-writes)", 'sql', [S('Index scan recent_by_user', 50, 1), S('PK lookups documents (title)', 50, 2)], 1, 'strong on primary; replicas may miss the doc you just opened');
        if (n <= 4) return P("-- user_docs keyspace, shard = hash(user_id)\nSELECT doc_id, title, owner_name, last_opened_at FROM user_docs\n WHERE user_id = $me ORDER BY last_opened_at DESC LIMIT 50;" + (n === 4 ? "\n-- S4: page 1 cached:  GET recent:{user_id}  (TTL 30 s, DEL on open/rename)" : ''), 'sql', n === 4 ? [S('Cache GET recent:{uid}', 1, 0.6), S('(miss) single-shard index range', 50, 3)] : [S('Route to 1 shard by user_id', 1, 0.5), S('Index scan ud_recent', 50, 2)], 1, 'async from change stream: title renames lag ~1 s');
        return P("-- Spanner: UserDocs keyed (user_id, doc_id); secondary index on (user_id, last_opened_at DESC)\nSELECT doc_id, title, last_opened_at FROM UserDocs@{FORCE_INDEX=UserDocsByRecent}\n WHERE user_id = @me ORDER BY last_opened_at DESC LIMIT 50;   -- stale read, max_staleness 10s", 'sql', [S('Stale read at nearest replica', 50, 3), S('Index range (1 split)', 50, 2)], 1, 'bounded staleness ≤ 10 s');
      }
      if (q === 'shared') {
        if (n === 0) return P('-- S0 has no sharing: every doc belongs to its owner.', 'sql', [S('nothing to do', 0, 0)], 1, '—', { verdict: ['n/a at S0', 'warn'] });
        if (n <= 2) return P("SELECT d.id, d.title, d.updated_at, a.role\n  FROM doc_acl a JOIN documents d ON d.id = a.doc_id\n WHERE ((a.principal_type='user' AND a.principal_id=$me)\n     OR (a.principal_type='group' AND a.principal_id = ANY($my_groups)))   -- " + u.groups + " groups\n   AND a.role <> 'owner' AND d.deleted_at IS NULL\n ORDER BY d.updated_at DESC LIMIT 50;" + (n === 2 ? '   -- on a read replica' : ''), 'sql', [S('Bitmap OR over ' + (1 + u.groups) + ' principal index ranges', u.shares, u.shares * 0.003 + u.groups * 0.05), S('Join documents (' + (n === 2 ? '20 M' : '100 K') + ' rows table)', u.shares, u.shares * (n === 2 ? 0.02 : 0.01)), S('Sort by updated_at, keep 50', u.shares, u.shares * 0.003)], 1, n === 2 ? 'replica lag: a just-shared doc can be missing' : 'strong');
        if (n <= 4) return P("SELECT doc_id, title, owner_name, shared_at FROM user_docs\n WHERE user_id = $me AND role <> 'owner'\n ORDER BY shared_at DESC LIMIT 50;   -- partial index ud_shared\n-- groups were expanded at WRITE time by the acl-changes fan-out", 'sql', [S('Route to 1 shard by user_id', 1, 0.5), S('Partial index scan ud_shared', 50, 2)], 1, 'async: a new share appears after ~1–3 s fan-out');
        return P("SELECT doc_id, title, owner_name, shared_at FROM UserDocs@{FORCE_INDEX=UserDocsByShared}\n WHERE user_id = @me AND role != 'owner' ORDER BY shared_at DESC LIMIT 50;", 'sql', [S('Stale read, 1 split', 50, 3)], 1, 'bounded staleness ≤ 10 s');
      }
      if (q === 'prefix') {
        if (n <= 1) return P("SELECT id, title FROM documents\n WHERE owner_id = $me AND lower(title) LIKE 'proj%'\n ORDER BY updated_at DESC LIMIT 10;", 'sql', [S('Owner index range', u.owned, u.owned * 0.004), S('Filter title prefix', u.owned, u.owned * 0.001)], 1, 'strong', { note: 'misses shared docs' });
        if (n === 2) return P("GET /docs/_search\n{ \"query\": { \"bool\": {\n    \"must\":   { \"match\": { \"title.prefix\": \"proj\" } },\n    \"filter\": { \"terms\": { \"acl_principals\": [\"user:42\", \"...\" ] } } } } }", 'json', [S('Scatter to 6 shards', 6, 8), S('Edge-n-gram term lookup', 2000, 6), S('ACL terms filter (' + (u.groups + 2) + ' principals)', 2000, 3 + u.groups * 0.05)], 6, 'eventual (~5–30 s)');
        return P("-- personal docs first (exact, per-user shard):\nSELECT doc_id, title FROM user_docs\n WHERE user_id = $me AND title_lc >= 'proj' AND title_lc < 'prok'\n ORDER BY last_opened_at DESC LIMIT 10;   -- index (user_id, title_lc)\n-- then merge with ES title.prefix results (domain-shared docs)", 'sql', [S('user_docs index range (1 shard)', 40, 2), S('ES title.prefix, routed by tenant (parallel)', 3000, 25), S('Merge + dedupe', 50, 0.5)], 2, 'personal part exact, ES part eventual');
      }
      // fts
      if (n === 0) return P("SELECT id, title FROM documents\n WHERE owner_id = $me AND content ILIKE '%q3 roadmap%';", 'sql', [S('Owner index range', u.owned, 1), S('Seq read of content (' + sim.fmtBytes(u.owned * 30e3) + ')', u.owned, u.owned * 0.14)], 1, 'strong');
      if (n === 1) return P("ALTER TABLE doc_snapshots ADD COLUMN tsv tsvector;  -- maintained by the snapshotter\nCREATE INDEX snap_tsv ON doc_snapshots USING GIN (tsv);\nSELECT s.doc_id FROM doc_snapshots s\n WHERE s.tsv @@ plainto_tsquery('english', 'q3 roadmap')\n   AND EXISTS (SELECT 1 FROM doc_acl a WHERE a.doc_id = s.doc_id AND a.principal_id = ANY($my_principals))\n LIMIT 10;", 'sql', [S('GIN posting intersection', 2000, 6), S('ACL semi-join per hit', 2000, 8)], 1, 'snapshot-fresh (≤ 500 ops / 60 s)');
      const sh = n === 2 ? 6 : n === 5 ? 3 : 2;
      return P(CODE.esQuery.trim(), 'json', [S('Principal expansion (cached)', u.groups + 2, 1 + u.groups * 0.01), S(n === 2 ? 'Scatter to all 6 shards' : n === 5 ? 'Fan out to ≤ 3 home regions' : 'Route by tenant → 1–2 shards', sh, n === 5 ? 70 : n === 2 ? 15 : 6), S('Postings ∩ ACL bitset, BM25 top-15', 50000, 20 + u.groups * 0.03), S('Authz bulk re-check of 15', 15, 4)], sh, 'eventual content (≤ 60 s), exact ACL via re-check');
    }
    function render() {
      const stage = $('#sq-stage').value, q = $('#sq-query').value, u = U[$('#sq-user').value];
      const p = plan(stage, q, u);
      $('#sq-sql').innerHTML = c.code(p.sql, { lang: p.lang, title: stage + ' · ' + $('#sq-query').selectedOptions[0].textContent });
      CA.hydrate($('#sq-sql'));
      const total = p.steps.reduce((s, x) => s + x.ms, 0);
      const maxRows = 1e6;
      $('#sq-plan').innerHTML = p.steps.map((s) => {
        const w = s.rows <= 1 ? 2 : Math.min(100, (Math.log10(s.rows) / Math.log10(maxRows)) * 100);
        const cls = s.ms > 150 ? 'bad' : s.ms > 30 ? 'warn' : '';
        return `<div class="pstep"><span>${s.name}</span><div class="bar"><span class="${cls}" style="width:${w}%"></span></div><span class="mono small">${sim.fmt(s.rows)} rows · ${s.ms < 1 ? s.ms.toFixed(1) : Math.round(s.ms)} ms</span></div>`;
      }).join('');
      const budget = q === 'fts' ? 300 : 200;
      const v = p.verdict || (total > budget ? ['✗ misses the ' + budget + ' ms budget — ' + (q === 'fts' ? 'move search to a derived index' : 'needs a per-user, user-sharded list'), 'bad'] : total > budget / 3 ? ['~ works, but no headroom', 'warn'] : ['✓ meets the ' + budget + ' ms budget', 'good']);
      $('#sq-verdict').innerHTML = `<span class="verdict ${v[1]}">${v[0]}</span>${p.note ? ' <span class="small muted">· ' + p.note + '</span>' : ''}`;
      const rows = p.steps.reduce((s, x) => s + x.rows, 0);
      const setS = (id, val, tone) => { const el = $(id); el.querySelector('.stat-value').textContent = val; el.className = 'stat' + (tone ? ' stat-' + tone : ''); };
      setS('#sq-s-shards', String(p.shards));
      setS('#sq-s-rows', sim.fmt(rows), rows > 50000 ? 'bad' : rows > 3000 ? 'warn' : 'good');
      setS('#sq-s-lat', (total < 1 ? total.toFixed(1) : sim.fmt(Math.round(total * 1.6))) + ' ms', v[1] === 'warn' ? 'warn' : v[1]);
      setS('#sq-s-cons', p.cons);
    }
    ['#sq-stage', '#sq-query', '#sq-user'].forEach((id) => $(id).addEventListener('change', render));
    render();
  }
})();
