#!/usr/bin/env node
'use strict';
/*
 * Load generator: N real WebSocket clients (same Jupiter OT client as the browser) typing into M docs.
 * Reports ops/s, ack latency p50/p95/p99, reconnects, then checks convergence:
 *   1. every client's confirmed text at the final revision is identical, and
 *   2. equals the server's SQLite replay (snapshot + op-log tail) via GET /api/docs/:id/verify.
 * Exit code 0 = converged, 1 = divergence or errors.
 *
 *   node server/loadgen.js --clients 20 --docs 4 --cps 5 --duration 20 --latency 30
 */
const OT = require('./lib/ot');
const OTClient = require('./lib/ot-client');

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .join(' ')
    .split(/--/)
    .filter(Boolean)
    .map((s) => {
      const [k, ...v] = s.trim().split(/[ =]/);
      return [k, v.join(' ') || 'true'];
    })
);
const TARGET = (args.target || 'http://localhost:7171').replace(/\/$/, '');
const DOCS = Number(args.docs || 3);
const CLIENTS = Number(args.clients || 12);
const CPS = Number(args.cps || 4);
const DURATION = Number(args.duration || 15) * 1000;
const LATENCY = Number(args.latency || 0);
const WS_URL = TARGET.replace(/^http/, 'ws') + '/ws';

if (typeof WebSocket !== 'function') {
  console.error('needs Node ≥ 22 (global WebSocket)');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lat = [];
let opened = 0;
let reconnects = 0;
let errors = 0;
const WORDS = 'the quick brown fox jumps over lazy dogs while servers order every single keystroke'.split(' ');

class LoadClient {
  constructor(i, doc) {
    this.i = i;
    this.doc = doc;
    this.user = `load${i}`;
    this.stopped = false;
    this.client = new OTClient({
      doc,
      clientId: `${this.user}-${process.pid}`,
      ackTimeoutMs: Math.max(2000, LATENCY * 2 + 1500),
      send: (m) => this.send(m),
      onAck: (ms) => lat.push(ms),
    });
  }
  send(m) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return false;
    const s = JSON.stringify(m);
    if (LATENCY) setTimeout(() => ws.readyState === 1 && ws.send(s), LATENCY);
    else ws.send(s);
    return true;
  }
  connect() {
    const ws = new WebSocket(WS_URL);
    this.ws = ws;
    ws.onopen = () => {
      const open = { t: 'open', doc: this.doc, user: this.user, clientId: this.client.clientId };
      if (this.client.rev > 0) Object.assign(open, { rev: this.client.rev, reconnect: true });
      ws.send(JSON.stringify(open));
    };
    ws.onmessage = (e) => {
      const go = () => this.onMessage(JSON.parse(e.data));
      if (LATENCY) setTimeout(go, LATENCY);
      else go();
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (ws !== this.ws) return;
      this.ws = null;
      this.client.disconnected();
      if (this.stopped) return;
      reconnects++;
      setTimeout(() => this.connect(), 200 + Math.random() * 600);
    };
  }
  onMessage(m) {
    if (m.t === 'opened') {
      opened++;
      if (m.mode === 'full') this.client.load(m.text, m.rev);
      else this.client.resync(m.ops);
    } else if (m.t === 'ack' || m.t === 'op') this.client.receive(m);
    else if (m.t === 'error' && m.code !== 'not_ready') errors++;
  }
  type() {
    const c = this.client;
    if (!c.ready || this.stopped) return;
    const len = c.text.length;
    const pos = Math.floor(Math.random() * (len + 1));
    let op;
    if (len > 40 && Math.random() < 0.25) {
      const n = Math.min(1 + Math.floor(Math.random() * 3), len - Math.min(pos, len - 1));
      const at = Math.min(pos, len - n);
      op = OT.normalize([{ r: at }, { d: n }, { r: len - at - n }]);
    } else {
      const w = Math.random() < 0.7 ? WORDS[Math.floor(Math.random() * WORDS.length)][Math.floor(Math.random() * 3)] || 'x' : ' ';
      op = OT.normalize([{ r: pos }, { i: w }, { r: len - pos }]);
    }
    c.applyLocal(op);
  }
}

