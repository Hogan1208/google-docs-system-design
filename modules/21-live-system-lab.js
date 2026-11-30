(function () {
  const { c, sim } = CA;

  /* ════════════════════════════════════════════════════════════════════════════════════════════════
     Compact OT (same semantics as server/lib/ot.js). Internal component encoding:
       retain n  → positive number     insert s → string     delete n → negative number
     Ops always span the whole base text (explicit trailing retain), like ot.js.
     ════════════════════════════════════════════════════════════════════════════════════════════════ */
  const isR = (x) => typeof x === 'number' && x > 0;
  const isI = (x) => typeof x === 'string';
  const isD = (x) => typeof x === 'number' && x < 0;
  function add(op, x) {
    if (x === 0 || x === '' || x === undefined) return op;
    const l = op.length - 1;
    if (isR(x)) {
      if (l >= 0 && isR(op[l])) op[l] += x;
      else op.push(x);
    } else if (isD(x)) {
      if (l >= 0 && isD(op[l])) op[l] += x;
      else op.push(x);
    } else if (l >= 0 && isI(op[l])) op[l] += x;
    else if (l >= 0 && isD(op[l])) {
      // canonical order: insert before delete
      if (l >= 1 && isI(op[l - 1])) op[l - 1] += x;
      else {
        op.push(op[l]);
        op[l] = x;
      }
    } else op.push(x);
    return op;
  }
  function apply(s, op) {
    let i = 0;
    let out = '';
    for (const x of op) {
      if (isR(x)) {
        out += s.slice(i, i + x);
        i += x;
      } else if (isI(x)) out += x;
      else i -= x;
    }
    if (i !== s.length) throw new Error(`op base length ${i} ≠ text length ${s.length}`);
    return out;
  }
  function transform(a, b) {
    // a and b were made on the same text; returns [a', b'] with apply(apply(s,a),b') === apply(apply(s,b),a'). a wins ties.
    const a1 = [];
    const b1 = [];
    let i = 0;
    let j = 0;
    let x = a[0];
    let y = b[0];
    let m;
    while (x !== undefined || y !== undefined) {
      if (isI(x)) {
        add(a1, x);
        add(b1, x.length);
        x = a[++i];
        continue;
      }
      if (isI(y)) {
        add(a1, y.length);
        add(b1, y);
        y = b[++j];
        continue;
      }
      if (x === undefined || y === undefined) throw new Error('transform: ops have different base lengths');
      if (isR(x) && isR(y)) {
        if (x > y) { m = y; x -= y; y = b[++j]; } else if (x === y) { m = y; x = a[++i]; y = b[++j]; } else { m = x; y -= x; x = a[++i]; }
        add(a1, m);
        add(b1, m);
      } else if (isD(x) && isD(y)) {
        if (x < y) { x -= y; y = b[++j]; } else if (x === y) { x = a[++i]; y = b[++j]; } else { y -= x; x = a[++i]; }
      } else if (isD(x) && isR(y)) {
        if (-x > y) { m = y; x += y; y = b[++j]; } else if (-x === y) { m = y; x = a[++i]; y = b[++j]; } else { m = -x; y += x; x = a[++i]; }
        add(a1, -m);
      } else {
        if (x > -y) { m = -y; x += y; y = b[++j]; } else if (x === -y) { m = x; x = a[++i]; y = b[++j]; } else { m = x; y += x; x = a[++i]; }
        add(b1, -m);
      }
    }
    return [a1, b1];
  }
  function compose(a, b) {
    const r = [];
    let i = 0;
    let j = 0;
    let x = a[0];
    let y = b[0];
    while (x !== undefined || y !== undefined) {
      if (isD(x)) { add(r, x); x = a[++i]; continue; }
      if (isI(y)) { add(r, y); y = b[++j]; continue; }
      if (x === undefined || y === undefined) throw new Error('compose: length mismatch');
      if (isR(x) && isR(y)) {
        const m = Math.min(x, y);
        add(r, m);
        if (x > m) { x -= m; y = b[++j]; } else if (y > m) { y -= m; x = a[++i]; } else { x = a[++i]; y = b[++j]; }
      } else if (isI(x) && isD(y)) {
        if (x.length > -y) { x = x.slice(-y); y = b[++j]; } else if (x.length === -y) { x = a[++i]; y = b[++j]; } else { y += x.length; x = a[++i]; }
      } else if (isI(x) && isR(y)) {
        if (x.length > y) { add(r, x.slice(0, y)); x = x.slice(y); y = b[++j]; } else if (x.length === y) { add(r, x); x = a[++i]; y = b[++j]; } else { add(r, x); y -= x.length; x = a[++i]; }
      } else {
        // retain x, delete y
        if (x > -y) { add(r, y); x += y; y = b[++j]; } else if (x === -y) { add(r, y); x = a[++i]; y = b[++j]; } else { add(r, -x); y += x; x = a[++i]; }
      }
    }
    return r;
  }
  function diff(a, b) {
    let p = 0;
    while (p < a.length && p < b.length && a[p] === b[p]) p++;
    let s = 0;
    while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
    const op = [];
    add(op, p);
    add(op, b.slice(p, b.length - s));
    add(op, -(a.length - p - s));
    add(op, s);
    return op;
  }
  function xfCursor(pos, op) {
    let i = 0;
    let res = pos;
    for (const x of op) {
      if (i > pos) break;
      if (isR(x)) i += x;
      else if (isI(x)) res += x.length;
      else {
        res -= Math.min(-x, Math.max(0, pos - i));
        i -= x;
      }
    }
    return Math.max(0, res);
  }
  // server wire format: [{r:n},{i:"s"},{d:n}] — what you see in doc_operations.op
  const wireOp = (op) => JSON.stringify(op.map((x) => (isR(x) ? { r: x } : isI(x) ? { i: x } : { d: -x })));
  function checksum(s) {
    let h = 0x811c9dc5;
    for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 0x01000193) >>> 0;
    return h.toString(16).padStart(8, '0');
  }

  /* ════════════════════════════════════════════════════════════════════════════════════════════════
     In-browser mini cluster: 3 collab nodes, owner lease + epoch, fenced op log, Jupiter clients
     with per-client latency. Mirrors server/cluster.js closely enough to run every experiment offline.
     ════════════════════════════════════════════════════════════════════════════════════════════════ */
  const SEED = 'Project plan\n- ship the editor\n- measure p99 ack latency\n';
  const TTL = 4000;
  const PREF = ['collab-2', 'collab-1', 'collab-3']; // ring order for "doc-lab" (hash(doc) → next vnodes clockwise)
  const CLIENTS = [
    { name: 'alice', color: '#60a5fa' },
    { name: 'bob', color: '#f472b6' },
    { name: 'carol', color: '#34d399' },
  ];

  function makeCluster(hooks) {
    const now = () => performance.now();
    const S = {
      nodes: ['collab-1', 'collab-2', 'collab-3'].map((name) => ({ name, status: 'up', held: null, inbox: [], pausedUntil: 0 })),
      lease: null, // {node, epoch, until}
      db: { head: 1, snap: 1, epoch: 0, snapText: SEED, log: [{ rev: 1, client: 'seed', seq: 1, op: [SEED], node: '—', epoch: 0, t: Date.now() }], snapshots: [{ rev: 1, bytes: SEED.length }] },
      dropAcks: 0,
      stats: { ops: 0, fenced: 0, dedupes: 0, retries: 0, transforms: 0 },
      clients: [],
      sessions: new Map(), // client.name → {node, connId}
    };
    const ev = (html, kind) => hooks.log(html, kind);
    const node = (n) => S.nodes.find((x) => x.name === n);

    function replay() {
      let text = S.db.snapText;
      for (const row of S.db.log) if (row.rev > S.db.snap) text = apply(text, row.op);
      return { text, rev: S.db.head };
    }
    function acquire(n) {
      const epoch = (S.lease ? S.lease.epoch : S.db.epoch) + 1;
      S.lease = { node: n.name, epoch, until: now() + TTL };
      S.db.epoch = epoch; // UPDATE documents SET owner_epoch = :epoch
      const r = replay();
      // warm the per-owner dedupe map from the op log (the server does the same with the last 500 rows)
      n.held = { epoch, text: r.text, rev: r.rev, seen: new Map(S.db.log.map((row) => [row.client + ':' + row.seq, row.rev])) };
      ev(`🔑 <b>${n.name}</b> acquired the lease, <b>epoch ${epoch}</b> → loaded snapshot@${S.db.snap} + ${S.db.head - S.db.snap} tail ops = rev ${r.rev}`, 'ok');
      hooks.flash && hooks.flash('epoch');
    }
    function route() {
      const t = now();
      if (S.lease && S.lease.until > t) {
        const h = node(S.lease.node);
        if (h.status === 'up' && h.held) return { node: h };
        return { wait: `lease still held by ${h.name} (${h.status === 'up' ? 'restarted' : h.status}) — expires in ${((S.lease.until - t) / 1000).toFixed(1)} s` };
      }
      const n = PREF.map(node).find((x) => x.status === 'up');
      if (!n) return { wait: 'no live collab node' };
      if (S.lease) ev(`⌛ lease of ${S.lease.node} (epoch ${S.lease.epoch}) expired`, 'warn');
      acquire(n);
      return { node: n };
    }

    /* ── network: order-preserving per-direction delay ── */
    function toClient(cl, connId, msg) {
      const t = now();
      cl.downAt = Math.max(t + cl.latency, (cl.downAt || 0) + 0.1);
      hooks.timeout(() => {
        if (cl.connId === connId && cl.connected) cl.receive(msg);
      }, cl.downAt - t);
    }
    function toServer(cl, msg) {
      const ses = S.sessions.get(cl.name);
      if (!ses) return false;
      const t = now();
      cl.upAt = Math.max(t + cl.latency, (cl.upAt || 0) + 0.1);
      hooks.timeout(() => serverReceive(cl, ses, msg), cl.upAt - t);
      return true;
    }
    function serverReceive(cl, ses, msg) {
      if (S.sessions.get(cl.name) !== ses) return; // connection gone
      const n = node(ses.node);
      if (n.status === 'dead') return;
      if (n.status === 'paused') {
        n.inbox.push({ cl, ses, msg });
        return;
      }
      commit(n, cl, ses, msg);
    }
    function commit(n, cl, ses, msg) {
      const h = n.held;
      if (!h) return;
      const key = cl.id + ':' + msg.seq;
      if (h.seen.has(key)) {
        S.stats.dedupes++;
        ev(`♻️ duplicate <span class="mono">${cl.id} seq ${msg.seq}</span> → re-ack original rev ${h.seen.get(key)} (no new row)`, 'dim');
        toClient(cl, ses.connId, { t: 'ack', rev: h.seen.get(key), seq: msg.seq });
        return;
      }
      let op = msg.op;
      const concurrent = S.db.log.filter((r) => r.rev > msg.rev && r.rev <= h.rev);
      for (const r of concurrent) op = transform(op, r.op)[0];
      if (concurrent.length) S.stats.transforms += concurrent.length;
      const rev = h.rev + 1;
      // fenced commit: UPDATE documents SET head_rev=:rev WHERE id=:doc AND head_rev=:rev-1 AND owner_epoch=:epoch
      if (S.db.epoch !== h.epoch || S.db.head !== rev - 1) {
        S.stats.fenced++;
        ev(`🛡️ <b>FENCED</b>: ${n.name} (epoch ${h.epoch}) tried to commit rev ${rev} for ${cl.name} → <span class="mono">UPDATE … AND owner_epoch = ${h.epoch}</span> matched <b>0 rows</b> (owner_epoch is ${S.db.epoch}). Nothing written; ${n.name} drops the doc.`, 'err');
        n.held = null;
        hooks.flash && hooks.flash('fenced');
        return;
      }
      let text;
      try {
        text = apply(h.text, op);
      } catch (e) {
        ev(`bad op from ${cl.name}: ${e.message}`, 'err');
        return;
      }
      S.db.head = rev;
      S.db.log.push({ rev, client: cl.id, seq: msg.seq, op, node: n.name, epoch: h.epoch, t: Date.now(), xf: concurrent.length });
      if (S.db.log.length > 400) S.db.log.splice(1, S.db.log.length - 400);
      h.seen.set(key, rev);
      h.text = text;
      h.rev = rev;
      S.stats.ops++;
      if (rev - S.db.snap >= 25) {
        S.db.snap = rev;
        S.db.snapText = text;
        S.db.snapshots.push({ rev, bytes: text.length });
        if (S.db.snapshots.length > 5) S.db.snapshots.shift();
        ev(`📸 snapshot @ rev ${rev} (25 ops since the last one) — a fresh open now replays 0 tail ops`, 'info');
      }
      if (S.dropAcks && Math.random() < S.dropAcks) ev(`📭 ack for rev ${rev} to ${cl.name} <b>dropped</b> — the client will retry with the same seq`, 'warn');
      else toClient(cl, ses.connId, { t: 'ack', rev, seq: msg.seq });
      for (const o of S.clients) {
        const os = S.sessions.get(o.name);
        if (o !== cl && os && os.node === n.name) toClient(o, os.connId, { t: 'op', rev, op, from: cl.name });
      }
    }

    function connect(cl) {
      const r = route();
      if (r.wait) {
        cl.status = '⏳ ' + r.wait;
        return false;
      }
      const ses = { node: r.node.name, connId: ++cl.connId };
      S.sessions.set(cl.name, ses);
      cl.connected = true;
      cl.node = r.node.name;
      cl.epoch = r.node.held.epoch;
      const h = r.node.held;
      if (!cl.loaded) toClient(cl, ses.connId, { t: 'opened', mode: 'full', text: h.text, rev: h.rev });
      else {
        const missed = S.db.log.filter((row) => row.rev > cl.rev && row.rev <= h.rev).map((row) => ({ rev: row.rev, op: row.op, client: row.client, seq: row.seq }));
        toClient(cl, ses.connId, { t: 'opened', mode: 'resync', ops: missed, rev: h.rev });
      }
      return true;
    }
    function dropSessions(nodeName, why) {
      let k = 0;
      for (const cl of S.clients) {
        const ses = S.sessions.get(cl.name);
        if (ses && ses.node === nodeName) {
          S.sessions.delete(cl.name);
          cl.disconnected(why);
          k++;
        }
      }
      return k;
    }

    function tick() {
      const t = now();
      for (const n of S.nodes) {
        if (n.status === 'paused' && t >= n.pausedUntil) {
          n.status = 'up';
          ev(`▶️ ${n.name} wakes up after the pause, still believing it owns the doc (epoch ${n.held ? n.held.epoch : '—'}). It processes ${n.inbox.length} queued op(s)…`, 'warn');
          const q = n.inbox.splice(0);
          for (const it of q) commit(n, it.cl, it.ses, it.msg);
          if (n.held && S.lease && S.lease.node !== n.name) {
            ev(`${n.name}: lease renewal refused (lease belongs to ${S.lease.node}) → drops the doc`, 'warn');
            n.held = null;
          }
        }
      }
      if (S.lease) {
        const h = node(S.lease.node);
        if (h.status === 'up' && h.held && h.held.epoch === S.lease.epoch) S.lease.until = t + TTL; // renew
        if (S.lease.until <= t && h.status === 'paused' && S.sessions.size) {
          const k = dropSessions(h.name, 'owner unresponsive (missed heartbeats)');
          if (k) ev(`🚨 gateway: ${h.name} missed heartbeats for ${TTL / 1000} s → its lease is expired; closing ${k} session(s) so they reconnect elsewhere`, 'warn');
        }
      }
      for (const cl of S.clients) cl.tick(t);
    }

    const api = {
      S,
      tick,
      connect,
      toServer,
      owner() {
        return S.lease && S.lease.until > now() ? S.lease : null;
      },
      leaseLeft() {
        return S.lease ? Math.max(0, S.lease.until - now()) : 0;
      },
      kill() {
        const l = S.lease;
        const n = l ? node(l.node) : PREF.map(node).find((x) => x.status === 'up');
        if (!n || n.status === 'dead') return ev('nothing to kill', 'dim');
        n.status = 'dead';
        n.held = null;
        n.inbox = [];
        const k = dropSessions(n.name, 'node crashed');
        ev(`💥 <b>${n.name} killed</b>: memory gone, ${k} session(s) dropped. The lease (epoch ${l ? l.epoch : '—'}) stays in the registry until it expires (${(api.leaseLeft() / 1000).toFixed(1)} s) — clients wait.`, 'err');
      },
      pause(sec) {
        const l = S.lease;
        const n = l ? node(l.node) : null;
        if (!n || n.status !== 'up') return ev('no running owner to pause', 'dim');
        n.status = 'paused';
        n.pausedUntil = now() + sec * 1000;
        ev(`⏸ <b>${n.name} paused ${sec} s</b> (stop-the-world GC). Sockets stay open, so ops sent to it queue up; it cannot renew its lease (epoch ${n.held ? n.held.epoch : '—'}).`, 'warn');
      },
      revive() {
        for (const n of S.nodes)
          if (n.status === 'dead') {
            n.status = 'up';
            ev(`♻️ ${n.name} restarted with empty memory (leases are sticky: it does not take the doc back)`, 'ok');
          }
      },
      restore() {
        for (const n of S.nodes) if (n.status === 'paused') n.pausedUntil = 0;
        tick();
        api.revive();
        S.dropAcks = 0;
      },
      replay,
    };
    return api;
  }

  /* Jupiter client (Synchronized → AwaitingConfirm → AwaitingWithBuffer) bound to a simulated cluster */
  function makeClient(cluster, spec, hooks) {
    const cl = {
      name: spec.name,
      id: spec.name + '-' + Math.random().toString(36).slice(2, 6),
      color: spec.color,
      latency: spec.latency || 0,
      offline: false,
      connected: false,
      connId: 0,
      loaded: false,
      text: '',
      rev: 0,
      seq: 0,
      outstanding: null,
      buffer: null,
      stash: new Map(),
      nextTry: 0,
      backoff: 0,
      status: 'connecting…',
      node: null,
      epoch: null,
      stats: { sent: 0, acked: 0, remote: 0, retries: 0 },
      get state() {
        return !this.outstanding ? 'Synchronized' : this.buffer ? 'AwaitingWithBuffer' : 'AwaitingConfirm';
      },
      ackTimeout() {
        return Math.max(1200, this.latency * 2 + 900);
      },
      local(op) {
        this.text = apply(this.text, op);
        if (!this.outstanding) this.send(op);
        else this.buffer = this.buffer ? compose(this.buffer, op) : op;
        hooks.changed(this);
      },
      send(op) {
        this.outstanding = { op, seq: ++this.seq, sentAt: performance.now(), sends: 1 };
        this.stats.sent++;
        if (this.connected) cluster.toServer(this, { t: 'op', rev: this.rev, op, seq: this.seq });
      },
      resend() {
        const o = this.outstanding;
        o.sentAt = performance.now();
        o.sends++;
        cluster.toServer(this, { t: 'op', rev: this.rev, op: o.op, seq: o.seq });
      },
      receive(m) {
        if (m.t === 'opened') {
          if (m.mode === 'full') {
            this.text = m.text;
            this.rev = m.rev;
            this.loaded = true;
            hooks.reset(this);
          } else {
            for (const r of m.ops) this.onOp({ rev: r.rev, op: r.op, own: r.client === this.id && this.outstanding && r.seq === this.outstanding.seq });
            if (this.outstanding) this.resend();
            hooks.log(`🔄 ${this.name} resynced from rev ${m.ops.length ? m.ops[0].rev - 1 : this.rev}: ${m.ops.length} missed op(s), pending op resent with the <b>same seq</b>`, 'info');
          }
          this.status = `live on ${this.node} · epoch ${this.epoch}`;
          this.backoff = 0;
          hooks.changed(this);
          return;
        }
        if (m.t === 'ack') {
          if (!this.outstanding || m.seq !== this.outstanding.seq) return;
          if (m.rev !== this.rev + 1) {
            this.stash.set(m.rev, { ack: true, ...m });
            return;
          }
          this.onAck(m);
        } else if (m.t === 'op') {
          if (m.rev <= this.rev) return;
          if (m.rev !== this.rev + 1) {
            this.stash.set(m.rev, m);
            return;
          }
          this.onOp(m);
        }
        while (this.stash.has(this.rev + 1)) {
          const nx = this.stash.get(this.rev + 1);
          this.stash.delete(this.rev + 1);
          if (nx.ack) this.onAck(nx);
          else this.onOp(nx);
        }
        hooks.changed(this);
      },
      onAck(m) {
        this.rev = m.rev;
        this.stats.acked++;
        hooks.acked && hooks.acked(this, performance.now() - this.outstanding.sentAt);
        this.outstanding = null;
        if (this.buffer) {
          const b = this.buffer;
          this.buffer = null;
          this.send(b);
        }
      },
      onOp(m) {
        if (m.own) return this.onAck({ rev: m.rev });
        let op = m.op;
        if (this.outstanding) {
          const [o1, s1] = transform(this.outstanding.op, op);
          this.outstanding.op = o1;
          op = s1;
          if (this.buffer) {
            const [b1, s2] = transform(this.buffer, op);
            this.buffer = b1;
            op = s2;
          }
        }
        this.text = apply(this.text, op);
        this.rev = m.rev;
        this.stats.remote++;
        hooks.remote(this, op);
      },
      disconnected(why) {
        this.connected = false;
        this.stash.clear();
        this.status = '🔌 ' + why;
        this.backoff = Math.min(2000, this.backoff ? this.backoff * 2 : 300);
        this.nextTry = performance.now() + this.backoff / 2 + Math.random() * (this.backoff / 2);
        hooks.changed(this);
      },
      tick(t) {
        if (this.offline) return;
        if (!this.connected) {
          if (t >= this.nextTry) {
            if (!cluster.connect(this)) {
              this.nextTry = t + 600;
              hooks.changed(this);
            }
          }
          return;
        }
        if (this.outstanding && t - this.outstanding.sentAt > this.ackTimeout()) {
          this.stats.retries++;
          cluster.S.stats.retries++;
          this.resend();
        }
      },
      goOffline(off) {
        this.offline = off;
        if (off) {
          cluster.S.sessions.delete(this.name);
          this.connected = false;
          this.stash.clear();
          this.status = '✈️ offline — edits queue locally';
        } else this.nextTry = 0;
        hooks.changed(this);
      },
    };
    return cl;
  }

  const ARCH = String.raw`
 browser tab (server/editor.html)                       node server/index.js  (:7171, zero npm deps, one process)
 ┌──────────────────────────────┐   WebSocket /ws      ┌──────────────────────────────────────────────────────────────┐
 │ textarea → diff → op          │ ───────────────────▶ │ lib/ws.js (RFC 6455 by hand) → Cluster.route(doc)            │
 │ Jupiter client                │  {t:'op',rev,op,     │   hash ring (64 vnodes) + lease registry (TTL 5 s, epoch)    │
 │  Synchronized / Awaiting… /   │   clientId,seq}      │        │                                                     │
 │  AwaitingWithBuffer           │ ◀─────────────────── │   collab-1   collab-2   collab-3   (in-process "servers")    │
 │ latency + offline simulator   │  ack / op / presence │   owner of doc: validate → ACL → dedupe → transform → commit │
 └──────────────────────────────┘                      │        │ fenced transaction                                  │
 dashboard.html ◀── SSE /api/stream (2 frames/s)  ─────┤        ▼                                                     │
 this page      ◀── /api/status, /api/oplog, /api/sql ─┤   SQLite server/data/docs.db (WAL): documents, doc_operations,│
 loadgen.js / bots ── real or in-process clients ──────┤   doc_snapshots, doc_acl, doc_owners, s0_documents            │
                                                       └──────────────────────────────────────────────────────────────┘`;

  const FAILOVER = String.raw`
 t = 0.0 s   💥 collab-3 dies (owner of doc-design, epoch 1). Sockets close with 4001 → clients start reconnecting (backoff + jitter)
 t = 0.3 s   client: {t:'open', rev: 41, reconnect: true}  → gateway: lease still valid, holder dead → {t:'wait', ms: 700}
 t = 0.3–5 s clients keep typing: edits compose into ONE buffered op (AwaitingWithBuffer). Nothing is lost, nothing is acked.
 t = 5.0 s   lease expires (TTL). Ring: collab-3 unhealthy → next clockwise = collab-2
             registry: SET doc:owner:doc-design collab-2|epoch=2 NX PX 5000        → epoch 2
             SQL:      UPDATE documents SET owner_epoch = 2 WHERE id = 'doc-design' AND owner_epoch < 2
             collab-2: load snapshot@1 + 40 tail ops → rev 41 in memory
 t = 5.1 s   opened {mode:'resync', fromRev: 41, ops: []} → client resends its pending op with the SAME (clientId, seq)
 t = 5.1 s   commit rev 42 (or re-ack if it was already committed before the crash) → ack → buffer flushes → rev 43 …`;

  const SQLP = [
    { name: 'Latest ops (op log tail)', sql: 'SELECT doc_id, rev, client_id, client_seq, op, created_at FROM doc_operations ORDER BY created_at DESC LIMIT 20' },
    { name: 'Documents (head, snapshot, epoch)', sql: 'SELECT id, title, head_rev, snapshot_rev, owner_epoch, updated_at FROM documents' },
    { name: 'Owner leases', sql: "SELECT doc_id, node, epoch, lease_expires_at - CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) AS lease_ms_left, acquired_at FROM doc_owners" },
    { name: 'Open cost per doc (tail since snapshot)', sql: 'SELECT d.id, d.head_rev, d.snapshot_rev, d.head_rev - d.snapshot_rev AS tail_ops, (SELECT COUNT(*) FROM doc_snapshots s WHERE s.doc_id = d.id) AS snapshots FROM documents d' },
    { name: 'Ops per client (who typed)', sql: 'SELECT doc_id, client_id, COUNT(*) AS ops, MIN(rev) AS first_rev, MAX(rev) AS last_rev, MAX(client_seq) AS max_seq FROM doc_operations GROUP BY doc_id, client_id ORDER BY ops DESC LIMIT 20' },
    { name: 'Gap check (must return 0 rows)', sql: 'SELECT doc_id, rev, prev FROM (SELECT doc_id, rev, LAG(rev) OVER (PARTITION BY doc_id ORDER BY rev) AS prev FROM doc_operations) WHERE prev IS NOT NULL AND rev <> prev + 1' },
    { name: 'Snapshots', sql: 'SELECT doc_id, rev, length(content) AS bytes, created_at FROM doc_snapshots ORDER BY created_at DESC LIMIT 20' },
  ];

  CA.register({
    id: 'live-system-lab',
    section: 'lab',
    order: 210,
    title: 'Live Lab: Run a Mini-Docs & Break It',
    level: 'Advanced',
    minutes: 40,
    labs: 3,
    tags: ['hands-on', 'websocket', 'ot', 'sqlite', 'leases', 'fencing', 'chaos', 'failover'],
    summary: 'Run a real mini Google Docs (WebSockets, Jupiter OT, SQLite op log, 3 collab nodes with leases & epochs), type in several tabs, then kill and pause owners and watch the database prove nothing was lost.',
    render(root, ctx) {
      root.innerHTML = template();
      wire(root, ctx);
    },
  });

  function template() {
    return `
<style>
  .m-live-system-lab .ll-status { display:flex; align-items:center; gap:.55rem; flex-wrap:wrap; margin:.2rem 0 .5rem; }
  .m-live-system-lab .ll-dot { width:.7rem; height:.7rem; border-radius:50%; background:#64748b; display:inline-block; }
  .m-live-system-lab .ll-dot.on { background:#22c55e; box-shadow:0 0 8px #22c55e; }
  .m-live-system-lab .ll-dot.off { background:#f59e0b; }
  .m-live-system-lab .ll-box { border:1px dashed #f59e0b; border-radius:8px; padding:.45rem .7rem; margin:.4rem 0; font-size:.88rem; }
  .m-live-system-lab .ll-btns { display:flex; flex-wrap:wrap; gap:.35rem; margin:.4rem 0; align-items:center; }
  .m-live-system-lab .ll-nodes { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:.5rem; margin:.4rem 0; }
  .m-live-system-lab .ll-node { border:2px solid var(--border); border-radius:10px; padding:.45rem .6rem; background:var(--bg2); font-size:.82rem; min-height:76px; transition:border-color .2s, background .2s; }
  .m-live-system-lab .ll-node b { font-size:.9rem; }
  .m-live-system-lab .ll-node.up { border-color:#166534; }
  .m-live-system-lab .ll-node.owner { border-color:#22c55e; background:#0b2416; box-shadow:0 0 0 1px #22c55e inset; }
  .m-live-system-lab .ll-node.dead { border-color:#7f1d1d; background:#1c0d12; opacity:.75; }
  .m-live-system-lab .ll-node.paused { border-color:#a16207; background:#1f1a08; }
  .m-live-system-lab .ll-node .ll-tag { float:right; font-size:.72rem; padding:0 .35rem; border-radius:999px; border:1px solid var(--border); }
  .m-live-system-lab .ll-bar { height:5px; border-radius:3px; background:#1e293b; overflow:hidden; margin-top:4px; }
  .m-live-system-lab .ll-bar i { display:block; height:100%; background:#22c55e; transition:width .2s linear; }
  .m-live-system-lab .ll-bar.low i { background:#eab308; }
  .m-live-system-lab .ll-panes { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:.55rem; }
  @media (max-width: 980px) { .m-live-system-lab .ll-panes, .m-live-system-lab .ll-nodes { grid-template-columns:1fr; } }
  .m-live-system-lab .ll-pane { border:1px solid var(--border); border-radius:10px; background:var(--bg2); padding:.45rem; min-width:0; }
  .m-live-system-lab .ll-pane h4 { margin:0 0 .3rem; font-size:.9rem; display:flex; gap:.4rem; align-items:center; }
  .m-live-system-lab .ll-pane textarea { width:100%; height:128px; resize:vertical; background:#070b16; color:var(--text); border:1px solid var(--border); border-radius:6px; font:12.5px/1.45 var(--mono); padding:.4rem; box-sizing:border-box; }
  .m-live-system-lab .ll-pane textarea[readonly] { opacity:.8; }
  .m-live-system-lab .ll-st { font-size:.7rem; border-radius:999px; padding:0 .45rem; border:1px solid var(--border); white-space:nowrap; }
  .m-live-system-lab .ll-st.Synchronized { color:#86efac; border-color:#166534; }
  .m-live-system-lab .ll-st.AwaitingConfirm { color:#fde68a; border-color:#a16207; }
  .m-live-system-lab .ll-st.AwaitingWithBuffer { color:#fdba74; border-color:#c2410c; }
  .m-live-system-lab .ll-kv { font:11px var(--mono); color:var(--muted); margin-top:.25rem; line-height:1.45; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .m-live-system-lab .ll-kv b { color:var(--text); font-weight:600; }
  .m-live-system-lab .ll-pane .ll-ctl { display:flex; gap:.4rem; align-items:center; flex-wrap:wrap; font-size:.78rem; margin-top:.3rem; }
  .m-live-system-lab .ll-pane input[type=range] { width:110px; }
  .m-live-system-lab .ll-split { display:grid; grid-template-columns:minmax(0,3fr) minmax(0,2fr); gap:.6rem; margin-top:.5rem; }
  @media (max-width: 980px) { .m-live-system-lab .ll-split { grid-template-columns:1fr; } }
  .m-live-system-lab .ll-tbl { max-height:220px; overflow:auto; border:1px solid var(--border); border-radius:8px; }
  .m-live-system-lab .ll-tbl table { width:100%; border-collapse:collapse; font:11.5px var(--mono); }
  .m-live-system-lab .ll-tbl th { position:sticky; top:0; background:var(--panel2); text-align:left; padding:3px 6px; color:var(--muted); font-weight:600; }
  .m-live-system-lab .ll-tbl td { padding:2px 6px; border-top:1px dashed #1c2740; white-space:nowrap; max-width:340px; overflow:hidden; text-overflow:ellipsis; }
  .m-live-system-lab .ll-tbl tr.ll-new td { animation: llflash 1.3s ease-out; }
  @keyframes llflash { from { background:#1d3b6b; } to { background:transparent; } }
  .m-live-system-lab .ll-conv { font-weight:600; }
  .m-live-system-lab .ll-flash { animation: llpulse 1s ease-out 2; }
  @keyframes llpulse { 50% { box-shadow:0 0 0 4px #ef444466; } }
  .m-live-system-lab #ll-log, .m-live-system-lab #ll-live-log { max-height:170px; }
  .m-live-system-lab textarea.ll-sql { width:100%; height:58px; font:12px var(--mono); background:#070b16; color:var(--text); border:1px solid var(--border); border-radius:6px; padding:.35rem; box-sizing:border-box; }
  .m-live-system-lab .ll-src { font-size:.72rem; border-radius:999px; padding:0 .45rem; border:1px solid #a16207; color:#fde68a; }
  .m-live-system-lab .ll-src.live { border-color:#166534; color:#86efac; }
</style>

<h2>Why run a real one</h2>
<p>Every other page explains one piece of Google Docs. This page lets you <b>run</b> the Stage 1 → Stage 2 design from
<a href="#/scaling-journey">the scaling journey</a>: real WebSockets, central-server <a href="#/operational-transformation">Jupiter OT</a>,
an append-only <b>op log + snapshots</b> in SQLite (the <a href="#/database-at-every-stage">S1/S2 schema</a>), and a collab tier of
<b>three stateful nodes</b> with consistent hashing, <b>owner leases, epochs and fenced commits</b> (<a href="#/collab-server-scaling">collab server scaling</a>).
Then you break it. Numbers measured on a laptop while building it:</p>
${c.stats([
  { label: 'SQLite fenced commit (UPDATE + INSERT, WAL)', value: '0.2–0.5 ms', tone: 'good' },
  { label: 'loadgen: 12 clients, +20 ms each way', value: '61 ops/s · p99 45 ms', tone: 'good' },
  { label: 'owner killed → editing again', value: '≈ 4.5 s', tone: 'warn' },
  { label: 'acked ops lost across kills & pauses', value: '0', tone: 'good' },
  { label: 'zombie writes after a 8 s pause', value: '0 rows', tone: 'good' },
  { label: 'npm dependencies', value: '0' },
])}
<p class="small muted">The 4.5 s is the lease TTL (5 s, minus time already elapsed). That is the price of "exactly one owner": a crashed owner's
docs are unavailable until its lease runs out. Production picks 10 s (see <a href="#/collab-server-scaling">module 7</a>); clients hide
it by buffering keystrokes locally.</p>

<h2>Start it (one command)</h2>
${c.tabs([
  {
    label: 'Run the server',
    html: `${c.code(
      `# from the repo root — Node 22.5+ (uses node:sqlite), no npm install
node server/index.js --reset        # wipe + seed server/data/docs.db, listen on :7171

# then open
http://localhost:7171/#/live-system-lab                          # this page, connected
http://localhost:7171/server/editor.html?doc=doc-welcome&user=alice   # editor (open 2-3 tabs)
http://localhost:7171/server/dashboard.html                      # nodes, ring, leases, op log, SQL

# knobs
node server/index.js --nodes 5 --lease-ttl 3000 --snap-every 20 --port 7272`,
      { lang: 'bash', title: 'start mini-Docs' }
    )}`,
  },
  {
    label: 'Tests & load',
    html: c.code(
      `node --test server/test/          # 13 tests: TP1 fuzz, compose, idempotent retry, fencing, zombie, failover
node server/loadgen.js --clients 30 --docs 5 --cps 5 --duration 20 --latency 40
#   t= 10s  acked   1480  (148/s)  ack p50 83.0 p95 86.0 p99 88.0 ms  reconnects 0
#   ✓ doc-…: rev 301, replay(snapshot@300 + 1 ops) 5e1c…; clients agree: true
#   CONVERGED ✓ (all clients == SQLite replay)       ← exit code 0
# kill a node from the dashboard while it runs: reconnects > 0, still CONVERGED`,
      { lang: 'bash', title: 'tests and load generator' }
    ),
  },
  {
    label: 'What is inside',
    html: c.table(
      ['File', 'What it is', 'Course concept'],
      [
        ['<span class="mono">lib/ws.js</span>', 'RFC 6455 WebSocket server by hand (handshake, masking, ping/pong, close codes)', '<a href="#/realtime-sync-presence">real-time sync</a>'],
        ['<span class="mono">lib/ot.js</span>, <span class="mono">lib/ot-client.js</span>', 'retain/insert/delete ops, transform, compose; Jupiter client state machine (shared by browser, bots, tests)', '<a href="#/operational-transformation">OT</a>'],
        ['<span class="mono">cluster.js</span>', '3 collab nodes, hash ring, lease registry, watchdog, invariant checker, chaos', '<a href="#/collab-server-scaling">collab tier</a>'],
        ['<span class="mono">lib/db.js</span>', 'SQLite WAL, fenced commit transaction, replay = snapshot + tail, read-only SQL console', '<a href="#/database-at-every-stage">DB at every stage</a>'],
        ['<span class="mono">editor.html</span>', 'textarea editor, remote cursors, live OT state, latency slider, offline, frames log, S0 mode', 'S0 vs S1'],
        ['<span class="mono">dashboard.html</span>', 'SSE-driven ops view + chaos + bots + SQL', '<a href="#/reliability-observability">observability</a>'],
      ]
    ),
  },
])}
${c.diagram(ARCH, 'One Node process plays the gateway, three collab servers and the database. Everything a learner clicks goes through the same code path a real client uses.')}

