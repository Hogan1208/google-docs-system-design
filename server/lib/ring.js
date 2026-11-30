'use strict';
/*
 * Consistent-hash ring with virtual nodes + an owner-lease registry with monotonic epochs.
 *
 * Ring: each collab node gets `vnodes` points on a 32-bit circle (hash of "collab-2#17"); a doc goes to the first point
 * clockwise from hash(doc_id) whose node passes the filter (alive & healthy). Adding/removing a node moves only ~1/N docs.
 *
 * LeaseRegistry: simulates Redis `SET doc:owner:{doc} "collab-2|epoch=7" NX PX 5000` / an etcd lease.
 *   acquire  — only if there is no unexpired lease; epoch = previous epoch + 1 (never reused, survives expiry)
 *   renew    — only by the current holder with the same epoch
 * The epoch is the FENCING TOKEN: the DB rejects writes carrying an older epoch (see db.js commitOp).
 */

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  // final avalanche (murmur3 fmix32) so similar keys spread around the ring
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

class HashRing {
  constructor(vnodes = 64) {
    this.vnodes = vnodes;
    this.points = []; // sorted [{h, node}]
    this.nodes = new Set();
  }
  add(node) {
    if (this.nodes.has(node)) return;
    this.nodes.add(node);
    for (let v = 0; v < this.vnodes; v++) this.points.push({ h: fnv1a(`${node}#${v}`), node });
    this.points.sort((a, b) => a.h - b.h);
  }
  remove(node) {
    this.nodes.delete(node);
    this.points = this.points.filter((p) => p.node !== node);
  }
  /** First node clockwise from hash(key) that passes `ok(node)`; also returns how many points were skipped. */
  lookup(key, ok = () => true) {
    if (!this.points.length) return null;
    const h = fnv1a(key);
    let lo = 0;
    let hi = this.points.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.points[mid].h < h) lo = mid + 1;
      else hi = mid;
    }
    const tried = new Set();
    for (let k = 0; k < this.points.length; k++) {
      const p = this.points[(lo + k) % this.points.length];
      if (tried.has(p.node)) continue;
      tried.add(p.node);
      if (ok(p.node)) return { node: p.node, hash: h, preferred: k === 0 || tried.size === 1, skipped: [...tried].slice(0, -1) };
      if (tried.size === this.nodes.size) break;
    }
    return null;
  }
  /** Preference list (the order failover would walk) for a key. */
  preference(key) {
    const out = [];
    const h = fnv1a(key);
    const start = this.points.findIndex((p) => p.h >= h);
    for (let k = 0; k < this.points.length && out.length < this.nodes.size; k++) {
      const p = this.points[((start < 0 ? 0 : start) + k) % this.points.length];
      if (!out.includes(p.node)) out.push(p.node);
    }
    return out;
  }
  /** Share of the 32-bit circle owned by each node (for the dashboard ring). */
  shares() {
    const share = {};
    const P = this.points;
    for (let i = 0; i < P.length; i++) {
      const prev = i === 0 ? P[P.length - 1].h - 2 ** 32 : P[i - 1].h;
      share[P[i].node] = (share[P[i].node] || 0) + (P[i].h - prev) / 2 ** 32;
    }
    return share;
  }
}

class LeaseRegistry {
  constructor({ ttlMs = 5000, now = Date.now } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.leases = new Map(); // doc → {node, epoch, expiresAt, acquiredAt}
    this.epochs = new Map(); // doc → highest epoch ever granted
  }
  get(doc) {
    const l = this.leases.get(doc);
    if (!l) return null;
    return { ...l, valid: l.expiresAt > this.now(), remainingMs: Math.max(0, l.expiresAt - this.now()) };
  }
  /** SET NX PX: succeeds only when no unexpired lease exists. Returns the lease or null. */
  acquire(doc, node, minEpoch = 0) {
    const cur = this.leases.get(doc);
    if (cur && cur.expiresAt > this.now()) return null;
    const epoch = Math.max(this.epochs.get(doc) || 0, minEpoch) + 1;
    this.epochs.set(doc, epoch);
    const l = { node, epoch, expiresAt: this.now() + this.ttlMs, acquiredAt: this.now(), previous: cur ? { node: cur.node, epoch: cur.epoch } : null };
    this.leases.set(doc, l);
    return { ...l };
  }
  /** Only the holder with the same epoch may extend (a Lua compare-and-pexpire in Redis). */
  renew(doc, node, epoch) {
    const l = this.leases.get(doc);
    if (!l || l.node !== node || l.epoch !== epoch || l.expiresAt <= this.now()) return false;
    l.expiresAt = this.now() + this.ttlMs;
    return true;
  }
  release(doc, node, epoch) {
    const l = this.leases.get(doc);
    if (l && l.node === node && l.epoch === epoch) {
      this.leases.delete(doc);
      return true;
    }
    return false;
  }
  all() {
    return [...this.leases.entries()].map(([doc, l]) => ({ doc, node: l.node, epoch: l.epoch, remainingMs: Math.max(0, l.expiresAt - this.now()), valid: l.expiresAt > this.now() }));
  }
}

module.exports = { HashRing, LeaseRegistry, fnv1a };