async function main() {
  const st = await fetch(TARGET + '/api/status').then((r) => r.json()).catch(() => null);
  if (!st) {
    console.error(`cannot reach ${TARGET} — start it with: node server/index.js`);
    process.exit(2);
  }
  const docIds = [];
  for (let d = 0; d < DOCS; d++) {
    const r = await fetch(TARGET + '/api/docs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: `loadgen ${new Date().toISOString().slice(11, 19)} #${d + 1}`, user: 'alice', linkRole: 'editor' }),
    }).then((x) => x.json());
    docIds.push(r.id);
  }
  console.log(`loadgen → ${TARGET}: ${CLIENTS} clients over ${DOCS} docs, ${CPS} edits/s each, ${DURATION / 1000}s, +${LATENCY}ms each way`);
  console.log('docs:', docIds.join(', '));
  const clients = Array.from({ length: CLIENTS }, (_, i) => new LoadClient(i, docIds[i % DOCS]));
  clients.forEach((c) => c.connect());
  const t0 = Date.now();
  const ticker = setInterval(() => {
    for (const c of clients) {
      c.client.tick(Date.now());
      if (Math.random() < CPS / 20) c.type();
    }
  }, 50);
  let lastOps = 0;
  const report = setInterval(() => {
    const acked = clients.reduce((a, c) => a + c.client.stats.acked, 0);
    const s = [...lat].sort((a, b) => a - b);
    const p = (q) => (s.length ? s[Math.min(s.length - 1, Math.floor((q / 100) * s.length))].toFixed(1) : '—');
    console.log(`t=${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s  acked ${String(acked).padStart(6)}  (${acked - lastOps}/s)  ack p50 ${p(50)} p95 ${p(95)} p99 ${p(99)} ms  reconnects ${reconnects}`);
    lastOps = acked;
  }, 1000);
  await sleep(DURATION);
  clearInterval(ticker);
  // drain: wait until every client has nothing outstanding
  const drainUntil = Date.now() + 15000;
  while (Date.now() < drainUntil && clients.some((c) => c.client.pendingCount() > 0 || !c.client.ready)) {
    for (const c of clients) c.client.tick(Date.now());
    await sleep(100);
  }
  await sleep(500 + LATENCY * 2);
  clearInterval(report);

  let ok = true;
  for (const doc of docIds) {
    const v = await fetch(`${TARGET}/api/docs/${doc}/verify`).then((r) => r.json());
    const mine = clients.filter((c) => c.doc === doc);
    const texts = new Set(mine.map((c) => c.client.text));
    const revs = new Set(mine.map((c) => c.client.rev));
    const match = texts.size === 1 && revs.size === 1 && [...texts][0] === v.text && v.ok;
    ok = ok && match;
    console.log(`${match ? '✓' : '✗'} ${doc}: rev ${v.head_rev}, ${v.replay.chars} chars, replay(snapshot@${v.replay.fromSnapshot} + ${v.replay.tailOps} ops) ${v.replay.sum}; clients agree: ${texts.size === 1 && revs.size === 1}${revs.size > 1 ? ' revs ' + [...revs] : ''}`);
  }
  const total = clients.reduce((a, c) => a + c.client.stats.acked, 0);
  const s = [...lat].sort((a, b) => a - b);
  const p = (q) => (s.length ? s[Math.min(s.length - 1, Math.floor((q / 100) * s.length))].toFixed(1) : '—');
  console.log(`\n${total} ops acked in ${(DURATION / 1000).toFixed(0)} s = ${(total / (DURATION / 1000)).toFixed(1)} ops/s · ack p50 ${p(50)} p95 ${p(95)} p99 ${p(99)} ms · retries ${clients.reduce((a, c) => a + c.client.stats.retries, 0)} · reconnects ${reconnects} · errors ${errors}`);
  console.log(ok ? 'CONVERGED ✓ (all clients == SQLite replay)' : 'DIVERGED ✗');
  clients.forEach((c) => {
    c.stopped = true;
    c.ws && c.ws.close();
  });
  await sleep(200);
  process.exit(ok && !errors ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
