'use strict';
// Server behaviour tests: idempotent retry, fencing of a stale owner, snapshot + tail == memory, failover convergence,
// and the hand-written WebSocket endpoint. Databases live in server/data/ (gitignored).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const OT = require('../lib/ot');
const OTClient = require('../lib/ot-client');
const { Store } = require('../lib/db');
const { Cluster } = require('../cluster');
const { BotManager } = require('../bots');
const { startServer } = require('../index');

const DATA = path.join(__dirname, '..', 'data');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
function fresh(opts = {}) {
  const file = path.join(DATA, `test-${process.pid}-${++n}.db`);
  const store = new Store(file, { reset: true });
  const cluster = new Cluster(store, { ttlMs: 600, renewMs: 150, checkMs: 200, idleSnapMs: 60000, ...opts }).start();
  return {
    store,
    cluster,
    done() {
      cluster.stop();
      store.close();
      for (const f of [file, file + '-wal', file + '-shm']) fs.rmSync(f, { force: true });
    },
  };
}

/** A synchronous in-process client: an OTClient wired to a cluster session. */
function client(cluster, user, doc = 'doc-welcome', clientId = user + '-tab') {
  const inbox = [];
  const me = { user, inbox, closed: null, opened: null };
  me.ot = new OTClient({ doc, clientId, send: (m) => cluster.receive(me.s, JSON.parse(JSON.stringify(m))) });
  me.connect = (rev) => {
    me.s = cluster.connect({
      kind: 'test',
      send: (m) => {
        inbox.push(m);
        if (m.t === 'opened') {
          me.opened = m;
          if (m.mode === 'full') me.ot.load(m.text, m.rev);
          else me.ot.resync(m.ops);
        } else if (m.t === 'ack' || m.t === 'op') me.ot.receive(m);
      },
      close: (code, reason) => {
        me.closed = { code, reason };
        me.ot.disconnected();
      },
    });
    const open = { t: 'open', doc, user, clientId };
    if (rev !== undefined) Object.assign(open, { rev, reconnect: true });
    cluster.receive(me.s, open);
  };
  me.type = (pos, s) => me.ot.applyLocal(OT.replaceOp(me.ot.text.length, pos, pos, s));
  me.connect();
  return me;
}

async function until(fn, ms = 4000, what = 'condition') {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for ' + what);
    await sleep(10);
  }
}

test('commit path: transform, ack, broadcast, gap-free revs in doc_operations', async () => {
  const t = fresh();
  try {
    const a = client(t.cluster, 'alice');
    const b = client(t.cluster, 'bob');
    await until(() => a.opened && b.opened);
    for (let i = 0; i < 20; i++) {
      a.type(0, 'a');
      b.type(b.ot.text.length, 'b');
      await sleep(2);
    }
    await until(() => a.ot.state === 'Synchronized' && b.ot.state === 'Synchronized' && a.ot.rev === b.ot.rev, 4000, 'sync');
    assert.equal(a.ot.text, b.ot.text);
    const v = t.cluster.verify('doc-welcome');
    assert.ok(v.ok);
    assert.equal(v.text, a.ot.text);
    const gaps = t.store.query('SELECT doc_id, rev, prev FROM (SELECT doc_id, rev, LAG(rev) OVER (PARTITION BY doc_id ORDER BY rev) AS prev FROM doc_operations) WHERE prev IS NOT NULL AND rev <> prev + 1');
    assert.equal(gaps.rows.length, 0);
  } finally {
    t.done();
  }
});

