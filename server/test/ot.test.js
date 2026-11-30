'use strict';
// node --test server/test/   — OT property tests (TP1, compose) + a Jupiter client/server convergence simulation.
const test = require('node:test');
const assert = require('node:assert/strict');
const OT = require('../lib/ot');
const OTClient = require('../lib/ot-client');

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}
const ALPHA = 'abcxyz \n';
function randText(r, n) {
  let s = '';
  for (let i = 0; i < n; i++) s += ALPHA[Math.floor(r() * ALPHA.length)];
  return s;
}
/** random op on a text of length len: a few retain/insert/delete segments covering the whole text */
function randOp(r, len) {
  const comps = [];
  let left = len;
  while (left > 0) {
    const k = 1 + Math.floor(r() * Math.min(left, 6));
    const x = r();
    if (x < 0.25) comps.push({ i: randText(r, 1 + Math.floor(r() * 4)) });
    if (x < 0.55) comps.push({ r: k });
    else comps.push({ d: k });
    left -= k;
  }
  if (r() < 0.4) comps.push({ i: randText(r, 1 + Math.floor(r() * 3)) });
  return OT.normalize(comps);
}

test('apply / diff / replaceOp basics', () => {
  assert.equal(OT.apply('hello world', [{ r: 6 }, { i: 'big ' }, { r: 5 }]), 'hello big world');
  assert.equal(OT.apply('abc', [{ d: 1 }, { r: 2 }]), 'bc');
  assert.throws(() => OT.apply('abc', [{ r: 2 }]), /base length/);
  const op = OT.diff('the cat sat', 'the black cat sat');
  assert.equal(OT.apply('the cat sat', op), 'the black cat sat');
  assert.deepEqual(OT.normalize([{ r: 1 }, { r: 2 }, { d: 1 }, { i: 'x' }]), [{ r: 3 }, { i: 'x' }, { d: 1 }]);
  assert.throws(() => OT.validate([{ r: 0 }]));
  assert.throws(() => OT.validate([{ r: 1, i: 'x' }]));
  assert.throws(() => OT.validate('nope'));
});

test('TP1: apply(apply(S,a),b\') === apply(apply(S,b),a\') for 3000 random concurrent op pairs', () => {
  const r = rng(42);
  for (let k = 0; k < 3000; k++) {
    const s = randText(r, Math.floor(r() * 30));
    const a = randOp(r, s.length);
    const b = randOp(r, s.length);
    const [a1, b1] = OT.transform(a, b);
    const left = OT.apply(OT.apply(s, a), b1);
    const right = OT.apply(OT.apply(s, b), a1);
    assert.equal(left, right, `diverged for s=${JSON.stringify(s)} a=${JSON.stringify(a)} b=${JSON.stringify(b)}`);
  }
});

test('tie-break: concurrent inserts at the same position — client op (first arg) goes first', () => {
  const [a1, b1] = OT.transform([{ i: 'A' }, { r: 3 }], [{ i: 'B' }, { r: 3 }]);
  assert.equal(OT.apply(OT.apply('xyz', [{ i: 'B' }, { r: 3 }]), a1), 'ABxyz');
  assert.equal(OT.apply(OT.apply('xyz', [{ i: 'A' }, { r: 3 }]), b1), 'ABxyz');
});

test('compose: apply(S, compose(a,b)) === apply(apply(S,a),b) for 3000 random chains', () => {
  const r = rng(7);
  for (let k = 0; k < 3000; k++) {
    const s = randText(r, Math.floor(r() * 30));
    const a = randOp(r, s.length);
    const mid = OT.apply(s, a);
    const b = randOp(r, mid.length);
    assert.equal(OT.apply(s, OT.compose(a, b)), OT.apply(mid, b));
  }
});

test('invert undoes an op; transformCursor follows edits', () => {
  const r = rng(9);
  for (let k = 0; k < 500; k++) {
    const s = randText(r, Math.floor(r() * 20));
    const a = randOp(r, s.length);
    assert.equal(OT.apply(OT.apply(s, a), OT.invert(a, s)), s);
  }
  assert.equal(OT.transformCursor(5, [{ i: 'abc' }, { r: 10 }]), 8);
  assert.equal(OT.transformCursor(5, [{ r: 6 }, { i: 'abc' }, { r: 4 }]), 5);
  assert.equal(OT.transformCursor(5, [{ r: 2 }, { d: 5 }, { r: 3 }]), 2);
  assert.equal(OT.transformCursor(5, [{ r: 5 }, { i: 'x' }, { r: 5 }], true), 6);
  assert.equal(OT.transformCursor(5, [{ r: 5 }, { i: 'x' }, { r: 5 }], false), 5);
});

