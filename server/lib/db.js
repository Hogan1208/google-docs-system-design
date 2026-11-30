'use strict';
/*
 * Storage = one SQLite file (server/data/docs.db) via Node's built-in node:sqlite, using the DESIGN.md S1/S2 schema
 * in SQLite dialect. Real Postgres would use UUID/JSONB/TIMESTAMPTZ; here they are TEXT with CHECK(json_valid()).
 *
 * The one write that matters — the FENCED op commit — is a single transaction:
 *   BEGIN IMMEDIATE;
 *   UPDATE documents SET head_rev = :rev WHERE id = :doc AND head_rev = :rev - 1 AND owner_epoch = :epoch;  -- 0 rows ⇒ not owner
 *   INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op, created_at) VALUES (…);
 *   COMMIT;            -- the ack is sent only after this returns (synchronous=FULL ⇒ fsync'd WAL)
 */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const OT = require('./ot');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  email       TEXT UNIQUE NOT NULL,
  name        TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- S1/S2 documents: no content column any more — the text lives in snapshots + the op log
CREATE TABLE IF NOT EXISTS documents (
  id            TEXT PRIMARY KEY,                      -- UUID in Postgres
  owner_id      INTEGER NOT NULL REFERENCES users(id),
  title         TEXT NOT NULL,
  head_rev      INTEGER NOT NULL DEFAULT 0,            -- last committed revision
  snapshot_rev  INTEGER NOT NULL DEFAULT 0,            -- latest snapshot revision
  owner_epoch   INTEGER NOT NULL DEFAULT 0,            -- S2: fencing token of the current owner lease
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at    TEXT
);
CREATE TABLE IF NOT EXISTS doc_operations (            -- append-only, one row per op
  doc_id      TEXT    NOT NULL REFERENCES documents(id),
  rev         INTEGER NOT NULL,                        -- server-assigned, gap-free
  author_id   INTEGER NOT NULL,
  client_id   TEXT    NOT NULL,                        -- one per browser tab / bot
  client_seq  INTEGER NOT NULL,                        -- per-client counter → idempotent retries
  op          TEXT    NOT NULL CHECK (json_valid(op)), -- e.g. [{"r":120},{"i":"hello"},{"d":3}]
  created_at  TEXT    NOT NULL,
  PRIMARY KEY (doc_id, rev),
  UNIQUE (doc_id, client_id, client_seq)
) WITHOUT ROWID;                                       -- clustered by (doc_id, rev), like a Bigtable row key
CREATE TABLE IF NOT EXISTS doc_snapshots (
  doc_id      TEXT    NOT NULL REFERENCES documents(id),
  rev         INTEGER NOT NULL,
  content     TEXT    NOT NULL CHECK (json_valid(content)),  -- {"text": "..."} full doc model at rev
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (doc_id, rev)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS doc_acl (
  doc_id          TEXT NOT NULL REFERENCES documents(id),
  principal_type  TEXT NOT NULL CHECK (principal_type IN ('user','group','domain','anyone')),
  principal_id    TEXT NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('owner','editor','commenter','viewer')),
  PRIMARY KEY (doc_id, principal_type, principal_id)
);
CREATE TABLE IF NOT EXISTS user_recent_docs (
  user_id         INTEGER NOT NULL,
  doc_id          TEXT NOT NULL,
  last_opened_at  TEXT NOT NULL,
  PRIMARY KEY (user_id, doc_id)
);
CREATE INDEX IF NOT EXISTS recent_by_user ON user_recent_docs (user_id, last_opened_at DESC);
-- mirror of the owner-lease registry (S2 keeps this in Redis: doc:owner:{doc} → node|epoch, SET NX PX; S4: doc_routes)
CREATE TABLE IF NOT EXISTS doc_owners (
  doc_id            TEXT PRIMARY KEY,
  node              TEXT NOT NULL,
  epoch             INTEGER NOT NULL,
  lease_expires_at  INTEGER NOT NULL,                  -- epoch millis
  acquired_at       TEXT NOT NULL
);
-- Stage-0 contrast: the whole document in one row, overwritten on every save (last writer wins)
CREATE TABLE IF NOT EXISTS s0_documents (
  id          TEXT PRIMARY KEY,
  owner_id    INTEGER NOT NULL,
  title       TEXT NOT NULL,
  content     TEXT NOT NULL DEFAULT '',
  version     INTEGER NOT NULL DEFAULT 0,
  updated_by  TEXT,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
`;

const SEED_USERS = [
  ['alice@example.com', 'alice'],
  ['bob@example.com', 'bob'],
  ['carol@example.com', 'carol'],
];
const SEED_DOCS = [
  {
    id: 'doc-welcome',
    title: 'Welcome to mini-Docs',
    text:
      'Welcome to mini-Docs!\n\nOpen this document in two tabs and type in both at the same time.\n' +
      'Every keystroke becomes an op, the owning collab node gives it a revision, writes it to doc_operations, then acks you.\n\n' +
      'Try: add latency to one tab, go offline, or kill the owning node from the dashboard.\n',
    acl: [
      ['user', 'alice', 'owner'],
      ['anyone', '*', 'editor'],
    ],
  },
  {
    id: 'doc-design',
    title: 'Design review: collab tier',
    text: 'Design review — collab tier\n\n- one owner per doc (lease + epoch)\n- ops fenced by owner_epoch\n- snapshot every 100 ops\n\nOpen questions:\n',
    acl: [
      ['user', 'alice', 'owner'],
      ['user', 'bob', 'editor'],
      ['user', 'carol', 'viewer'],
    ],
  },
];

const nowIso = () => new Date().toISOString();

class Store {
  constructor(file, { reset = false } = {}) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (reset) for (const f of [file, file + '-wal', file + '-shm']) fs.rmSync(f, { force: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;');
    this.db.exec(SCHEMA);
    this._prepare();
    if (!this.q.countDocs.get().n) this.seed();
    this.ro = new DatabaseSync(file, { readOnly: true }); // the SQL console's separate read-only connection
  }

  _prepare() {
    const p = (s) => this.db.prepare(s);
    this.q = {
      countDocs: p('SELECT COUNT(*) AS n FROM documents'),
      userByName: p('SELECT id, name, email FROM users WHERE name = ?'),
      userById: p('SELECT id, name, email FROM users WHERE id = ?'),
      insUser: p('INSERT INTO users (email, name) VALUES (?, ?)'),
      doc: p('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL'),
      docs: p('SELECT id, title, head_rev, snapshot_rev, owner_epoch, updated_at FROM documents WHERE deleted_at IS NULL ORDER BY updated_at DESC'),
      insDoc: p('INSERT INTO documents (id, owner_id, title) VALUES (?, ?, ?)'),
      insAcl: p('INSERT OR REPLACE INTO doc_acl (doc_id, principal_type, principal_id, role) VALUES (?, ?, ?, ?)'),
      acl: p('SELECT principal_type, principal_id, role FROM doc_acl WHERE doc_id = ?'),
      // fenced head move: the heart of "exactly one owner may write"
      fencedHead: p('UPDATE documents SET head_rev = ?, updated_at = ? WHERE id = ? AND head_rev = ? AND owner_epoch = ?'),
      insOp: p('INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
      opBySeq: p('SELECT rev FROM doc_operations WHERE doc_id = ? AND client_id = ? AND client_seq = ?'),
      opsRange: p('SELECT rev, op, client_id, client_seq, author_id FROM doc_operations WHERE doc_id = ? AND rev > ? AND rev <= ? ORDER BY rev'),
      snapAtOrBefore: p('SELECT rev, content FROM doc_snapshots WHERE doc_id = ? AND rev <= ? ORDER BY rev DESC LIMIT 1'),
      insSnap: p('INSERT OR REPLACE INTO doc_snapshots (doc_id, rev, content) VALUES (?, ?, ?)'),
      fencedSnapRev: p('UPDATE documents SET snapshot_rev = ? WHERE id = ? AND owner_epoch = ? AND snapshot_rev < ?'),
      pruneSnaps: p('DELETE FROM doc_snapshots WHERE doc_id = ? AND rev < (SELECT MIN(rev) FROM (SELECT rev FROM doc_snapshots WHERE doc_id = ? ORDER BY rev DESC LIMIT 5))'),
      bumpEpoch: p('UPDATE documents SET owner_epoch = ? WHERE id = ? AND owner_epoch < ?'),
      upOwner: p('INSERT OR REPLACE INTO doc_owners (doc_id, node, epoch, lease_expires_at, acquired_at) VALUES (?, ?, ?, ?, ?)'),
      renewOwner: p('UPDATE doc_owners SET lease_expires_at = ? WHERE doc_id = ? AND node = ? AND epoch = ?'),
      delOwner: p('DELETE FROM doc_owners WHERE doc_id = ? AND node = ? AND epoch = ?'),
      recent: p('INSERT OR REPLACE INTO user_recent_docs (user_id, doc_id, last_opened_at) VALUES (?, ?, ?)'),
      s0get: p('SELECT * FROM s0_documents WHERE id = ?'),
      s0ins: p('INSERT INTO s0_documents (id, owner_id, title, content, version, updated_by) VALUES (?, ?, ?, ?, 0, ?)'),
      s0lww: p('UPDATE s0_documents SET content = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?'),
      s0occ: p('UPDATE s0_documents SET content = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ? AND version = ?'),
    };
  }

  seed() {
    for (const [email, name] of SEED_USERS) this.q.insUser.run(email, name);
    const alice = this.q.userByName.get('alice').id;
    for (const d of SEED_DOCS) {
      this.q.insDoc.run(d.id, alice, d.title);
      for (const [t, who, role] of d.acl) this.q.insAcl.run(d.id, t, who, role);
      // the initial text is rev 1 of the op log, written by the "seed" client, and snapshotted at rev 1
      this.tx(() => {
        this.q.fencedHead.run(1, nowIso(), d.id, 0, 0);
        this.q.insOp.run(d.id, 1, alice, 'seed', 1, JSON.stringify([{ i: d.text }]), nowIso());
        this.q.insSnap.run(d.id, 1, JSON.stringify({ text: d.text }));
        this.db.prepare('UPDATE documents SET snapshot_rev = 1 WHERE id = ?').run(d.id);
      });
    }
  }

  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      try {
        this.db.exec('ROLLBACK');
      } catch (_) {
        /* already rolled back */
      }
      throw e;
    }
  }

  ensureUser(name) {
    name = String(name || 'guest').replace(/[^\w.-]/g, '').slice(0, 24) || 'guest';
    let u = this.q.userByName.get(name);
    if (!u) {
      this.q.insUser.run(`${name}@example.com`, name);
      u = this.q.userByName.get(name);
    }
    return u;
  }

  /** Effective role of a user on a doc (owner > editor > commenter > viewer), or null. */
  roleOf(docId, userName) {
    const rank = { viewer: 1, commenter: 2, editor: 3, owner: 4 };
    let best = null;
    for (const a of this.q.acl.all(docId)) {
      const hit = (a.principal_type === 'user' && a.principal_id === userName) || a.principal_type === 'anyone' || (a.principal_type === 'domain' && a.principal_id === 'example.com');
      if (hit && (!best || rank[a.role] > rank[best])) best = a.role;
    }
    return best;
  }

  createDoc(title, ownerName, linkRole = 'editor') {
    const owner = this.ensureUser(ownerName || 'alice');
    const id = 'doc-' + Math.random().toString(16).slice(2, 10);
    this.q.insDoc.run(id, owner.id, String(title || 'Untitled document').slice(0, 120));
    this.q.insAcl.run(id, 'user', owner.name, 'owner');
    if (linkRole) this.q.insAcl.run(id, 'anyone', '*', linkRole);
    return this.q.doc.get(id);
  }

  /**
   * Fenced commit of one op. Returns {ok:true} or {ok:false, reason, row} without writing anything.
   * Throws on UNIQUE(doc_id, client_id, client_seq) violations (caller dedupes first).
   */
  commitOp({ docId, rev, epoch, authorId, clientId, seq, op }) {
    const ts = nowIso();
    return this.tx(() => {
      const r = this.q.fencedHead.run(rev, ts, docId, rev - 1, epoch);
      if (r.changes === 0) {
        const row = this.q.doc.get(docId);
        const reason = !row ? 'doc missing' : row.owner_epoch !== epoch ? `owner_epoch is ${row.owner_epoch}, mine is ${epoch}` : `head_rev is ${row.head_rev}, expected ${rev - 1}`;
        throw Object.assign(new Error('fenced'), { fenced: true, reason, row });
      }
      this.q.insOp.run(docId, rev, authorId, clientId, seq, JSON.stringify(op), ts);
      return { ok: true, ts };
    });
  }

  /** Text of a doc at `rev` (default head) = latest snapshot ≤ rev + replay of the op-log tail. */
  replay(docId, rev) {
    const doc = this.q.doc.get(docId);
    if (!doc) return null;
    const upTo = rev === undefined ? doc.head_rev : Math.min(rev, doc.head_rev);
    const snap = this.q.snapAtOrBefore.get(docId, upTo);
    let text = snap ? JSON.parse(snap.content).text : '';
    const from = snap ? snap.rev : 0;
    const ops = this.q.opsRange.all(docId, from, upTo);
    for (const o of ops) text = OT.apply(text, JSON.parse(o.op));
    return { text, rev: upTo, snapshotRev: from, tail: ops.length, doc };
  }

  opsAfter(docId, fromRev, toRev) {
    return this.q.opsRange.all(docId, fromRev, toRev === undefined ? Number.MAX_SAFE_INTEGER : toRev).map((o) => ({
      rev: o.rev,
      op: JSON.parse(o.op),
      clientId: o.client_id,
      seq: o.client_seq,
      authorId: o.author_id,
    }));
  }

  snapshot(docId, rev, text, epoch) {
    return this.tx(() => {
      this.q.insSnap.run(docId, rev, JSON.stringify({ text }));
      const r = this.q.fencedSnapRev.run(rev, docId, epoch, rev);
      this.q.pruneSnaps.run(docId, docId);
      return r.changes > 0;
    });
  }

  tableCounts() {
    const out = {};
    for (const t of ['users', 'documents', 'doc_operations', 'doc_snapshots', 'doc_acl', 'doc_owners', 'user_recent_docs', 's0_documents']) out[t] = this.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    return out;
  }

  dbBytes() {
    let n = 0;
    for (const f of [this.file, this.file + '-wal']) {
      try {
        n += fs.statSync(f).size;
      } catch (_) {
        /* no wal yet */
      }
    }
    return n;
  }

  /** Read-only SQL console: SELECT / WITH … SELECT / EXPLAIN / PRAGMA table_info only, on a readOnly connection. */
  query(sql) {
    let s = String(sql || '')
      .replace(/--[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .trim()
      .replace(/;\s*$/, '');
    if (!s) throw Object.assign(new Error('empty query'), { status: 400, code: 'bad_sql' });
    if (s.includes(';')) throw Object.assign(new Error('one statement at a time'), { status: 400, code: 'bad_sql' });
    const ok = /^(select|explain|with)\b/i.test(s) || /^pragma\s+table_info\s*\(\s*['"]?\w+['"]?\s*\)$/i.test(s) || /^pragma\s+index_list\s*\(\s*['"]?\w+['"]?\s*\)$/i.test(s);
    if (!ok) throw Object.assign(new Error('read-only console: only SELECT, WITH … SELECT, EXPLAIN [QUERY PLAN], PRAGMA table_info(t) / index_list(t)'), { status: 400, code: 'read_only' });
    if (/\brecursive\b/i.test(s)) throw Object.assign(new Error('recursive CTEs are disabled in the console'), { status: 400, code: 'read_only' });
    const t0 = performance.now();
    const stmt = this.ro.prepare(s);
    const rows = [];
    for (const r of stmt.iterate()) {
      rows.push(r);
      if (rows.length >= 200) break;
    }
    const ms = performance.now() - t0;
    const columns = rows.length ? Object.keys(rows[0]) : stmt.columns ? stmt.columns().map((c) => c.name) : [];
    return { columns, rows, ms: Math.round(ms * 100) / 100, truncated: rows.length >= 200 };
  }

  close() {
    try {
      this.ro.close();
    } catch (_) {
      /* ignore */
    }
    try {
      this.db.close();
    } catch (_) {
      /* ignore */
    }
  }
}

const SQL_PRESETS = [
  { name: 'Latest ops (op log tail)', sql: 'SELECT doc_id, rev, client_id, client_seq, op, created_at FROM doc_operations ORDER BY created_at DESC LIMIT 20' },
  { name: 'Documents (head, snapshot, epoch)', sql: 'SELECT id, title, head_rev, snapshot_rev, owner_epoch, updated_at FROM documents' },
  { name: 'Owner leases', sql: 'SELECT doc_id, node, epoch, lease_expires_at - CAST((julianday(\'now\') - 2440587.5) * 86400000 AS INTEGER) AS lease_ms_left, acquired_at FROM doc_owners' },
  { name: 'Open cost per doc (tail since snapshot)', sql: 'SELECT d.id, d.head_rev, d.snapshot_rev, d.head_rev - d.snapshot_rev AS tail_ops, (SELECT COUNT(*) FROM doc_snapshots s WHERE s.doc_id = d.id) AS snapshots FROM documents d' },
  { name: 'Ops per client (who typed)', sql: 'SELECT doc_id, client_id, COUNT(*) AS ops, MIN(rev) AS first_rev, MAX(rev) AS last_rev, MAX(client_seq) AS max_seq FROM doc_operations GROUP BY doc_id, client_id ORDER BY ops DESC LIMIT 20' },
  { name: 'Gap check (must return 0 rows)', sql: 'SELECT doc_id, rev, prev FROM (SELECT doc_id, rev, LAG(rev) OVER (PARTITION BY doc_id ORDER BY rev) AS prev FROM doc_operations) WHERE prev IS NOT NULL AND rev <> prev + 1' },
  { name: 'Snapshots', sql: 'SELECT doc_id, rev, length(content) AS bytes, created_at FROM doc_snapshots ORDER BY created_at DESC LIMIT 20' },
  { name: 'ACL of every doc', sql: 'SELECT doc_id, principal_type, principal_id, role FROM doc_acl ORDER BY doc_id' },
  { name: 'Stage-0 table (LWW)', sql: 'SELECT id, version, updated_by, length(content) AS chars, updated_at FROM s0_documents' },
  { name: 'Query plan: open a doc', sql: "EXPLAIN QUERY PLAN SELECT op FROM doc_operations WHERE doc_id = 'doc-welcome' AND rev > 1 ORDER BY rev" },
  { name: 'Schema of doc_operations', sql: "PRAGMA table_info('doc_operations')" },
];

module.exports = { Store, SQL_PRESETS, nowIso };
