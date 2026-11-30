# mini-Docs — a runnable Google-Docs backend you can break

A small but honest implementation of the **Stage 1 / Stage 2 architecture** from the course
(*Scaling journey* and *Database at every stage*): real WebSockets, central-server **Jupiter OT**, an **append-only op
log + snapshots in SQLite**, and a **collab tier of 3 stateful nodes** with consistent hashing, **owner leases, epochs
and fenced commits**. Zero npm dependencies — Node ≥ 22.5 built-ins only (`node:http`, `node:sqlite`, `node:crypto`);
developed on Node 26.

```bash
node server/index.js            # → http://localhost:7171  (course + editor + dashboard + API)
node server/index.js --reset    # wipe server/data/docs.db and re-seed
node --test server/test/        # 13 tests: OT properties, commit path, idempotent retries, fencing, failover
node server/loadgen.js          # N WebSocket clients typing, latency percentiles, convergence check
```

| URL | What |
|---|---|
| `/#/live-system-lab` | the course module that drives this server (works offline with an in-browser simulation) |
| `/server/editor.html?doc=doc-welcome&user=alice` | collaborative editor — open it in 2+ tabs as different users |
| `/server/dashboard.html` | nodes, hash ring, leases, op-log tail, latency, events, chaos, bots, read-only SQL |

Flags: `--port 7171` (or `PORT=`), `--reset`, `--nodes 3`, `--snap-every 100`, `--lease-ttl 5000`, `--renew-ms 1500`.
Data lives in `server/data/docs.db` (WAL mode, `synchronous=FULL`; git-ignored). Seed: users `alice`, `bob`, `carol`;
`doc-welcome` (anyone with the link can edit) and `doc-design` (alice owner, bob editor, **carol viewer**).

## Guided experiments

Each one: **do** → **watch** → **what it proves**. The course module has the same list with the SQL to run.

1. **Two tabs converge.** Open the editor as alice and as bob (“➕ Open another editor tab”). Type in both at once.
   *Watch* the frames log (`↑ op` / `↓ ack` / `↓ op`), the op-log tail on the dashboard. *Proves*: one owner orders every
   op into a gap-free `rev` sequence; clients transform remote ops against their own pending edit; the green
   “converged ✓” pill is the invariant checker (your confirmed text vs. SQLite replay at the same `rev`).
2. **Latency.** Set bob’s latency to 1500 ms and type in both. *Watch* bob’s state machine sit in
   *AwaitingWithBuffer*, and the `xf` column (ops transformed on the server) light up. *Proves*: local echo is 0 ms at any
   latency; only acks wait; buffered keystrokes compose into one op.
3. **Offline.** “✈️ Go offline” in one tab, type a paragraph, keep typing in the other, go online. *Proves*: resync from
   your last `rev` (`opened {mode:'resync', ops}`), rebase the buffered op, resend with the **same seq** → no duplicates.
4. **Kill the owner.** Dashboard → 💥 *Kill its owner* (or the kill button on a node card) while typing. *Watch*:
   `wait` frames (“lease still held by collab-3 (crashed) — expires in 4.1 s”), then `lease … epoch 2`, `load snapshot +
   tail`, `reconnect … resynced`. *Proves*: in-memory state is disposable — durable truth is the op log; the cost of a
   crash is ≈ lease TTL of unavailability, zero lost acked ops.
5. **Zombie owner / fencing.** *Pause owner* for 8 s (stop-the-world GC). Its lease expires, another node takes the doc
   with epoch+1 and clients move. When the paused node wakes it tries to commit its queued ops →
   `[fenced] collab-3 (epoch 1) tried to commit … REJECTED by fencing check: owner_epoch is 2, mine is 1. 0 rows updated` and it drops the doc. *Proves*: leases
   alone aren’t enough; the **epoch checked inside the DB write** is what makes split-brain harmless.
6. **Lost acks.** *drop acks* 30 %. *Watch* `retries` climb in the editor and `[dedupe]` events. *Proves*: at-least-once
   delivery + `UNIQUE(doc_id, client_id, client_seq)` = exactly-once effect.
7. **Slow database.** DB write latency 300 ms. *Watch* commit p99 and the frames: acks slow down, typing doesn’t.
8. **Stage 0 for contrast.** Editor → *S0: Save button*. Edit in two tabs, save both: the second save silently
   overwrites the first (`s0` event “SILENTLY OVERWRITTEN”). Tick *optimistic lock* → 409 instead. Neither is collaboration.
9. **ACL.** Open `doc-design` as `carol` (viewer): read-only, and the server rejects ops even if you bypass the UI.
10. **Load.** Dashboard → *Start bots* (or `node server/loadgen.js --clients 30 --docs 5 --cps 5 --latency 40`), then kill
    a node mid-run. loadgen exits 0 only if every client’s text equals the SQLite replay.

