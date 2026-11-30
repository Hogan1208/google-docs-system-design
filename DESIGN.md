# Canonical design reference (single source of truth for all modules)

Every module, lab, diagram, tour and the mini server MUST use the stage names, numbers, components, terminology and
database schemas below so the course tells **one consistent story**. Numbers are interview-grade estimates — round,
defensible, and derived (show the derivation where a module talks about them).

## Product scope (what we are designing)

Google-Docs-like collaborative rich-text editor:
- Create / open / list docs ("Recent", "Shared with me"), real-time co-editing by many users with **sub-second propagation**,
  live cursors & selections (presence), comments & suggestions, version history (named versions + restore), sharing
  (user / group / domain / "anyone with the link"; roles owner/editor/commenter/viewer), offline editing, full-text search
  over docs you can access, images/embeds, export (PDF/DOCX).
- Out of scope unless asked: Sheets/Slides specifics, layout engine internals (mention only), billing.

Non-functional targets (used everywhere):
| Target | Value |
|---|---|
| Local echo of a keystroke | 0 ms (optimistic, applied locally first) |
| Server ack of an op | p99 < 200 ms in-region |
| Collaborator sees your keystroke | p50 < 100 ms same region, p99 < 300 ms cross-continent |
| Durability | an **acknowledged op is never lost** (ack only after a durable, replicated write) |
| Availability (editing) | 99.99 % ; degrade to read-only / offline-queue rather than fail |
| Doc open | p50 < 500 ms, p99 < 1.5 s (snapshot + tail of op log) |
| Limits | ~1.02 M characters per doc; ≤ 100 simultaneous editors per doc (more join as viewers); hot docs may have 10 K+ viewers |

Unit facts: stored op ≈ **120 B** (op + metadata, compressed); typing ≈ 5 chars/s but clients **batch ops every ~100–200 ms**,
and people type ~30 % of the time → an active editor sends ≈ **1–1.5 op messages/s** on average, peak ≈ 3/s; average doc
snapshot ≈ **30 KB text / ~100 KB rich model**; 90 % of sessions have a single editor, p99 doc has ≤ 5 concurrent editors.

## The six stages (use these exact names/numbers)

| Stage | Name | Users (MAU / DAU) | Concurrent editors (peak) | Op msgs/s (peak) | Doc opens/s (peak) | Docs stored | Raw op-log growth/day |
|---|---|---|---|---|---|---|---|
| S0 | One server, "Save" button | 100 / 50 | 10 | ~2 saves/s | ~1 | 1 K | — (whole-doc overwrite) |
| S1 | Real-time collab on one box | 10 K / 3 K | 500 | 1 K | 50 | 100 K | ~3.6 GB |
| S2 | Many collab servers, one owner per doc | 1 M / 200 K | 20 K | 30 K | 3 K | 20 M | ~110 GB |
| S3 | Split storage by shape | 20 M / 5 M | 300 K | 400 K | 40 K | 500 M | ~1.5 TB |
| S4 | Connections ≠ compute, hot docs, tiering | 200 M / 50 M | 3 M | 4 M | 300 K | 5 B | ~15 TB |
| S5 | Global: home regions, cells, Spanner | 1 B / 250 M | 15 M | 15 M | 1 M | 20 B+ | ~55 TB (before compaction) |

(Op-log growth ≈ peak × 0.35 avg/peak × 86 400 s × 120 B.)

### What each stage adds / what breaks next
- **S0** — 1 VM: web app + Postgres. Client PUTs the **whole document** on save/autosave → `UPDATE documents SET content=…` =
  **last-writer-wins: concurrent edits silently clobber each other** (optimistic `version` check only turns that into a
  "someone else edited, reload" error — still not collaboration). Breaks: collaboration itself.