/** In-memory central server + N Jupiter clients with random per-message delays; must converge. */
test('Jupiter: 4 clients, random delays, dropped acks + retries → all converge to the server text', async () => {
  const r = rng(1234);
  const server = { text: 'shared doc\n', rev: 0, log: [], seen: new Map() };
  const queue = []; // {at, fn}
  let now = 0;
  const later = (ms, fn) => queue.push({ at: now + ms, fn, k: queue.length });
  const clients = [];
  function serverReceive(ci, m) {
    const key = m.clientId + '|' + m.seq;
    if (server.seen.has(key)) return deliver(ci, { t: 'ack', rev: server.seen.get(key), seq: m.seq });
    let op = m.op;
    for (const o of server.log.slice(m.rev)) op = OT.transform(op, o.op)[0];
    server.text = OT.apply(server.text, op);
    server.rev++;
    server.log.push({ op, clientId: m.clientId, seq: m.seq });
    server.seen.set(key, server.rev);
    const rev = server.rev;
    if (r() > 0.15) deliver(ci, { t: 'ack', rev, seq: m.seq }); // 15 % of acks are lost
    clients.forEach((c, j) => j !== ci && deliver(j, { t: 'op', rev, op, clientId: m.clientId, seq: m.seq }));
  }
  const lastIn = [0, 0, 0, 0];
  function deliver(ci, m) {
    const at = Math.max(now + 1 + r() * 40, lastIn[ci] + 0.01); // FIFO per connection
    lastIn[ci] = at;
    queue.push({ at, fn: () => clients[ci].receive(m) });
  }
  const lastOut = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    const c = new OTClient({
      doc: 'd',
      clientId: 'c' + i,
      ackTimeoutMs: 120,
      send: (m) => {
        const at = Math.max(now + 1 + r() * 40, lastOut[i] + 0.01);
        lastOut[i] = at;
        queue.push({ at, fn: () => serverReceive(i, JSON.parse(JSON.stringify(m))) });
        return true;
      },
    });
    c.load(server.text, 0);
    clients.push(c);
  }
  // simulated ack timeout: resend whatever is still outstanding (same seq → server dedupes)
  function retryAll() {
    for (const c of clients) {
      if (!c.outstanding) continue;
      c.outstanding.sentAt = 0;
      c.tick(Date.now());
    }
  }
  for (let step = 0; step < 4000; step++) {
    now += 1;
    if (step < 2500 && r() < 0.08) {
      const c = clients[Math.floor(r() * 4)];
      const len = c.text.length;
      const pos = Math.floor(r() * (len + 1));
      const op = r() < 0.7 || len === 0 ? OT.replaceOp(len, pos, pos, randText(r, 1 + Math.floor(r() * 3))) : OT.replaceOp(len, Math.min(pos, len - 1), Math.min(len, pos + 2), '');
      c.applyLocal(op);
    }
    queue.sort((a, b) => a.at - b.at);
    while (queue.length && queue[0].at <= now) queue.shift().fn();
    if (step % 150 === 0) retryAll();
  }
  // drain: keep retrying until everyone is synchronized
  for (let k = 0; k < 20000 && (queue.length || clients.some((c) => c.state !== 'Synchronized')); k++) {
    now += 1;
    queue.sort((a, b) => a.at - b.at);
    while (queue.length && queue[0].at <= now) queue.shift().fn();
    if (k % 150 === 0) retryAll();
  }
  for (const c of clients) {
    assert.equal(c.state, 'Synchronized');
    assert.equal(c.rev, server.rev);
    assert.equal(c.text, server.text);
    assert.equal(c.serverText, server.text);
  }
  assert.ok(server.rev > 100, 'enough concurrent ops were generated');
  assert.equal(new Set(server.log.map((o) => o.clientId + '|' + o.seq)).size, server.log.length, 'no op committed twice');
});