Useful SQL (dashboard console, read-only connection — `SELECT`/`WITH`/`EXPLAIN` only):

```sql
SELECT doc_id, rev, client_id, client_seq, op FROM doc_operations ORDER BY created_at DESC LIMIT 20;
SELECT id, head_rev, snapshot_rev, owner_epoch FROM documents;
SELECT doc_id, rev, prev FROM (SELECT doc_id, rev, LAG(rev) OVER (PARTITION BY doc_id ORDER BY rev) prev
  FROM doc_operations) WHERE prev IS NOT NULL AND rev <> prev + 1;          -- gap check: must be empty
EXPLAIN QUERY PLAN SELECT op FROM doc_operations WHERE doc_id = 'doc-welcome' AND rev > 1;
```

## Architecture (how it maps to the course)

```
browser (editor.html)                       server/index.js (one Node process)
  textarea → OT.diff → OTClient  ── ws ──▶  lib/ws.js ─▶ Cluster.route(doc) ─▶ CollabNode (collab-1..3)
  Jupiter: Synchronized /                      hash ring (64 vnodes)      │  per-doc: text, rev, epoch, seen
  AwaitingConfirm / AwaitingWithBuffer         lease registry (TTL+epoch) │  validate → ACL → dedupe → transform
                                                                          ▼
                                            lib/db.js  SQLite (WAL): fenced commit in one transaction
                                              UPDATE documents SET head_rev=:rev
                                                WHERE id=:doc AND head_rev=:rev-1 AND owner_epoch=:epoch   -- 0 rows ⇒ fenced
                                              INSERT INTO doc_operations(doc_id, rev, client_id, client_seq, op …)
```

| File | Course concept |
|---|---|
| `lib/ot.js`, `lib/ot-client.js` | OT module: retain/insert/delete ops, `transform`, `compose`, Jupiter client (same file runs in the browser, bots, tests, loadgen) |
| `cluster.js` | Collab server scaling: routing by consistent hash, owner leases with monotonically increasing epochs, watchdog, invariant checker, chaos |
| `lib/db.js` | Database at every stage — S1/S2 schema: `documents(head_rev, snapshot_rev, owner_epoch)`, `doc_operations` PK `(doc_id, rev)` + `UNIQUE(doc_id, client_id, client_seq)`, `doc_snapshots`, `doc_acl`; `s0_documents` for the Stage-0 contrast |
| `lib/ring.js` | consistent hashing with virtual nodes; `LeaseRegistry` simulates `SET doc:owner NX PX` / etcd leases |
| `lib/ws.js` | RFC 6455 WebSocket server by hand (handshake, masking, fragmentation, ping) |
| `api.js` | REST + SSE (`/api/stream`): status, docs, verify, S0 content, SQL, chaos, bots |
| `bots.js`, `loadgen.js` | simulated typists (in-process) and real WebSocket load |

**Wire protocol** — client: `open {doc,user,clientId,rev?}`, `op {rev,op,clientId,seq}`, `presence {pos,anchor}`,
`check {rev,sum}`. Server: `opened {mode:'full'|'resync', text|ops, rev, node, epoch, role}`, `ack {rev,seq}`,
`op {rev,op,clientId,seq,user}`, `presence`, `wait {ms,reason}`, `verdict {ok}`, `error {code}`. Close codes
`4001` node crashed, `4002` owner unresponsive, `4003` not owner anymore.

**APIs** — `GET /api/status|nodes|owners|ring|metrics|events|oplog|tables|stream`, `GET/POST /api/docs`,
`GET /api/docs/:id[/ops|/verify]`, `POST /api/docs/:id/snapshot`, `GET/PUT /api/docs/:id/content` (Stage 0),
`GET /api/sql/presets`, `POST /api/sql`, `GET/POST/DELETE /api/bots`,
`POST /api/chaos/kill|pause|revive|db-latency|drop-acks|restore`.

## What is simulated (and what production does instead)

- **The 3 collab nodes live in one process.** Each has its own memory, inbox and lease, and “kill” really discards its
  state, but they share an event loop and a SQLite file. Production: separate pods behind a WebSocket gateway.
- **The lease registry is an in-memory map** standing in for Redis/etcd; the epoch is mirrored into
  `documents.owner_epoch`, which is the real fencing check.
- **One SQLite file** instead of a sharded Spanner/Bigtable/Postgres; the fenced `UPDATE … WHERE owner_epoch` is the same idea.
- **Latency and offline are simulated in the browser tab** (order-preserving delay queues), so other tabs are unaffected.
- Plain text only (no rich text / tree OT), no auth (the user is a URL parameter), no multi-region.