test('idempotent retry: the same (client_id, client_seq) twice → one row, re-ack of the original rev', async () => {
  const t = fresh();
  try {
    const a = client(t.cluster, 'alice');
    await until(() => a.opened);
    const base = a.ot.rev;
    const msg = { t: 'op', doc: 'doc-welcome', rev: base, op: OT.replaceOp(a.ot.text.length, 0, 0, 'X'), clientId: 'retry-client', seq: 1 };
    t.cluster.receive(a.s, { ...msg });
    t.cluster.receive(a.s, { ...msg }); // retry after a "lost ack"
    await until(() => a.inbox.filter((m) => m.t === 'ack').length === 2);
    const acks = a.inbox.filter((m) => m.t === 'ack');
    assert.equal(acks[0].rev, base + 1);
    assert.equal(acks[1].rev, base + 1);
    assert.equal(acks[1].dup, true);
    const rows = t.store.query("SELECT COUNT(*) AS n FROM doc_operations WHERE client_id = 'retry-client'").rows;
    assert.equal(rows[0].n, 1);
    // even after the in-memory dedupe cache is gone (new owner), the DB UNIQUE key finds it
    for (const node of t.cluster.nodes.values()) for (const d of node.docs.values()) d.seen.clear();
    t.cluster.receive(a.s, { ...msg });
    await until(() => a.inbox.filter((m) => m.t === 'ack').length === 3);
    assert.equal(a.inbox.filter((m) => m.t === 'ack')[2].rev, base + 1);
  } finally {
    t.done();
  }
});

test('fencing: a commit carrying a stale owner_epoch updates 0 rows and writes nothing', () => {
  const t = fresh();
  try {
    const row = t.store.q.doc.get('doc-welcome');
    t.store.q.bumpEpoch.run(5, 'doc-welcome', 5); // a newer owner took over with epoch 5
    assert.throws(
      () => t.store.commitOp({ docId: 'doc-welcome', rev: row.head_rev + 1, epoch: 4, authorId: 1, clientId: 'zombie', seq: 1, op: [{ r: 1 }] }),
      (e) => e.fenced && /owner_epoch is 5, mine is 4/.test(e.reason)
    );
    assert.equal(t.store.query("SELECT COUNT(*) AS n FROM doc_operations WHERE client_id = 'zombie'").rows[0].n, 0);
    assert.equal(t.store.q.doc.get('doc-welcome').head_rev, row.head_rev);
    // the right epoch works
    t.store.commitOp({ docId: 'doc-welcome', rev: row.head_rev + 1, epoch: 5, authorId: 1, clientId: 'owner', seq: 1, op: [{ i: 'x' }, { r: t.store.replay('doc-welcome').text.length }] });
    assert.equal(t.store.q.doc.get('doc-welcome').head_rev, row.head_rev + 1);
  } finally {
    t.done();
  }
});

test('zombie owner: paused past its lease → new owner (epoch+1); on wake its queued op is FENCED; clients converge', async () => {
  const t = fresh();
  try {
    const a = client(t.cluster, 'alice');
    await until(() => a.opened);
    const first = a.opened;
    t.cluster.pause({ node: first.node, seconds: 2 });
    a.type(0, 'during-pause ');
    // gateway marks the node suspect after the TTL and closes the session
    await until(() => a.closed, 3000, 'session moved');
    assert.equal(a.closed.code, 4002);
    a.opened = null;
    a.connect(a.ot.rev); // reconnect + resync from last rev, resend pending op (same seq)
    await until(() => a.opened && a.ot.state === 'Synchronized', 4000, 'resync on new owner');
    assert.notEqual(a.opened.node, first.node);
    assert.equal(a.opened.epoch, first.epoch + 1);
    await until(() => t.cluster.events.some((e) => e.kind === 'fenced'), 4000, 'fenced event');
    assert.equal(t.store.query("SELECT COUNT(*) AS n FROM doc_operations WHERE client_id = 'alice-tab'").rows[0].n, 1, 'op committed exactly once');
    const v = t.cluster.verify('doc-welcome');
    assert.ok(v.ok);
    assert.equal(v.text, a.ot.text);
    assert.ok(v.text.startsWith('during-pause '));
  } finally {
    t.done();
  }
});

