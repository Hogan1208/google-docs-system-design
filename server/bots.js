'use strict';
/*
 * Server-side simulated typists. Each bot is a real Jupiter OT client (lib/ot-client.js) connected to the gateway
 * through an in-process "virtual socket" with its own one-way latency — so its ops take exactly the same path as a
 * browser tab's: route → owner node → transform → fenced commit → ack/broadcast. Bots reconnect + resync like browsers.
 */
const OT = require('./lib/ot');
const OTClient = require('./lib/ot-client');

const WORDS = (
  'the owner node assigns each op a revision and writes it to the op log before the ack ' +
  'lease epoch fencing token snapshot compaction presence cursor transform rebase retry idempotent ' +
  'replica shard partition gateway session socket latency throughput durable converge diverge offline'
).split(' ');

class Bot {
  constructor(mgr, { id, doc, cps, latencyMs, user }) {
    this.mgr = mgr;
    this.cluster = mgr.cluster;
    this.id = id;
    this.doc = doc;
    this.user = user;
    this.cps = cps;
    this.latencyMs = latencyMs;
    this.clientId = `${user}-${Math.random().toString(36).slice(2, 7)}`;
    this.cursor = 0;
    this.word = '';
    this.budget = 0;
    this.running = true;
    this.session = null;
    this.reconnects = 0;
    this.lastPresence = -1;
    this.verdict = null;
    this.ackLat = [];
    this.outQ = Promise.resolve();
    this.client = new OTClient({
      doc,
      clientId: this.clientId,
      ackTimeoutMs: 1500,
      send: (m) => this._send(m),
      onRemote: (op) => {
        this.cursor = OT.transformCursor(this.cursor, op, false);
      },
      onAck: (ms) => {
        this.ackLat.push(ms);
        if (this.ackLat.length > 200) this.ackLat.shift();
      },
    });
    this._connect(false);
    this.timer = setInterval(() => this._tick(), 150);
    this.timer.unref();
  }

  _delay() {
    return this.latencyMs * (0.7 + Math.random() * 0.6);
  }

  // order-preserving delayed delivery in each direction
  _later(dir, fn) {
    const now = Date.now();
    const at = Math.max(now + this._delay(), (this[dir] || 0) + 1);
    this[dir] = at;
    setTimeout(fn, at - now).unref();
  }

  _connect(isReconnect) {
    if (!this.running) return;
    const bot = this;
    const transport = {
      kind: 'bot',
      send(m) {
        const copy = JSON.parse(JSON.stringify(m));
        bot._later('inAt', () => bot._onMessage(sess, copy));
      },
      close(code, reason) {
        bot._later('inAt', () => bot._onClose(sess, code, reason));
      },
    };
    const sess = this.cluster.connect(transport);
    this.session = sess;
    const open = { t: 'open', doc: this.doc, user: this.user, clientId: this.clientId };
    if (isReconnect && this.client.ready !== null && this.client.rev > 0) {
      open.rev = this.client.rev;
      open.reconnect = true;
    }
    this._later('outAt', () => this.cluster.receive(sess, open));
  }

  _send(m) {
    const sess = this.session;
    if (!sess || !sess.alive) return false;
    this._later('outAt', () => this.cluster.receive(sess, m));
    return true;
  }

  _onMessage(sess, m) {
    if (sess !== this.session || !this.running) return;
    switch (m.t) {
      case 'opened':
        this.node = m.node;
        this.epoch = m.epoch;
        if (m.mode === 'full') {
          this.client.load(m.text, m.rev);
          this.cursor = this._pickSpot();
        } else this.client.resync(m.ops);
        break;
      case 'ack':
      case 'op':
        this.client.receive(m);
        break;
      case 'verdict':
        this.verdict = m.ok;
        break;
      case 'error':
        if (m.code === 'forbidden') this.stop();
        break;
      default:
    }
  }

  _onClose(sess, code) {
    if (sess !== this.session) return;
    this.cluster.disconnect(sess);
    this.session = null;
    this.client.disconnected();
    if (!this.running) return;
    this.reconnects++;
    const backoff = 250 + Math.random() * 600; // jitter: avoid a thundering herd of reconnects
    setTimeout(() => this._connect(true), backoff).unref();
  }

  _pickSpot() {
    const t = this.client.text;
    const lines = [];
    for (let i = 0; i < t.length; i++) if (t[i] === '\n') lines.push(i);
    if (!lines.length) return t.length;
    return lines[Math.floor(Math.random() * lines.length)];
  }

