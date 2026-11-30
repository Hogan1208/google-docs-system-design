/*
 * Jupiter-style OT client state machine (the same one Google Docs' central-server OT uses), transport-agnostic.
 * Used by the browser editor (window.OTClient), server-side bots, the load generator and the tests.
 *
 *   Synchronized ──local op──▶ AwaitingConfirm ──local op──▶ AwaitingWithBuffer
 *        ▲                         │ ack                          │ ack: send buffer
 *        └─────────────────────────┘                              └──────▶ AwaitingConfirm
 *
 * At most ONE op is in flight ("outstanding"); later local edits are composed into ONE "buffer" op.
 * Every remote op is transformed against outstanding and buffer before being applied locally.
 * Idempotency: each op carries (clientId, seq). Retries and resends after reconnect reuse the same seq,
 * so the server can de-duplicate and re-ack the original revision.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./ot'));
  else root.OTClient = factory(root.OT);
})(typeof self !== 'undefined' ? self : this, function (OT) {
  'use strict';

  class OTClient {
    /**
     * opts: { doc, clientId, send(msg) → bool, onRemote(op, msg), onChange(), ackTimeoutMs }
     * send() returns false when the transport is down (op stays outstanding and is resent on reconnect).
     */
    constructor(opts) {
      this.doc = opts.doc;
      this.clientId = opts.clientId;
      this.sendFn = opts.send;
      this.onRemote = opts.onRemote || (() => {});
      this.onChange = opts.onChange || (() => {});
      this.onAck = opts.onAck || (() => {});
      this.ackTimeoutMs = opts.ackTimeoutMs || 2000;
      this.state = 'Synchronized';
      this.rev = 0; // last server revision folded into our text
      this.text = ''; // what the user sees = server text + outstanding + buffer
      this.serverText = ''; // confirmed text at this.rev (for the invariant checker)
      this.outstanding = null; // {op, seq, sentAt, sends}
      this.buffer = null; // op
      this.seq = 0;
      this.stash = new Map(); // rev → message that arrived early (a gap = our ack was lost)
      this.ready = false;
      this.stats = { sent: 0, acked: 0, remote: 0, retries: 0, dupAcks: 0, transforms: 0 };
    }

    /** Full load (first open): server sent the document text at rev. */
    load(text, rev) {
      this.text = text;
      this.serverText = text;
      this.rev = rev;
      this.outstanding = null;
      this.buffer = null;
      this.stash.clear();
      this.state = 'Synchronized';
      this.ready = true;
      this.onChange();
    }

    /** The user edited the document locally (already visible on screen: local echo). */
    applyLocal(op) {
      if (OT.isNoop(op)) return;
      this.text = OT.apply(this.text, op);
      if (this.state === 'Synchronized') {
        this._sendNew(op);
        this.state = 'AwaitingConfirm';
      } else if (this.state === 'AwaitingConfirm') {
        this.buffer = op;
        this.state = 'AwaitingWithBuffer';
      } else {
        this.buffer = OT.compose(this.buffer, op);
      }
      this.onChange();
    }

    _sendNew(op) {
      this.seq++;
      this.outstanding = { op, seq: this.seq, sentAt: 0, firstSentAt: Date.now(), sends: 0 };
      this._send();
    }

    _send() {
      const o = this.outstanding;
      if (!o || !this.ready) return;
      o.sentAt = Date.now();
      o.sends++;
      if (o.sends > 1) this.stats.retries++;
      else this.stats.sent++;
      this.sendFn({ t: 'op', doc: this.doc, rev: this.rev, op: o.op, clientId: this.clientId, seq: o.seq });
    }

    /** Call periodically: resend the outstanding op if its ack is overdue (lost ack / lost op). */
    tick(now) {
      const o = this.outstanding;
      if (o && this.ready && now - o.sentAt > this.ackTimeoutMs) this._send();
    }

    /** Messages from the server: {t:'ack', rev, seq} or {t:'op', rev, op, clientId, seq}. Delivered in any order. */
    receive(m) {
      if (m.rev <= this.rev) {
        if (m.t === 'ack') this.stats.dupAcks++;
        return; // already have it (duplicate ack or resent op)
      }
      if (m.rev > this.rev + 1) {
        this.stash.set(m.rev, m); // gap: wait for the missing revision (usually our own lost ack → retry fills it)
        if (this.outstanding) this.outstanding.sentAt = Math.min(this.outstanding.sentAt, Date.now() - this.ackTimeoutMs + 300);
        return;
      }
      this._process(m);
      while (this.stash.has(this.rev + 1)) {
        const next = this.stash.get(this.rev + 1);
        this.stash.delete(this.rev + 1);
        this._process(next);
      }
      for (const r of this.stash.keys()) if (r <= this.rev) this.stash.delete(r);
      this.onChange();
    }

    _process(m) {
      const own = this.outstanding && (m.t === 'ack' || m.clientId === this.clientId) && m.seq === this.outstanding.seq;
      if (m.t === 'ack' || (m.clientId === this.clientId && m.t === 'op')) {
        if (!own) {
          // an op of ours we no longer track (should not happen) — fold it in as remote to stay correct
          if (m.t === 'op') return this._remote(m);
          return;
        }
        const o = this.outstanding;
        this.serverText = OT.apply(this.serverText, o.op);
        this.rev = m.rev;
        this.stats.acked++;
        this.onAck(Date.now() - o.firstSentAt, m, o);
        this.outstanding = null;
        if (this.state === 'AwaitingWithBuffer') {
          const b = this.buffer;
          this.buffer = null;
          this._sendNew(b);
          this.state = 'AwaitingConfirm';
        } else this.state = 'Synchronized';
        return;
      }
      this._remote(m);
    }

    _remote(m) {
      let op = m.op;
      this.serverText = OT.apply(this.serverText, op);
      if (this.outstanding) {
        const [o1, op1] = OT.transform(this.outstanding.op, op);
        this.outstanding.op = o1;
        op = op1;
        this.stats.transforms++;
      }
      if (this.buffer) {
        const [b1, op2] = OT.transform(this.buffer, op);
        this.buffer = b1;
        op = op2;
        this.stats.transforms++;
      }
      this.text = OT.apply(this.text, op);
      this.rev = m.rev;
      this.stats.remote++;
      this.onRemote(op, m);
    }

    /** Transport went away: stop sending until resync(). Local edits keep working (offline queue). */
    disconnected() {
      this.ready = false;
      this.onChange();
    }

    /**
     * Reconnected and re-opened at our last known rev: server sent every op after it ({rev, op, clientId, seq}).
     * Our own op may be among them (it committed but the ack was lost) → treated as the ack. Then resend what is pending.
     */
    resync(ops) {
      this.ready = true;
      for (const m of ops) this.receive({ t: 'op', ...m });
      if (this.outstanding) this._send();
      this.onChange();
    }

    pendingCount() {
      return (this.outstanding ? 1 : 0) + (this.buffer ? 1 : 0);
    }
    serverChecksum() {
      return OT.checksum(this.serverText);
    }
  }

  return OTClient;
});