<h2>Live connection &amp; control panel</h2>
<p>If the server is running, this panel talks to it (same origin when you opened this page from <span class="mono">:7171</span>,
otherwise <span class="mono">http://localhost:7171</span> with CORS). If not, it drives the <b>in-browser cluster</b> from the next lab, so
every button still does something real.</p>
${c.lab(
  'Mini-Docs control panel',
  'Open editor tabs as different users, start bots, kill or pause the owner of the doc, and watch nodes, leases and the op-log tail update.',
  `<div class="ll-status"><span class="ll-dot" id="ll-dot"></span><b id="ll-mode">checking…</b><span class="ll-src" id="ll-src">simulated</span>
     <span class="small muted" id="ll-meta"></span><span style="flex:1"></span>
     <button class="btn btn-sm" id="ll-connect">🔌 Connect to localhost:7171</button></div>
   <div class="ll-box" id="ll-offbox">Server not detected — the panel below is driving the <b>in-browser cluster</b> (lab 2). To go live run
     <span class="mono">node server/index.js</span> and press <b>Connect</b>, or open <span class="mono">http://localhost:7171/#/live-system-lab</span>.</div>
   <div class="ll-btns">
     <button class="btn btn-sm" data-ll="ed:alice">📝 Editor as alice</button>
     <button class="btn btn-sm" data-ll="ed:bob">📝 Editor as bob</button>
     <button class="btn btn-sm" data-ll="ed:carol">👀 carol (viewer on doc-design)</button>
     <button class="btn btn-sm" data-ll="dash">🛰️ Dashboard</button>
   </div>
   <div class="ll-btns">
     <button class="btn btn-sm btn-primary" data-ll="bots">🤖 Start 3 typing bots</button>
     <button class="btn btn-sm" data-ll="bots-stop">Stop bots</button>
     <button class="btn btn-sm btn-danger" data-ll="kill">💥 Kill the owner</button>
     <button class="btn btn-sm btn-danger" data-ll="pause">⏸ Pause owner 8 s</button>
     <button class="btn btn-sm btn-good" data-ll="restore">🧯 Restore all</button>
     <span class="small muted">doc: <b class="mono" id="ll-doc">doc-lab</b></span>
   </div>
   <div class="ll-nodes" id="ll-live-nodes"></div>
   <div class="ll-split">
     <div><div class="small muted">op-log tail (newest first) — rows as they are INSERTed into <span class="mono">doc_operations</span></div>
       <div class="ll-tbl"><table><thead><tr><th>doc</th><th>rev</th><th>client · seq</th><th>op</th><th>node@epoch</th></tr></thead><tbody id="ll-live-tail"></tbody></table></div></div>
     <div><div class="small muted">events</div><div id="ll-live-log"></div></div>
   </div>`
)}

<h2>Three editors, one owner (in-browser cluster)</h2>
<p>This lab always runs in your browser: three Jupiter clients (alice, bob, carol), each with its own network latency, talking
to a simulated collab tier of three nodes and a fenced op log — the same algorithm as the server. Type in any pane.
Every edit is an op with <span class="mono">(clientId, seq)</span>; the owner orders it, transforms it, commits it, acks it and
broadcasts it.</p>
${c.lab(
  'Collaborative editing with latency, kills and zombies',
  'Type in two panes at once. Raise bob’s latency to 1500 ms and watch his state go to AwaitingWithBuffer. Kill the owner and keep typing. Pause the owner while bots type to create a zombie that gets fenced.',
  `<div class="ll-btns">
     <button class="btn btn-sm btn-primary" id="ll-type">🤖 Bots type</button>
     <button class="btn btn-sm btn-danger" id="ll-kill">💥 Kill owner</button>
     <button class="btn btn-sm btn-danger" id="ll-pause">⏸ Pause owner 7 s</button>
     <button class="btn btn-sm" id="ll-revive">♻️ Revive dead</button>
     <button class="btn btn-sm" id="ll-drop">📭 Drop 30% acks: off</button>
     <button class="btn btn-sm btn-ghost" id="ll-reset">↺ Reset</button>
     <span style="flex:1"></span><span class="ll-conv" id="ll-conv">…</span>
   </div>
   <div class="ll-nodes" id="ll-nodes"></div>
   <div class="ll-panes" id="ll-panes">${CLIENTS.map(
     (k, i) => `<div class="ll-pane" id="ll-pane-${i}">
       <h4><span style="color:${k.color}">●</span>${k.name}<span class="ll-st" id="ll-st-${i}">…</span><span style="flex:1"></span><span class="small mono" id="ll-rev-${i}">rev 0</span></h4>
       <textarea id="ll-ta-${i}" spellcheck="false" aria-label="${k.name}'s editor"></textarea>
       <div class="ll-kv" id="ll-kv-${i}"></div>
       <div class="ll-kv" id="ll-con-${i}"></div>
       <div class="ll-ctl"><label>latency <input type="range" id="ll-lat-${i}" min="0" max="2000" step="50" value="${[30, 250, 80][i]}" /> <span class="control-val" id="ll-latv-${i}">${[30, 250, 80][i]} ms</span></label>
       <label><input type="checkbox" id="ll-off-${i}" /> offline</label></div>
     </div>`
   ).join('')}</div>
   <div class="ll-split">
     <div><div class="small muted"><span class="mono">doc_operations</span> (newest first) · <span class="mono" id="ll-docrow"></span></div>
       <div class="ll-tbl"><table><thead><tr><th>rev</th><th>client · seq</th><th>op</th><th>node@epoch</th><th>xf</th></tr></thead><tbody id="ll-oplog"></tbody></table></div></div>
     <div><div class="small muted">events</div><div id="ll-log"></div></div>
   </div>
   ${c.stats([
     { label: 'ops committed', value: '0', id: 'll-s-ops' },
     { label: 'transforms on server', value: '0', id: 'll-s-xf' },
     { label: 'client retries', value: '0', id: 'll-s-retry' },
     { label: 'dedupes (same seq)', value: '0', id: 'll-s-dedupe' },
     { label: 'fenced writes', value: '0', id: 'll-s-fenced', tone: 'warn' },
   ])}`
)}

<h2>Look inside the database</h2>
<p>The truth is the op log, not anyone’s memory. Run the same read-only queries the dashboard offers. Live, they hit a second SQLite
connection opened with <span class="mono">readOnly: true</span> (only <span class="mono">SELECT / WITH / EXPLAIN</span> pass). Offline, presets are
answered from the in-browser cluster’s tables.</p>
${c.lab(
  'Read-only SQL console',
  'Pick a preset and run it. Try the gap check after killing an owner (it must return 0 rows), and compare head_rev − snapshot_rev (the open cost).',
  `<div class="ll-btns"><select id="ll-preset">${SQLP.map((p, i) => `<option value="${i}">${c.esc(p.name)}</option>`).join('')}</select>
     <button class="btn btn-sm btn-primary" id="ll-run">▶ Run</button><span class="ll-src" id="ll-sql-src">simulated</span><span class="small muted" id="ll-sql-msg"></span></div>
   <textarea class="ll-sql" id="ll-sql" spellcheck="false">${c.esc(SQLP[0].sql)}</textarea>
   <div class="ll-tbl" style="max-height:260px;margin-top:.4rem"><table id="ll-sql-out"></table></div>`
)}
${MORE_SECTIONS()}`;
  }

  function MORE_SECTIONS() {
    const sqlc = (s) => `<span class="mono small">${c.esc(s)}</span>`;
    return `
<h2>Guided experiments</h2>
<p>Each row is one experiment on the real server (the in-browser lab supports the starred ones too). <b>Do</b> it, <b>watch</b> the named
place, and check the <b>query</b> in the SQL console — the database is the referee.</p>
${c.table(
  ['#', 'Do', 'Watch', 'What it proves', 'Query'],
  [
    ['1 ★', 'Open the editor as alice and bob, type in both at once', 'frames log: <span class="mono">↑ op</span>, <span class="mono">↓ ack</span>, <span class="mono">↓ op</span>; the “converged ✓” pill', 'one owner gives every op a gap-free <span class="mono">rev</span>; clients transform remote ops against their pending one', sqlc("SELECT rev, client_id, client_seq, op FROM doc_operations WHERE doc_id='doc-welcome' ORDER BY rev DESC LIMIT 10")],
    ['2 ★', 'Set bob’s latency to 1500 ms, type fast in both', 'bob: AwaitingWithBuffer; the server’s <span class="mono">xf</span> column (ops transformed)', 'local echo is 0 ms at any latency; keystrokes during a round trip compose into ONE op', sqlc('SELECT client_id, COUNT(*) ops, MAX(client_seq) FROM doc_operations GROUP BY client_id')],
    ['3 ★', '“Go offline” in one tab, type a paragraph, go online', '<span class="mono">opened {mode:"resync", ops:[…]}</span> in frames', 'resync from your last rev, rebase the buffer, resend with the same seq', sqlc('Gap check preset → 0 rows')],
    ['4 ★', 'Kill the owner of the doc while typing', 'events: <span class="mono">wait … expires in 4.1 s</span> → <span class="mono">lease … epoch 2</span> → <span class="mono">resynced</span>', 'memory is disposable; the op log is the truth; cost = lease TTL of unavailability', sqlc('SELECT id, head_rev, snapshot_rev, owner_epoch FROM documents')],
    ['5 ★', 'Pause the owner 8 s while bots type', '<span class="mono">[fenced] … REJECTED … owner_epoch is 2, mine is 1</span>', 'a lease alone is not enough: the epoch checked inside the write makes a zombie harmless', sqlc("SELECT node, epoch FROM doc_owners")],
    ['6 ★', 'Drop 30 % of acks', 'editor: retries climb; events: <span class="mono">[dedupe]</span>', 'at-least-once delivery + <span class="mono">UNIQUE(doc_id, client_id, client_seq)</span> = exactly-once effect', sqlc('Ops per client preset: max_seq = ops (no duplicates)')],
    ['7', 'Dashboard: DB write latency 300 ms', 'commit p99, editor “last ack RTT”', 'acks are slow, typing is not: durability sits on the ack path only', sqlc('EXPLAIN QUERY PLAN … (open path uses the PK)')],
    ['8', 'Editor → “S0: Save button”, edit in 2 tabs, save both', '<span class="mono">[s0] … SILENTLY OVERWRITTEN</span>', 'Stage 0 last-writer-wins loses work; the optimistic lock only turns it into a 409', sqlc('SELECT id, version, updated_by FROM s0_documents')],
    ['9', 'Open doc-design as carol', 'textarea read-only; forged ops get <span class="mono">error forbidden</span>', 'ACL is checked on every op on the server, not only in the UI', sqlc("SELECT * FROM doc_acl WHERE doc_id='doc-design'")],
    ['10', '<span class="mono">loadgen.js</span> + kill a node mid-run', 'reconnects &gt; 0, exit code 0', 'convergence under failure, verified against the replay', sqlc('Open cost preset')],
  ]
)}
<p>The kill-owner timeline (experiment 4), as it happens on the server:</p>
${c.diagram(FAILOVER, 'Unavailability = remaining lease TTL. Durability = every acked op was committed before the ack. Correctness = epoch fencing + idempotent (clientId, seq).')}
${c.steps([
  { title: 'Client → owner: op', html: '<span class="mono">{t:"op", doc, rev: 41, op: [{r:12},{i:"x"},{r:30}], clientId: "bob-k2", seq: 7}</span> — rev is the last server revision the client has seen.' },
  { title: 'Owner: validate, ACL, dedupe', html: 'op length must equal text length at rev 41; role must be editor; <span class="mono">(bob-k2, 7)</span> seen before ⇒ re-ack the original rev, no new row.' },
  { title: 'Owner: transform', html: 'against every op committed after rev 41 (from memory, op log as fallback) — the <span class="mono">xf</span> column counts them.' },
  { title: 'Fenced commit (one SQLite transaction)', html: '<span class="mono">UPDATE documents SET head_rev = 43 WHERE id = ? AND head_rev = 42 AND owner_epoch = 2</span> then <span class="mono">INSERT INTO doc_operations …</span>. 0 rows updated ⇒ not owner anymore ⇒ drop the doc.' },
  { title: 'Ack, then broadcast', html: 'ack <span class="mono">{rev: 43, seq: 7}</span> only after the commit; broadcast <span class="mono">{t:"op", rev: 43, …}</span> to the other sessions; snapshot every 100 ops.' },
])}

<h2>Real vs simulated (and how it maps to S1 → S2)</h2>
${c.table(
  ['Piece', 'In mini-Docs', 'In production (S2+)', 'Stage'],
  [
    ['WebSocket transport', 'real (hand-written RFC 6455 on <span class="mono">node:http</span>)', 'L7 LB / edge gateways terminating millions of sockets', 'S1'],
    ['OT engine', 'real Jupiter OT on plain text', 'rich-text tree OT, same client state machine', 'S1'],
    ['Op log + snapshots', 'real SQLite tables, WAL, <span class="mono">synchronous=FULL</span>', 'Postgres (S2) → Bigtable row per op <span class="mono">doc_id#rev</span> (S3)', 'S1–S3'],
    ['Collab nodes', 'simulated: 3 objects in one process, each with its own memory & inbox', 'separate pods, 8+ at S2', 'S2'],
    ['Consistent hashing', 'real ring, 64 vnodes per node', 'same (plus gateway routing tables)', 'S2'],
    ['Owner lease', 'in-memory registry (TTL 5 s) mirrored to <span class="mono">doc_owners</span>', 'Redis <span class="mono">SET NX PX</span> / etcd lease, TTL 10 s', 'S2'],
    ['Fencing token', 'real: <span class="mono">owner_epoch</span> checked in the commit <span class="mono">UPDATE</span>', 'same idea, in Spanner/Postgres or a conditional write', 'S2'],
    ['Network latency / offline', 'simulated per browser tab (order-preserving delay queues)', 'real networks, BrowserChannel fallback', '—'],
    ['Auth', 'none — the user is a URL parameter; ACL is real', 'OAuth + Zanzibar checks', 'S3'],
  ]
)}
${c.callout('key', 'What to say in an interview', 'Separate the three properties and name the mechanism for each: <b>ordering</b> (single owner assigns revs), <b>durability</b> (ack after the fenced commit), <b>no split-brain damage</b> (epoch checked inside the write). Leases give you liveness; fencing gives you safety.')}

<h2>Interview: defend your failover design</h2>
${c.dialogue(
  [
    { who: 'i', text: 'Your collab node owning a hot doc dies mid-sentence for 40 editors. Walk me through the next ten seconds.' },
    { who: 'c', text: 'Sockets drop, clients reconnect with backoff and jitter to the gateway, sending their last revision. The gateway sees a valid lease held by a dead node, so it answers “wait”. Clients keep typing locally; edits compose into one buffered op each. When the lease expires — TTL 5 s in my lab, 10 s in production — the next healthy node on the ring acquires it with epoch + 1, bumps <span class="mono">owner_epoch</span> in the documents row, loads snapshot + tail, and every client resyncs from its own rev and resends its pending op with the same seq.' },
    { who: 'i', text: 'Why wait for the TTL? Health checks would tell you in one second that it is dead.' },
    { who: 'bad', text: 'Right, we can reassign immediately when the health check fails.' },
    { who: 'c', text: 'A failed health check means “I can’t reach it”, not “it is dead”. If it is only partitioned or in a GC pause, it still thinks it owns the doc. Reassigning early creates two owners. I can shorten the TTL, but I can’t skip it — unless the node is confirmed dead, for example by the orchestrator saying the pod is gone.' },
    { who: 'i', text: 'Fine — but even after the TTL, the old one can wake up and write. Then what?' },
    { who: 'c', text: 'That’s exactly experiment 5. The commit is <span class="mono">UPDATE documents SET head_rev = :rev WHERE id = :doc AND head_rev = :rev - 1 AND owner_epoch = :epoch</span> in the same transaction as the op insert. The zombie carries epoch 1, the row says 2, zero rows match, nothing is written, and the zombie drops the doc. The lease gives liveness; the epoch gives safety.' },
    { who: 'note', text: 'Strong answers separate “who should own it” (lease, eventually consistent) from “whose write is accepted” (fencing check in the storage layer, strongly consistent).' },
    { who: 'i', text: 'Client sent an op, the owner committed it and crashed before the ack. The client resends to the new owner. Duplicate?' },
    { who: 'c', text: 'No. Each op carries <span class="mono">(clientId, seq)</span> and there is a <span class="mono">UNIQUE(doc_id, client_id, client_seq)</span>. On resync the client also sees its own op in the missed ops and treats it as the ack. If the resend still arrives, the new owner dedupes from its warm map or the unique key and re-acks the original rev. In the lab the dashboard shows that as a <span class="mono">[dedupe]</span> event.' },
    { who: 'i', text: 'Forty clients reconnecting at once, times every doc on that node — how do you not melt the next node?' },
    { who: 'c', text: 'Exponential backoff with full jitter on the client; the new owner loads the doc once and serves all 40; resync sends only the missed tail, not the doc; and snapshots every N ops cap the tail. At S4 the gateways keep the sockets and only the compute owner moves, so clients don’t reconnect at all.' },
    { who: 'good', text: 'Covers liveness (TTL), safety (fencing), idempotency (clientId, seq), and the thundering herd — each with a mechanism and a number.' },
  ],
  'Failover deep dive (what this lab lets you demonstrate)'
)}

<h2>Failure scenarios you can reproduce</h2>
${c.scenario({
  title: 'Zombie owner after a stop-the-world pause',
  severity: 'critical',
  context: 'collab-2 owns doc-design (epoch 1). A 8 s GC pause (or VM freeze) stops it; it can’t renew its 5 s lease. Ops from clients sit in its socket buffers.',
  symptoms: ['Lease expires; collab-1 acquires it with epoch 2 and clients move', 'collab-2 wakes up, still holds the doc in memory and processes its queued ops', 'Without fencing: two different op histories for the same revs — diverged clients, corrupt doc'],
  rootCause: 'Ownership is decided by a lease (a timeout), but the old owner has no way to know its lease expired while it was frozen. Clocks and pauses make “I still own it” a belief, not a fact.',
  impact: 'Split brain: duplicate revision numbers, lost or double-applied edits, invariant checker reports diverged ✗. Silent data corruption is the worst kind.',
  solutions: [
    {
      name: 'Fencing token checked by storage (what mini-Docs does)',
      how: 'Every commit carries the epoch; the UPDATE only matches if <span class="mono">owner_epoch</span> is still ours. 0 rows ⇒ drop the doc and close its sessions with 4003.',
      code: { lang: 'sql', title: 'fenced commit (one transaction)', code: `BEGIN;
UPDATE documents SET head_rev = :rev, updated_at = :now
 WHERE id = :doc AND head_rev = :rev - 1 AND owner_epoch = :epoch;   -- changes() = 0 ⇒ ROLLBACK, not owner
INSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op, created_at)
VALUES (:doc, :rev, :author, :client, :seq, :op, :now);
COMMIT;` },
      pros: ['Correct regardless of clocks or pause length', 'Cheap: one indexed row condition'],
      cons: ['Every write path must carry the token (snapshots too)', 'Needs storage with conditional writes'],
      when: 'Always. This is the non-negotiable part.',
    },
    {
      name: 'Self-fencing: stop serving when the lease might have expired',
      how: 'The owner refuses to commit if now − lastRenew > TTL − safety margin (checked with a monotonic clock).',
      pros: ['Reduces how often fencing rejections happen', 'No storage change'],
      cons: ['A pause can happen right after the check — not sufficient alone'],
      when: 'As a second layer on top of fencing.',
    },
  ],
  takeaway: 'Leases decide who should write; fencing tokens decide whose write counts. You need both.',
})}
${c.scenario({
  title: 'Lost acks turn retries into duplicate text',
  severity: 'high',
  context: 'Mobile client on a flaky link. The owner commits rev 88 and sends the ack; the ack is lost. The client times out and resends the same op.',
  symptoms: ['A word appears twice for everyone', 'Op log has two rows with the same content from the same client', 'Client state stuck in AwaitingConfirm, then a burst of retries'],
  rootCause: 'At-least-once delivery without an idempotency key: the server can’t tell a retry from a new op.',
  impact: 'Visible corruption for all collaborators; users lose trust in the editor quickly.',
  solutions: [
    {
      name: '(clientId, seq) + unique key + re-ack',
      how: 'Client numbers its ops; retries reuse the seq. Owner keeps a warm map of recent (clientId, seq) → rev; storage has <span class="mono">UNIQUE(doc_id, client_id, client_seq)</span> as the backstop. Duplicate ⇒ re-ack the original rev.',
      code: { lang: 'js', title: 'server/cluster.js (simplified)', code: `const prior = doc.seen.get(clientId + ':' + seq);
if (prior) return session.send({ t: 'ack', rev: prior, seq });       // idempotent retry
try { store.commitOp({ docId, rev, epoch, clientId, seq, op }); }
catch (e) {
  if (/UNIQUE/.test(e.message)) return reAckFromLog(clientId, seq);  // committed by a previous owner
  throw e;
}` },
      pros: ['Exactly-once effect over at-least-once delivery', 'Works across owner failover (key is in the DB)'],
      cons: ['Unique index costs write amplification on the op log'],
      when: 'Any op transport that can retry — i.e. all of them.',
    },
    {
      name: 'Resync instead of blind resend',
      how: 'On reconnect the client asks for ops after its rev; if its own (clientId, seq) is among them, that is the ack.',
      pros: ['No duplicate traffic after failover'],
      cons: ['Only helps on reconnect, not on in-connection ack loss'],
      when: 'Together with the unique key.',
    },
  ],
  takeaway: 'Drop 30 % of acks in the lab: retries go up, the op count does not.',
})}
${c.scenario({
  title: 'Reconnect storm after a collab node dies',
  severity: 'high',
  context: 'One of 8 collab nodes at S2 owns ~2 500 active docs with ~6 000 sockets. It crashes.',
  symptoms: ['6 000 reconnects in the same second', 'Gateway CPU spike, many “wait” replies while the lease is valid', 'Next owner loads hundreds of docs at once; open p99 goes to seconds'],
  rootCause: 'Synchronized retries (same timeout, no jitter) and every doc reloading from storage simultaneously.',
  impact: '5–10 s of edit unavailability becomes 30–60 s, and the overload can cascade to the next node on the ring.',
  solutions: [
    {
      name: 'Backoff with full jitter + server “wait” hints',
      how: 'Clients wait random(0, base·2ⁿ) capped at 5 s; the gateway returns <span class="mono">{t:"wait", ms}</span> with the remaining lease time so clients don’t hammer.',
      code: { lang: 'js', title: 'server/editor.js', code: `backoff = Math.min(5000, backoff ? backoff * 2 : 250);
const wait = backoff / 2 + Math.random() * (backoff / 2);   // jitter
reconnectTimer = setTimeout(connect, wait);` },
      pros: ['Spreads load over seconds', 'Trivial to implement'],
      cons: ['Adds up to a few hundred ms to recovery'],
      when: 'Always.',
    },
    {
      name: 'Bounded tail: snapshot every N ops',
      how: 'Open cost = snapshot + (head_rev − snapshot_rev) ops; snapshotting every 100 ops (and when idle) caps each reload.',
      pros: ['Fast, predictable reload'],
      cons: ['Snapshot writes (fenced too) and storage'],
      when: 'Always; tune N by doc size.',
    },
    {
      name: 'Split connections from compute (S4)',
      how: 'Edge gateways keep sockets; only the doc’s compute owner moves, so clients see a short pause, not a reconnect.',
      pros: ['No reconnect storm at all'],
      cons: ['Another tier, another hop'],
      when: 'Millions of sockets (S4+).',
    },
  ],
  takeaway: 'Failover cost is TTL + reload; jitter and snapshots keep it at TTL.',
})}
${c.scenario({
  title: 'Stage 0 autosave clobbers a colleague’s edits',
  severity: 'medium',
  context: 'Before real-time collab: the editor PUTs the whole document every 5 s. Two people edit the same doc.',
  symptoms: ['Edits vanish without an error', 'Version history shows the doc jumping back and forth', 'With an optimistic lock: “someone else edited, reload” and you lose your local changes'],
  rootCause: 'Whole-document writes with last-writer-wins; the unit of change is the document, not the edit.',
  impact: 'Silent data loss — the reason Stage 1 exists.',
  solutions: [
    {
      name: 'Optimistic locking (version check)',
      how: '<span class="mono">UPDATE s0_documents SET content=?, version=version+1 WHERE id=? AND version=?</span> → 409 on conflict.',
      pros: ['No silent loss'],
      cons: ['Still not collaboration: someone must redo their work'],
      when: 'Forms, settings, single-writer documents.',
    },
    {
      name: 'Send operations, not documents (S1)',
      how: 'Ops ordered by one owner and transformed — what the rest of this page runs.',
      pros: ['Everybody’s edits survive', 'Bytes per save drop from the whole doc to one op (~120 B)'],
      cons: ['Stateful servers, OT complexity'],
      when: 'Any co-editing product.',
    },
  ],
  takeaway: 'Flip the editor to “S0: Save button” and save in two tabs — the dashboard logs exactly whose edits were overwritten.',
})}

<h2>Hard follow-up questions</h2>
${c.details('Your lease TTL is 5 s. Why not 500 ms, so failover is instant?', `<p>The TTL must be longer than the worst <i>normal</i> pause plus renewal jitter: GC pauses (100–500 ms on big heaps), a slow registry round-trip, a noisy neighbour. With 500 ms you get false failovers — each one is a reconnect wave and a doc reload. Pick TTL ≈ 3–5 × the renewal interval and above p99.9 pause time; then make failover <i>cheap</i> (snapshots, jitter, buffered typing) rather than fast. Fencing makes a too-short TTL safe, but not cheap.</p>`)}
${c.details('Could you drop the lease entirely and rely only on the epoch check?', `<p>Correctness yes, availability no. Without a lease two nodes can both believe they own the doc; each commit by one bumps nothing the other sees until its write fails, so they keep fencing each other and clients bounce. The lease makes “exactly one owner” the common case; the epoch handles the rare overlap. Bumping the epoch on acquire (<span class="mono">UPDATE documents SET owner_epoch = :e WHERE owner_epoch &lt; :e</span>) is what invalidates the old owner.</p>`)}
${c.details('Where exactly does the server transform, and why can’t it just apply ops in arrival order?', `<p>The client op says “made against rev 41”. If the head is 43, applying it raw puts the insert at the wrong offset. The owner transforms it against ops 42 and 43 (from memory; the op log is the fallback after a restart). The lab shows that as the <span class="mono">xf</span> column. The client does the mirror image: incoming ops are transformed against its outstanding and buffered ops. Both sides use the same tie-break so they converge (TP1).</p>`)}
${c.details('How do you know two clients really converged, not just “look the same”?', `<p>An invariant checker. Every 2 s each client sends <span class="mono">{t:"check", rev, sum}</span> — a checksum of its <i>confirmed</i> text at rev. The server rebuilds the text at that rev from snapshot + op log and compares. It also periodically compares the owner’s in-memory text to the replay. In production you sample this (e.g. 1 % of docs) and alert on any mismatch, because a divergence bug is silent otherwise.</p>`)}
${c.details('SQLite is single-writer. What breaks first if this had S2 traffic (30 K op msgs/s)?', `<p>One fenced commit is ~0.3 ms with <span class="mono">synchronous=FULL</span>, so one writer tops out around a few thousand ops/s — fsync-bound, not CPU. S2 uses Postgres with group commit and batches ops per doc (commit several ops in one transaction, ack them together). Past ~30 K/s and 110 GB/day the op log moves to a wide-column store keyed <span class="mono">doc_id#rev</span> (S3), and the fencing check becomes a conditional mutation on the doc’s metadata row.</p>`)}
${c.details('A revived node comes back. Should it take its docs back from the ring?', `<p>No — leases are sticky. Moving a doc costs a reconnect for every editor and a reload. The ring only places <i>unowned</i> docs; a revived node fills up as new docs open or as an explicit rebalancer drains hot nodes gradually (hand-off: stop accepting, flush, release lease, new owner acquires with epoch + 1).</p>`)}
${c.details('Presence (cursors) also flows through the owner. Why is it not in the op log?', `<p>Cursor moves are 5–10× more frequent than edits and worthless a second later. The editor throttles them to ≤ 10/s, the owner coalesces per session every 100 ms and broadcasts only the latest; nothing is stored. Each client transforms remote cursors through every op it applies so they stay attached to the right character.</p>`)}

<h2>Quiz</h2>
${c.quiz([
  { q: 'You kill the owner of a doc. Why do clients wait ~5 s before editing is accepted again?', options: ['The database is restarting', 'The old owner’s lease is still valid until its TTL expires; nobody may take the doc earlier', 'Clients back off for exactly 5 s', 'Snapshots take 5 s to load'], answer: 1, explain: 'A dead and a partitioned node look the same from outside, so the registry waits for the lease to expire before granting epoch + 1.' },
  { q: 'A paused owner wakes up and tries to commit with epoch 1, while documents.owner_epoch = 2. What happens?', options: ['The op is appended after the new owner’s ops', 'The UPDATE … AND owner_epoch = 1 matches 0 rows, the transaction rolls back and the node drops the doc', 'SQLite raises a deadlock', 'The client receives two acks'], answer: 1, explain: 'That is fencing: the storage layer rejects writes from stale owners.' },
  { q: 'Acks are dropped 30 % of the time. Why doesn’t the op log grow duplicate rows?', options: ['WebSockets never lose messages', 'The client resends with the same (clientId, seq); the owner (or the UNIQUE key) dedupes and re-acks the original rev', 'The server ignores retries after 1 s', 'OT removes duplicates'], answer: 1, explain: 'At-least-once delivery + an idempotency key = exactly-once effect.' },
  { q: 'Bob has 1500 ms latency and types 10 characters during one round trip. How many ops does he send?', options: ['10', '2: the outstanding op, then one buffer composed from the other 9', '1', '0 until he stops typing'], answer: 1, explain: 'Jupiter allows one op in flight; later keystrokes compose into the buffer, sent when the ack arrives.' },
  { q: 'Which query must always return 0 rows if the commit path is correct?', options: ['SELECT * FROM doc_snapshots', 'The gap check: rev <> previous rev + 1 per doc', 'SELECT * FROM doc_acl WHERE role = "viewer"', 'PRAGMA table_info(doc_operations)'], answer: 1, explain: 'One owner + fenced UPDATE on head_rev = rev − 1 guarantees a gap-free sequence.' },
  { q: 'What is the cost of opening a doc in this design?', options: ['Replaying the whole op log from rev 1', 'Latest snapshot + (head_rev − snapshot_rev) tail ops', 'One row read', 'Asking every collab node'], answer: 1, explain: 'Snapshots bound the tail; the “open cost” preset shows tail_ops per doc.' },
  { q: 'In Stage 0 mode two tabs save the same document. What does the server do without the optimistic lock?', options: ['Merges both edits', 'Rejects the second save', 'The later save overwrites the earlier one silently (last writer wins)', 'Creates a conflict copy'], answer: 2, explain: 'Whole-document PUTs can only overwrite; the dashboard logs it as SILENTLY OVERWRITTEN.' },
])}
${c.takeaways([
  'Run it: <span class="mono">node server/index.js --reset</span>, two editor tabs, the dashboard, and this page — every claim in the course becomes something you can watch.',
  '<b>Ordering</b> comes from one owner per doc assigning revs; <b>durability</b> from acking only after the commit; <b>safety</b> from the epoch fencing check inside that commit.',
  'A lease buys liveness, not safety. A paused owner wakes up believing it still owns the doc — only the storage-side epoch check stops it.',
  'Retries are normal: <span class="mono">(clientId, seq)</span> + a unique key turn at-least-once delivery into an exactly-once effect.',
  'Failover cost ≈ remaining lease TTL + one reload of snapshot + tail; jitter and snapshots stop it from becoming a storm.',
  'Trust the database, not memory: the invariant checker and the gap check query are how you prove convergence.',
])}`;
  }

  /* ════════════════════════════════════════════════════════════════════════════════════════════════
     Wiring
     ════════════════════════════════════════════════════════════════════════════════════════════════ */
  function opShort(op) {
    const parts = op.map((x) => (isR(x) ? 'r' + x : isI(x) ? 'i' + JSON.stringify(x.length > 18 ? x.slice(0, 18) + '…' : x) : 'd' + -x));
    return parts.join(' ');
  }
  function wireShort(json) {
    try {
      const op = JSON.parse(json).map((x) => ('r' in x ? x.r : 'i' in x ? x.i : -x.d));
      return opShort(op);
    } catch (e) {
      return String(json).slice(0, 60);
    }
  }
  const WORDS = ['lease', 'epoch', 'fence', 'op', 'rev', 'ack', 'snapshot', 'replay', 'owner', 'retry', 'seq', 'quorum', 'shard', 'cursor', 'buffer'];

  function wire(root, ctx) {
    const $ = (q) => root.querySelector(q);
    const $$ = (q) => [...root.querySelectorAll(q)];
    let dead = false;
    ctx.onCleanup(() => (dead = true));
    const later = (fn, ms) => setTimeout(() => !dead && fn(), Math.max(0, ms));
    const esc = c.esc;
    const simLog = sim.logger($('#ll-log'), { max: 140 });
    const panelLog = sim.logger($('#ll-live-log'), { max: 140 });
    const setStat = (id, v) => {
      const el = $('#' + id + ' .stat-value');
      if (el) el.textContent = v;
    };
    const flash = (el) => {
      if (!el) return;
      el.classList.remove('ll-flash');
      void el.offsetWidth;
      el.classList.add('ll-flash');
    };
    let live = null; // {base} when connected to a real server

    /* ─────────────────────────── lab 2: in-browser cluster ─────────────────────────── */
    let cluster, clients, botsOn = false, lastRev = 0, lastTail = 0;
    function evlog(html, kind) {
      simLog.log(html, kind);
      if (!live) panelLog.log(html, kind);
    }
    function setTA(i, text, op) {
      const ta = $('#ll-ta-' + i);
      if (ta.value === text) return;
      if (document.activeElement === ta && op) {
        const s = xfCursor(ta.selectionStart, op);
        const e = xfCursor(ta.selectionEnd, op);
        ta.value = text;
        ta.setSelectionRange(s, e);
      } else ta.value = text;
    }
    function build() {
      simLog.clear();
      if (!live) panelLog.clear();
      lastRev = 0;
      lastTail = 0;
      cluster = makeCluster({ log: evlog, timeout: later, flash: (what) => flash(what === 'fenced' ? $('#ll-s-fenced') : $('#ll-nodes')) });
      clients = CLIENTS.map((k, i) =>
        makeClient(cluster, { ...k, latency: +$('#ll-lat-' + i).value }, {
          changed: () => {},
          reset: (cl) => setTA(i, cl.text, null),
          remote: (cl, op) => setTA(i, cl.text, op),
          log: evlog,
        })
      );
      cluster.S.clients.push(...clients);
      clients.forEach((cl, i) => ($('#ll-off-' + i).checked = false));
      evlog(`cluster up: collab-1, collab-2, collab-3 · lease TTL ${TTL / 1000} s · snapshot every 25 ops · doc <b>doc-lab</b> hashes to ${PREF.join(' → ')}`, 'info');
    }
    function localEdit(i, op) {
      const cl = clients[i];
      cl.local(op);
      setTA(i, cl.text, op);
    }
    CLIENTS.forEach((k, i) => {
      const ta = $('#ll-ta-' + i);
      ta.addEventListener('input', () => {
        const cl = clients[i];
        if (!cl.loaded) {
          ta.value = cl.text;
          return;
        }
        if (ta.value === cl.text) return;
        cl.local(diff(cl.text, ta.value));
      });
      const lat = $('#ll-lat-' + i);
      lat.addEventListener('input', () => {
        clients[i].latency = +lat.value;
        $('#ll-latv-' + i).textContent = lat.value + ' ms';
      });
      $('#ll-off-' + i).addEventListener('change', (e) => {
        clients[i].goOffline(e.target.checked);
        evlog(e.target.checked ? `✈️ ${k.name} went offline — keeps typing locally, ops compose into the buffer` : `📶 ${k.name} back online → reconnect + resync from rev ${clients[i].rev}`, e.target.checked ? 'warn' : 'info');
      });
    });
    function botStep() {
      const ready = clients.map((cl, i) => [cl, i]).filter(([cl]) => cl.loaded);
      if (!ready.length) return;
      const [cl, i] = ready[(Math.random() * ready.length) | 0];
      const t = cl.text;
      let pos = (Math.random() * (t.length + 1)) | 0;
      while (pos > 0 && pos < t.length && t[pos - 1] !== ' ' && t[pos - 1] !== '\n') pos--;
      if (Math.random() < 0.15 && t.length > 60) {
        const len = Math.min(4, t.length - pos);
        if (len > 0) return localEdit(i, diff(t, t.slice(0, pos) + t.slice(pos + len)));
      }
      const w = WORDS[(Math.random() * WORDS.length) | 0] + ' ';
      localEdit(i, diff(t, t.slice(0, pos) + w + t.slice(pos)));
    }
    function setBots(on) {
      botsOn = on;
      $('#ll-type').textContent = on ? '⏹ Stop bots' : '🤖 Bots type';
    }

    $('#ll-type').addEventListener('click', () => setBots(!botsOn));
    $('#ll-kill').addEventListener('click', () => cluster.kill());
    $('#ll-pause').addEventListener('click', () => cluster.pause(7));
    $('#ll-revive').addEventListener('click', () => cluster.revive());
    $('#ll-drop').addEventListener('click', () => {
      cluster.S.dropAcks = cluster.S.dropAcks ? 0 : 0.3;
      $('#ll-drop').textContent = '📭 Drop 30% acks: ' + (cluster.S.dropAcks ? 'ON' : 'off');
      evlog(cluster.S.dropAcks ? '📭 chaos: 30 % of acks will be dropped — watch retries and dedupes' : '📭 acks no longer dropped', 'warn');
    });
    $('#ll-reset').addEventListener('click', () => {
      setBots(false);
      $('#ll-drop').textContent = '📭 Drop 30% acks: off';
      build();
    });

    function nodeCards(S) {
      const lease = cluster.owner();
      return S.nodes
        .map((n) => {
          const own = lease && lease.node === n.name && n.held;
          const cls = n.status === 'dead' ? 'dead' : n.status === 'paused' ? 'paused' : own ? 'owner' : 'up';
          const ses = [...S.sessions.values()].filter((s) => s.node === n.name).length;
          const tag = n.status === 'dead' ? '💀 dead' : n.status === 'paused' ? `⏸ paused ${Math.max(0, (n.pausedUntil - performance.now()) / 1000).toFixed(1)} s` : own ? `👑 owner · epoch ${n.held.epoch}` : '✓ up';
          const held = n.held ? `holds doc-lab @ rev ${n.held.rev} (epoch ${n.held.epoch})` : 'holds nothing';
          let bar = '';
          if (S.lease && S.lease.node === n.name) {
            const f = cluster.leaseLeft() / TTL;
            bar = `<div class="small muted">lease ${(cluster.leaseLeft() / 1000).toFixed(1)} s left</div><div class="ll-bar${f < 0.4 ? ' low' : ''}"><i style="width:${(f * 100).toFixed(0)}%"></i></div>`;
          }
          return `<div class="ll-node ${cls}"><span class="ll-tag">${tag}</span><b>${n.name}</b><div class="small">${held}</div><div class="small muted">${ses} session(s)${n.inbox.length ? ` · <b>${n.inbox.length} queued op(s)</b>` : ''}</div>${bar}</div>`;
        })
        .join('');
    }
    function renderSim() {
      const S = cluster.S;
      $('#ll-nodes').innerHTML = nodeCards(S);
      clients.forEach((cl, i) => {
        const st = $('#ll-st-' + i);
        st.textContent = cl.state;
        st.className = 'll-st ' + cl.state;
        $('#ll-rev-' + i).textContent = 'rev ' + cl.rev;
        $('#ll-kv-' + i).innerHTML = `seq <b>${cl.seq}</b> · outstanding <b>${cl.outstanding ? 'seq ' + cl.outstanding.seq + (cl.outstanding.sends > 1 ? ' ×' + cl.outstanding.sends : '') : '—'}</b> · buffer <b>${cl.buffer ? esc(opShort(cl.buffer)) : '—'}</b>`;
        $('#ll-con-' + i).innerHTML = `${esc(cl.status)} · sent ${cl.stats.sent} · acked ${cl.stats.acked} · retries ${cl.stats.retries}`;
      });
      const rows = S.db.log.slice(-14).reverse();
      $('#ll-oplog').innerHTML = rows
        .map((r) => `<tr class="${r.rev > lastRev && lastRev ? 'll-new' : ''}"><td>${r.rev}</td><td>${esc(r.client)} · ${r.seq}</td><td title="${esc(wireOp(r.op))}">${esc(opShort(r.op))}</td><td>${r.node}@${r.epoch}</td><td>${r.xf || 0}</td></tr>`)
        .join('');
      lastRev = S.db.head;
      $('#ll-docrow').textContent = `documents: head_rev=${S.db.head} snapshot_rev=${S.db.snap} owner_epoch=${S.db.epoch}`;
      setStat('ll-s-ops', S.stats.ops);
      setStat('ll-s-xf', S.stats.transforms);
      setStat('ll-s-retry', S.stats.retries);
      setStat('ll-s-dedupe', S.stats.dedupes);
      setStat('ll-s-fenced', S.stats.fenced);
      const conv = $('#ll-conv');
      const r = cluster.replay();
      const allSync = clients.every((cl) => cl.connected && cl.state === 'Synchronized' && cl.rev === r.rev && cl.text === r.text);
      if (allSync) {
        conv.textContent = `✓ converged · rev ${r.rev} · ${checksum(r.text)}`;
        conv.style.color = '#86efac';
      } else {
        const off = clients.filter((cl) => !cl.connected).map((cl) => cl.name);
        conv.textContent = off.length ? `… ${off.join(', ')} not connected` : '… syncing';
        conv.style.color = '#fde68a';
      }
      if (!live) {
        $('#ll-live-nodes').innerHTML = nodeCards(S);
        const fresh = S.db.log.slice(-8).reverse();
        $('#ll-live-tail').innerHTML = fresh
          .map((row) => `<tr class="${row.rev > lastTail && lastTail ? 'll-new' : ''}"><td>doc-lab</td><td>${row.rev}</td><td>${esc(row.client)} · ${row.seq}</td><td>${esc(opShort(row.op))}</td><td>${row.node}@${row.epoch}</td></tr>`)
          .join('');
        lastTail = S.db.head;
      }
    }

    /* ─────────────────────────── lab 3: SQL console ─────────────────────────── */
    const preset = $('#ll-preset');
    const sqlTa = $('#ll-sql');
    preset.addEventListener('change', () => (sqlTa.value = SQLP[+preset.value].sql));
    function renderTable(columns, rows) {
      const fmt = (v) => (v === null || v === undefined ? '<span class="muted">NULL</span>' : esc(String(v).length > 90 ? String(v).slice(0, 90) + '…' : String(v)));
      $('#ll-sql-out').innerHTML = `<thead><tr>${columns.map((k) => `<th>${esc(k)}</th>`).join('')}</tr></thead><tbody>${rows
        .map((r) => `<tr>${columns.map((k) => `<td>${fmt(r[k])}</td>`).join('')}</tr>`)
        .join('') || `<tr><td colspan="${columns.length || 1}" class="muted">0 rows</td></tr>`}</tbody>`;
    }
    function simQuery(idx) {
      const S = cluster.S;
      const nowMs = Date.now();
      const log = S.db.log.filter((r) => r.client !== 'seed' || r.rev === 1);
      const iso = (t) => new Date(t).toISOString().slice(11, 23);
      switch (idx) {
        case 0:
          return log.slice(-20).reverse().map((r) => ({ doc_id: 'doc-lab', rev: r.rev, client_id: r.client, client_seq: r.seq, op: wireOp(r.op), created_at: iso(r.t) }));
        case 1:
          return [{ id: 'doc-lab', title: 'Lab doc', head_rev: S.db.head, snapshot_rev: S.db.snap, owner_epoch: S.db.epoch, updated_at: iso(log[log.length - 1].t) }];
        case 2:
          return S.lease ? [{ doc_id: 'doc-lab', node: S.lease.node, epoch: S.lease.epoch, lease_ms_left: Math.round(cluster.leaseLeft()), acquired_at: '—' }] : [];
        case 3:
          return [{ id: 'doc-lab', head_rev: S.db.head, snapshot_rev: S.db.snap, tail_ops: S.db.head - S.db.snap, snapshots: S.db.snapshots.length }];
        case 4: {
          const m = new Map();
          for (const r of log) {
            const g = m.get(r.client) || { doc_id: 'doc-lab', client_id: r.client, ops: 0, first_rev: r.rev, last_rev: r.rev, max_seq: 0 };
            g.ops++;
            g.last_rev = r.rev;
            g.max_seq = Math.max(g.max_seq, r.seq);
            m.set(r.client, g);
          }
          return [...m.values()].sort((a, b) => b.ops - a.ops);
        }
        case 5: {
          // the sim trims old rows from memory, so check only the contiguous window it still holds
          const win = log.length > 1 && log[1].rev !== 2 ? log.slice(1) : log;
          const out = [];
          for (let k = 1; k < win.length; k++) if (win[k].rev !== win[k - 1].rev + 1) out.push({ doc_id: 'doc-lab', rev: win[k].rev, prev: win[k - 1].rev });
          return out;
        }
        default:
          return S.db.snapshots.slice().reverse().map((s) => ({ doc_id: 'doc-lab', rev: s.rev, bytes: s.bytes, created_at: iso(nowMs) }));
      }
    }
    async function runSql() {
      const msg = $('#ll-sql-msg');
      const idx = +preset.value;
      if (live) {
        try {
          const t0 = performance.now();
          const res = await fetch(live.base + '/api/sql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: sqlTa.value }) });
          const j = await res.json();
          if (dead) return;
          if (!res.ok) {
            msg.textContent = '✗ ' + (j.message || j.error || res.status);
            $('#ll-sql-out').innerHTML = '';
            return;
          }
          renderTable(j.columns, j.rows);
          msg.textContent = `${j.rows.length} row(s) · ${j.ms} ms in SQLite · ${(performance.now() - t0).toFixed(0)} ms round trip${j.truncated ? ' · truncated' : ''}`;
        } catch (e) {
          msg.textContent = '✗ server unreachable: ' + e.message;
        }
        return;
      }
      const rows = simQuery(idx);
      const cols = rows.length ? Object.keys(rows[0]) : ['(no rows)'];
      renderTable(cols, rows);
      const custom = sqlTa.value.trim() !== SQLP[idx].sql;
      msg.textContent = `${rows.length} row(s) from the in-browser cluster${custom ? ' · custom SQL needs the real server — answered the selected preset' : ''}`;
    }
    $('#ll-run').addEventListener('click', runSql);

    /* ─────────────────────────── lab 1: live connection ─────────────────────────── */
    const LS = 'gdocsacad.liveServer';
    const sameOrigin = location.port === '7171';
    const base = sameOrigin ? '' : 'http://localhost:7171';
    const DOC = 'doc-welcome';
    let evSeq = 0, liveTail = 0, polling = false;
    function setMode() {
      $('#ll-dot').className = 'll-dot ' + (live ? 'on' : 'off');
      $('#ll-mode').textContent = live ? 'Connected to mini-Docs' : 'In-browser cluster (simulated)';
      for (const id of ['#ll-src', '#ll-sql-src']) {
        $(id).textContent = live ? 'live · SQLite' : 'simulated';
        $(id).classList.toggle('live', !!live);
      }
      $('#ll-offbox').style.display = live ? 'none' : '';
      $('#ll-connect').textContent = live ? '⏏ Use in-browser cluster' : '🔌 Connect to localhost:7171';
      $('#ll-doc').textContent = live ? DOC : 'doc-lab';
      $('[data-ll="bots"]').textContent = live ? '🤖 Start 3 typing bots' : '🤖 Start bots (lab 2)';
    }
    async function probe(quiet) {
      const ac = new AbortController();
      const to = setTimeout(() => ac.abort(), 1500);
      try {
        const res = await fetch(base + '/api/status', { signal: ac.signal, cache: 'no-store' });
        const j = await res.json();
        if (dead) return false;
        if (!j || !j.nodes) throw new Error('not a mini-Docs server');
        live = { base };
        localStorage.setItem(LS, '1');
        panelLog.clear();
        panelLog.log(`🔌 connected to mini-Docs at <span class="mono">${esc(base || location.origin)}</span> · ${j.nodes.length} collab nodes · lease TTL ${j.config.leaseTtlMs / 1000} s · snapshot every ${j.config.snapEvery} ops`, 'ok');
        evSeq = 0;
        setMode();
        pollLive();
        return true;
      } catch (e) {
        if (quiet) localStorage.removeItem(LS);
        if (!quiet) panelLog.log(`🔌 no server at <span class="mono">${esc(base || location.origin)}</span> (${esc(e.name === 'AbortError' ? 'timeout' : e.message)}). Start it with <span class="mono">node server/index.js</span>. Using the in-browser cluster.`, 'warn');
        setMode();
        return false;
      } finally {
        clearTimeout(to);
      }
    }
    $('#ll-connect').addEventListener('click', () => {
      if (live) {
        live = null;
        localStorage.removeItem(LS);
        panelLog.clear();
        panelLog.log('⏏ switched to the in-browser cluster', 'info');
        setMode();
      } else probe(false);
    });
    async function api(method, path, body) {
      const res = await fetch(live.base + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.message || j.error || 'HTTP ' + res.status);
      return j;
    }
    function liveNodeCards(st) {
      const ttl = st.config.leaseTtlMs;
      return st.nodes
        .map((n) => {
          const mine = st.owners.filter((o) => o.node === n.name && o.valid);
          const ownsMain = mine.find((o) => o.doc === DOC);
          const cls = n.status === 'dead' ? 'dead' : n.status === 'paused' ? 'paused' : ownsMain ? 'owner' : 'up';
          const tag = n.status === 'dead' ? '💀 dead' : n.status === 'paused' ? `⏸ paused ${(n.pausedForMs / 1000).toFixed(1)} s` : n.suspect ? '⚠ suspect' : ownsMain ? `👑 owns ${DOC} · epoch ${ownsMain.epoch}` : '✓ up';
          const docs = n.docs.length ? n.docs.map((d) => `${esc(d.id)}@${d.rev} e${d.epoch} (${d.sessions})`).join(', ') : 'no docs loaded';
          const bars = mine
            .map((o) => {
              const f = Math.max(0, Math.min(1, o.remainingMs / ttl));
              return `<div class="small muted">lease ${esc(o.doc)} · ${(o.remainingMs / 1000).toFixed(1)} s</div><div class="ll-bar${f < 0.4 ? ' low' : ''}"><i style="width:${(f * 100).toFixed(0)}%"></i></div>`;
            })
            .join('');
          return `<div class="ll-node ${cls}"><span class="ll-tag">${tag}</span><b>${n.name}</b><div class="small">${docs}</div><div class="small muted">${n.sessions} session(s) · ${n.opsPerSec} ops/s · ring ${n.ringShare}%</div>${bars}</div>`;
        })
        .join('');
    }
    async function pollLive() {
      if (!live || polling || dead) return;
      polling = true;
      try {
        const [st, tail, evs] = await Promise.all([api('GET', '/api/status'), api('GET', '/api/oplog?limit=8'), api('GET', '/api/events?since=' + evSeq)]);
        if (dead || !live) return;
        $('#ll-live-nodes').innerHTML = liveNodeCards(st);
        $('#ll-meta').textContent = `uptime ${st.uptimeSec}s · ${st.sessions} sessions · ${st.opsPerSec} ops/s · ${st.bots} bots · ${st.docs} docs`;
        $('#ll-live-tail').innerHTML = tail.rows
          .map((r) => `<tr class="${r.seq > liveTail && liveTail ? 'll-new' : ''}"><td>${esc(r.doc)}</td><td>${r.rev}</td><td>${esc(r.client_id)} · ${r.client_seq}</td><td title="${esc(r.op)}">${esc(wireShort(r.op))}</td><td>${esc(r.node)}@${r.epoch}</td></tr>`)
          .join('');
        if (tail.rows.length) liveTail = tail.rows[0].seq;
        const kindMap = { chaos: 'err', fenced: 'err', err: 'err', lease: 'ok', load: 'info', dedupe: 'dim', snapshot: 'info', s0: 'warn', wait: 'warn' };
        for (const e of evs.events) {
          evSeq = Math.max(evSeq, e.seq);
          panelLog.log(`<span class="muted">${new Date(e.ts).toLocaleTimeString()}</span> [${esc(e.kind)}] ${esc(e.text)}`, kindMap[e.kind] || 'info');
        }
      } catch (e) {
        if (live) {
          panelLog.log('🔌 lost the server (' + esc(e.message) + ') → back to the in-browser cluster', 'err');
          live = null;
          setMode();
        }
      } finally {
        polling = false;
      }
    }
    function hint(what) {
      panelLog.log(`ℹ️ ${what} needs the real server: run <span class="mono">node server/index.js</span> and press <b>Connect</b>. Meanwhile the three panes in the next lab are three editors on the in-browser cluster.`, 'info');
      $('#ll-panes').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    $$('[data-ll]').forEach((b) =>
      b.addEventListener('click', async () => {
        const a = b.dataset.ll;
        if (a.startsWith('ed:') || a === 'dash') {
          const user = a.slice(3);
          if (!live) return hint(a === 'dash' ? 'The dashboard' : 'A real editor tab');
          const url = a === 'dash' ? '/server/dashboard.html' : `/server/editor.html?doc=${user === 'carol' ? 'doc-design' : DOC}&user=${user}`;
          window.open((live.base || location.origin) + url, '_blank');
          return;
        }
        if (!live) {
          if (a === 'bots') setBots(true);
          else if (a === 'bots-stop') setBots(false);
          else if (a === 'kill') cluster.kill();
          else if (a === 'pause') cluster.pause(8);
          else if (a === 'restore') {
            cluster.restore();
            setBots(false);
            $('#ll-drop').textContent = '📭 Drop 30% acks: off';
            evlog('🧯 restored: paused nodes woke up, dead nodes restarted, ack drops off, bots stopped', 'ok');
          }
          return;
        }
        try {
          let r;
          if (a === 'bots') r = await api('POST', '/api/bots', { doc: DOC, count: 3, cps: 4, latencyMs: 60 });
          else if (a === 'bots-stop') r = await api('DELETE', '/api/bots');
          else if (a === 'kill') r = await api('POST', '/api/chaos/kill', { doc: DOC });
          else if (a === 'pause') r = await api('POST', '/api/chaos/pause', { doc: DOC, seconds: 8 });
          else if (a === 'restore') {
            await api('DELETE', '/api/bots');
            r = await api('POST', '/api/chaos/restore');
          }
          if (r && r.ok === false) panelLog.log('⚠ ' + esc(r.message || 'refused'), 'warn');
          pollLive();
        } catch (e) {
          panelLog.log('✗ ' + esc(e.message), 'err');
        }
      })
    );

    /* ─────────────────────────── loops ─────────────────────────── */
    build();
    setMode();
    let botAcc = 0;
    ctx.interval(() => {
      cluster.tick();
      if (botsOn && (botAcc = (botAcc + 1) % 3) === 0) botStep();
    }, 100);
    ctx.interval(renderSim, 250);
    ctx.interval(pollLive, 1000);
    renderSim();
    runSql();
    if (sameOrigin || localStorage.getItem(LS)) probe(true);
    else panelLog.log('🧪 driving the <b>in-browser cluster</b>. Start <span class="mono">node server/index.js</span> and press <b>Connect</b> to drive the real one.', 'info');
  }
})();