test('snapshot every N ops: open = snapshot + tail, equals the owner memory', async () => {
  const t = fresh({ snapEvery: 10 });
  try {
    const a = client(t.cluster, 'alice');
    await until(() => a.opened);
    for (let i = 0; i < 35; i++) {
      a.type(a.ot.text.length, String(i % 10));
      await until(() => a.ot.state === 'Synchronized');
    }
    const row = t.store.q.doc.get('doc-welcome');
    assert.equal(row.head_rev, 36);
    assert.equal(row.snapshot_rev, 31); // seed snapshot @1, then every 10 ops: 11, 21, 31
    const r = t.store.replay('doc-welcome');
    assert.equal(r.snapshotRev, 31);
    assert.equal(r.tail, 5);
    const owner = [...t.cluster.nodes.values()].find((n) => n.docs.has('doc-welcome'));
    assert.equal(r.text, owner.docs.get('doc-welcome').text);
  } finally {
    t.done();
  }
});

test('kill the owner while bots type with latency → re-owned with epoch+1, everyone converges, op log replays to the same text', async () => {
  const t = fresh();
  const bots = new BotManager(t.cluster);
  try {
    bots.start({ doc: 'doc-welcome', count: 3, cps: 12, latencyMs: 20 });
    await sleep(800);
    const before = t.cluster.registry.get('doc-welcome');
    t.cluster.kill({ doc: 'doc-welcome' });
    await sleep(2200);
    const after = t.cluster.registry.get('doc-welcome');
    assert.ok(after && after.epoch === before.epoch + 1 && after.node !== before.node, 'new owner with epoch+1');
    for (const b of bots.bots.values()) b.cps = 0; // stop typing, let everything drain
    await until(() => [...bots.bots.values()].every((b) => b.client.state === 'Synchronized' && b.session && b.client.ready), 6000, 'bots synced');
    const v = t.cluster.verify('doc-welcome');
    await until(() => [...bots.bots.values()].every((b) => b.client.rev === v.head_rev), 4000, 'bots at head');
    for (const b of bots.bots.values()) assert.equal(b.client.text, v.text);
    assert.ok(v.ok);
    const dup = t.store.query('SELECT client_id, client_seq, COUNT(*) AS n FROM doc_operations GROUP BY doc_id, client_id, client_seq HAVING n > 1');
    assert.equal(dup.rows.length, 0);
  } finally {
    bots.stop();
    t.done();
  }
});

test('real WebSocket endpoint (RFC 6455 handshake + masked frames) and read-only SQL console', async () => {
  const file = path.join(DATA, `test-${process.pid}-ws.db`);
  const app = startServer({ port: 0, dbFile: file, reset: true });
  try {
    const port = await app.ready;
    const ws = new WebSocket(`ws://localhost:${port}/ws`);
    const got = [];
    ws.onmessage = (e) => got.push(JSON.parse(e.data));
    await new Promise((r, j) => {
      ws.onopen = r;
      ws.onerror = j;
    });
    ws.send(JSON.stringify({ t: 'open', doc: 'doc-design', user: 'carol', clientId: 'c1' }));
    await until(() => got.some((m) => m.t === 'opened'));
    const o = got.find((m) => m.t === 'opened');
    assert.equal(o.role, 'viewer');
    ws.send(JSON.stringify({ t: 'op', doc: 'doc-design', rev: o.rev, op: [{ i: 'x' }, { r: o.text.length }], clientId: 'c1', seq: 1 }));
    await until(() => got.some((m) => m.t === 'error'));
    assert.equal(got.find((m) => m.t === 'error').code, 'forbidden');
    ws.close();
    const res = await fetch(`http://localhost:${port}/api/sql`, { method: 'POST', body: JSON.stringify({ sql: 'UPDATE documents SET head_rev = 0' }) });
    assert.equal(res.status, 400);
    const ok = await (await fetch(`http://localhost:${port}/api/sql`, { method: 'POST', body: JSON.stringify({ sql: 'SELECT id, head_rev FROM documents' }) })).json();
    assert.equal(ok.rows.length, 2);
    const priv = await fetch(`http://localhost:${port}/server/data/${path.basename(file)}`);
    assert.equal(priv.status, 403);
  } finally {
    await app.close();
    for (const f of [file, file + '-wal', file + '-shm']) fs.rmSync(f, { force: true });
  }
});