- **S1** — 1 app server holding **WebSockets** + an in-memory **OT engine per open doc** (central-server / Jupiter-style:
  the server assigns a total order = revision numbers; clients transform their pending ops against ops they missed).
  Postgres stores an **append-only op log** + periodic **snapshots**. Breaks: single box = SPOF, CPU/memory/connection limits.
- **S2** — L7 load balancer (WebSocket-aware) → stateless **API tier** (list, metadata, share) + **collab tier** of N=8
  servers. **Exactly one collab server owns a doc at a time**: doc → server via **consistent hashing + an owner lease**
  (Redis/etcd, TTL 10 s) with a monotonically increasing **owner epoch used as a fencing token** on every op write.
  Redis also holds presence & session routing. Postgres primary + 2 read replicas; images in object storage.
  Breaks: op-log writes (30 K/s, ~110 GB/day) and table size on one Postgres primary; vacuum; "my docs" list queries.
- **S3** — storage split by access pattern: **metadata → sharded SQL** (Vitess/Citus, 64 shards by `doc_id`, plus a
  `user_docs` index sharded by `user_id`); **op log → wide-column store** (Bigtable/Cassandra, row per op keyed
  `doc_id#rev`); **snapshots → object storage** (GCS) with pointer rows; **ACL → Zanzibar-style authz service**
  (relation tuples + cache); **Kafka** change stream (outbox) → search indexer (Elasticsearch), notifications, thumbnails,
  audit; compaction workers. Breaks: hot docs, millions of sockets on the same boxes that run OT, a region outage.
- **S4** — **edge/connection gateways** hold the sockets (≈ 500 K–1 M per gateway node) and forward to **doc session
  servers** (OT engines) by ownership; **broadcast/fan-out tier** for viewer-heavy docs; per-doc op batching, presence
  throttling (cursor updates coalesced to ≤ 10/s/user), rate limits & load shedding; **tiered op storage** (hot ops in
  Bigtable for 30 days, older ops compacted into history chunks in GCS); routing table (doc → session server + epoch)
  in a strongly consistent store; caches (ACL check, metadata, recent snapshots). Breaks: global latency, region failure.
- **S5** — multi-region: every doc has a **home region** (its OT leader lives there; chosen by creator/org policy and data
  residency); edge gateways worldwide forward to the home region; **Spanner** for globally consistent metadata + ACL
  tuples; op log in a **regional, multi-zone** store (sync quorum in-region, async replicated to a backup region →
  RPO ≈ seconds for a full-region loss; enterprise docs can pay ~+60–100 ms for sync cross-region commit); **cells**
  (each cell ≈ an S4 stack, docs assigned to cells) to bound blast radius; leadership failover moves a doc's owner with
  a new epoch; docs can migrate home region when collaborators move.

## Terminology (use exactly)
op / operation, revision (`rev`, server-assigned, gap-free per doc), op log, snapshot, compaction, **collab server**
(S1–S3) / **doc session server** (S4–S5), **owner lease** and **owner epoch (fencing token)**, edge gateway, presence,
Jupiter OT (client-server OT with a central sequencer), CRDT (RGA / Yjs / Automerge), tombstone, `client_id` +
`client_seq` (idempotency key for retries), home region, cell, outbox, change stream.

## Database at every stage (canonical schemas)

### S0 — Postgres, one table that matters
```sql
CREATE TABLE users (
  id          BIGSERIAL PRIMARY KEY,
  email       TEXT UNIQUE NOT NULL,
  name        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE documents (
  id          BIGSERIAL PRIMARY KEY,
  owner_id    BIGINT NOT NULL REFERENCES users(id),
  title       TEXT NOT NULL DEFAULT 'Untitled document',
  content     TEXT NOT NULL DEFAULT '',          -- the whole doc, overwritten on every save
  version     INT  NOT NULL DEFAULT 0,           -- optional optimistic lock
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX documents_owner_recent ON documents (owner_id, updated_at DESC);
-- save:  UPDATE documents SET content=$1, version=version+1, updated_at=now() WHERE id=$2 [AND version=$3]
```

