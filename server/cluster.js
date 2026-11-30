'use strict';
/*
 * The collab tier, simulated in one process:
 *
 *   client ──WS──▶ gateway (this Cluster) ──route by owner lease / hash ring──▶ CollabNode "collab-2"
 *                                                                               └─ DocState per open doc (Jupiter OT engine)
 *
 * • Placement: consistent-hash ring (64 virtual nodes per collab node) picks a node for a doc that has no owner.
 * • Ownership: that node must ACQUIRE the doc's owner lease (TTL 5 s, renewed every 1.5 s). Each acquisition gets a
 *   strictly higher epoch, written to documents.owner_epoch. Every op commit is fenced on (head_rev, owner_epoch).
 * • Failure handling: kill → sessions dropped, clients reconnect, lease expires, next node on the ring takes over with
 *   epoch+1, clients resync from their last rev and resend their pending op (same client_id/seq → idempotent).
 *   pause → the node stops renewing; the gateway moves its sessions after the TTL; when it wakes up it still believes it
 *   is the owner and tries to commit the ops it queued → rejected by the fencing check.
 */
const { EventEmitter } = require('node:events');
const OT = require('./lib/ot');
const { HashRing, LeaseRegistry } = require('./lib/ring');
const { Metrics } = require('./lib/metrics');
const { nowIso } = require('./lib/db');

