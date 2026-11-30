(function () {
  const { c, sim } = CA;

  /* ------------------------------------------------------------------ */
  /* Styles (scoped)                                                     */
  /* ------------------------------------------------------------------ */
  const STYLE = `<style>
    .m-api-data-model .ad-seq-wrap { display: grid; grid-template-columns: 1.4fr 1fr; gap: 12px; align-items: start; }
    @media (max-width: 1000px) { .m-api-data-model .ad-seq-wrap { grid-template-columns: 1fr; } }
    .m-api-data-model .ad-svgbox { height: 470px; overflow-y: auto; background: #070b16; border: 1px solid var(--border); border-radius: 8px; }
    .m-api-data-model .ad-svgbox svg { width: 100%; display: block; }
    .m-api-data-model .ad-chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; }
    .m-api-data-model .ad-chips .btn.sel { outline: 2px solid var(--accent); background: #1e3a8a; }
    .m-api-data-model .ad-json { font-family: var(--mono); font-size: 0.76em; background: #050913; border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; white-space: pre-wrap; word-break: break-word; max-height: 190px; overflow: auto; color: #cbd5e1; margin: 6px 0; }
    .m-api-data-model .ad-json .k { color: #93c5fd; } .m-api-data-model .ad-json .s { color: #86efac; } .m-api-data-model .ad-json .n { color: #fbbf24; }
    .m-api-data-model .ad-note { font-size: 0.86em; padding: 8px 10px; border-left: 3px solid var(--accent); background: var(--bg2); border-radius: 6px; margin: 6px 0; }
    .m-api-data-model .ad-states { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
    .m-api-data-model .ad-st { background: var(--bg2); border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; font-size: 0.76em; }
    .m-api-data-model .ad-st h5 { margin: 0 0 4px; font-size: 1em; }
    .m-api-data-model .ad-st .doc { font-family: var(--mono); color: #e2e8f0; background: #050913; padding: 2px 4px; border-radius: 4px; display: inline-block; margin: 2px 0; }
    .m-api-data-model .ad-st.flash { border-color: var(--warn); }
    .m-api-data-model .ad-step-title { font-weight: 700; margin: 4px 0; }
    .m-api-data-model .ad-kind { font-family: var(--mono); font-size: 0.75em; padding: 1px 6px; border-radius: 4px; margin-right: 6px; }
    .m-api-data-model .ad-editor { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    @media (max-width: 1000px) { .m-api-data-model .ad-editor { grid-template-columns: 1fr; } }
    .m-api-data-model #ad-ta { width: 100%; height: 110px; font-family: var(--mono); font-size: 0.9em; resize: vertical; box-sizing: border-box; }
    .m-api-data-model .ad-preview { background: #f8fafc; color: #0f172a; border-radius: 8px; padding: 10px 14px; min-height: 90px; font-family: Georgia, serif; font-size: 0.95em; }
    .m-api-data-model .ad-preview p { margin: 0 0 6px; color: #0f172a; } .m-api-data-model .ad-preview b, .m-api-data-model .ad-preview i { color: #0f172a; } .m-api-data-model .ad-preview h3 { margin: 0 0 6px; color: #0f172a; font-size: 1.25em; }
    .m-api-data-model .ad-preview a { color: #1d4ed8; text-decoration: underline; }
    .m-api-data-model .ad-preview .anc { background: #fde68a; border-bottom: 2px solid #f59e0b; }
    .m-api-data-model .ad-ops { font-family: var(--mono); font-size: 0.76em; max-height: 150px; overflow: auto; background: #050913; border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; }
    .m-api-data-model .ad-ops div { border-bottom: 1px solid #0f172a; padding: 2px 0; }
    .m-api-data-model .ad-ops b { color: #fbbf24; }
    .m-api-data-model .ad-rtext { font-family: Georgia, serif; background: #f8fafc; color: #0f172a; padding: 8px 12px; border-radius: 8px; min-height: 40px; line-height: 1.7; }
    .m-api-data-model .ad-rtext span.dup { background: #fecaca; color: #7f1d1d; text-decoration: line-through wavy #dc2626; }
    .m-api-data-model .ad-rtext span.ok { background: #dcfce7; }
    .m-api-data-model .ad-rtext span.lost { background: #fef3c7; color: #92400e; }
    .m-api-data-model .ad-rows td.dup { color: #f87171; font-weight: 700; }
    .m-api-data-model .ad-rows { max-height: 220px; overflow: auto; }
    .m-api-data-model .ad-wire { display: flex; gap: 4px; align-items: center; margin: 6px 0; flex-wrap: wrap; }
    .m-api-data-model .ad-wire .pk { font-family: var(--mono); font-size: 0.72em; padding: 2px 6px; border-radius: 4px; border: 1px solid var(--border); background: var(--bg2); }
    .m-api-data-model .ad-wire .pk.lost { border-color: #b91c1c; color: #fca5a5; text-decoration: line-through; }
    .m-api-data-model .ad-wire .pk.acklost { border-color: #b91c1c; color: #fca5a5; }
    .m-api-data-model .ad-wire .pk.dup { border-color: #b45309; color: #fde68a; }
    .m-api-data-model .ad-wire .pk.ok { border-color: #166534; color: #86efac; }
  </style>`;

  /* ------------------------------------------------------------------ */
  /* Protocol sequence script (hand-checked: every state converges)      */
  /* lanes: A = Alice, S = collab server (doc owner), D = op log DB, B = Bob */
  /* st: [aliceRev, aliceText, alicePending, bobRev, bobText, bobPending, headRev] */
  /* ------------------------------------------------------------------ */
  const T0 = 'Hello world', T1 = 'Hello, world', T2a = 'Hello, dear world', T2b = 'Hello, world!', T3 = 'Hello, dear world!', T4 = 'Hello, my dear world!';
  const SEQ = [
    { ch: 0, f: 'A', t: 'S', k: 'open', title: 'Alice opens the doc', j: { type: 'open', doc_id: 'd7f3', client_id: 'c-A1', last_rev: null, token: 'eyJhbGciOi…' },
      n: 'WebSocket upgrade carries an auth token. The owner checks the ACL (Alice = editor) and that it holds the owner lease (epoch 42).', st: [null, '', '—', null, '', '—', 41] },
    { ch: 0, f: 'S', t: 'D', k: 'db', title: 'Owner loads snapshot + tail (only if the doc is cold)', j: { sql: 'SELECT content FROM doc_snapshots WHERE doc_id=$1 ORDER BY rev DESC LIMIT 1;  -- rev 40\nSELECT rev, op FROM doc_operations WHERE doc_id=$1 AND rev > 40 ORDER BY rev;  -- rev 41' },
      n: 'If the doc is already in the owner\'s memory this step is skipped. Cold load = snapshot + replay of the short tail.', st: [null, '', '—', null, '', '—', 41] },
    { ch: 0, f: 'S', t: 'A', k: 'snapshot', title: 'Server → Alice: snapshot at rev 41', j: { type: 'snapshot', doc_id: 'd7f3', rev: 41, content: { ops: [{ i: 'Hello world\n' }] }, you: { session: 's-A', color: '#f59e0b' }, collaborators: [] },
      n: 'The client now knows the exact revision its copy corresponds to. Every later op is relative to a revision.', st: [41, T0, '—', null, '', '—', 41] },
    { ch: 0, f: 'B', t: 'S', k: 'open', title: 'Bob opens the same doc', j: { type: 'open', doc_id: 'd7f3', client_id: 'c-B4', last_rev: null, token: 'eyJhbGciOi…' },
      n: 'Bob\'s socket may land on a different edge gateway; routing sends it to the same owner (one owner per doc).', st: [41, T0, '—', null, '', '—', 41] },
    { ch: 0, f: 'S', t: 'B', k: 'snapshot', title: 'Server → Bob: snapshot at rev 41 (served from memory)', j: { type: 'snapshot', doc_id: 'd7f3', rev: 41, content: { ops: [{ i: 'Hello world\n' }] }, you: { session: 's-B', color: '#22d3ee' }, collaborators: [{ session: 's-A', user: 'alice' }] },
      n: 'Warm doc: no DB read. This is why most opens are cheap.', st: [41, T0, '—', 41, T0, '—', 41] },
    { ch: 0, f: 'S', t: 'A', k: 'presence', title: 'Presence: "Bob joined"', j: { type: 'presence', event: 'join', session: 's-B', user: 'bob', color: '#22d3ee', cursor: null },
      n: 'Presence is ephemeral: kept in the owner\'s memory (and Redis <code>presence:{doc_id}</code> with TTL 30 s at S2), never in the op log.', st: [41, T0, '—', 41, T0, '—', 41] },

    { ch: 1, f: 'A', t: 'S', k: 'op', title: 'Alice types "," — applied locally first (0 ms), then sent', j: { type: 'op', client_seq: 1, base_rev: 41, op: [{ r: 5 }, { i: ',' }] },
      n: 'Local echo first. The op says "keep 5 chars, insert \',\'" relative to rev 41. Alice now has 1 op awaiting ack.', st: [41, T1, 'seq 1', 41, T0, '—', 41] },
    { ch: 1, f: 'S', t: 'D', k: 'db', title: 'Owner assigns rev 42 and commits durably (fenced)', j: { sql: "BEGIN;\nINSERT INTO doc_operations (doc_id, rev, author_id, client_id, client_seq, op)\n     VALUES ('d7f3', 42, 17, 'c-A1', 1, '[{\"r\":5},{\"i\":\",\"}]');\nUPDATE documents SET head_rev = 42\n WHERE id = 'd7f3' AND head_rev = 41 AND owner_epoch = 42;   -- 1 row = still the owner\nCOMMIT;" },
      n: 'base_rev 41 = head, so no transform is needed. The UPDATE with <code>owner_epoch</code> is the fencing check: a stale owner gets 0 rows.', st: [41, T1, 'seq 1', 41, T0, '—', 42] },
    { ch: 1, f: 'S', t: 'A', k: 'ack', title: 'Ack to Alice — only after the durable write', j: { type: 'ack', client_seq: 1, rev: 42 },
      n: 'Ack p99 &lt; 200 ms target. After this, the op can never be lost. Alice may now send her next op.', st: [42, T1, '—', 41, T0, '—', 42] },
    { ch: 1, f: 'S', t: 'B', k: 'op', title: 'Broadcast rev 42 to Bob', j: { type: 'op', rev: 42, author: 'alice', client_id: 'c-A1', op: [{ r: 5 }, { i: ',' }] },
      n: 'Bob had nothing pending, so he applies it as-is. Gap-free revs let Bob detect a missed op (expected 42, got 43 → resync).', st: [42, T1, '—', 42, T1, '—', 42] },
    { ch: 1, f: 'A', t: 'S', k: 'presence', title: 'Alice\'s cursor moves', j: { type: 'presence', cursor: { index: 6 }, sel: null },
      n: 'Coalesced on the client: at most ~10 cursor updates/s, only the latest is sent. Often piggybacked on the op message itself.', st: [42, T1, '—', 42, T1, '—', 42] },
    { ch: 1, f: 'S', t: 'B', k: 'presence', title: 'Owner relays the cursor to Bob (not stored)', j: { type: 'presence', session: 's-A', user: 'alice', cursor: { index: 6, rev: 42 } },
      n: 'The cursor carries the rev it refers to, so Bob can transform it through ops he has that Alice has not seen yet.', st: [42, T1, '—', 42, T1, '—', 42] },

    { ch: 2, f: 'A', t: 'S', k: 'op', title: 'Concurrent: Alice inserts " dear" (base 42)', j: { type: 'op', client_seq: 2, base_rev: 42, op: [{ r: 6 }, { i: ' dear' }] },
      n: 'At the same moment Bob is typing too. Neither has seen the other\'s op.', st: [42, T2a, 'seq 2', 42, T1, '—', 42] },
    { ch: 2, f: 'B', t: 'S', k: 'op', title: 'Concurrent: Bob appends "!" (also base 42)', j: { type: 'op', client_seq: 7, base_rev: 42, op: [{ r: 12 }, { i: '!' }] },
      n: 'Both ops claim base_rev 42. The owner is the single sequencer: whichever arrives first gets rev 43.', st: [42, T2a, 'seq 2', 42, T2b, 'seq 7', 42] },
    { ch: 2, f: 'S', t: 'D', k: 'db', title: 'Alice\'s op arrives first → rev 43', j: { sql: "INSERT INTO doc_operations (doc_id, rev, …, client_id, client_seq, op)\n     VALUES ('d7f3', 43, …, 'c-A1', 2, '[{\"r\":6},{\"i\":\" dear\"}]');\nUPDATE documents SET head_rev = 43 WHERE id = 'd7f3' AND head_rev = 42 AND owner_epoch = 42;" },
      n: 'No transform needed for Alice (base = head).', st: [42, T2a, 'seq 2', 42, T2b, 'seq 7', 43] },
    { ch: 2, f: 'S', t: 'A', k: 'ack', title: 'Ack Alice: seq 2 → rev 43', j: { type: 'ack', client_seq: 2, rev: 43 }, n: 'Alice is synchronized again.', st: [43, T2a, '—', 42, T2b, 'seq 7', 43] },
    { ch: 2, f: 'S', t: 'B', k: 'op', title: 'Broadcast rev 43 to Bob — Bob transforms it against his pending op', j: { type: 'op', rev: 43, author: 'alice', op: [{ r: 6 }, { i: ' dear' }] },
      n: 'Bob has "!" pending. Client-side OT: incoming insert at 6 is before Bob\'s insert at 12, so it applies unchanged and Bob\'s pending op shifts to index 17.', st: [43, T2a, '—', 43, T3, 'seq 7 → r:17', 43] },
    { ch: 2, f: 'S', t: 'D', k: 'db', title: 'Bob\'s op (base 42) is transformed against rev 43 → rev 44', j: { transform: 'T([{r:12},{i:"!"}], [{r:6},{i:" dear"}]) = [{r:17},{i:"!"}]', sql: "INSERT INTO doc_operations VALUES ('d7f3', 44, …, 'c-B4', 7, '[{\"r\":17},{\"i\":\"!\"}]');" },
      n: 'Server-side OT: rebase Bob\'s op over every op committed since its base_rev (here just rev 43). Stored ops are always relative to the previous rev.', st: [43, T2a, '—', 43, T3, 'seq 7', 44] },
    { ch: 2, f: 'S', t: 'B', k: 'ack', title: 'Ack Bob: seq 7 → rev 44', j: { type: 'ack', client_seq: 7, rev: 44 }, n: 'Bob already shows the right text; the ack just clears his pending op.', st: [43, T2a, '—', 44, T3, '—', 44] },
    { ch: 2, f: 'S', t: 'A', k: 'op', title: 'Broadcast rev 44 to Alice — everyone converged', j: { type: 'op', rev: 44, author: 'bob', op: [{ r: 17 }, { i: '!' }] },
      n: 'Both clients show "Hello, dear world!" at rev 44. Convergence without locks.', st: [44, T3, '—', 44, T3, '—', 44] },

    { ch: 3, f: 'A', t: 'S', k: 'op', title: 'Alice inserts " my" (seq 3, base 44)', j: { type: 'op', client_seq: 3, base_rev: 44, op: [{ r: 6 }, { i: ' my' }] }, n: 'Alice\'s Wi-Fi is about to drop.', st: [44, T4, 'seq 3', 44, T3, '—', 44] },
    { ch: 3, f: 'S', t: 'D', k: 'db', title: 'Committed as rev 45', j: { sql: "INSERT INTO doc_operations VALUES ('d7f3', 45, …, 'c-A1', 3, '[{\"r\":6},{\"i\":\" my\"}]');" }, n: 'Durable. The op exists now — whatever happens to the ack.', st: [44, T4, 'seq 3', 44, T3, '—', 45] },
    { ch: 3, f: 'S', t: 'A', k: 'lost', title: 'The ack is LOST (socket dies)', j: { type: 'ack', client_seq: 3, rev: 45, delivered: false },
      n: 'Alice cannot tell "op never arrived" from "op committed but ack lost". She must keep seq 3 and resend it.', st: [44, T4, 'seq 3 (unacked)', 44, T3, '—', 45] },
    { ch: 3, f: 'S', t: 'B', k: 'op', title: 'Bob still receives rev 45', j: { type: 'op', rev: 45, author: 'alice', op: [{ r: 6 }, { i: ' my' }] }, n: 'Bob is unaffected by Alice\'s network.', st: [44, T4, 'seq 3 (unacked)', 45, T4, '—', 45] },
    { ch: 3, f: 'A', t: 'S', k: 'open', title: 'Alice reconnects with last_rev 44', j: { type: 'open', doc_id: 'd7f3', client_id: 'c-A1', last_rev: 44 },
      n: 'Exponential backoff with jitter. Same client_id (per tab), so the server can recognise her retries.', st: [44, T4, 'seq 3 (unacked)', 45, T4, '—', 45] },
    { ch: 3, f: 'S', t: 'A', k: 'resync', title: 'Resync: ops since 44 — including her own seq 3', j: { type: 'resync', from_rev: 45, head_rev: 45, ops: [{ rev: 45, client_id: 'c-A1', client_seq: 3, op: [{ r: 6 }, { i: ' my' }] }] },
      n: 'Alice sees her own client_id + client_seq in the stream → that IS her ack. She drops seq 3 from pending instead of applying it twice.', st: [45, T4, '—', 45, T4, '—', 45] },
    { ch: 3, f: 'A', t: 'S', k: 'op', title: '(Race) A pipelined retry of seq 3 arrives anyway', j: { type: 'op', client_seq: 3, base_rev: 44, op: [{ r: 6 }, { i: ' my' }] },
      n: 'Clients may resend before reading the resync. The server must be idempotent.', st: [45, T4, '—', 45, T4, '—', 45] },
    { ch: 3, f: 'S', t: 'D', k: 'db', title: 'Dedupe on (doc_id, client_id, client_seq)', j: { sql: "SELECT rev FROM doc_operations\n WHERE doc_id = 'd7f3' AND client_id = 'c-A1' AND client_seq = 3;   -- → 45 (already committed)\n-- the UNIQUE (doc_id, client_id, client_seq) constraint is the backstop" },
      n: 'The owner keeps the last client_seq per client_id in memory; the UNIQUE constraint catches anything that slips through.', st: [45, T4, '—', 45, T4, '—', 45] },
    { ch: 3, f: 'S', t: 'A', k: 'ack', title: 'Duplicate ack — nothing written twice', j: { type: 'ack', client_seq: 3, rev: 45, duplicate: true },
      n: 'Exactly-once <i>effect</i> from at-least-once delivery. Try breaking this in the idempotency lab below.', st: [45, T4, '—', 45, T4, '—', 45] },
  ];
  const CHAPTERS = ['1 · Open', '2 · Op → ack → broadcast', '3 · Concurrent edits (OT)', '4 · Lost ack → reconnect → resync'];
  const KCOL = { open: '#60a5fa', snapshot: '#a78bfa', op: '#fbbf24', ack: '#22c55e', presence: '#22d3ee', db: '#f472b6', lost: '#ef4444', resync: '#fb923c' };

  /* ------------------------------------------------------------------ */
  /* Code samples                                                        */
  /* ------------------------------------------------------------------ */
  const CURL = `# Create a doc (idempotent: safe to retry with the same key)
curl -X POST https://docs.example.com/v1/documents \\
  -H "Authorization: Bearer $TOKEN" \\
  -H "Idempotency-Key: 6f1c2a9e-1b7d-4c55-9a0e-2f8d1c3b7a10" \\
  -d '{"title":"Q3 design review","folder_id":"f_88"}'
# 201 {"id":"d7f3","title":"Q3 design review","head_rev":0,"owner_id":17}

# Share (ACL change) — goes to the ACL service, not the collab server
curl -X POST https://docs.example.com/v1/documents/d7f3/permissions \\
  -d '{"principal":"user:bob@example.com","role":"editor"}'

# Version history: paginated, newest first, opaque page token
curl "https://docs.example.com/v1/documents/d7f3/revisions?page_size=50&page_token=eyJyZXYiOjQ1fQ"
# 200 {"revisions":[{"rev":45,"author":"alice","ts":"…"},…],"next_page_token":"eyJyZXYiOjQwfQ"}

# Export is slow → async job, poll or webhook
curl -X POST https://docs.example.com/v1/documents/d7f3:export -d '{"format":"pdf","rev":45}'
# 202 {"job_id":"exp_91","status":"queued","poll":"/v1/jobs/exp_91"}`;

  const CLIENT_JS = `// Client side of the protocol (Jupiter-style: one op in flight, the rest buffered)
class DocSession {
  constructor(ws, clientId) {
    this.ws = ws; this.clientId = clientId;   // clientId is per TAB, persisted in sessionStorage
    this.rev = 0;            // last server revision we have applied
    this.seq = 0;            // monotonically increasing per clientId
    this.inflight = null;    // { client_seq, base_rev, op } awaiting ack
    this.buffer = null;      // local ops composed while inflight is out
  }
  localEdit(op) {
    applyToEditor(op);                                   // 0 ms local echo
    if (this.inflight) { this.buffer = this.buffer ? compose(this.buffer, op) : op; return; }
    this.send(op);
  }
  send(op) {
    this.inflight = { type: 'op', client_seq: ++this.seq, base_rev: this.rev, op };
    this.ws.send(JSON.stringify(this.inflight));
  }
  onMessage(m) {
    if (m.type === 'ack') {
      if (!this.inflight || m.client_seq !== this.inflight.client_seq) return; // stale/duplicate ack
      this.rev = m.rev; this.inflight = null;
      if (this.buffer) { const b = this.buffer; this.buffer = null; this.send(b); }
    } else if (m.type === 'op') {
      if (m.rev !== this.rev + 1) return this.resync();   // gap detected
      if (m.client_id === this.clientId) return this.onMessage({ type: 'ack', client_seq: m.client_seq, rev: m.rev });
      let incoming = m.op;
      if (this.inflight) [this.inflight.op, incoming] = transform(this.inflight.op, incoming);
      if (this.buffer)   [this.buffer, incoming]      = transform(this.buffer, incoming);
      applyToEditor(incoming); this.rev = m.rev;
    }
  }
  onReconnect() {   // resend the SAME client_seq: the server dedupes it
    this.ws.send(JSON.stringify({ type: 'open', doc_id: DOC, client_id: this.clientId, last_rev: this.rev }));
    if (this.inflight) this.ws.send(JSON.stringify(this.inflight));
  }
}`;

  const SERVER_GO = `// Owner (collab server) commit path — S2 Postgres flavour
func (d *Doc) Submit(ctx context.Context, c *Client, m OpMsg) (Ack, error) {
    d.mu.Lock(); defer d.mu.Unlock()            // one sequencer per doc

    // 1. Idempotency: same (client_id, client_seq) → same answer, no new row
    if rev, ok := d.seen[c.ID][m.ClientSeq]; ok {
        return Ack{ClientSeq: m.ClientSeq, Rev: rev, Duplicate: true}, nil
    }
    if m.ClientSeq <= d.lastSeq[c.ID] { return Ack{}, ErrOutOfOrder }
    if m.BaseRev < d.oldestInMemory   { return Ack{}, ErrRevTooOld }   // client must resync

    // 2. Transform against everything committed since base_rev
    op := m.Op
    for _, past := range d.ops[m.BaseRev-d.oldestInMemory+1:] { op = ot.Transform(op, past.Op, ot.Right) }
    if err := ot.Validate(op, d.len); err != nil { return Ack{}, ErrOpInvalid }

    // 3. Durable, fenced write. 0 rows updated => we lost ownership.
    rev := d.head + 1
    err := d.db.Tx(ctx, func(tx Tx) error {
        if _, err := tx.Exec(ctx, \`INSERT INTO doc_operations
            (doc_id, rev, author_id, client_id, client_seq, op) VALUES ($1,$2,$3,$4,$5,$6)\`,
            d.ID, rev, c.UserID, c.ID, m.ClientSeq, op); err != nil {
            if isUniqueViolation(err) { return errDuplicate }   // UNIQUE (doc_id, client_id, client_seq)
            return err
        }
        n, err := tx.Exec(ctx, \`UPDATE documents SET head_rev=$2, updated_at=now()
            WHERE id=$1 AND head_rev=$3 AND owner_epoch=$4\`, d.ID, rev, rev-1, d.epoch)
        if err == nil && n == 0 { return ErrNotOwner }   // fenced: someone else owns the doc now
        return err
    })
    if err != nil { return Ack{}, err }

    d.apply(rev, op, c)                       // memory + seen-set
    d.broadcast(OpMsg{Rev: rev, Author: c.UserID, ClientID: c.ID, ClientSeq: m.ClientSeq, Op: op}, c)
    return Ack{ClientSeq: m.ClientSeq, Rev: rev}, nil
}`;

  const SQL_MODEL = `-- S1 schema (Postgres) + the S2 fencing column. S3 moves the op log to Bigtable, S5 to Spanner.
CREATE TABLE documents (
  id            UUID PRIMARY KEY,                 -- shown as 'd7f3…' in the player
  owner_id      BIGINT NOT NULL REFERENCES users(id),
  title         TEXT NOT NULL,
  head_rev      BIGINT NOT NULL DEFAULT 0,        -- last committed revision
  snapshot_rev  BIGINT NOT NULL DEFAULT 0,        -- latest snapshot revision
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ                       -- trash (soft delete, 30 days)
);
CREATE TABLE doc_operations (                     -- append-only, one row per op
  doc_id      UUID   NOT NULL REFERENCES documents(id),
  rev         BIGINT NOT NULL,                    -- server-assigned, gap-free
  author_id   BIGINT NOT NULL,
  client_id   TEXT   NOT NULL,                    -- one per browser tab/session
  client_seq  INT    NOT NULL,                    -- per-client counter → idempotent retries
  op          JSONB  NOT NULL,                    -- e.g. [{"r":120},{"i":"hello"},{"d":3}]
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (doc_id, rev),
  UNIQUE (doc_id, client_id, client_seq)
);
CREATE TABLE doc_snapshots (
  doc_id   UUID   NOT NULL REFERENCES documents(id),
  rev      BIGINT NOT NULL,
  content  JSONB  NOT NULL,                       -- full doc model at rev (every 500 ops or 60 s idle)
  PRIMARY KEY (doc_id, rev)
);
CREATE TABLE doc_acl (
  doc_id          UUID NOT NULL REFERENCES documents(id),
  principal_type  TEXT NOT NULL CHECK (principal_type IN ('user','group','domain','anyone')),
  principal_id    TEXT NOT NULL,
  role            TEXT NOT NULL CHECK (role IN ('owner','editor','commenter','viewer')),
  PRIMARY KEY (doc_id, principal_type, principal_id)
);
-- S2: fencing token of the current owner lease
ALTER TABLE documents ADD COLUMN owner_epoch BIGINT NOT NULL DEFAULT 0;`;

  const APPLY_JS = `// Applying a delta op to plain text. Components: {r:n} retain, {i:"s"} insert, {d:n} delete,
// {r:n, a:{b:true}} retain-with-attributes = formatting. Positions are implicit, not absolute.
function apply(text, op) {
  let out = '', i = 0;
  for (const c of op) {
    if (c.r != null) { out += text.slice(i, i + c.r); i += c.r; }
    else if (c.i != null) out += c.i;
    else if (c.d != null) i += c.d;
  }
  if (i > text.length) throw new Error('OP_INVALID: op longer than doc');
  return out + text.slice(i);        // implicit trailing retain
}
apply('Hello world', [{ r: 5 }, { i: ',' }]);   // 'Hello, world'`;

  /* ------------------------------------------------------------------ */
  /* HTML sections                                                       */
  /* ------------------------------------------------------------------ */
  function htmlIntro() {
    return `
<p class="lead">Google Docs has <b>two APIs</b>. One is a boring REST surface for <i>resources</i>: documents, folders, permissions, revisions, comments, exports. The other is a long-lived, ordered, bidirectional <b>session protocol</b> over a WebSocket that carries keystrokes as <b>operations</b>, returns <b>acks with revision numbers</b>, fans out <b>remote ops</b> and <b>presence</b>, and knows how to <b>reconnect and resync</b> without losing or duplicating a character. Staff-level interviews are won or lost on the second one.</p>
${c.callout('tip', 'The one-sentence contract', 'A client sends <code>{client_id, client_seq, base_rev, op}</code>. The doc owner transforms it to the head, assigns the next <b>gap-free rev</b>, writes it <b>durably</b>, acks <code>{client_seq, rev}</code>, then broadcasts it. Everything else in this module (idempotency, resync, fencing, error codes) is a consequence of that sentence.')}
${c.stats([
  { label: 'Ack p99 target', value: '200 ms', tone: 'warn' },
  { label: 'Remote visible p50', value: '100 ms', tone: 'good' },
  { label: 'Wire size per op msg', value: '~300 B' },
  { label: 'Stored per op', value: '~120 B' },
  { label: 'Client batch window', value: '200 ms' },
  { label: 'Snapshot every', value: '500 ops / 60 s idle' },
])}
${c.table(['', 'REST (resources)', 'WebSocket session (collaboration)'], [
  ['Carries', 'Create / list / share / rename / delete / export / history', 'ops, acks, remote ops, presence, resync, errors'],
  ['Talks to', 'Doc metadata service, ACL service, export workers', 'The single <b>owner</b> of the doc (collab server)'],
  ['Ordering', 'None needed — each call independent', '<b>Total order per doc</b>: rev 41, 42, 43 …'],
  ['Retries', '<code>Idempotency-Key</code> header', '<code>(client_id, client_seq)</code> dedupe'],
  ['Caching', 'GET responses cacheable (ETag)', 'Not cacheable — stateful stream'],
  ['Failure', 'HTTP status codes', 'Typed error messages + WebSocket close codes'],
  ['Why not one?', 'Polling REST at 1.5 msgs/s/editor = TLS + auth + headers per keystroke', 'A socket for "rename doc" is overkill and harder to cache/audit'],
])}`;
  }

  function htmlRest() {
    return `
<h2>REST surface — resources, not keystrokes</h2>
<p>These calls are rare (a handful per session), cacheable, and handled by stateless services behind the API gateway. Notice what is <b>not</b> here: there is no <code>PUT /documents/{id}/content</code>. Content only changes through the op protocol, so there is exactly one write path to reason about.</p>
${c.table(['Method & path', 'Purpose', 'Staff-level detail'], [
  ['<code>POST /v1/documents</code>', 'Create doc', '<code>Idempotency-Key</code> header → a retried create returns the same <code>id</code>, no orphan doc'],
  ['<code>GET /v1/documents/{id}</code>', 'Metadata (title, owner, head_rev, your role)', 'Returns <code>ETag</code>; content is <i>not</i> here — it comes via the socket snapshot'],
  ['<code>GET /v1/documents?folder=…&amp;page_token=…</code>', 'List / Drive view', 'Opaque cursor tokens, never <code>OFFSET</code>; served from a per-user index, not doc rows'],
  ['<code>PATCH /v1/documents/{id}</code>', 'Rename / move', '<code>If-Match: &lt;etag&gt;</code> for optimistic concurrency on metadata'],
  ['<code>DELETE /v1/documents/{id}</code>', 'Soft delete (trash 30 d)', 'Owner broadcasts <code>DOC_DELETED</code> and closes sockets'],
  ['<code>POST /v1/documents/{id}/permissions</code>', 'Share', 'Writes ACL service (Zanzibar at S3+); revocation pushed to live sessions'],
  ['<code>GET /v1/documents/{id}/revisions</code>', 'Version history', 'Served from snapshots + <code>history_chunks</code> (S4), never by replaying all ops'],
  ['<code>GET /v1/documents/{id}/revisions/{rev}</code>', 'View an old version', 'Nearest snapshot ≤ rev + replay ≤ 500 ops'],
  ['<code>POST /v1/documents/{id}:export</code>', 'PDF/DOCX', '<b>202 Accepted</b> + job id: export can take seconds'],
  ['<code>GET /v1/documents/{id}/session</code>', 'Where do I connect?', 'Returns the edge URL + short-lived session token (S4: routed by <code>doc_routes</code>)'],
])}
${c.code(CURL, { lang: 'bash', title: 'REST calls (curl)' })}
${c.callout('warn', 'Common miss', 'Candidates often design <code>PUT /doc</code> with the whole body ("autosave"). That is the S0 design: last-writer-wins, 100 KB per save, and two editors silently erase each other. Say it out loud, then explain why you move to ops.')}`;
  }

  function htmlProtocol() {
    return `
<h2>The session protocol — message catalogue</h2>
<p>One WebSocket per open tab. JSON on the wire for readability (binary/protobuf is a later optimisation: ~300 B → ~120 B). Every message has a <code>type</code>. Client→server and server→client sets are deliberately small.</p>
${c.table(['Message', 'Direction', 'Key fields', 'Why each field exists'], [
  ['<code>open</code>', 'C → S', '<code>doc_id, client_id, last_rev, token</code>', '<code>last_rev</code> = null for a fresh open, or the rev to resume from after a reconnect'],
  ['<code>snapshot</code>', 'S → C', '<code>rev, content, you, collaborators</code>', 'Pins the client to an exact revision'],
  ['<code>op</code>', 'C → S', '<code>client_seq, base_rev, op</code>', '<code>base_rev</code> tells the server what to transform against; <code>client_seq</code> makes retries idempotent'],
  ['<code>ack</code>', 'S → C', '<code>client_seq, rev [, duplicate]</code>', 'Sent only after the durable write; releases the next buffered op'],
  ['<code>op</code> (remote)', 'S → C', '<code>rev, author, client_id, client_seq, op</code>', 'Already transformed to apply on <code>rev-1</code>; gap-free <code>rev</code> lets clients detect loss'],
  ['<code>presence</code>', 'both', '<code>session, cursor{index, rev}, sel, event</code>', 'Ephemeral, coalesced, never stored in the op log'],
  ['<code>resync</code>', 'S → C', '<code>from_rev, head_rev, ops[]</code> or a fresh <code>snapshot</code>', 'Catch-up after reconnect; snapshot if <code>last_rev</code> is older than the retained tail'],
  ['<code>error</code>', 'S → C', '<code>code, retry_after?, owner?, epoch?</code>', 'Typed so the client knows: retry, redirect, resync or stop'],
  ['<code>ping/pong</code>', 'both', '<code>t</code>', 'Every 25 s: keeps NAT/LB idle timeouts (often 60 s) from killing the socket'],
])}
${c.tabs([
  { label: 'op (client → server)', html: c.code(JSON.stringify({ type: 'op', client_seq: 7, base_rev: 42, op: [{ r: 12 }, { i: '!' }] }, null, 2), { lang: 'json' }) },
  { label: 'ack', html: c.code(JSON.stringify({ type: 'ack', client_seq: 7, rev: 44 }, null, 2), { lang: 'json' }) },
  { label: 'remote op', html: c.code(JSON.stringify({ type: 'op', rev: 44, author: 'bob', client_id: 'c-B4', client_seq: 7, op: [{ r: 17 }, { i: '!' }] }, null, 2), { lang: 'json' }) },
  { label: 'resync', html: c.code(JSON.stringify({ type: 'resync', from_rev: 45, head_rev: 46, ops: [{ rev: 45, client_id: 'c-A1', client_seq: 3, op: [{ r: 6 }, { i: ' my' }] }, { rev: 46, client_id: 'c-B4', client_seq: 8, op: [{ r: 21 }, { i: ' :)' }] }] }, null, 2), { lang: 'json' }) },
  { label: 'error: moved', html: c.code(JSON.stringify({ type: 'error', code: 'NOT_OWNER', owner: 'collab-17.us-east1', epoch: 43, retry: 'reconnect' }, null, 2), { lang: 'json' }) },
])}
${c.lab('Protocol sequence player', 'Step through one real session: open → op → ack → broadcast → presence → concurrent edits → lost ack → reconnect → resync → idempotent retry. Every arrow shows the exact JSON and the state of Alice, the owner and Bob after the step.', `
<div class="ad-chips" id="ad-chips">${CHAPTERS.map((t, i) => `<button class="btn btn-xs" id="ad-ch${i}" data-ch="${i}">${t}</button>`).join('')}</div>
<div class="controls">
  <button class="btn btn-sm" id="ad-reset">⟲ Reset</button>
  <button class="btn btn-sm" id="ad-prev">◀ Prev</button>
  <button class="btn btn-sm btn-primary" id="ad-next">Next ▶</button>
  <button class="btn btn-sm" id="ad-play">▶ Play all</button>
  <span class="control-val" id="ad-pos">0 / ${SEQ.length}</span>
</div>
<div class="ad-seq-wrap">
  <div class="ad-svgbox" id="ad-svgbox"><svg id="ad-svg"></svg></div>
  <div>
    <div class="ad-step-title" id="ad-title">Press Next ▶ to send the first message.</div>
    <div class="ad-json" id="ad-json">—</div>
    <div class="ad-note" id="ad-note">Lanes: <b>Alice</b>, the <b>collab server</b> that owns doc d7f3, the <b>op log</b> (doc_operations), and <b>Bob</b>.</div>
    <div class="ad-states" id="ad-states"></div>
  </div>
</div>`)}`;
  }

  function htmlOps() {
    return `
<h2>The op format — relative, composable, small</h2>
<p>An op is a list of components that walk the document from the start: <code>{"r":n}</code> retain (skip n chars), <code>{"i":"text","a":{…}}</code> insert, <code>{"d":n}</code> delete, and <code>{"r":n,"a":{"b":true}}</code> retain-with-attributes, which is how formatting is expressed. The trailing retain is implicit. DESIGN.md's example <code>[{"r":120},{"i":"hello"},{"d":3}]</code> = "skip 120, insert hello, delete the next 3".</p>
${c.diagram(`
 doc @ rev 41:   H e l l o _ w o r l d
                 └──r:5──┘ ▲
 op:             [{"r":5}, {"i":","}]        (base_rev 41)
 doc @ rev 42:   H e l l o , _ w o r l d

 format "world" bold @ rev 42:  [{"r":7}, {"r":5, "a":{"b":true}}]
 delete ", " @ rev 42:           [{"r":5}, {"d":2}]`, 'Ops are positions-by-walking, not absolute offsets — this is what makes transform and compose cheap.')}
${c.table(['Property', 'Why it matters at scale'], [
  ['<b>Relative to base_rev</b>', 'The server knows exactly which concurrent ops to transform against: everything in <code>(base_rev, head]</code>'],
  ['<b>Composable</b>', 'The client buffers keystrokes for 200 ms and composes them into one op → 1.5 msgs/s per editor instead of 5'],
  ['<b>Invertible</b> (with deleted text kept)', 'Undo = apply the inverse, transformed to head. Store deleted text in the op if you want history to be self-contained'],
  ['<b>Validatable</b>', 'Server checks <code>sum(r)+sum(d) ≤ doc length</code> before committing: <code>OP_INVALID</code> instead of a corrupt doc'],
  ['<b>Small</b>', 'Median op ≈ a few chars + framing: ~300 B on the wire as JSON, ~120 B stored'],
])}
${c.code(APPLY_JS, { lang: 'javascript', title: 'apply(op) on plain text' })}
${c.callout('info', 'Rich text and non-text', 'Tables, images and comments are embeds: <code>{"i":{"image":"blob_9a"}}</code> counts as length 1. Comments are <b>not</b> in the text; they are separate rows anchored to a range, and the anchor is transformed through every op (try it in the doc model lab).')}

<h2>Revisions — the server is the single sequencer</h2>
<p><code>rev</code> is a per-document counter assigned only by the doc's owner. It is <b>gap-free</b> (42, 43, 44 — never 42, 44) so any client can detect a missed message, and <b>dense</b> so "give me everything after 44" is a range scan on the primary key <code>(doc_id, rev)</code>.</p>
${c.steps([
  { title: 'Dedupe', html: 'Seen <code>(client_id, client_seq)</code>? Return the original <code>rev</code> with <code>duplicate:true</code>. Never write twice.' },
  { title: 'Transform', html: 'Rebase the op over every committed op in <code>(base_rev, head]</code>. If <code>base_rev</code> is older than the in-memory window → <code>REV_TOO_OLD</code>, client resyncs.' },
  { title: 'Validate + authorize', html: 'Op fits the doc; the session still has <code>editor</code> (cached ACL, invalidated by push).' },
  { title: 'Durable fenced write', html: '<code>INSERT doc_operations</code> + <code>UPDATE documents … WHERE head_rev=$rev-1 AND owner_epoch=$e</code>. 0 rows = we are no longer the owner → stop, tell clients <code>NOT_OWNER</code>.' },
  { title: 'Ack, then broadcast', html: 'Ack the author with <code>{client_seq, rev}</code>; send the transformed op to everyone else. Snapshotter and indexer consume the log <b>asynchronously</b>.' },
])}
${c.code(SERVER_GO, { lang: 'go', title: 'Owner commit path with dedupe + fencing (Go)' })}`;
  }

  function htmlModel() {
    return `
<h2>Document model — flat runs on the wire, a tree in the editor</h2>
<p>Two shapes describe the same doc. A <b>flat sequence of runs</b> (text + attributes; paragraphs end with <code>\\n</code> carrying block attributes) is what ops index into and what snapshots store. A <b>tree</b> (doc → paragraph → text runs) is what the renderer wants. You convert between them on the client; the server only ever sees the linear form, because <b>OT needs a single index space</b>.</p>
${c.table(['', 'Flat runs (delta)', 'Tree (ProseMirror-style)'], [
  ['Index space', 'One integer per character — trivial to transform', 'Paths like <code>[2, 0, 14]</code> — transform must handle splits and merges'],
  ['Formatting', 'Attributes on runs; adjacent runs with equal attrs merge', 'Marks on text nodes; nesting rules'],
  ['Tables, lists', 'Block attributes on <code>\\n</code>; tables become embeds', 'Natural nesting'],
  ['Snapshot size', 'Compact JSON array', 'More structure → larger'],
  ['Used by', 'Server, op log, snapshots, OT', 'Editor rendering, layout'],
])}
${c.lab('Doc model explorer', 'Type, delete or select text and click a format button. Each change becomes one op (exactly what the client would send), the flat runs and the tree update, and a comment anchored on "world" is transformed through every op.', `
<div class="ad-editor">
  <div>
    <textarea id="ad-ta" spellcheck="false"></textarea>
    <div class="controls">
      <button class="btn btn-sm" id="ad-fmt-b"><b>B</b> bold</button>
      <button class="btn btn-sm" id="ad-fmt-i"><i>I</i> italic</button>
      <button class="btn btn-sm" id="ad-fmt-l">🔗 link</button>
      <button class="btn btn-sm" id="ad-fmt-h">H1 paragraph</button>
      <button class="btn btn-sm btn-ghost" id="ad-demo">▶ Demo edits</button>
      <button class="btn btn-sm btn-ghost" id="ad-mreset">⟲ Reset</button>
    </div>
    <div class="small muted">Preview (rendered from the tree). Yellow = comment anchor, transformed through every op.</div>
    <div class="ad-preview" id="ad-preview"></div>
    <div id="ad-mstats" style="margin-top:8px"></div>
  </div>
  <div>
    <div class="small"><b>Last op</b> (what goes on the wire) <span class="muted" id="ad-opbytes"></span></div>
    <div class="ad-json" id="ad-lastop">—</div>
    <div class="small"><b>Op log</b> (doc_operations rows)</div>
    <div class="ad-ops" id="ad-oplog"></div>
    ${c.tabs([
      { label: 'Flat runs (snapshot)', html: '<div class="ad-json" id="ad-runs"></div>' },
      { label: 'Tree (editor)', html: '<div class="ad-json" id="ad-tree"></div>' },
    ])}
  </div>
</div>`)}`;
  }

  function htmlIdem() {
    return `
<h2>Idempotency — at-least-once delivery, exactly-once effect</h2>
<p>Networks lose requests <i>and</i> responses. A client that did not get an ack cannot know which one was lost, so it <b>must</b> retry. Retrying is only safe if the server recognises the retry. Every op therefore carries <code>(client_id, client_seq)</code>: <code>client_id</code> is generated per tab (not per user — one user can have three tabs), <code>client_seq</code> increments per op and is <b>reused on retry</b>. The owner keeps the last seq per client in memory; the <code>UNIQUE (doc_id, client_id, client_seq)</code> constraint is the backstop that survives owner failover.</p>
${c.lab('Idempotent retry demo', 'A client types 12 words over a lossy link. Each op retries until acked. Turn off server dedupe or make the client mint a new client_seq on retry and watch duplicate text appear in the document — the classic "my sentence got typed twice" bug.', `
<div class="controls">
  <label>Request loss <input type="range" id="ad-r-req" min="0" max="50" value="15"></label><span class="control-val" id="ad-r-req-v">15 %</span>
  <label>Ack loss <input type="range" id="ad-r-ack" min="0" max="60" value="30"></label><span class="control-val" id="ad-r-ack-v">30 %</span>
  <label><input type="checkbox" id="ad-r-dedupe" checked> server dedupe</label>
  <label><input type="checkbox" id="ad-r-same" checked> reuse client_seq on retry</label>
  <label>seed <input type="number" id="ad-r-seed" value="7" min="1" max="999" style="width:60px"></label>
</div>
<div class="controls">
  <button class="btn btn-sm btn-good" id="ad-r-dedupe-on">✅ Correct: dedupe on + same seq</button>
  <button class="btn btn-sm btn-danger" id="ad-r-dedupe-off">❌ No server dedupe</button>
  <button class="btn btn-sm btn-danger" id="ad-r-newseq">❌ New seq on retry</button>
  <button class="btn btn-sm btn-primary" id="ad-r-run">▶ Run</button>
</div>
<div id="ad-r-stats"></div>
<div class="small muted">Wire (one chip per attempt): green = acked · red = request or ack lost · amber = server recognised a retry</div>
<div class="ad-wire" id="ad-r-wire"></div>
<div class="grid-2">
  <div><div class="small"><b>Document on the server</b></div><div class="ad-rtext" id="ad-r-text"></div></div>
  <div><div class="small"><b>doc_operations rows</b></div><div class="ad-rows" id="ad-r-rows"></div></div>
</div>
<div class="log" id="ad-r-log" style="height:120px"></div>`)}
${c.table(['Layer', 'Key', 'Scope / lifetime'], [
  ['REST mutations', '<code>Idempotency-Key</code> header (UUID)', 'Stored 24 h with the response; replay returns the stored response'],
  ['Ops', '<code>(doc_id, client_id, client_seq)</code>', 'In-memory map on the owner + UNIQUE index forever (cheap: part of the row)'],
  ['Kafka consumers (S3+)', '<code>(doc_id, rev)</code>', 'Indexer/snapshotter upserts by rev — replays are no-ops'],
  ['Exports', '<code>(doc_id, rev, format)</code>', 'Same export requested twice returns the same job'],
])}`;
  }

  function htmlErrors() {
    return `
<h2>Errors and close codes — every error tells the client what to do next</h2>
<p>A good protocol error is an <b>instruction</b>: retry, redirect, resync, slow down or stop. Clients implement a small state machine on these codes; anything unknown → reconnect with backoff.</p>
${c.table(['Code', 'When', 'Client action'], [
  ['<code>REV_TOO_OLD</code>', '<code>base_rev</code> / <code>last_rev</code> older than the retained tail (e.g. offline for days; S4 hot tier is 30 days)', 'Fetch a fresh snapshot, rebase local pending ops onto it client-side, resend'],
  ['<code>NOT_OWNER</code> / <code>MOVED {owner, epoch}</code>', 'Doc moved (rebalance, deploy, failover). Fencing rejected the write', 'Reconnect to the new owner, resend the in-flight op with the <b>same</b> seq'],
  ['<code>SERVER_DRAINING</code>', 'Rolling deploy: owner hands docs off', 'Reconnect after a jittered 0–5 s delay (avoid a thundering herd)'],
  ['<code>RATE_LIMITED {retry_after}</code>', 'Script or bot sending &gt; N ops/s; or doc hot', 'Back off and compose locally — nothing is lost, ops just get bigger'],
  ['<code>OP_INVALID</code>', 'Op longer than the doc / malformed / bad attrs', 'Bug: report, then resync from snapshot (do <b>not</b> retry the same op)'],
  ['<code>DOC_TOO_LARGE</code>', 'Op would push doc past the limit (e.g. 1.02 M chars) or a 50 MB paste', 'Refuse locally with a message; large pastes go via blob upload + embed'],
  ['<code>PERMISSION_DENIED</code> (close 4403)', 'ACL revoked mid-session', 'Switch to read-only or close; discard unsent ops with a visible warning'],
  ['<code>DOC_DELETED</code> (close 4410)', 'Moved to trash', 'Show banner, offer restore if owner'],
  ['close 1006 (abnormal)', 'Network dropped, LB idle timeout, laptop slept', 'Reconnect with backoff + jitter, <code>open {last_rev}</code>, resend in-flight op'],
])}

<h2>Data model — what is stored where (S1/S2)</h2>
${c.diagram(`
 documents (1 row / doc)            doc_operations (append-only, ~120 B/row)
 ┌──────────────────────────┐       ┌─────────────────────────────────────────────┐
 │ id  PK         'd7f3'    │──┐    │ PK (doc_id, rev)                            │
 │ head_rev        45       │  ├───►│ UNIQUE (doc_id, client_id, client_seq)      │
 │ snapshot_rev    40       │  │    │ author_id, op JSONB, created_at             │
 │ owner_epoch     42       │  │    └─────────────────────────────────────────────┘
 │ title, owner_id, deleted │  │    doc_snapshots (every 500 ops / 60 s idle, ~100 KB)
 └──────────────────────────┘  ├───►│ PK (doc_id, rev) · content JSONB            │
                               │    doc_acl
                               └───►│ PK (doc_id, principal_type, principal_id)   │
 Redis (S2): doc:owner:{doc_id} = collab-7 (SET NX PX 10000)   presence:{doc_id} hash TTL 30 s`, 'Everything a read needs is keyed by doc_id first — that is the partition key at every stage.')}
${c.code(SQL_MODEL, { lang: 'sql', title: 'Schema (S1 + S2 fencing, Postgres)' })}
${c.table(['Question', 'Answer the model gives'], [
  ['Open doc d7f3', '<code>documents</code> row → newest <code>doc_snapshots</code> ≤ head → <code>doc_operations WHERE rev &gt; snapshot_rev</code> (≤ 500 rows)'],
  ['Show version at rev 30', 'Snapshot ≤ 30, replay ops up to 30'],
  ['Who typed this?', '<code>author_id</code> on each op (attribution / "see edit history")'],
  ['Did this retry already commit?', '<code>UNIQUE (doc_id, client_id, client_seq)</code>'],
  ['Am I still the owner?', '<code>UPDATE documents … AND owner_epoch = $e</code> affects 1 row'],
  ['Can Bob edit?', '<code>doc_acl</code> (S1–S2) → Zanzibar tuples (S3+)'],
])}
${c.callout('info', 'Deeper dive', 'Storage engine choices (Postgres → Bigtable <code>{doc_id}#{rev:020}</code> with a head row and CheckAndMutate → Spanner at S5) are covered in the storage module. The <b>logical</b> model above does not change across stages; only where the rows live changes.')}

<h2>How the API changes S0 → S5</h2>
${c.table(['Stage', 'Content API', 'What was added and why'], [
  ['S0', '<code>PUT /documents/{id}</code> full body every 5 s, <code>If-Match</code> rev', 'Optimistic concurrency at best; second writer gets 409 and loses work'],
  ['S1', 'WebSocket op protocol, one box', '<code>client_seq</code>, <code>base_rev</code>, ack-after-durable, gap-free revs'],
  ['S2', 'Same messages + <code>NOT_OWNER {owner, epoch}</code>', 'Many owners: routing + fencing; clients learn to follow redirects'],
  ['S3', 'Same', 'Kafka fan-out to indexer/snapshotter keyed by <code>(doc_id, rev)</code>; Zanzibar ACL checks'],
  ['S4', '<code>GET /session</code> returns edge URL; <code>REV_TOO_OLD</code> after 30-day hot tier', 'Edge gateways terminate sockets; history moves to <code>history_chunks</code>'],
  ['S5', 'Same + <code>home_region</code> in session response', 'Doc owner lives in its home region; far users pay the WAN RTT on ack, not on local echo'],
])}`;
  }

  function htmlEnd() {
    return `
<h2>Interview dialogue</h2>
${c.dialogue([
  { who: 'i', text: 'Design the API between the editor and the backend.' },
  { who: 'bad', text: 'A REST endpoint <code>PUT /docs/{id}</code> that saves the content every few seconds, plus polling for changes.' },
  { who: 'i', text: 'Two people type in the same paragraph. What happens?' },
  { who: 'bad', text: 'The last save wins… we could lock paragraphs.' },
  { who: 'good', text: 'REST is fine for resources — create, share, history, export. Content goes over a WebSocket as ops: <code>{client_id, client_seq, base_rev, op}</code>. The doc\'s owner transforms to head, assigns a gap-free rev, writes durably, acks <code>{client_seq, rev}</code>, then broadcasts. No locks; concurrent edits converge.' },
  { who: 'i', text: 'The ack is lost. The client resends. Now what?' },
  { who: 'good', text: 'Same <code>client_seq</code> on retry. The owner has it in its seen-map and the table has <code>UNIQUE (doc_id, client_id, client_seq)</code>, so it returns the original rev with <code>duplicate:true</code>. On reconnect the client sends <code>last_rev</code>; the resync stream also contains its own op, which it treats as the ack.' },
  { who: 'i', text: 'Why per-tab client_id and not user_id?' },
  { who: 'good', text: 'One user, three tabs: each tab has its own seq counter and its own in-flight op. Keying by user would make tab 2\'s seq 5 look like a duplicate of tab 1\'s seq 5 and silently drop it.' },
  { who: 'i', text: 'Owner crashes after writing rev 45 but before acking. A new owner takes over.' },
  { who: 'good', text: 'The new owner loads head 45 from the log (epoch 43). The client reconnects with last_rev 44 and resends seq 3; dedupe finds rev 45 → duplicate ack. If the old owner wakes up and tries to write rev 46, its <code>owner_epoch = 42</code> check updates 0 rows — fenced.' },
  { who: 'note', text: 'Signal: separating resource API from session protocol, naming every field\'s purpose, and walking failure cases without prompting.' },
], 'Staff-level API conversation')}

<h2>Scenarios</h2>
${c.scenario({
  title: 'Users report sentences typed twice after flaky Wi-Fi',
  severity: 'high',
  context: 'Support tickets spike in a conference-venue region: "my paragraph appears twice". Rate correlates with packet loss.',
  symptoms: ['Duplicate runs of text from the same author with consecutive revs', 'Op log shows two rows with identical op JSON, different client_seq', 'Only after reconnects'],
  rootCause: 'The client minted a <b>new</b> client_seq when it resent the in-flight op after reconnect (seq was generated at send time, not at op-creation time). Server dedupe keyed on (client_id, client_seq) never matched.',
  impact: 'Silent data corruption visible to every collaborator; erodes trust in the product.',
  solutions: [
    { name: 'Seq assigned once per op', how: 'Assign <code>client_seq</code> when the op enters the in-flight slot and persist <code>{client_id, seq, op}</code> to IndexedDB; retries resend the exact same message.', pros: ['Fixes root cause', 'Survives tab reload'], cons: ['Needs client rollout'], when: 'Always' },
    { name: 'Resync recognises own ops', how: 'On reconnect the resync stream includes <code>client_id/client_seq</code>; a client that sees its own in-flight op there treats it as the ack and does not resend.', pros: ['Removes most retries entirely'], cons: ['Still need server dedupe for pipelined resends'], when: 'Together with the above' },
    { name: 'Server-side content heuristic', how: 'Reject an op identical to the author\'s previous op within 2 s.', pros: ['Quick mitigation'], cons: ['False positives (typing "ha" twice)', 'Not a fix'], when: 'Emergency only, behind a flag' },
  ],
  takeaway: 'Idempotency keys must be minted <b>once per intent</b>, not once per attempt.',
})}
${c.scenario({
  title: 'Laptop reopened after 5 weeks offline: REV_TOO_OLD',
  severity: 'medium',
  context: 'A user edited offline on a flight long ago, then reopened the laptop. The client reconnects with <code>last_rev</code> 1,200 while head is 95,000 and ops older than the 30-day hot tier are compacted into snapshots/history chunks.',
  symptoms: ['Server returns <code>REV_TOO_OLD</code>', 'Client has 40 pending local ops based on rev 1,200'],
  rootCause: 'Server cannot transform pending ops over 93,800 ops it no longer keeps in the hot tier (and should not try — that is minutes of CPU on the owner).',
  impact: 'Without a plan, the user\'s offline edits are lost.',
  solutions: [
    { name: 'Client-side rebase onto a fresh snapshot', how: 'Fetch snapshot at head; compute a diff of the user\'s offline version vs the base they started from; apply as ops on the new head (3-way merge); show "your offline edits were merged — review".', pros: ['No data lost', 'Server stays cheap'], cons: ['Merge may be imperfect for heavy concurrent edits'], when: 'Default' },
    { name: 'Fork as a copy', how: 'If the diff is too large or conflicts too much, save offline edits as "Doc (offline copy)".', pros: ['Never corrupts the main doc'], cons: ['User must reconcile manually'], when: 'Fallback' },
  ],
  takeaway: 'Bound the server\'s transform window; push long-offline reconciliation to the client with an explicit UX.',
})}
${c.scenario({
  title: 'Editor access revoked while Bob is typing',
  severity: 'high',
  context: 'Alice removes Bob (a contractor) from a sensitive doc. Bob\'s socket is open and he is mid-sentence.',
  symptoms: ['Bob\'s ops keep committing for minutes because the owner cached his role at open', 'Bob still receives remote ops (data leak)'],
  rootCause: 'ACL checked only on <code>open</code>; no revocation push to live sessions.',
  impact: 'Security incident: a revoked user keeps reading and writing.',
  solutions: [
    { name: 'Push revocation to the owner', how: 'ACL service publishes <code>acl_changed{doc_id}</code>; the owner re-checks every session of that doc and closes Bob with <code>PERMISSION_DENIED</code> (4403). Target &lt; 1 s.', pros: ['Fast, precise'], cons: ['Needs a reliable change feed (Zanzibar watch / Kafka)'], when: 'Always' },
    { name: 'Short TTL on cached ACL', how: 'Owner re-validates each session\'s role every 30–60 s.', pros: ['Bounded staleness even if a push is lost'], cons: ['Extra ACL QPS'], when: 'As a backstop' },
  ],
  takeaway: 'Long-lived connections need revocation by push plus a TTL backstop — authorization at connect time is not enough.',
})}
${c.scenario({
  title: 'A 40 MB paste stalls a busy doc',
  severity: 'medium',
  context: 'Someone pastes a 40 MB CSV into a doc that 60 people have open.',
  symptoms: ['Owner CPU spikes, acks for all 60 editors go &gt; 2 s', 'Broadcast pushes 40 MB × 59 sockets ≈ 2.4 GB of egress', 'Snapshot balloons'],
  rootCause: 'No size limits on a single op or on doc size; the op path assumes ops are ~100 bytes.',
  impact: 'One user degrades the doc for everyone; potential owner OOM.',
  solutions: [
    { name: 'Limits + typed error', how: 'Max op size (e.g. 1 MB) and max doc size; reject with <code>DOC_TOO_LARGE</code>; the client warns before sending.', pros: ['Protects the owner'], cons: ['Users hit limits'], when: 'Always' },
    { name: 'Large content as embeds', how: 'Upload big pastes/images to blob storage via REST; insert a 1-char embed <code>{"i":{"blob":"b_9"}}</code>.', pros: ['Op stays tiny; fan-out is a URL'], cons: ['Embed is not editable as text'], when: 'Images, attachments, huge tables' },
  ],
  takeaway: 'The op path is a latency path: keep messages small and push bulk bytes to a separate channel.',
})}

<h2>Hard interview questions</h2>
${c.details('"Why must the ack wait for the durable write? Isn\'t that slower?"', '<p>The ack is a promise that the edit will never be lost. If we ack from memory and the owner crashes, the client drops the op from its pending queue and the text vanishes. Local echo already makes typing feel instant (0 ms), so the durable write only affects ack latency (p99 &lt; 200 ms target), which the user doesn\'t see. Broadcasting before durability is a subtler bug: Bob could see text that later disappears after failover.</p>')}
${c.details('"Why gap-free revs? A timestamp or UUID would be simpler."', '<p>Gap-free revs give three things for free: clients detect a lost message (expected 43, got 44 → resync), "ops since X" is a range scan on <code>(doc_id, rev)</code>, and the fencing check <code>head_rev = $rev-1</code> doubles as a compare-and-set that prevents two owners writing the same rev. Timestamps can collide or go backwards; UUIDs have no order.</p>')}
${c.details('"Why does the client send only one op at a time?"', '<p>With one op in flight, the server transforms against a well-defined base and the client only has to transform incoming ops against (in-flight, buffer). Pipelining many un-acked ops multiplies the transform cases and the reorder risk. Throughput is not a problem because the buffer composes everything typed while waiting into the next single op.</p>')}
${c.details('"Should presence go through the op log?"', '<p>No. Presence is ~1 msg/s per editor (150 B), is useless 30 s later, and must not inflate the durable path. It travels on the same socket but is coalesced, relayed from memory, and stored at most in Redis with a TTL. Cursor positions do carry the rev they refer to so receivers can transform them.</p>')}
${c.details('"JSON or protobuf on the wire?"', '<p>Start with JSON: debuggable, ~300 B per op message, and at S5 ingress is ~54 Gbit/s — meaningful but not the bottleneck. Moving to protobuf/CBOR saves ~50–60 % bandwidth and parse CPU on gateways; do it once gateways become the cost driver, and version the protocol (<code>open {protocol: 3}</code>) so old clients keep working.</p>')}

${c.quiz([
  { q: 'Which field lets the server recognise a retried op?', options: ['base_rev', '(client_id, client_seq)', 'rev', 'author_id'], answer: 1, explain: 'client_seq is reused on retry; with the per-tab client_id it forms the idempotency key, backed by UNIQUE (doc_id, client_id, client_seq).' },
  { q: 'When is the ack sent?', options: ['When the op reaches the server', 'After broadcasting to collaborators', 'After the op is durably committed', 'After the next snapshot'], answer: 2, explain: 'An ack promises durability. Ack-before-durable loses acknowledged text on crash.' },
  { q: 'Bob receives remote op rev 46 but his last rev is 44. What should he do?', options: ['Apply it anyway', 'Ignore it', 'Request resync from rev 44', 'Reload the page'], answer: 2, explain: 'Gap-free revs make loss detectable: request the missing ops (or a snapshot) before applying 46.' },
  { q: 'Why is client_id per tab and not per user?', options: ['Privacy', 'Each tab has its own seq counter and in-flight op; per-user keys would falsely dedupe', 'It is shorter', 'For presence colors'], answer: 1, explain: 'Two tabs of one user would collide on seq numbers and the server would drop real ops as duplicates.' },
  { q: 'Which belongs in REST rather than the socket?', options: ['A keystroke', 'A cursor move', 'Sharing the doc with a new user', 'An ack'], answer: 2, explain: 'Sharing is a resource mutation handled by the ACL service; the owner is then notified of the change.' },
  { q: 'The old owner (epoch 42) wakes up after a GC pause and tries to commit rev 46. What stops it?', options: ['Its Redis lease', 'UPDATE documents … WHERE owner_epoch = 42 affects 0 rows', 'Clients reject it', 'Nothing'], answer: 1, explain: 'The lease may already have expired without the old owner knowing; the epoch check inside the write is the fencing token.' },
  { q: 'Where do presence updates get stored?', options: ['doc_operations', 'doc_snapshots', 'Nowhere durable — memory/Redis with TTL', 'Kafka forever'], answer: 2, explain: 'Presence is ephemeral and high-rate; persisting it would waste the durable path.' },
  { q: 'A client offline for 5 weeks reconnects. The server replies REV_TOO_OLD. Best response?', options: ['Server transforms 90 K ops', 'Client fetches a snapshot and rebases its offline edits locally', 'Discard offline edits', 'Retry forever'], answer: 1, explain: 'Bound the server\'s transform window; reconcile long-offline edits on the client with a merge UX.' },
])}

${c.takeaways([
  'Two APIs: REST for resources (create, share, history, export), a WebSocket session protocol for content.',
  'The op message is <code>{client_id, client_seq, base_rev, op}</code>; the ack is <code>{client_seq, rev}</code> and is sent only after the durable write.',
  'Revs are per-doc, server-assigned and gap-free: loss detection, range scans and compare-and-set fencing come for free.',
  'Idempotency: per-tab client_id + client_seq minted once per op, in-memory seen-map + UNIQUE constraint.',
  'Reconnect = <code>open {last_rev}</code> → resync (ops or snapshot) → resend in-flight op with the same seq.',
  'Presence rides the same socket but never touches the op log.',
  'Errors are instructions: NOT_OWNER → follow, REV_TOO_OLD → snapshot + rebase, RATE_LIMITED → back off, PERMISSION_DENIED → stop.',
  'The logical model (documents, doc_operations, doc_snapshots, doc_acl) stays the same S1→S5; only the storage engine changes.',
])}`;
  }

  /* ------------------------------------------------------------------ */
  /* Helpers                                                             */
  /* ------------------------------------------------------------------ */
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function hiJson(obj) {
    if (obj && obj.sql && Object.keys(obj).length <= 2) {
      return (obj.transform ? `<span class="n">${esc(obj.transform)}</span>\n\n` : '') + esc(obj.sql);
    }
    const txt = '{\n' + Object.entries(obj).map(([k, v]) => `  "${k}": ${JSON.stringify(v)}`).join(',\n') + '\n}';
    return esc(txt)
      .replace(/"([^"]+)":/g, '<span class="k">"$1"</span>:')
      .replace(/:( ?)"([^"]*)"/g, ':$1<span class="s">"$2"</span>')
      .replace(/:( ?)(-?\d+)/g, ':$1<span class="n">$2</span>');
  }

  /* ------------------------------------------------------------------ */
  /* Lab 0: sequence player                                              */
  /* ------------------------------------------------------------------ */
  function wireSeq(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const svg = $('#ad-svg'), box = $('#ad-svgbox');
    const LX = { A: 58, S: 200, D: 328, B: 462 };
    const LNAME = { A: 'Alice', S: 'Collab server', D: 'Op log (DB)', B: 'Bob' };
    const TOP = 52, ROW = 30, W = 520;
    const H = TOP + SEQ.length * ROW + 20;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.style.height = 'auto';
    let pos = 0, playing = null;

    function label(s) {
      const j = s.j;
      if (s.k === 'db') {
        if (j.transform) return 'transform → INSERT rev 44';
        if (/^SELECT content/.test(j.sql)) return 'load snapshot + tail';
        if (/^SELECT rev/.test(j.sql)) return 'dedupe lookup → rev 45';
        const m = j.sql.match(/'d7f3', (\d+)/); return 'INSERT rev ' + (m ? m[1] : '');
      }
      if (s.k === 'op') return j.client_seq && !j.rev ? `op #${j.client_seq} base ${j.base_rev}` : `op rev ${j.rev}`;
      if (s.k === 'ack') return `ack #${j.client_seq} → rev ${j.rev}${j.duplicate ? ' (dup)' : ''}`;
      if (s.k === 'lost') return `ack #${j.client_seq} ✖ LOST`;
      if (s.k === 'snapshot') return `snapshot rev ${j.rev}`;
      if (s.k === 'open') return j.last_rev ? `open last_rev ${j.last_rev}` : 'open';
      if (s.k === 'resync') return `resync ${j.from_rev}..${j.head_rev}`;
      if (s.k === 'presence') return j.event ? 'presence join' : 'presence cursor';
      return s.k;
    }

    function drawSvg() {
      let h = `<defs>${Object.entries(KCOL).map(([k, col]) => `<marker id="ad-m-${k}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${col}"/></marker>`).join('')}</defs>`;
      Object.entries(LX).forEach(([k, x]) => {
        h += `<rect x="${x - 56}" y="6" width="112" height="26" rx="6" fill="${k === 'D' ? '#3b0a2a' : k === 'S' ? '#1e293b' : '#0f2744'}" stroke="#334155"/>`;
        h += `<text x="${x}" y="23" text-anchor="middle" font-size="10.5" fill="#e2e8f0" font-weight="700">${LNAME[k]}</text>`;
        h += `<line x1="${x}" y1="32" x2="${x}" y2="${H - 6}" stroke="#334155" stroke-dasharray="3 4"/>`;
      });
      let lastCh = -1;
      for (let i = 0; i < pos; i++) {
        const s = SEQ[i], y = TOP + i * ROW + 14;
        if (s.ch !== lastCh) { h += `<text x="${W - 4}" y="${y - 12}" text-anchor="end" font-size="9" fill="#64748b">${CHAPTERS[s.ch]}</text>`; lastCh = s.ch; }
        const x1 = LX[s.f], x2 = LX[s.t], col = KCOL[s.k] || '#94a3b8', cur = i === pos - 1;
        const op = cur ? 1 : 0.42;
        const dash = s.k === 'db' || s.k === 'presence' ? ' stroke-dasharray="5 3"' : '';
        if (s.k === 'lost') {
          const mx = (x1 + x2) / 2;
          h += `<g opacity="${op}"><line x1="${x1}" y1="${y}" x2="${mx}" y2="${y}" stroke="${col}" stroke-width="2" stroke-dasharray="4 3"/>`;
          h += `<text x="${mx}" y="${y + 5}" text-anchor="middle" font-size="16" fill="${col}" font-weight="900">✖</text></g>`;
        } else {
          h += `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${col}" stroke-width="${cur ? 2.6 : 1.6}"${dash} marker-end="url(#ad-m-${s.k})" opacity="${op}"/>`;
        }
        const lx = (x1 + x2) / 2;
        h += `<text x="${lx}" y="${y - 4}" text-anchor="middle" font-size="11" font-family="ui-monospace,monospace" fill="${cur ? '#f8fafc' : '#94a3b8'}" font-weight="${cur ? 700 : 400}">${esc(label(s))}</text>`;
        if (cur) h += `<circle id="ad-dot" r="5" cx="${x1}" cy="${y}" fill="${col}"/>`;
      }
      svg.innerHTML = h;
      if (pos > 0) {
        const s = SEQ[pos - 1], dot = svg.querySelector('#ad-dot');
        const x1 = LX[s.f], x2 = s.k === 'lost' ? (LX[s.f] + LX[s.t]) / 2 : LX[s.t];
        let t = 0;
        const id = ctx.interval(() => {
          t += 0.1; if (!dot.isConnected) return clearInterval(id);
          dot.setAttribute('cx', x1 + (x2 - x1) * Math.min(1, t));
          if (t >= 1) clearInterval(id);
        }, 30);
        const y = TOP + (pos - 1) * ROW;
        if (y > box.scrollTop + box.clientHeight - 60 || y < box.scrollTop) box.scrollTop = Math.max(0, y - box.clientHeight / 2);
      } else box.scrollTop = 0;
    }

    function stateCards() {
      const s = pos ? SEQ[pos - 1].st : [null, '', '—', null, '', '—', 41];
      const p = pos > 1 ? SEQ[pos - 2].st : s;
      const card = (name, rev, text, pend, prev) => {
        const changed = pos > 0 && (prev[0] !== rev || prev[1] !== text || prev[2] !== pend);
        return `<div class="ad-st${changed ? ' flash' : ''}"><h5>${name}</h5>rev <b>${rev == null ? '—' : rev}</b><br><span class="doc">${text ? esc(text) : '(not open)'}</span><br>pending: <b>${esc(pend)}</b></div>`;
      };
      const sv = `<div class="ad-st${pos > 0 && p[6] !== s[6] ? ' flash' : ''}"><h5>Owner (epoch 42)</h5>head_rev <b>${s[6]}</b><br>rows: ${s[6] - 40} after snapshot 40<br>clients: ${s[3] != null ? 2 : s[0] != null ? 1 : 0}</div>`;
      $('#ad-states').innerHTML = card('Alice · c-A1', s[0], s[1], s[2], [p[0], p[1], p[2]]) + sv + card('Bob · c-B4', s[3], s[4], s[5], [p[3], p[4], p[5]]);
    }

    function render() {
      drawSvg(); stateCards();
      $('#ad-pos').textContent = `${pos} / ${SEQ.length}`;
      const curCh = pos ? SEQ[pos - 1].ch : -1;
      root.querySelectorAll('#ad-chips .btn').forEach((b) => b.classList.toggle('sel', +b.dataset.ch === curCh));
      if (!pos) {
        $('#ad-title').textContent = 'Press Next ▶ to send the first message.';
        $('#ad-json').textContent = '—';
        $('#ad-note').innerHTML = 'Lanes: <b>Alice</b>, the <b>collab server</b> that owns doc d7f3, the <b>op log</b> (doc_operations), and <b>Bob</b>.';
        return;
      }
      const s = SEQ[pos - 1];
      $('#ad-title').innerHTML = `<span class="ad-kind" style="background:${KCOL[s.k]}33;color:${KCOL[s.k]}">${s.k.toUpperCase()}</span>${esc(s.title)}`;
      $('#ad-json').innerHTML = hiJson(s.j);
      $('#ad-note').innerHTML = s.n;
    }
    function stop() { if (playing) { clearInterval(playing); playing = null; $('#ad-play').textContent = '▶ Play all'; } }
    $('#ad-next').onclick = () => { stop(); if (pos < SEQ.length) pos++; render(); };
    $('#ad-prev').onclick = () => { stop(); if (pos > 0) pos--; render(); };
    $('#ad-reset').onclick = () => { stop(); pos = 0; render(); };
    $('#ad-play').onclick = () => {
      if (playing) return stop();
      if (pos >= SEQ.length) pos = 0;
      $('#ad-play').textContent = '⏸ Pause';
      playing = ctx.interval(() => { if (pos >= SEQ.length) return stop(); pos++; render(); }, 1300);
    };
    root.querySelectorAll('#ad-chips .btn').forEach((b) => (b.onclick = () => { stop(); pos = SEQ.findIndex((s) => s.ch === +b.dataset.ch) + 1; render(); }));
    render();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 1: doc model explorer                                           */
  /* ------------------------------------------------------------------ */
  const INIT_TEXT = 'Project kickoff\nHello world, this is the plan.\nShip the design doc by Friday.';
  function wireModel(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const ta = $('#ad-ta');
    let text, attrs, log, rev, anchor;
    const key = (a) => JSON.stringify(Object.keys(a).sort().reduce((o, k) => ((o[k] = a[k]), o), {}));

    function reset() {
      text = INIT_TEXT;
      attrs = Array.from({ length: text.length + 1 }, () => ({}));
      attrs[text.indexOf('\n')] = { h: 1 };
      const d = text.indexOf('design doc');
      for (let i = d; i < d + 10; i++) attrs[i] = { b: true };
      const w = text.indexOf('world');
      anchor = { s: w, e: w + 5 };
      log = []; rev = 100;
      ta.value = text;
      $('#ad-lastop').textContent = '— edit the text, or select a word and click a format button —';
      $('#ad-opbytes').textContent = '';
      render();
    }
    function mapPos(pos, p, del, ins, isStart) {
      if (pos > p) pos = pos >= p + del ? pos - del : p;
      if (ins && (pos > p || (pos === p && isStart))) pos += ins;
      return pos;
    }
    function commit(op, desc) {
      rev++;
      log.unshift({ rev, op, desc });
      const env = { type: 'op', client_seq: log.length, base_rev: rev - 1, op };
      $('#ad-lastop').innerHTML = hiJson(env);
      $('#ad-opbytes').textContent = `· op ${JSON.stringify(op).length} B · wire ${JSON.stringify(env).length} B`;
      render();
    }
    function onInput() {
      const nt = ta.value;
      if (nt === text) return;
      let p = 0;
      while (p < text.length && p < nt.length && text[p] === nt[p]) p++;
      let s = 0;
      while (s < text.length - p && s < nt.length - p && text[text.length - 1 - s] === nt[nt.length - 1 - s]) s++;
      const del = text.length - p - s, ins = nt.slice(p, nt.length - s);
      const inh = p > 0 && text[p - 1] !== '\n' ? Object.assign({}, attrs[p - 1]) : {};
      delete inh.h;
      const op = [];
      if (p) op.push({ r: p });
      if (ins) op.push(Object.keys(inh).length ? { i: ins, a: inh } : { i: ins });
      if (del) op.push({ d: del });
      attrs.splice(p, del, ...Array.from(ins, (ch) => (ch === '\n' ? {} : Object.assign({}, inh))));
      anchor = { s: mapPos(anchor.s, p, del, ins.length, true), e: mapPos(anchor.e, p, del, ins.length, false) };
      if (anchor.e < anchor.s) anchor.e = anchor.s;
      text = nt;
      commit(op, ins && del ? 'replace' : ins ? 'insert' : 'delete');
    }
    function selRange() {
      let a = ta.selectionStart, b = ta.selectionEnd;
      if (a === b) {
        while (a > 0 && /\w/.test(text[a - 1])) a--;
        while (b < text.length && /\w/.test(text[b])) b++;
        if (a === b) { a = text.lastIndexOf('\n', a - 1) + 1; b = a; while (b < text.length && /\w/.test(text[b])) b++; }
      }
      return [a, b];
    }
    function fmt(attr, val) {
      if (attr === 'h') {
        const [a] = selRange();
        let n = text.indexOf('\n', a); if (n < 0) n = text.length;
        const on = !attrs[n].h;
        if (on) attrs[n].h = 1; else delete attrs[n].h;
        commit([{ r: n }, { r: 1, a: { h: on ? 1 : null } }], 'block format');
        return;
      }
      const [a, b] = selRange();
      if (a === b) return;
      let all = true;
      for (let i = a; i < b; i++) if (!attrs[i][attr]) all = false;
      for (let i = a; i < b; i++) { if (all) delete attrs[i][attr]; else attrs[i][attr] = val; }
      const op = [];
      if (a) op.push({ r: a });
      op.push({ r: b - a, a: { [attr]: all ? null : val } });
      commit(op, 'format');
      ta.setSelectionRange(a, b);
    }
    function runs() {
      const out = [];
      const full = text + '\n';
      for (let i = 0; i < full.length; i++) {
        const k = key(attrs[i] || {}), last = out[out.length - 1];
        if (last && last.k === k) last.i += full[i];
        else out.push({ i: full[i], k, a: attrs[i] || {} });
      }
      return out.map((r) => (Object.keys(r.a).length ? { i: r.i, a: r.a } : { i: r.i }));
    }
    function tree() {
      const paras = []; let start = 0;
      const full = text + '\n';
      for (let i = 0; i < full.length; i++) {
        if (full[i] !== '\n') continue;
        const children = [];
        for (let j = start; j < i; j++) {
          const a = attrs[j] || {}, marks = Object.keys(a).filter((x) => x !== 'h').sort().map((m) => (m === 'link' ? { link: a[m] } : m));
          const last = children[children.length - 1];
          if (last && JSON.stringify(last.marks || []) === JSON.stringify(marks)) last.text += full[j];
          else children.push(marks.length ? { text: full[j], marks } : { text: full[j] });
        }
        const h = attrs[i] && attrs[i].h;
        paras.push(h ? { type: 'heading', level: 1, children } : { type: 'paragraph', children });
        start = i + 1;
      }
      return { type: 'doc', rev, children: paras };
    }
    function preview() {
      const full = text + '\n';
      let html = '', start = 0;
      for (let i = 0; i < full.length; i++) {
        if (full[i] !== '\n') continue;
        let inner = '', j = start;
        while (j < i) {
          const a = attrs[j] || {}, inA = j >= anchor.s && j < anchor.e;
          let k = j, seg = '';
          while (k < i && key(attrs[k] || {}) === key(a) && (k >= anchor.s && k < anchor.e) === inA) seg += full[k++];
          let h = esc(seg);
          if (a.b) h = `<b>${h}</b>`;
          if (a.i) h = `<i>${h}</i>`;
          if (a.link) h = `<a>${h}</a>`;
          if (inA) h = `<span class="anc" title="comment anchor">${h}</span>`;
          inner += h; j = k;
        }
        html += attrs[i] && attrs[i].h ? `<h3>${inner || '&nbsp;'}</h3>` : `<p>${inner || '&nbsp;'}</p>`;
        start = i + 1;
      }
      return html;
    }
    function render() {
      const r = runs();
      $('#ad-preview').innerHTML = preview();
      $('#ad-runs').textContent = '[\n' + r.map((x) => '  ' + JSON.stringify(x)).join(',\n') + '\n]';
      $('#ad-tree').textContent = JSON.stringify(tree(), null, 1);
      $('#ad-oplog').innerHTML = log.length
        ? log.slice(0, 30).map((l) => `<div><b>rev ${l.rev}</b> <span class="muted">${l.desc}</span> ${esc(JSON.stringify(l.op))}</div>`).join('')
        : '<div class="muted">(no ops yet — head is rev 100)</div>';
      const logBytes = log.reduce((s, l) => s + JSON.stringify(l.op).length + 60, 0);
      const anc = anchor.e > anchor.s ? `"${esc(text.slice(anchor.s, anchor.e))}" [${anchor.s}, ${anchor.e})` : 'collapsed (text deleted)';
      $('#ad-mstats').innerHTML = c.stats([
        { label: 'chars', value: text.length + 1 },
        { label: 'runs (snapshot)', value: r.length },
        { label: 'snapshot bytes', value: JSON.stringify(r).length + ' B' },
        { label: 'ops since snapshot', value: log.length, tone: log.length > 10 ? 'warn' : '' },
        { label: 'op log bytes (~120 B/op + data)', value: logBytes + ' B' },
      ]) + `<div class="small">💬 Comment anchor: <b>${anc}</b></div>`;
    }
    ta.addEventListener('input', onInput);
    $('#ad-fmt-b').onclick = () => fmt('b', true);
    $('#ad-fmt-i').onclick = () => fmt('i', true);
    $('#ad-fmt-l').onclick = () => fmt('link', 'https://example.com/spec');
    $('#ad-fmt-h').onclick = () => fmt('h');
    $('#ad-mreset').onclick = reset;
    $('#ad-demo').onclick = () => {
      reset();
      const steps = [
        () => { const p = text.indexOf('world'); ta.value = text.slice(0, p) + 'big ' + text.slice(p); onInput(); },
        () => { const p = text.indexOf('plan'); ta.setSelectionRange(p, p + 4); fmt('b', true); },
        () => { const p = text.indexOf('this is '); ta.value = text.slice(0, p) + text.slice(p + 8); onInput(); },
        () => { const p = text.indexOf('Ship'); ta.setSelectionRange(p, p); fmt('h'); },
        () => { const p = text.indexOf('Friday'); ta.setSelectionRange(p, p + 6); fmt('link', 'https://example.com/spec'); },
      ];
      steps.forEach((f, i) => ctx.timeout(f, 700 * (i + 1)));
    };
    reset();
  }

  /* ------------------------------------------------------------------ */
  /* Lab 2: idempotent retry demo                                        */
  /* ------------------------------------------------------------------ */
  const WORDS = 'The quick brown fox jumps over the lazy dog near our river'.split(' ');
  function wireRetry(root, ctx) {
    const $ = (s) => root.querySelector(s);
    const lg = sim.logger($('#ad-r-log'), { max: 120 });
    let runId = 0;
    const sync = () => {
      $('#ad-r-req-v').textContent = $('#ad-r-req').value + ' %';
      $('#ad-r-ack-v').textContent = $('#ad-r-ack').value + ' %';
    };
    ['#ad-r-req', '#ad-r-ack'].forEach((s) => $(s).addEventListener('input', sync));
    const preset = (dd, same) => { $('#ad-r-dedupe').checked = dd; $('#ad-r-same').checked = same; run(); };
    $('#ad-r-dedupe-on').onclick = () => preset(true, true);
    $('#ad-r-dedupe-off').onclick = () => preset(false, true);
    $('#ad-r-newseq').onclick = () => preset(true, false);
    $('#ad-r-run').onclick = () => run();
    const wait = (ms) => new Promise((r) => ctx.timeout(r, ms));

    function paint(rows, st) {
      const firstOf = new Set();
      $('#ad-r-text').innerHTML = rows.map((r) => {
        const dup = firstOf.has(r.w); firstOf.add(r.w);
        return `<span class="${dup ? 'dup' : 'ok'}">${esc(WORDS[r.w])}</span>`;
      }).join(' ') || '<span class="muted">(empty)</span>';
      $('#ad-r-rows').innerHTML = `<table class="table"><thead><tr><th>rev</th><th>client_seq</th><th>op</th></tr></thead><tbody>${rows
        .map((r, i) => {
          const dup = rows.findIndex((x) => x.w === r.w) !== i;
          return `<tr><td>${r.rev}</td><td class="${dup ? 'dup' : ''}">${r.seq}</td><td class="${dup ? 'dup' : ''}">{"i":"${esc(WORDS[r.w])} "}${dup ? ' ← DUPLICATE' : ''}</td></tr>`;
        })
        .join('')}</tbody></table>`;
      const dups = rows.length - new Set(rows.map((r) => r.w)).size;
      $('#ad-r-stats').innerHTML = c.stats([
        { label: 'ops typed', value: st.done + ' / ' + WORDS.length },
        { label: 'send attempts', value: st.attempts },
        { label: 'retries', value: st.attempts - st.done - (st.pendingNow ? 1 : 0), tone: 'warn' },
        { label: 'rows written', value: rows.length },
        { label: 'dedupe hits', value: st.hits, tone: st.hits ? 'good' : '' },
        { label: 'duplicate text', value: dups, tone: dups ? 'bad' : 'good', id: 'ad-r-dups' },
      ]);
    }

    async function run() {
      const my = ++runId;
      const dedupe = $('#ad-r-dedupe').checked, same = $('#ad-r-same').checked;
      const pReq = +$('#ad-r-req').value / 100, pAck = +$('#ad-r-ack').value / 100;
      const rand = sim.rng(+$('#ad-r-seed').value || 7);
      const rows = [], seen = new Map(), st = { attempts: 0, done: 0, hits: 0 };
      let rev = 200, seqCounter = 0;
      const wire = $('#ad-r-wire');
      wire.innerHTML = ''; lg.clear();
      lg.log(`client c-T9 · dedupe ${dedupe ? 'ON' : 'OFF'} · ${same ? 'same client_seq on retry' : 'NEW client_seq per attempt'} · loss req ${pReq * 100}% ack ${pAck * 100}%`, 'info');
      paint(rows, st);
      for (let w = 0; w < WORDS.length; w++) {
        let seq = ++seqCounter, acked = false, tries = 0;
        while (!acked && tries < 12) {
          if (my !== runId || ctx.dead) return;
          if (tries > 0 && !same) seq = ++seqCounter;
          tries++; st.attempts++;
          const chip = document.createElement('span');
          chip.className = 'pk'; chip.textContent = `#${seq} ${WORDS[w]}`;
          wire.appendChild(chip);
          await wait(90);
          if (rand() < pReq) {
            chip.classList.add('lost'); chip.title = 'request lost';
            lg.log(`op #${seq} "${WORDS[w]}" → request lost · timeout → retry`, 'warn');
            continue;
          }
          let ackRev;
          if (dedupe && seen.has(seq)) {
            ackRev = seen.get(seq); st.hits++;
            chip.classList.add('dup');
            lg.log(`op #${seq} seen before → ack rev ${ackRev} duplicate:true (no new row)`, 'hit');
          } else {
            rev++; rows.push({ rev, seq, w }); seen.set(seq, rev); ackRev = rev;
            const isDup = rows.filter((r) => r.w === w).length > 1;
            lg.log(`op #${seq} "${WORDS[w]}" committed as rev ${rev}${isDup ? ' ← SAME WORD WRITTEN AGAIN' : ''}`, isDup ? 'err' : 'db');
          }
          paint(rows, st);
          if (rand() < pAck) {
            if (!chip.classList.contains('dup')) chip.classList.add('acklost');
            chip.textContent += ' (ack lost)'; chip.title = 'committed, but the ack was lost';
            lg.log(`ack #${seq} rev ${ackRev} lost → client cannot tell → retry`, 'miss');
            await wait(60);
            continue;
          }
          if (!chip.classList.contains('dup')) chip.classList.add('ok');
          acked = true; st.done++;
        }
        paint(rows, st);
      }
      const dups = rows.length - WORDS.length;
      lg.log(dups ? `❌ ${dups} duplicated word(s) are now permanently in the doc for every collaborator` : '✅ every op written exactly once despite ' + (st.attempts - WORDS.length) + ' retries', dups ? 'err' : 'ok');
    }
    sync();
    run();
  }

  /* ------------------------------------------------------------------ */
  CA.register({
    id: 'api-data-model',
    section: 'framing',
    order: 20,
    title: 'APIs, Protocol & Data Model',
    level: 'Advanced',
    minutes: 50,
    labs: 3,
    tags: ['REST', 'WebSocket', 'ops', 'idempotency', 'revisions', 'schema'],
    summary: 'REST for resources, a WebSocket op protocol for content: open → op → ack → broadcast → presence → reconnect/resync, idempotent retries, error codes, and the documents / doc_operations / doc_snapshots / doc_acl model.',
    render(root, ctx) {
      root.classList.add('m-api-data-model');
      root.innerHTML = STYLE + htmlIntro() + htmlRest() + htmlProtocol() + htmlOps() + htmlModel() + htmlIdem() + htmlErrors() + htmlEnd();
      wireSeq(root, ctx);
      wireModel(root, ctx);
      wireRetry(root, ctx);
    },
  });
})();