### S1 — op log + snapshots (still one Postgres)
```sql
CREATE TABLE documents (
  id            UUID PRIMARY KEY,
  owner_id      BIGINT NOT NULL REFERENCES users(id),
  title         TEXT NOT NULL,
  head_rev      BIGINT NOT NULL DEFAULT 0,        -- last committed revision
  snapshot_rev  BIGINT NOT NULL DEFAULT 0,        -- latest snapshot revision
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ                       -- trash (soft delete, 30 days)
);
CREATE TABLE doc_operations (                     -- append-only, one row per op
  doc_id      UUID   NOT NULL REFERENCES documents(id),
  rev         BIGINT NOT NULL,                    -- server-assigned, gap-free
  author_id   BIGINT NOT NULL,
  client_id   TEXT   NOT NULL,                    -- one per browser tab/session
  client_seq  INT    NOT NULL,                    -- per-client counter → idempotent retries
  op          JSONB  NOT NULL,                    -- e.g. [{"r":120},{"i":"hello"},{"d":3}]
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_id, rev),
  UNIQUE (doc_id, client_id, client_seq)
);
CREATE TABLE doc_snapshots (
  doc_id      UUID   NOT NULL REFERENCES documents(id),
  rev         BIGINT NOT NULL,
  content     JSONB  NOT NULL,                    -- full doc model at rev
  PRIMARY KEY (doc_id, rev)
);
CREATE TABLE doc_acl (
  doc_id          UUID NOT NULL REFERENCES documents(id),
  principal_type  TEXT NOT NULL CHECK (principal_type IN ('user','group','domain','anyone')),
  principal_id    TEXT NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('owner','editor','commenter','viewer')),
  PRIMARY KEY (doc_id, principal_type, principal_id)
);
-- open:   latest snapshot ≤ head + SELECT op FROM doc_operations WHERE doc_id=$1 AND rev > $snap ORDER BY rev
-- commit: INSERT INTO doc_operations … (rev = head_rev+1); UPDATE documents SET head_rev=$rev WHERE id=$1 AND head_rev=$rev-1
-- snapshot every 500 ops or after 60 s idle
```

### S2 — + fencing, comments, history, blobs, recent list; partitioned op log; Redis
```sql
ALTER TABLE documents ADD COLUMN owner_epoch BIGINT NOT NULL DEFAULT 0;   -- fencing token of current owner lease
-- op commit is fenced:  … WHERE id=$doc AND head_rev=$rev-1 AND owner_epoch=$myEpoch   (0 rows → I am no longer owner)
-- doc_operations becomes PARTITION BY HASH (doc_id) (16 partitions) to keep indexes/vacuum manageable
CREATE TABLE comments (
  id          UUID PRIMARY KEY,
  doc_id      UUID NOT NULL,
  parent_id   UUID,                                -- replies
  author_id   BIGINT NOT NULL,
  anchor      JSONB NOT NULL,                      -- {start_rev, start, end} re-mapped through later ops
  body        TEXT NOT NULL,
  resolved    BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX comments_doc ON comments (doc_id, created_at);
CREATE TABLE doc_revisions (                       -- named versions + auto-grouped history entries
  doc_id UUID, rev BIGINT, name TEXT, created_by BIGINT, created_at TIMESTAMPTZ, PRIMARY KEY (doc_id, rev));
CREATE TABLE blobs (id UUID PRIMARY KEY, doc_id UUID, object_key TEXT, sha256 BYTEA, bytes BIGINT, mime TEXT);
CREATE TABLE user_recent_docs (user_id BIGINT, doc_id UUID, last_opened_at TIMESTAMPTZ, PRIMARY KEY (user_id, doc_id));
CREATE INDEX recent_by_user ON user_recent_docs (user_id, last_opened_at DESC);
```
Redis: `doc:owner:{doc_id}` → `collab-3|epoch=42` (SET NX PX 10000, renewed every 3 s); `presence:{doc_id}` hash
`session → {user, cursor, color}` (TTL 30 s); `session:{sid}` → user/doc.