  _tick() {
    if (!this.running) return;
    const c = this.client;
    c.tick(Date.now());
    if (c.rev === 0 && !c.ready) return;
    if (!this.session || !c.ready) {
      // offline: keep typing locally (ops queue in the buffer) — exactly like a browser that lost its socket
    }
    const len = c.text.length;
    this.cursor = Math.max(0, Math.min(this.cursor, len));
    this.budget += this.cps * 0.15;
    if (this.budget < 1) return this._presence();
    const n = Math.floor(this.budget);
    this.budget -= n;
    const r = Math.random();
    let op;
    if (len > 4000 || (r < 0.08 && this.cursor > 0)) {
      // backspace a few chars (or trim a large doc)
      const k = Math.min(this.cursor, len > 4000 ? 12 : 1 + Math.floor(Math.random() * 4));
      if (k > 0) {
        op = OT.replaceOp(len, this.cursor - k, this.cursor, '');
        this.cursor -= k;
      }
    } else if (r < 0.12) {
      this.cursor = this._pickSpot();
    } else {
      if (!this.word) this.word = WORDS[Math.floor(Math.random() * WORDS.length)] + (Math.random() < 0.1 ? '.\n' : ' ');
      const s = this.word.slice(0, n);
      this.word = this.word.slice(n);
      op = OT.replaceOp(len, this.cursor, this.cursor, s);
      this.cursor += s.length;
    }
    if (op && !OT.isNoop(op)) c.applyLocal(op);
    this._presence();
  }

  _presence() {
    if (this.session && this.client.ready && this.cursor !== this.lastPresence) {
      this.lastPresence = this.cursor;
      this._send({ t: 'presence', pos: this.cursor });
    }
    const now = Date.now();
    if (this.session && this.client.ready && (!this.lastCheck || now - this.lastCheck > 2000)) {
      this.lastCheck = now;
      this._send({ t: 'check', rev: this.client.rev, sum: this.client.serverChecksum() });
    }
  }

  stop() {
    this.running = false;
    clearInterval(this.timer);
    if (this.session) this.session.close(1000, 'bot stopped');
    this.mgr.bots.delete(this.id);
  }

  view() {
    const s = [...this.ackLat].sort((a, b) => a - b);
    return {
      id: this.id,
      user: this.user,
      doc: this.doc,
      cps: this.cps,
      latencyMs: this.latencyMs,
      state: this.client.state,
      rev: this.client.rev,
      node: this.session ? this.node : null,
      connected: !!this.session,
      reconnects: this.reconnects,
      pending: this.client.pendingCount(),
      stats: this.client.stats,
      ackP50: s.length ? Math.round(s[Math.floor(s.length / 2)]) : null,
      verdict: this.verdict,
    };
  }
}

class BotManager {
  constructor(cluster) {
    this.cluster = cluster;
    this.bots = new Map();
    this.seq = 0;
  }
  start({ doc, count = 2, cps = 6, latencyMs = 40 }) {
    const row = this.cluster.store.q.doc.get(String(doc || ''));
    if (!row) throw Object.assign(new Error(`no document ${doc}`), { status: 404, code: 'no_such_doc' });
    count = Math.max(1, Math.min(50, count | 0));
    cps = Math.max(0.5, Math.min(40, Number(cps) || 6));
    latencyMs = Math.max(0, Math.min(3000, Number(latencyMs) || 0));
    const started = [];
    for (let i = 0; i < count; i++) {
      const id = 'bot-' + ++this.seq;
      const user = id;
      this.cluster.store.ensureUser(user);
      // bots get editor access on docs that are not link-editable (so they can type into doc-design too)
      if (this.cluster.store.roleOf(row.id, user) !== 'editor' && this.cluster.store.roleOf(row.id, user) !== 'owner') this.cluster.store.q.insAcl.run(row.id, 'user', user, 'editor');
      this.bots.set(id, new Bot(this, { id, doc: row.id, cps, latencyMs, user }));
      started.push(id);
    }
    this.cluster.event('bot', `🤖 started ${count} bot(s) on ${row.id}: ${cps} chars/s each, ~${latencyMs} ms one-way latency`, { doc: row.id });
    return { started, bots: this.list() };
  }
  stop(doc) {
    let n = 0;
    for (const b of [...this.bots.values()]) {
      if (doc && b.doc !== doc) continue;
      b.stop();
      n++;
    }
    if (n) this.cluster.event('bot', `🤖 stopped ${n} bot(s)${doc ? ' on ' + doc : ''}`);
    return { stopped: n };
  }
  list() {
    return [...this.bots.values()].map((b) => b.view());
  }
}

module.exports = { BotManager, Bot };