const COLORS = ['#f97316', '#22c55e', '#38bdf8', '#a855f7', '#eab308', '#ec4899', '#14b8a6', '#ef4444', '#6366f1', '#84cc16'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const colorFor = (name) => {
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
};

class DocState {
  constructor(id, { text, rev, snapshotRev, epoch, title }) {
    this.id = id;
    this.title = title;
    this.text = text;
    this.rev = rev;
    this.snapshotRev = snapshotRev;
    this.epoch = epoch;
    this.recent = []; // last ≤1000 committed ops {rev, op, clientId, seq, user}
    this.seen = new Map(); // `${clientId}|${seq}` → rev (hot dedupe cache; DB UNIQUE is the backstop)
    this.sessions = new Set();
    this.queue = Promise.resolve(); // ops of one doc are processed strictly one at a time
    this.lastOpAt = Date.now();
    this.lastActive = Date.now();
    this.opsSinceSnap = rev - snapshotRev;
    this.presenceDirty = new Set();
    this.invariant = null;
    this.sumCache = new Map(); // rev → checksum (for client checks)
    this.loadedAt = Date.now();
  }
}

class CollabNode {
  constructor(cluster, name) {
    this.c = cluster;
    this.name = name;
    this.status = 'up'; // up | paused | dead
    this.suspect = false;
    this.lastBeat = Date.now();
    this.docs = new Map();
    this.inbox = [];
    this.pausedUntil = 0;
    this.lastRenew = 0;
    this.stats = { commits: 0, fenced: 0, dedupes: 0, transforms: 0, presence: 0 };
  }

  get sessionCount() {
    let n = 0;
    for (const d of this.docs.values()) n += d.sessions.size;
    return n;
  }

  /** Every message for this node goes through here; a paused node only queues (it is "frozen"). */
  enqueue(session, msg) {
    if (this.status === 'dead') return;
    if (this.status === 'paused') {
      this.inbox.push([session, msg]);
      return;
    }
    this.handle(session, msg);
  }

  handle(session, msg) {
    switch (msg.t) {
      case '_attach':
        return this._attach(session);
      case 'op': {
        const doc = this.docs.get(session.docId);
        if (!doc) return this._notOwner(session, msg);
        doc.queue = doc.queue.then(() => this._commit(doc, session, msg)).catch((e) => this.c.event('err', `${this.name}: commit error ${e.message}`, { doc: doc.id }));
        return;
      }
      case 'presence': {
        const doc = this.docs.get(session.docId);
        if (!doc) return;
        session.presence = { pos: msg.pos | 0, anchor: msg.anchor === undefined ? msg.pos | 0 : msg.anchor | 0 };
        doc.presenceDirty.add(session); // coalesced: flushed at most every 100 ms → ≤10 updates/s/user
        this.c.metrics.rate('presence.in').mark();
        return;
      }
      case 'check':
        session.lastCheck = { rev: msg.rev | 0, sum: String(msg.sum || ''), text: msg.sumText, at: Date.now() };
        return;
      case 'ping':
        return session.send({ t: 'pong', ts: msg.ts });
      default:
        return session.send({ t: 'error', code: 'bad_message', message: `unknown message type ${msg.t}` });
    }
  }

  /** Become owner of a doc: take the lease (epoch+1), stamp the epoch into documents.owner_epoch, load snapshot + tail. */
  acquire(docId) {
    const store = this.c.store;
    const row = store.q.doc.get(docId);
    if (!row) return null;
    const l = this.c.registry.acquire(docId, this.name, row.owner_epoch);
    if (!l) return null;
    store.q.bumpEpoch.run(l.epoch, docId, l.epoch);
    store.q.upOwner.run(docId, this.name, l.epoch, l.expiresAt, nowIso());
    const t0 = performance.now();
    const r = store.replay(docId);
    const doc = new DocState(docId, { text: r.text, rev: r.rev, snapshotRev: r.snapshotRev, epoch: l.epoch, title: row.title });
    // warm the transform window + dedupe cache from the op-log tail (so retries after a failover are cheap)
    for (const o of store.opsAfter(docId, Math.max(0, r.rev - 500), r.rev)) {
      doc.recent.push({ rev: o.rev, op: o.op, clientId: o.clientId, seq: o.seq, user: null });
      doc.seen.set(o.clientId + '|' + o.seq, o.rev);
    }
    this.docs.set(docId, doc);
    const prev = l.previous ? ` — took over from ${l.previous.node} (epoch ${l.previous.epoch}, lease expired)` : '';
    this.c.event('lease', `${docId}: ${this.name} acquired owner lease, epoch ${l.epoch}${prev}`, { doc: docId, node: this.name });
    this.c.event('load', `${docId}: ${this.name} loaded snapshot@${r.snapshotRev} + ${r.tail} tail ops → rev ${r.rev} (${(performance.now() - t0).toFixed(1)} ms)`, { doc: docId, node: this.name });
    return doc;
  }

  _attach(session) {
    const doc = this.docs.get(session.docId);
    if (!doc || !session.alive) return this.c.route(session); // ownership moved meanwhile
    doc.sessions.add(session);
    doc.lastActive = Date.now();
    session.node = this.name;
    session.epoch = doc.epoch;
    const base = { doc: doc.id, title: doc.title, rev: doc.rev, node: this.name, epoch: doc.epoch, sid: session.sid, color: session.color, role: session.role, user: session.user };
    const want = session.wantRev;
    if (Number.isInteger(want) && want >= 0 && want <= doc.rev) {
      const ops = this.opsSince(doc, want);
      session.send({ t: 'opened', mode: 'resync', fromRev: want, ops, ...base });
      if (session.reconnects) this.c.event('reconnect', `${doc.id}: ${session.user} (${session.clientId}) resynced on ${this.name} from rev ${want} → ${doc.rev} (${ops.length} missed ops)`, { doc: doc.id, node: this.name });
    } else session.send({ t: 'opened', mode: 'full', text: doc.text, ...base });
    // presence: tell the newcomer about everyone, everyone about the newcomer
    for (const s of doc.sessions) if (s !== session && s.presence) session.send(this._presenceMsg(s));
    session.presence = session.presence || { pos: 0, anchor: 0 };
    this._broadcast(doc, this._presenceMsg(session), session);
    try {
      this.c.store.q.recent.run(session.userId, doc.id, nowIso());
    } catch (_) {
      /* best effort */
    }
  }

  detach(session) {
    const doc = this.docs.get(session.docId);
    if (!doc || !doc.sessions.delete(session)) return;
    doc.lastActive = Date.now();
    doc.presenceDirty.delete(session);
    this._broadcast(doc, { t: 'presence', sid: session.sid, gone: true });
  }

  _presenceMsg(s) {
    return { t: 'presence', sid: s.sid, user: s.user, color: s.color, pos: s.presence ? s.presence.pos : 0, anchor: s.presence ? s.presence.anchor : 0, kind: s.kind };
  }

  _broadcast(doc, msg, except) {
    for (const s of doc.sessions) if (s !== except) s.send(msg);
  }

  _notOwner(session, msg) {
    session.send({ t: 'error', code: 'not_owner', message: `${this.name} does not own ${session.docId} any more`, seq: msg.seq });
    session.close(4003, 'not owner anymore — reconnect');
  }

  /** Ops after `fromRev` up to the head: from memory when possible, else from the op log. */
  opsSince(doc, fromRev) {
    if (fromRev >= doc.rev) return [];
    const first = doc.recent.length ? doc.recent[0].rev : Infinity;
    if (fromRev + 1 >= first) return doc.recent.slice(fromRev + 1 - first).map((o) => ({ rev: o.rev, op: o.op, clientId: o.clientId, seq: o.seq, user: o.user }));
    this.c.metrics.rate('oplog.reads').mark();
    return this.c.store.opsAfter(doc.id, fromRev, doc.rev);
  }

  async _commit(doc, session, msg) {
    const t0 = performance.now();
    const c = this.c;
    if (this.status === 'dead' || this.docs.get(doc.id) !== doc) return this._notOwner(session, msg);
    if (session.role !== 'owner' && session.role !== 'editor') return session.send({ t: 'error', code: 'forbidden', message: `role ${session.role} cannot edit`, seq: msg.seq });
    const clientId = String(msg.clientId || '').slice(0, 64);
    const seq = msg.seq;
    if (!clientId || !Number.isInteger(seq) || seq < 1 || !Number.isInteger(msg.rev)) return session.send({ t: 'error', code: 'bad_op', message: 'clientId, seq, rev required', seq });
    try {
      OT.validate(msg.op);
    } catch (e) {
      return session.send({ t: 'error', code: 'bad_op', message: e.message, seq });
    }
    // 1) idempotency: (client_id, client_seq) already committed → re-ack the ORIGINAL revision, write nothing
    const key = clientId + '|' + seq;
    // (hot path: in-memory map of recent (client, seq); a miss falls through to the DB UNIQUE key at commit time)
    const prior = doc.seen.get(key);
    if (prior !== undefined) {
      this.stats.dedupes++;
      c.metrics.rate('dedupes').mark();
      c.event('dedupe', `${doc.id}: duplicate ${clientId} seq ${seq} → re-ack original rev ${prior} (no new row)`, { doc: doc.id, node: this.name, throttle: 'dedupe:' + doc.id });
      session.send({ t: 'ack', doc: doc.id, rev: prior, seq, dup: true });
      return;
    }
    if (msg.rev < 0 || msg.rev > doc.rev) return session.send({ t: 'error', code: 'bad_rev', message: `rev ${msg.rev} is ahead of head ${doc.rev}`, seq });
    // 2) transform against everything committed since the client's base revision
    let op = msg.op;
    const concurrent = this.opsSince(doc, msg.rev);
    try {
      for (const o of concurrent) op = OT.transform(op, o.op)[0];
    } catch (e) {
      return session.send({ t: 'error', code: 'bad_op', message: 'op does not match base revision: ' + e.message, seq });
    }
    if (concurrent.length) {
      this.stats.transforms += concurrent.length;
      c.metrics.rate('transforms').mark(concurrent.length);
    }
    if (OT.baseLength(op) !== doc.text.length) return session.send({ t: 'error', code: 'bad_op', message: 'length mismatch after transform', seq });
    const rev = doc.rev + 1;
    // 3) durable, FENCED commit (optionally slowed down by the chaos "DB latency")
    if (c.chaos.dbLatencyMs > 0) await sleep(c.chaos.dbLatencyMs * (0.75 + Math.random() * 0.5));
    if (this.status === 'dead') return; // crashed before the write: nothing committed, no ack → client will retry elsewhere
    try {
      c.store.commitOp({ docId: doc.id, rev, epoch: doc.epoch, authorId: session.userId, clientId, seq, op });
    } catch (e) {
      if (e.fenced) return this._fenced(doc, e, msg, session);
      if (/UNIQUE/.test(e.message)) {
        // UNIQUE (doc_id, client_id, client_seq) fired → transaction rolled back → re-ack the ORIGINAL revision
        const row = c.store.q.opBySeq.get(doc.id, clientId, seq);
        if (row) {
          this.stats.dedupes++;
          c.metrics.rate('dedupes').mark();
          doc.seen.set(key, row.rev);
          c.event('dedupe', `${doc.id}: ${clientId} seq ${seq} already in the op log (UNIQUE key) → rolled back, re-ack original rev ${row.rev}`, { doc: doc.id, node: this.name, throttle: 'dedupe:' + doc.id });
          return session.send({ t: 'ack', doc: doc.id, rev: row.rev, seq, dup: true });
        }
      }
      throw e;
    }
    // 4) apply in memory, ack the author, broadcast to everyone else
    doc.text = OT.apply(doc.text, op);
    doc.rev = rev;
    doc.lastOpAt = doc.lastActive = Date.now();
    doc.opsSinceSnap++;
    doc.seen.set(key, rev);
    if (doc.seen.size > 5000) doc.seen.delete(doc.seen.keys().next().value);
    doc.recent.push({ rev, op, clientId, seq, user: session.user });
    if (doc.recent.length > 1000) doc.recent.shift();
    this.stats.commits++;
    const ms = performance.now() - t0;
    c.metrics.rate('ops').mark();
    c.metrics.rate('node:' + this.name).mark();
    c.metrics.rate('doc:' + doc.id).mark();
    c.metrics.latency('commit').record(ms);
    c.pushTail({ doc: doc.id, rev, client_id: clientId, client_seq: seq, op: JSON.stringify(op), node: this.name, epoch: doc.epoch, user: session.user, ms: Math.round(ms * 10) / 10, transformed: concurrent.length });
    if (c.chaos.dropAckRate > 0 && Math.random() < c.chaos.dropAckRate) {
      c.metrics.rate('acks.dropped').mark();
      c.event('chaos', `${doc.id}: ack for rev ${rev} (${clientId} seq ${seq}) DROPPED — client will retry, server will dedupe`, { doc: doc.id, throttle: 'drop:' + doc.id });
    } else session.send({ t: 'ack', doc: doc.id, rev, seq, ms: Math.round(ms * 10) / 10 });
    this._broadcast(doc, { t: 'op', doc: doc.id, rev, op, clientId, seq, user: session.user, sid: session.sid }, session);
    if (doc.opsSinceSnap >= c.opts.snapEvery) this.snapshot(doc, `every ${c.opts.snapEvery} ops`);
  }

  _fenced(doc, e, msg, session) {
    this.stats.fenced++;
    this.c.metrics.rate('fenced').mark();
    this.c.event(
      'fenced',
      `${doc.id}: ${this.name} (epoch ${doc.epoch}) tried to commit rev ${doc.rev + 1} for ${msg.clientId} seq ${msg.seq} — REJECTED by fencing check: ${e.reason}. 0 rows updated, nothing written.`,
      { doc: doc.id, node: this.name }
    );
    this.dropDoc(doc.id, 'fenced — not owner anymore');
    if (session.alive) session.send({ t: 'error', code: 'not_owner', message: 'fenced: ' + e.reason, seq: msg.seq });
  }

  snapshot(doc, why) {
    if (doc.rev <= doc.snapshotRev) return false;
    try {
      const ok = this.c.store.snapshot(doc.id, doc.rev, doc.text, doc.epoch);
      if (!ok) return false;
      this.c.event('snapshot', `${doc.id}: snapshot @ rev ${doc.rev} (${doc.opsSinceSnap} ops since @${doc.snapshotRev}, ${why}) — next open replays ≤ ${this.c.opts.snapEvery} ops`, { doc: doc.id, node: this.name });
      doc.snapshotRev = doc.rev;
      doc.opsSinceSnap = 0;
      this.c.metrics.rate('snapshots').mark();
      return true;
    } catch (e) {
      this.c.event('err', `${doc.id}: snapshot failed ${e.message}`, { doc: doc.id });
      return false;
    }
  }

  dropDoc(docId, why, code = 4003) {
    const doc = this.docs.get(docId);
    if (!doc) return;
    this.docs.delete(docId);
    for (const s of [...doc.sessions]) s.close(code, why);
    this.c.event('lease', `${docId}: ${this.name} dropped the doc (${why})`, { doc: docId, node: this.name });
  }

  /** Lease renewal (a healthy owner does this every renewMs). Losing the lease = stop serving the doc immediately. */
  renewAll() {
    const now = Date.now();
    for (const doc of [...this.docs.values()]) {
      if (this.c.registry.renew(doc.id, this.name, doc.epoch)) {
        this.c.store.q.renewOwner.run(now + this.c.registry.ttlMs, doc.id, this.name, doc.epoch);
      } else {
        const l = this.c.registry.get(doc.id);
        this.dropDoc(doc.id, `lease lost — now ${l ? `${l.node} epoch ${l.epoch}` : 'unowned'}`);
      }
    }
    this.lastRenew = now;
  }

  /** Housekeeping: idle snapshots, unload docs nobody has open (release the lease), flush coalesced presence. */
  housekeep(now) {
    for (const doc of [...this.docs.values()]) {
      if (doc.opsSinceSnap > 0 && now - doc.lastOpAt > this.c.opts.idleSnapMs) this.snapshot(doc, 'idle');
      if (doc.sessions.size === 0 && now - doc.lastActive > this.c.opts.unloadMs) {
        this.snapshot(doc, 'unload');
        this.docs.delete(doc.id);
        this.c.registry.release(doc.id, this.name, doc.epoch);
        this.c.store.q.delOwner.run(doc.id, this.name, doc.epoch);
        this.c.event('lease', `${doc.id}: idle with no sessions → ${this.name} released the lease (epoch ${doc.epoch}) and unloaded it`, { doc: doc.id, node: this.name });
      }
    }
  }

  flushPresence() {
    for (const doc of this.docs.values()) {
      if (!doc.presenceDirty.size) continue;
      for (const s of doc.presenceDirty) {
        this._broadcast(doc, this._presenceMsg(s), s);
        this.c.metrics.rate('presence.out').mark(doc.sessions.size - 1);
        this.stats.presence++;
      }
      doc.presenceDirty.clear();
    }
  }

  kill() {
    this.status = 'dead';
    this.suspect = false;
    const docs = [...this.docs.values()];
    this.docs.clear();
    this.inbox = [];
    for (const d of docs) for (const s of [...d.sessions]) s.close(4001, `${this.name} crashed`);
    return docs.map((d) => d.id);
  }

  pause(ms) {
    this.status = 'paused';
    this.pausedUntil = Date.now() + ms;
    clearTimeout(this.wakeTimer);
    this.wakeTimer = setTimeout(() => this.wake(), ms);
  }

  wake() {
    if (this.status !== 'paused') return;
    clearTimeout(this.wakeTimer);
    this.status = 'up';
    this.suspect = false;
    this.lastBeat = Date.now();
    const believed = [...this.docs.values()].map((d) => `${d.id}@epoch ${d.epoch}`);
    this.c.event('chaos', `${this.name} woke up after its pause. It still believes it owns: ${believed.join(', ') || 'nothing'}; ${this.inbox.length} queued messages to process`, { node: this.name });
    const inbox = this.inbox;
    this.inbox = [];
    for (const [s, m] of inbox) this.handle(s, m); // the zombie acts on stale beliefs → commits get fenced
    // then it notices it lost the leases on its first renewal
    setTimeout(() => this.status === 'up' && this.renewAll(), 50);
  }

  revive() {
    this.status = 'up';
    this.suspect = false;
    this.lastBeat = Date.now();
    this.docs.clear();
    this.inbox = [];
  }
}

class Cluster extends EventEmitter {
  constructor(store, opts = {}) {
    super();
    this.store = store;
    this.opts = { nodes: 3, ttlMs: 5000, renewMs: 1500, snapEvery: 100, idleSnapMs: 10000, unloadMs: 20000, checkMs: 3000, vnodes: 64, ...opts };
    this.registry = new LeaseRegistry({ ttlMs: this.opts.ttlMs });
    this.ring = new HashRing(this.opts.vnodes);
    this.metrics = new Metrics();
    this.nodes = new Map();
    for (let i = 1; i <= this.opts.nodes; i++) this.addNode('collab-' + i);
    this.sessions = new Map();
    this.chaos = { dbLatencyMs: 0, dropAckRate: 0 };
    this.events = [];
    this.tail = [];
    this.seq = 0;
    this.sidSeq = 0;
    this.throttle = new Map();
    this.startedAt = Date.now();
    this.counts = null;
    this.timers = [];
  }

  addNode(name) {
    const n = new CollabNode(this, name);
    this.nodes.set(name, n);
    this.ring.add(name);
    return n;
  }

  start() {
    const T = (fn, ms) => {
      const t = setInterval(fn, ms);
      t.unref();
      this.timers.push(t);
    };
    T(() => this._watchdog(), 250);
    T(() => {
      for (const n of this.nodes.values()) if (n.status === 'up') n.flushPresence();
    }, 100);
    T(() => this.checkInvariants(), this.opts.checkMs);
    T(() => {
      for (const n of this.nodes.values()) if (n.status === 'up') n.housekeep(Date.now());
    }, 1000);
    this.event('info', `cluster up: ${[...this.nodes.keys()].join(', ')} · lease TTL ${this.opts.ttlMs} ms, renew every ${this.opts.renewMs} ms · snapshot every ${this.opts.snapEvery} ops`);
    return this;
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    for (const n of this.nodes.values()) clearTimeout(n.wakeTimer);
    this.metrics.stop();
    for (const s of this.sessions.values()) s.close(1001, 'server shutting down');
  }

  event(kind, text, extra = {}) {
    if (extra.throttle) {
      const last = this.throttle.get(extra.throttle) || 0;
      if (Date.now() - last < 1000) return;
      this.throttle.set(extra.throttle, Date.now());
    }
    const e = { seq: ++this.seq, ts: Date.now(), kind, text, doc: extra.doc, node: extra.node };
    this.events.push(e);
    if (this.events.length > 400) this.events.shift();
    this.emit('event', e);
  }

  pushTail(row) {
    row.seq = ++this.seq;
    row.ts = Date.now();
    this.tail.push(row);
    if (this.tail.length > 200) this.tail.shift();
  }

  /* ───────────── sessions (transport-agnostic: WebSocket or in-process bot) ───────────── */

  /** transport: {kind, send(obj), close(code, reason)} */
  connect(transport) {
    const s = {
      sid: 's' + ++this.sidSeq,
      kind: transport.kind || 'ws',
      alive: true,
      node: null,
      docId: null,
      reconnects: 0,
      connectedAt: Date.now(),
      send: (m) => {
        if (s.alive) transport.send(m);
      },
      close: (code, reason) => {
        if (!s.alive) return;
        transport.close(code, reason);
        this.disconnect(s);
      },
    };
    this.sessions.set(s.sid, s);
    return s;
  }

  disconnect(s) {
    if (!s.alive) return;
    s.alive = false;
    clearTimeout(s.routeTimer);
    this.sessions.delete(s.sid);
    const n = s.node && this.nodes.get(s.node);
    if (n) n.detach(s);
  }

  receive(s, msg) {
    if (!s.alive || !msg || typeof msg !== 'object') return;
    if (msg.t === 'open') return this.open(s, msg);
    if (msg.t === 'ping') return s.send({ t: 'pong', ts: msg.ts });
    if (!s.docId) return s.send({ t: 'error', code: 'not_open', message: 'send {t:"open"} first' });
    const n = s.node && this.nodes.get(s.node);
    if (!n) {
      if (msg.t === 'op') s.send({ t: 'error', code: 'not_ready', message: 'still routing to an owner', seq: msg.seq });
      return;
    }
    n.enqueue(s, msg);
  }

  open(s, msg) {
    if (s.docId) return s.send({ t: 'error', code: 'already_open' });
    const row = this.store.q.doc.get(String(msg.doc || ''));
    if (!row) {
      s.send({ t: 'error', code: 'no_such_doc', message: `no document ${msg.doc}` });
      return s.close(4404, 'no such doc');
    }
    const user = this.store.ensureUser(msg.user);
    const role = this.store.roleOf(row.id, user.name);
    if (!role) {
      s.send({ t: 'error', code: 'forbidden', message: `${user.name} has no access to ${row.id}` });
      return s.close(4403, 'forbidden');
    }
    Object.assign(s, { docId: row.id, user: user.name, userId: user.id, role, clientId: String(msg.clientId || s.sid), color: colorFor(user.name + (msg.clientId || '')), wantRev: Number.isInteger(msg.rev) ? msg.rev : null, reconnects: msg.reconnect ? 1 : 0 });
    this.route(s);
  }

  /** Find (or create) the owner of the session's doc and attach the session to it. */
  route(s) {
    if (!s.alive) return;
    clearTimeout(s.routeTimer);
    s.node = null;
    const r = this.ownerFor(s.docId);
    if (r.wait !== undefined) {
      s.send({ t: 'wait', ms: Math.round(r.wait), reason: r.reason });
      this.event('expire', `${s.docId}: ${s.user} waiting — ${r.reason}`, { doc: s.docId, throttle: 'wait:' + s.docId });
      s.routeTimer = setTimeout(() => this.route(s), Math.max(100, Math.min(r.wait + 30, 1000)));
      return;
    }
    s.node = r.node.name; // set now so messages sent before attach are queued on the right node
    r.node.enqueue(s, { t: '_attach' });
  }

  ownerFor(docId) {
    const lease = this.registry.get(docId);
    if (lease && lease.valid) {
      const n = this.nodes.get(lease.node);
      if (n.status === 'dead') return { wait: lease.remainingMs, reason: `owner lease still held by ${n.name} (crashed) — expires in ${(lease.remainingMs / 1000).toFixed(1)} s` };
      if (n.suspect) return { wait: lease.remainingMs, reason: `owner ${n.name} is unresponsive — lease expires in ${(lease.remainingMs / 1000).toFixed(1)} s` };
      if (n.status === 'up' && !n.docs.has(docId)) return { wait: lease.remainingMs, reason: `${n.name} restarted and lost the doc; its old lease expires in ${(lease.remainingMs / 1000).toFixed(1)} s` };
      return { node: n };
    }
    const pick = this.ring.lookup(docId, (name) => {
      const n = this.nodes.get(name);
      return n.status === 'up' && !n.suspect;
    });
    if (!pick) return { wait: 1000, reason: 'no healthy collab node on the ring' };
    const n = this.nodes.get(pick.node);
    if (n.docs.has(docId)) n.dropDoc(docId, 'its lease expired before it could renew');
    if (pick.skipped.length) this.event('info', `${docId}: ring prefers ${pick.skipped.join(' → ')} (unhealthy) → next clockwise is ${n.name}`, { doc: docId, throttle: 'ring:' + docId });
    const doc = n.acquire(docId);
    if (!doc) return { wait: 200, reason: 'lost the lease race, retrying' };
    return { node: n };
  }

  /* ───────────── gateway watchdog: heartbeats, lease renewals, suspect detection ───────────── */
  _watchdog() {
    const now = Date.now();
    for (const n of this.nodes.values()) {
      if (n.status === 'up') {
        n.lastBeat = now;
        if (now - n.lastRenew >= this.opts.renewMs) n.renewAll();
      } else if (n.status === 'paused' && !n.suspect && now - n.lastBeat > this.opts.ttlMs) {
        n.suspect = true;
        let moved = 0;
        for (const s of [...this.sessions.values()]) {
          if (s.node === n.name) {
            moved++;
            s.close(4002, `${n.name} unresponsive — owner lease expired`);
          }
        }
        this.event('expire', `gateway: ${n.name} missed heartbeats for ${(this.opts.ttlMs / 1000).toFixed(0)} s → marked SUSPECT, its leases expired; closing its ${moved} sessions so they reconnect to a new owner`, { node: n.name });
      }
    }
  }

  /* ───────────── invariant checker ───────────── */
  sumAt(doc, rev) {
    if (rev === doc.rev) return OT.checksum(doc.text);
    if (doc.sumCache.has(rev)) return doc.sumCache.get(rev);
    const r = this.store.replay(doc.id, rev);
    const sum = r ? OT.checksum(r.text) : null;
    doc.sumCache.set(rev, sum);
    if (doc.sumCache.size > 200) doc.sumCache.delete(doc.sumCache.keys().next().value);
    return sum;
  }

  checkInvariants() {
    for (const n of this.nodes.values()) {
      if (n.status !== 'up') continue;
      for (const doc of n.docs.values()) {
        let replay;
        try {
          replay = this.store.replay(doc.id, doc.rev);
        } catch (e) {
          replay = { text: null, error: e.message };
        }
        const dbOk = !!replay && replay.text === doc.text;
        let clientsOk = 0;
        let clientsBad = 0;
        for (const s of doc.sessions) {
          if (!s.lastCheck || Date.now() - s.lastCheck.at > this.opts.checkMs * 3) continue;
          const exp = s.lastCheck.rev <= doc.rev ? this.sumAt(doc, s.lastCheck.rev) : null;
          const ok = exp !== null && exp === s.lastCheck.sum;
          if (ok) clientsOk++;
          else clientsBad++;
          s.send({ t: 'verdict', rev: s.lastCheck.rev, ok, expected: exp, got: s.lastCheck.sum });
          if (!ok) this.event('err', `${doc.id}: client ${s.user} (${s.clientId}) DIVERGED at rev ${s.lastCheck.rev}: ${s.lastCheck.sum} ≠ ${exp}`, { doc: doc.id, throttle: 'div:' + s.sid });
        }
        const prev = doc.invariant;
        doc.invariant = { ok: dbOk && clientsBad === 0, dbOk, clientsOk, clientsBad, rev: doc.rev, sum: OT.checksum(doc.text), at: Date.now() };
        if (!dbOk) this.event('err', `${doc.id}: owner memory ≠ snapshot + op-log replay at rev ${doc.rev}!`, { doc: doc.id, throttle: 'inv:' + doc.id });
        else if (prev && !prev.ok && doc.invariant.ok) this.event('info', `${doc.id}: converged again ✓`, { doc: doc.id });
      }
    }
  }

  /** Full verification of one doc (used by tests, loadgen and the /verify API). */
  verify(docId) {
    const r = this.store.replay(docId);
    if (!r) return null;
    const owner = [...this.nodes.values()].find((n) => n.status !== 'dead' && n.docs.has(docId));
    const mem = owner ? owner.docs.get(docId) : null;
    return {
      doc: docId,
      head_rev: r.rev,
      snapshot_rev: r.doc.snapshot_rev,
      replay: { rev: r.rev, sum: OT.checksum(r.text), chars: r.text.length, fromSnapshot: r.snapshotRev, tailOps: r.tail },
      memory: mem ? { node: owner.name, rev: mem.rev, sum: OT.checksum(mem.text), epoch: mem.epoch } : null,
      ok: !mem || (mem.rev === r.rev && mem.text === r.text),
      text: r.text,
    };
  }

  /* ───────────── chaos ───────────── */
  nodeFor(arg) {
    if (arg && arg.node && this.nodes.has(arg.node)) return this.nodes.get(arg.node);
    if (arg && arg.doc) {
      const l = this.registry.get(arg.doc);
      if (l && this.nodes.has(l.node)) return this.nodes.get(l.node);
    }
    // default: the busiest live node
    return [...this.nodes.values()].filter((n) => n.status === 'up').sort((a, b) => b.sessionCount - a.sessionCount || b.docs.size - a.docs.size)[0] || null;
  }

  kill(arg) {
    const n = this.nodeFor(arg);
    if (!n || n.status === 'dead') return { ok: false, message: 'no live node to kill' };
    const docs = n.kill();
    this.event('chaos', `💥 ${n.name} KILLED (process crash): in-memory state of ${docs.length} docs lost, sessions dropped. Its leases stay in the registry until they expire (TTL ${this.opts.ttlMs / 1000} s) → docs unavailable until then.`, { node: n.name });
    return { ok: true, node: n.name, docs };
  }

  revive(arg) {
    const list = arg && arg.node ? [this.nodes.get(arg.node)].filter(Boolean) : [...this.nodes.values()].filter((n) => n.status === 'dead');
    for (const n of list) {
      if (n.status !== 'dead') continue;
      n.revive();
      this.event('chaos', `♻️ ${n.name} restarted (empty memory). Docs it owned stay with their new owners — leases are sticky; the ring only places unowned docs.`, { node: n.name });
    }
    return { ok: true, revived: list.map((n) => n.name) };
  }

  pause(arg) {
    const n = this.nodeFor(arg);
    const sec = Math.max(1, Math.min(60, Number((arg && arg.seconds) || 8)));
    if (!n || n.status !== 'up') return { ok: false, message: 'no running node to pause' };
    n.pause(sec * 1000);
    this.event('chaos', `⏸ ${n.name} PAUSED for ${sec} s (stop-the-world GC / VM freeze): no lease renewals, incoming ops are queued. It owns ${[...n.docs.keys()].join(', ') || 'no docs'}.`, { node: n.name });
    return { ok: true, node: n.name, seconds: sec };
  }

  setChaos(patch) {
    if (patch.dbLatencyMs !== undefined) this.chaos.dbLatencyMs = Math.max(0, Math.min(5000, Number(patch.dbLatencyMs) || 0));
    if (patch.dropAckRate !== undefined) this.chaos.dropAckRate = Math.max(0, Math.min(1, Number(patch.dropAckRate) || 0));
    this.event('chaos', `chaos settings: DB write latency ${this.chaos.dbLatencyMs} ms, drop acks ${(this.chaos.dropAckRate * 100).toFixed(0)} %`);
    return { ...this.chaos };
  }

  restore() {
    for (const n of this.nodes.values()) if (n.status === 'paused') n.wake();
    this.revive();
    this.chaos.dbLatencyMs = 0;
    this.chaos.dropAckRate = 0;
    this.event('chaos', '🧯 restore: all nodes up, DB latency 0, ack drops 0');
    return { ok: true };
  }

  /* ───────────── views for the API / dashboard ───────────── */
  nodeView() {
    const now = Date.now();
    return [...this.nodes.values()].map((n) => ({
      name: n.name,
      status: n.status,
      suspect: n.suspect,
      pausedForMs: n.status === 'paused' ? Math.max(0, n.pausedUntil - now) : 0,
      docs: [...n.docs.values()].map((d) => ({ id: d.id, rev: d.rev, epoch: d.epoch, sessions: d.sessions.size })),
      sessions: n.sessionCount,
      inbox: n.inbox.length,
      opsPerSec: Math.round(this.metrics.rate('node:' + n.name).perSec(2) * 10) / 10,
      ringShare: Math.round((this.ring.shares()[n.name] || 0) * 1000) / 10,
      stats: n.stats,
    }));
  }

  ownersView() {
    return this.registry.all().map((l) => {
      const n = this.nodes.get(l.node);
      return { ...l, holder: n ? (n.status === 'up' && n.suspect ? 'suspect' : n.status) : '?', preference: this.ring.preference(l.doc) };
    });
  }

  ringView() {
    return this.ring.points.map((p) => ({ h: p.h, node: p.node }));
  }

  docsView() {
    const rows = this.store.q.docs.all();
    return rows.map((r) => {
      const l = this.registry.get(r.id);
      const n = l && this.nodes.get(l.node);
      const mem = n && n.docs.get(r.id);
      return {
        id: r.id,
        title: r.title,
        head_rev: r.head_rev,
        snapshot_rev: r.snapshot_rev,
        owner_epoch: r.owner_epoch,
        owner: l && l.valid ? l.node : null,
        editors: mem ? [...mem.sessions].map((s) => ({ user: s.user, kind: s.kind, color: s.color })) : [],
        opsPerSec: Math.round(this.metrics.rate('doc:' + r.id).perSec(2) * 10) / 10,
        invariant: mem ? mem.invariant : null,
        loaded: !!mem,
        chars: mem ? mem.text.length : null,
      };
    });
  }

  latencyView() {
    const l = this.metrics.latency('commit');
    return { summary: l.summary(), series: l.series.slice(-60) };
  }

  status() {
    return {
      ok: true,
      server: 'mini-docs',
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      config: { nodes: this.nodes.size, leaseTtlMs: this.opts.ttlMs, renewMs: this.opts.renewMs, snapEvery: this.opts.snapEvery, vnodes: this.opts.vnodes },
      chaos: { ...this.chaos },
      nodes: this.nodeView(),
      owners: this.ownersView(),
      sessions: this.sessions.size,
      opsPerSec: Math.round(this.metrics.rate('ops').perSec(2) * 10) / 10,
      totals: { ops: this.metrics.rate('ops').total, fenced: this.metrics.rate('fenced').total, dedupes: this.metrics.rate('dedupes').total, snapshots: this.metrics.rate('snapshots').total, acksDropped: this.metrics.rate('acks.dropped').total, presenceIn: this.metrics.rate('presence.in').total, transforms: this.metrics.rate('transforms').total },
      latency: this.latencyView().summary,
    };
  }
}

module.exports = { Cluster, CollabNode, DocState, colorFor };