### S3 — split by shape
- **Sharded SQL (Vitess/Citus), 64 shards, shard key `doc_id`:** `documents`, `doc_acl`, `comments`, `doc_revisions`,
  `blobs`, `snapshots` (pointer rows), `outbox`.
  ```sql
  CREATE TABLE snapshots (doc_id UUID, rev BIGINT, object_key TEXT, bytes INT, PRIMARY KEY (doc_id, rev));  -- gs://snapshots/{doc_id}/{rev}.pb.zst
  CREATE TABLE outbox (id BIGSERIAL PRIMARY KEY, aggregate_id UUID, type TEXT, payload JSONB, created_at TIMESTAMPTZ DEFAULT now());
  ```
- **`user_docs` index, sharded by `user_id`** (separate keyspace, maintained async from the change stream):
  `(user_id, doc_id, role, title, owner_name, last_opened_at, PRIMARY KEY (user_id, doc_id))` → "Recent" / "Shared with me".
- **Op log in Bigtable** — table `doc_ops`, row key `{doc_id}#{rev zero-padded to 20}`, column family `o`:
  `author, client_id, client_seq, op(bytes), ts`; plus a `{doc_id}#head` row holding `head_rev, owner_epoch` updated with
  **CheckAndMutate** (the fencing check). (Cassandra equivalent: `PRIMARY KEY ((doc_id, bucket), rev)` with
  `bucket = rev / 10000` to bound partition size, and an LWT `IF head_rev = ? AND epoch = ?` on the head row.)
- **Zanzibar-style relation tuples** (authz service): `(namespace, object_id, relation, subject)` e.g.
  `('doc','d123','editor','user:42')`, `('doc','d123','parent','folder:f9')`, `('folder','f9','viewer','group:eng#member')`;
  checks cached; consistency via zookies (snapshot tokens).
- **Elasticsearch** index `docs`: `doc_id, title, body, acl_principals[], owner, updated_at` (debounced ~30 s/doc).
- **Kafka** topics: `doc-changes` (key `doc_id`), `acl-changes`, `comment-events`, `notifications`.

### S4 — same stores, bigger + tiering, routing, caches
- `doc_ops` hot in Bigtable for 30 days; older ops compacted into **history chunks**:
  `history_chunks(doc_id, from_rev, to_rev, object_key, PRIMARY KEY (doc_id, from_rev))` (version-history granularity
  coarsened to "author × 5-minute" groups past 30 days).
- **Routing table** in a strongly consistent store (Spanner/etcd-class, replaces Redis leases):
  `doc_routes(doc_id PK, session_server, epoch, lease_expires_at)`.
- `quotas(principal, resource, window_start, used)`; caches: ACL-check cache, metadata cache, recent-snapshot cache.

### S5 — global
- **Spanner** (global, external consistency): `documents` gains `home_region`, `cell_id`; `comments`, `doc_revisions`,
  `snapshots`, `blobs` are `INTERLEAVE IN PARENT documents` (co-located by `doc_id`); relation tuples (Zanzibar runs on
  Spanner); `user_docs` keyed by `user_id`.
- **Op log**: regional multi-zone Bigtable/Spanner-regional in the doc's home region (sync quorum across 3 zones), async
  replicated to a paired region; cross-region sync commit only for docs that opt into RPO 0.
- Data residency: `home_region` constrained by org policy (e.g. EU docs stay in EU).

## Mini-Docs server (practical lab)
`node server/index.js` → **http://localhost:7171** (also serves the course). Uses Node's built-in `node:sqlite` with the
**S1/S2 schema above** (SQLite dialect) so learners can watch real rows appear; simulates N collab servers in-process
with consistent hashing + owner leases + epochs. Details in `server/README.md`.
