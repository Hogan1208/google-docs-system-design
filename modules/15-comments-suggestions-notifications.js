/* Module 15 — Comments, Suggestions & Notifications: anchors, suggestion ops, mentions, the notification pipeline */
(function () {
  const { c, sim } = CA;
  const M = '.m-comments-suggestions-notifications';

  const CODE = {
    sqlS2: `
-- S2 (DESIGN.md): comments live next to documents in Postgres
CREATE TABLE comments (
  id          UUID PRIMARY KEY,
  doc_id      UUID NOT NULL,
  parent_id   UUID,                                -- replies (one level deep in the UI)
  author_id   BIGINT NOT NULL,
  anchor      JSONB NOT NULL,                      -- {start_rev, start, end} re-mapped through later ops
  body        TEXT NOT NULL,
  resolved    BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX comments_doc ON comments (doc_id, created_at);

-- extensions this module adds (not in the S2 core schema)
ALTER TABLE comments ADD COLUMN quoted_text TEXT;          -- shown when the anchor is orphaned
ALTER TABLE comments ADD COLUMN assignee_id BIGINT;        -- "assign to" action items
CREATE TABLE comment_mentions (comment_id UUID, user_id BIGINT, PRIMARY KEY (comment_id, user_id));
CREATE TABLE notification_prefs (user_id BIGINT PRIMARY KEY,
  email TEXT CHECK (email IN ('all','mentions','none')) DEFAULT 'mentions',
  digest_minutes INT DEFAULT 15, push BOOLEAN DEFAULT true);

-- open a doc: all open threads in one index range scan (avg doc ~3 threads, p99 ~200)
SELECT * FROM comments WHERE doc_id = $1 AND NOT resolved ORDER BY created_at;`,

    outbox: `
-- S3: the comment row and its event commit in ONE transaction on the doc's shard
BEGIN;
INSERT INTO comments (id, doc_id, parent_id, author_id, anchor, body, quoted_text)
     VALUES ($1, $2, NULL, 42, '{"start_rev":9120,"start":118,"end":130}', 'Is this date final? @bob', 'September 14');
INSERT INTO comment_mentions VALUES ($1, 77);
INSERT INTO outbox (aggregate_id, type, payload)
     VALUES ($2, 'comment.created', '{"comment_id":"...","doc_id":"...","author":42,"mentions":[77],"rev":9120}');
COMMIT;
-- CDC/relay tails outbox → Kafka topic comment-events, key = doc_id (per-doc order)`,

    fanout: `
// fan-out worker: comment-events (key doc_id)  →  notifications (key recipient_id)
func (w *Fanout) Handle(ev CommentEvent) error {
    recips := w.recipients(ev)       // thread participants ∪ @mentions ∪ assignee ∪ doc owner (if prefs) − author
    if len(recips) > 500 {           // @all-eng: in-app only, no per-user email / push storm
        return w.inbox.BulkAppend(ev, recips)
    }
    zk := ev.Zookie                  // ACL snapshot the comment was written at
    for _, r := range recips {
        ok, _ := w.authz.Check(r, "commenter", "doc:"+ev.DocID, AtLeastAsFresh(zk))
        if !ok && !ev.Mentions(r) { continue }          // lost access → no notification
        n := Notification{ID: ev.ID + ":" + r, Recipient: r, Kind: ev.KindFor(r), DocID: ev.DocID}
        if !ok { n.Kind = "mention_no_access" }          // "Ann mentioned you" — no content, request-access link
        w.producer.Send("notifications", r, n)           // key = recipient → per-user order, even spread
    }
    return nil                                           // commit offset only after all sends are acked
}`,

    deliver: `
# delivery consumer: notifications (key recipient_id) → dedupe → prefs → digest / push
def handle(n):
    # idempotency: at-least-once Kafka + retries ⇒ duplicates are normal
    if not redis.set(f"ntf:{n.id}:{n.channel}", 1, nx=True, ex=86400):
        metrics.incr("dup_suppressed"); return
    inbox.append(n.recipient, n)                     # in-app bell, always (cheap, idempotent on n.id)
    p = prefs.get(n.recipient)
    if n.kind in ("mention", "assign") and p.push and not presence.is_viewing(n.recipient, n.doc_id):
        push.send(n.recipient, render_push(n))       # rate limit: ≤ 1 push / doc / 2 min per user
    if wants_email(p, n.kind):
        digest.add(n.recipient, n)                   # ZADD digest:{user} ts n.id ; first item arms a timer

def flush_digest(user):                              # timer fires after digest_minutes (default 15)
    items = digest.pop_all(user)
    items = [i for i in items if authz.check(user, "viewer", i.doc_id)]   # re-check at SEND time
    if items: email.send(user, render_digest(items)) # 1 email for k notifications`,

    suggestOps: `
// A suggestion is an ordinary op with attributes — the OT engine transforms it like any edit
// "replace Friday → Monday" while suggesting (sid s7, author carol), doc length 37
[ {retain: 17},
  {retain: 6, attributes: {sugg_del: "s7"}},                 // Friday: NOT deleted, marked
  {insert: "Monday", attributes: {sugg_ins: "s7", author: "carol"}},
  {retain: 14} ]
// accept s7  (editor only)                     // reject s7
[ {retain: 17}, {delete: 6},                    [ {retain: 17},
  {retain: 6, attributes: {sugg_ins: null}},      {retain: 6, attributes: {sugg_del: null}},
  {retain: 14} ]                                  {delete: 6}, {retain: 14} ]`,

    anchorRemap: `
// re-map an anchor through one op (end-exclusive range [start, end))
function mapPos(pos, op, assoc /* -1 = stick left, +1 = stick right */) {
  if (op.type === 'ins') {
    if (op.pos < pos || (op.pos === pos && assoc > 0)) return pos + op.text.length;
    return pos;
  }
  // delete [op.pos, op.pos + op.len)
  if (pos <= op.pos) return pos;
  if (pos >= op.pos + op.len) return pos - op.len;
  return op.pos;                                      // inside the deleted range → collapse
}
function mapAnchor(a, op) {                           // exclusive: edits at the edges stay outside
  const start = mapPos(a.start, op, +1), end = Math.max(start, mapPos(a.end, op, -1));
  return { start, end, start_rev: a.start_rev, orphaned: start === end };
}`,
  };

  // ======================= LAB 1 ENGINE: comment anchors =======================
  const BASE_TEXT = 'Launch is planned for September 14 in all regions, pending the security review.';
  function anchorModel() {
    let nid = 0;
    const chars = BASE_TEXT.split('').map((ch) => ({ id: 'a' + nid++, ch, del: false }));
    const s = BASE_TEXT.indexOf('September 14');
    const st = {
      chars, nid, rev: 0, ops: [], history: [],
      stick: 'exclusive',
      anchors: [{ key: 'c1', who: 'Alice', quote: 'September 14', start_rev: 0,
        naive: { start: s, end: s + 12 }, ot: { start: s, end: s + 12 }, crdt: { from: chars[s].id, to: chars[s + 11].id } }],
    };
    st.history.push(visibleIds(st));
    return st;
  }
  function visible(st) { return st.chars.filter((x) => !x.del); }
  function visibleIds(st) { return visible(st).map((x) => x.id); }
  function text(st) { return visible(st).map((x) => x.ch).join(''); }
  function mapPos(pos, op, assoc) {
    if (op.type === 'ins') {
      if (op.pos < pos || (op.pos === pos && assoc > 0)) return pos + op.text.length;
      return pos;
    }
    if (pos <= op.pos) return pos;
    if (pos >= op.pos + op.len) return pos - op.len;
    return op.pos;
  }
  function mapOt(a, op, stick) {
    // exclusive: start sticks right, end sticks left; inclusive: the reverse (edge inserts join the range)
    const sA = stick === 'exclusive' ? +1 : -1, eA = stick === 'exclusive' ? -1 : +1;
    const start = mapPos(a.start, op, sA);
    const end = Math.max(start, mapPos(a.end, op, eA));
    return { start, end };
  }
  function applyOp(st, op) {
    const vis = visible(st);
    if (op.type === 'ins') {
      const before = op.pos === 0 ? -1 : st.chars.indexOf(vis[op.pos - 1]);
      const fresh = op.text.split('').map((ch) => ({ id: 'n' + st.nid++, ch, del: false, fresh: true }));
      st.chars.forEach((x) => delete x.fresh);
      st.chars.splice(before + 1, 0, ...fresh);
    } else {
      st.chars.forEach((x) => delete x.fresh);
      for (let i = op.pos; i < op.pos + op.len && i < vis.length; i++) vis[i].del = true;
    }
    st.anchors.forEach((a) => { a.ot = mapOt(a.ot, op, st.stick); });
    st.rev++; st.ops.push(op); st.history.push(visibleIds(st));
  }
  // CRDT relative anchor → visible range: all visible chars between the from-char and the to-char (tombstones keep positions)
  function crdtRange(st, a) {
    const i0 = st.chars.findIndex((x) => x.id === a.crdt.from), i1 = st.chars.findIndex((x) => x.id === a.crdt.to);
    const vis = visible(st); const set = new Set();
    for (let i = i0; i <= i1; i++) if (!st.chars[i].del) set.add(st.chars[i].id);
    if (!set.size) return { start: -1, end: -1, ids: set };
    const idx = vis.map((x, i) => (set.has(x.id) ? i : -1)).filter((i) => i >= 0);
    return { start: idx[0], end: idx[idx.length - 1] + 1, ids: set };
  }
  function rangeFor(st, a, strat) {
    const len = visible(st).length;
    if (strat === 'naive') return { start: Math.min(a.naive.start, len), end: Math.min(a.naive.end, len) };
    if (strat === 'ot') return a.ot;
    return crdtRange(st, a);
  }
  function classify(st, a, r, strat) {
    const t = text(st);
    if (strat === 'naive') {
      const tr = crdtRange(st, a);
      const truthTxt = tr.start < 0 ? null : t.slice(tr.start, tr.end);
      if (r.end <= r.start || t.slice(r.start, r.end) !== truthTxt) return { cls: 'drift', label: 'points at the wrong text' };
    }
    if (r.start < 0 || r.end <= r.start) return { cls: 'orphan', label: 'orphaned — show quoted text' };
    const cur = t.slice(r.start, r.end);
    if (cur === a.quote) return { cls: 'ok', label: 'attached' };
    if (cur.length < a.quote.length) return { cls: 'shrunk', label: 'attached · shrunk' };
    return { cls: 'grew', label: 'attached · text edited' };
  }

  // ======================= LAB 2 ENGINE: suggestion mode =======================
  const SUG_TEXT = 'Ship the beta on Friday to all users after the load test.';
  const SUG_COLORS = ['#a78bfa', '#f472b6', '#38bdf8', '#fb923c', '#34d399', '#facc15'];

  // ======================= LAB 3 ENGINE: notification pipeline =======================
  const KINDS = [['reply', 0.5], ['mention', 0.3], ['suggestion', 0.15], ['assign', 0.05]];
  function pickKind(r) { let u = r(); for (const [k, p] of KINDS) { if ((u -= p) < 0) return k; } return 'reply'; }

  // ======================= HTML =======================
  function htmlStyle() {
    return `<style>
  ${M} .cs-grid2 { display:grid; grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap:12px; }
  @media (max-width: 900px) { ${M} .cs-grid2 { grid-template-columns: 1fr; } }
  ${M} .cs-row { display:grid; grid-template-columns: 118px minmax(0,1fr); gap:10px; align-items:start; margin:6px 0; }
  ${M} .cs-row .cs-lbl { font-size:12px; color:var(--muted); padding-top:8px; line-height:1.3; }
  ${M} .cs-row .cs-lbl b { display:block; color:var(--text); font-size:12.5px; }
  ${M} .cs-doc { font-family: Georgia, 'Times New Roman', serif; font-size:16px; line-height:1.9; background:#f8fafc; color:#0f172a; border-radius:8px; padding:6px 12px; min-height:34px; word-break:break-word; }
  ${M} .cs-doc .h1 { background:#fde047; border-bottom:2px solid #ca8a04; }
  ${M} .cs-doc .h2 { box-shadow: inset 0 -4px 0 #a78bfa; }
  ${M} .cs-doc .h1.h2 { background:#fde047; box-shadow: inset 0 -4px 0 #7c3aed; }
  ${M} .cs-doc .fresh { color:#1d4ed8; font-weight:700; animation: csFlash 1.2s ease-out; }
  ${M} .cs-doc .tomb { color:#ef4444; text-decoration: line-through; opacity:.45; font-size:12px; }
  @keyframes csFlash { from { background:#93c5fd; } to { background:transparent; } }
  ${M} .cs-status { display:flex; gap:8px; flex-wrap:wrap; margin-top:3px; font-size:12px; }
  ${M} .cs-pill { font-family:var(--mono); font-size:11.5px; padding:1px 8px; border-radius:999px; font-weight:700; }
  ${M} .cs-pill.ok { background:#14532d; color:#bbf7d0; } ${M} .cs-pill.shrunk { background:#713f12; color:#fde68a; }
  ${M} .cs-pill.grew { background:#1e3a8a; color:#bfdbfe; } ${M} .cs-pill.orphan { background:#3f3f46; color:#e4e4e7; }
  ${M} .cs-pill.drift { background:#7f1d1d; color:#fecaca; }
  ${M} .cs-json { font-family:var(--mono); font-size:11.5px; background:#050913; border:1px solid var(--border); border-radius:8px; padding:8px 10px; color:#a5f3fc; white-space:pre-wrap; word-break:break-all; max-height:210px; overflow:auto; margin:0; }
  ${M} .cs-sdoc { font-family: Georgia, serif; font-size:17px; line-height:2; background:#f8fafc; color:#0f172a; border-radius:8px; padding:10px 14px; user-select:none; }
  ${M} .cs-sdoc span.c { cursor:pointer; border-radius:2px; }
  ${M} .cs-sdoc span.c:hover { background:#e2e8f0; }
  ${M} .cs-sdoc span.sel { background:#bfdbfe !important; }
  ${M} .cs-sdoc span.ins { text-decoration: underline; text-decoration-thickness:2px; }
  ${M} .cs-sdoc span.del { text-decoration: line-through; text-decoration-thickness:2px; }
  ${M} .cs-sdoc span.bob { background:#dcfce7; }
  ${M} .cs-sugg { border:1px solid var(--border); border-left:4px solid; border-radius:8px; padding:6px 10px; margin:6px 0; background:var(--bg2); font-size:13px; display:flex; justify-content:space-between; gap:8px; align-items:center; }
  ${M} .cs-sugg .who { font-weight:700; } ${M} .cs-sugg code { font-size:12px; }
  ${M} .cs-preview { font-size:13px; color:var(--muted); margin:4px 0; } ${M} .cs-preview b { color:var(--text); font-weight:600; font-family:Georgia,serif; }
  ${M} canvas.cs-pipe { width:100%; height:330px; display:block; background:#070b16; border:1px solid var(--border); border-radius:8px; }
  ${M} canvas.cs-lag { width:100%; height:170px; display:block; background:#070b16; border:1px solid var(--border); border-radius:8px; margin-top:8px; }
  ${M} .cs-ctlgrid { display:grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap:6px 14px; margin:8px 0; font-size:13px; }
  ${M} .cs-ctlgrid label { display:flex; align-items:center; gap:8px; justify-content:space-between; }
  ${M} .cs-ctlgrid input[type=range] { width:110px; }
  ${M} .cs-ctlgrid label.ck { justify-content:flex-start; }
  ${M} .cs-mini { font-size:12px; color:var(--muted); }
</style>`;
  }

  function htmlIntro() {
    return `
<h2>1. Why the "side features" are a system of their own</h2>
<p>Comments, suggestions and notifications look like CRUD bolted onto the editor. They are not. A comment is <b>attached to text that other people are rewriting in real time</b>; a suggestion is an <b>edit that hasn't happened yet</b> but must survive every concurrent edit; and a notification is a <b>fan-out</b> that must be timely, de-duplicated, batched, and must <b>never leak content to someone who has lost access</b>.</p>
${c.stats([
  { label: 'DAU at S5', value: '250 M' },
  { label: 'Comments + replies / day (~0.4 per DAU)', value: '~100 M', tone: 'warn' },
  { label: 'comment-events peak', value: '~4 K/s' },
  { label: 'Notification events / day (~3 recipients each)', value: '~300 M', tone: 'warn' },
  { label: 'Emails / day after digesting', value: '~60 M', tone: 'good' },
  { label: 'Comment storage (~500 B each)', value: '~50 GB/day' },
])}
<p>Compare with the editing path: 15 M op msgs/s at S5. Comment <i>writes</i> are ~4 000× rarer — the hard part is not throughput but <b>correctness under concurrency</b> (anchors, suggestions) and <b>fan-out under bursts</b> (one <code>@all-eng</code> mention = 5 000 notifications in one second).</p>
${c.table(['Feature', 'Core problem', 'Mechanism', 'Where it lives'], [
  ['Comment anchor', 'Text under the comment moves, shrinks, or is deleted by others', 'Anchor = range re-mapped through ops (OT) or relative positions (CRDT); keep the quoted text', 'Doc model annotation or <code>comments.anchor {start_rev,start,end}</code>'],
  ['Suggestion mode', 'An edit that must stay pending, be attributable, and be accepted/rejected later', 'Ordinary ops with <code>sugg_ins</code>/<code>sugg_del</code> attributes; accept/reject are ops too', 'Op log (same OT engine)'],
  ['@mention / assign', 'Mentioned person may not have access', 'ACL check at send time; prompt to share; no content without access', 'Comment service + authz'],
  ['Notifications', 'Bursts, duplicates, spam, stale access', 'Outbox → Kafka → fan-out → dedupe → digest → email / push / inbox', 'Async pipeline (S3+)'],
])}
${c.callout('key', 'The staff-level framing', 'Keep <b>the editor hot path ignorant of notifications</b>: committing an op or a comment must never wait on email. Everything after the commit is an <b>at-least-once</b> pipeline, so every step must be <b>idempotent</b>, and the access check moves to the <b>last responsible moment</b> — when the email is rendered.')}`;
  }

  function htmlDb() {
    return `
<h2>2. Data model and the database at every stage</h2>
<p>Comments are small, rare, and almost always read <b>per document</b> ("load all threads for this doc"), so they follow the doc: same database, same shard, same Spanner interleave. Notifications are read <b>per user</b> ("my bell"), so they need a second, user-keyed home. That's the same "two access patterns" lesson as <code>user_docs</code> in sharing.</p>
${c.tabs([
  { label: 'S0–S1', html: `
<p><b>S0</b> has no comments. <b>S1</b> (one box, 50 opens/s) can add a <code>comments</code> table in the same Postgres and send emails <b>synchronously</b> from the request handler — fine at 10 K MAU, but an SMTP timeout now blocks the comment POST.</p>
${c.callout('warn', 'What breaks first', 'Synchronous email in the request path. A 3 s SMTP stall at 50 req/s ties up 150 workers. Move sending to a job queue (a Postgres <code>jobs</code> table + worker) even at S1.')}` },
  { label: 'S2', html: `
<p><b>DESIGN.md S2 schema</b>: <code>comments</code> next to <code>documents</code>, indexed by <code>(doc_id, created_at)</code>. The anchor is stored as offsets <i>at a revision</i> and re-mapped through later ops on read. Notifications go through a <b>Redis-backed job queue</b>; the in-app inbox is a Postgres table keyed by user.</p>
${c.code(CODE.sqlS2, { lang: 'sql', title: 'comments + extensions' })}
${c.table(['Query', 'Rate at S2', 'Cost'], [
  ['Load threads on open', '3 K opens/s', '1 index range scan, ~1 ms'],
  ['Post comment', '~25/s (200 K DAU × 0.4 / 86 400 × 3 peak)', '1 insert + mention rows'],
  ['Re-map anchor', 'per open, per thread', 'transform through ops since <code>start_rev</code> — cheap if rebased often'],
])}` },
  { label: 'S3', html: `
<p><b>Sharded by <code>doc_id</code></b> (64 shards) together with <code>documents</code> and <code>outbox</code>, so "insert comment + insert outbox row" is a <b>single-shard transaction</b>. A relay publishes to Kafka <code>comment-events</code> (key <code>doc_id</code>). Notifications get their own store keyed by <code>recipient_id</code>.</p>
${c.code(CODE.outbox, { lang: 'sql', title: 'transactional outbox' })}
${c.table(['Store', 'Key', 'Serves'], [
  ['<code>comments</code> (sharded SQL)', '<code>doc_id</code>', 'threads per doc'],
  ['Kafka <code>comment-events</code>', 'key <code>doc_id</code>', 'fan-out, search indexing of comment text, audit'],
  ['Kafka <code>notifications</code>', 'key <code>recipient_id</code>', 'delivery consumers (per-user order)'],
  ['<code>inbox</code> (Cassandra / Bigtable)', '<code>(user_id, ts DESC, notif_id)</code>', 'the bell; TTL 90 days'],
  ['Redis', '<code>ntf:{id}:{channel}</code>, <code>digest:{user}</code>', 'dedupe (SET NX EX 86400), digest buffers (ZSET)'],
])}` },
  { label: 'S4', html: `
<p>Anchors move <b>into the doc model</b> as annotation ranges, so the doc session server transforms them with every op at zero extra cost, and snapshots carry them. The <code>comments</code> row keeps the body and the <code>quoted_text</code>; the anchor column becomes a cache refreshed at snapshot/compaction time. Delivery is split by channel (push, email, inbox) with per-channel consumer groups and rate limits.</p>
${c.callout('info', 'Why move anchors into the model?', 'At S4 ops older than 30 days are compacted into history chunks in GCS. A lazily re-mapped anchor with <code>start_rev</code> 90 days ago would need those chunks to be fetched and replayed. Storing anchors in the snapshot means "current anchor" is always available for free.')}` },
  { label: 'S5', html: `
<p><b>Spanner</b>: <code>comments</code> is <code>INTERLEAVE IN PARENT documents</code> (co-located by <code>doc_id</code>, in the doc's home region). Notification pipelines run <b>per region</b>; the recipient's inbox lives in the <b>recipient's</b> region. Email is rendered in the doc's home region (data residency) and only the rendered message crosses borders.</p>
${c.code(`CREATE TABLE comments (
  doc_id STRING(36) NOT NULL, comment_id STRING(36) NOT NULL, parent_id STRING(36),
  author_id INT64 NOT NULL, anchor JSON, quoted_text STRING(MAX), body STRING(MAX),
  resolved BOOL NOT NULL, created_at TIMESTAMP NOT NULL OPTIONS (allow_commit_timestamp = true)
) PRIMARY KEY (doc_id, comment_id), INTERLEAVE IN PARENT documents ON DELETE CASCADE;`, { lang: 'sql', title: 'Spanner (S5)' })}` },
])}`;
  }

  function htmlAnchors() {
    return `
<h2>3. Comment anchors: pinning a note to text that keeps moving</h2>
<p>Alice comments on "September 14". Bob, typing in the same paragraph, inserts words before it, edits inside it, deletes half of it. The comment must <b>follow the text</b>, <b>shrink</b> with partial deletes, and become <b>orphaned</b> (still visible in the sidebar with its quoted text, not silently lost) when the text is gone. Three ways to store the anchor:</p>
${c.table(['Strategy', 'Stored as', 'Correct?', 'Cost'], [
  ['Naive offsets', '<code>{start: 22, end: 34}</code> forever', '❌ drifts on the first insert before it', 'zero'],
  ['OT re-map (DESIGN.md S2)', '<code>{start_rev, start, end}</code>, transformed through every later op', '✅ if every op is applied, in order', 'O(ops since start_rev) per read → rebase at snapshot; S4: anchors in the doc model'],
  ['CRDT relative positions', '<code>{from: charId, to: charId}</code>', '✅ order-independent, works offline', 'tombstones must be kept while referenced'],
])}
${c.lab('Comment anchor lab — watch a comment move, shrink and orphan', 'The three rows show the <b>same document</b>, each with the comment anchor stored a different way (yellow = Alice\'s comment, purple underline = Carol\'s). Apply Bob\'s remote edits and watch which rows still highlight the right words. Switch <b>edge behaviour</b> before inserting exactly at the boundary. <b>Carol comments from a stale revision</b> shows why the schema stores <code>start_rev</code>.', `
<div class="controls">
  <label>edge behaviour <select id="cs-an-stick"><option value="exclusive">exclusive — inserts at edges stay outside</option><option value="inclusive">inclusive — inserts at edges join</option></select></label>
  <label><input type="checkbox" id="cs-an-tomb"> show CRDT tombstones</label>
  <button class="btn btn-sm btn-ghost" id="cs-an-reset">reset</button>
</div>
<div class="controls">
  <span class="cs-mini">Bob edits:</span>
  <button class="btn btn-sm" id="cs-an-pre">insert "Update: " at 0</button>
  <button class="btn btn-sm" id="cs-an-edge-s">insert at start edge</button>
  <button class="btn btn-sm" id="cs-an-in">insert inside</button>
  <button class="btn btn-sm" id="cs-an-edge-e">insert at end edge</button>
  <button class="btn btn-sm btn-danger" id="cs-an-delpart">delete across start</button>
  <button class="btn btn-sm btn-danger" id="cs-an-delall">delete all of it</button>
</div>
<div class="controls">
  <button class="btn btn-sm btn-primary" id="cs-an-stale">Carol comments from rev−2</button>
  <button class="btn btn-sm" id="cs-an-reanchor">re-anchor orphan by quote</button>
  <span class="cs-mini">manual op:</span>
  <select id="cs-an-op"><option value="ins">insert</option><option value="del">delete</option></select>
  <label>pos <input id="cs-an-pos" type="number" min="0" value="0" style="width:60px"></label>
  <input type="text" id="cs-an-arg" value="NEW " style="width:90px" title="text to insert, or length to delete">
  <button class="btn btn-sm" id="cs-an-apply">apply</button>
</div>
<div class="cs-row"><div class="cs-lbl"><b>Naive offsets</b>stored once</div><div><div class="cs-doc" id="cs-an-naive"></div><div class="cs-status" id="cs-an-naive-st"></div></div></div>
<div class="cs-row"><div class="cs-lbl"><b>OT re-map</b>{start_rev,start,end}</div><div><div class="cs-doc" id="cs-an-ot"></div><div class="cs-status" id="cs-an-ot-st"></div></div></div>
<div class="cs-row"><div class="cs-lbl"><b>CRDT relative</b>{from,to} char ids</div><div><div class="cs-doc" id="cs-an-crdt"></div><div class="cs-status" id="cs-an-crdt-st"></div></div></div>
${c.stats([
  { id: 'cs-an-s-rev', label: 'head rev', value: '0' },
  { id: 'cs-an-s-len', label: 'doc length (visible)', value: String(BASE_TEXT.length) },
  { id: 'cs-an-s-tomb', label: 'CRDT tombstones kept', value: '0' },
  { id: 'cs-an-s-wrong', label: 'naive anchors now wrong', value: '0' },
])}
<div class="cs-grid2">
  <div><div class="cs-mini">stored anchor (OT row, as in <code>comments.anchor</code>) and CRDT ids</div><pre class="cs-json" id="cs-an-json"></pre></div>
  <div><div class="cs-mini">transform log</div><div id="cs-an-log"></div></div>
</div>`)}
${c.callout('tip', 'What to notice in the lab', `
<ul>
<li><b>Insert "Update: "</b> once: the naive row now highlights the wrong words; OT and CRDT both shift by 8.</li>
<li><b>Edge behaviour</b> is a product decision: Google Docs keeps edits at the boundary <i>outside</i> the comment (exclusive), but bold/links typically extend at the end (inclusive at end). OT needs this as an explicit <i>assoc</i> per endpoint; CRDTs get it from which neighbour char the insert attaches to.</li>
<li><b>Delete all of it</b>: OT collapses to an empty range at one position and CRDT has no visible char left. Both say "orphaned" — the UI shows the comment with the <b>quoted text</b> ("Original text: September 14"). Undo of Bob's delete re-inserts <i>new</i> chars, so the anchor does not come back by itself; re-anchoring by quote is a heuristic.</li>
<li><b>Carol from rev−2</b>: her offsets are relative to an old revision. Storing them without transforming them (naive) attaches her comment to the wrong words — that's why the schema has <code>start_rev</code>.</li>
</ul>`)}
${c.code(CODE.anchorRemap, { lang: 'javascript', title: 'anchor re-map through one op (OT)' })}
${c.details('Lazy re-map vs anchors in the doc model — which one at which stage?', `
<p><b>S2 (lazy):</b> store <code>{start_rev, start, end}</code>; on doc open the collab server transforms each open thread's anchor through ops <code>start_rev+1 … head</code>. With snapshots every ~100 ops and a <b>rebase</b> job that rewrites <code>anchor</code> to the snapshot rev, the replay is short.</p>
<p><b>S4+ (in-model):</b> anchors become annotation ranges inside the document model; every op the OT engine applies maps them for free, and they're persisted in snapshots. This avoids replaying compacted history (ops older than 30 days are in GCS chunks) and keeps anchors consistent with what each client sees at each revision. Clients render the range locally from the same model, so there is never a "server says the comment is here, client says there" disagreement.</p>
<p><b>Trade-off:</b> in-model anchors grow the snapshot (a doc with 2 000 resolved comments carries 2 000 ranges) → drop anchors of resolved threads older than N days and keep only <code>quoted_text</code>.</p>`)}`;
  }

  function htmlSuggest() {
    return `
<h2>4. Suggestion mode: edits that haven't happened yet</h2>
<p>A suggestion is <b>not</b> a separate object with offsets (that would need its own anchor maintenance and conflict logic). It is an <b>ordinary op carrying attributes</b>: suggested insertions are real characters marked <code>sugg_ins</code>, suggested deletions are <b>retained</b> characters marked <code>sugg_del</code>. The OT engine transforms suggestions like any other edit, so concurrency, undo, history and offline all just work. Accept and reject are <b>ops too</b>.</p>
${c.code(CODE.suggestOps, { lang: 'javascript', title: 'suggestion = attributed op; accept/reject = ops' })}
${c.lab('Suggestion mode — tracked ops with accept / reject', 'Click a word to select it (shift-click to extend). Type a replacement and press <b>Replace</b>, or <b>Delete</b> / <b>Insert after</b>. In <b>Suggesting</b> mode nothing is really deleted — watch the generated op. Then let Bob (an editor) edit concurrently, and accept or reject suggestions. Switch your role to <b>commenter</b> and try to cheat.', `
<div class="controls">
  <label>your role <select id="cs-sg-role"><option value="editor">editor (Carol)</option><option value="commenter">commenter (Carol)</option></select></label>
  <label>mode <select id="cs-sg-mode"><option value="suggesting">Suggesting</option><option value="editing">Editing</option></select></label>
  <button class="btn btn-sm btn-ghost" id="cs-sg-reset">reset</button>
</div>
<div class="cs-sdoc" id="cs-sg-doc"></div>
<div class="controls" style="margin-top:8px">
  <span class="cs-mini" id="cs-sg-selinfo">selection: none</span>
  <input type="text" id="cs-sg-text" value="Monday" style="width:130px">
  <button class="btn btn-sm btn-primary" id="cs-sg-replace">Replace</button>
  <button class="btn btn-sm" id="cs-sg-insert">Insert after</button>
  <button class="btn btn-sm btn-danger" id="cs-sg-delete">Delete</button>
  <button class="btn btn-sm" id="cs-sg-demo">demo: Friday → Monday</button>
</div>
<div class="controls">
  <span class="cs-mini">concurrent:</span>
  <button class="btn btn-sm" id="cs-sg-bob1">Bob inserts "public " before "beta"</button>
  <button class="btn btn-sm" id="cs-sg-bob2">Bob deletes "on Friday"</button>
  <button class="btn btn-sm btn-danger" id="cs-sg-cheat">commenter sends a raw delete</button>
</div>
<div class="cs-grid2">
  <div>
    <div class="cs-mini">suggestions (sidebar)</div>
    <div id="cs-sg-list"></div>
    <div class="controls"><button class="btn btn-sm" id="cs-sg-accall">accept all</button><button class="btn btn-sm" id="cs-sg-rejall">reject all</button></div>
    <div class="cs-preview">if all accepted: <b id="cs-sg-pa"></b></div>
    <div class="cs-preview">if all rejected: <b id="cs-sg-pr"></b></div>
  </div>
  <div>
    <div class="cs-mini">last op sent to the server</div>
    <pre class="cs-json" id="cs-sg-ops"></pre>
    <div id="cs-sg-log"></div>
  </div>
</div>`)}
${c.callout('tip', 'What to notice in the lab', `
<ul>
<li>A suggested replace is <b>retain-with-attribute + insert-with-attribute</b>; document length grows. Nothing is lost until an editor accepts.</li>
<li>Bob's insert before "beta" shifts the suggestion — no special logic; it's just OT on ordinary ops.</li>
<li>Bob deleting the text under a pending suggestion makes the suggestion moot; the sidebar entry disappears because its characters are gone. That is a <b>semantic</b> conflict OT does not "resolve" — product policy decides (Docs drops it; you could instead notify the suggester).</li>
<li>As <b>commenter</b> you can still suggest; a raw delete is rejected by the server because it classifies the op from its content, not from a client-supplied flag (see Permissions).</li>
</ul>`)}
${c.code(`// server-side gate for commenters (doc session server, no RPC)
function allowedForCommenter(op) {
  return op.every((c) =>
    (c.retain && (!c.attributes || onlyKeys(c.attributes, ['sugg_del', 'sugg_ins'])))  // mark / unmark own
    || (c.insert && c.attributes && c.attributes.sugg_ins)                              // suggested insert
    || (c.delete && deletesOnlyOwnSuggestedInserts(c)));                                // retract own suggestion
}`, { lang: 'javascript', title: 'commenter op validation' })}
${c.details('Accepting a suggestion that overlaps another suggestion', `<p>Two commenters suggest different replacements for "Friday". Both mark the same chars <code>sugg_del</code> (attribute values become a set: <code>{s7, s9}</code>) and both insert their text. Accepting s7 deletes "Friday" and keeps "Monday"; s9's deletion is now moot and its insertion "Tuesday" remains a pending suggestion next to "Monday". Docs shows it; the editor rejects it. Keep attributes as sets and make accept/reject touch only its own sid.</p>`)}`;
  }

  function htmlMentions() {
    return `
<h2>5. @mentions, assignments and access at send time</h2>
<p>Typing <code>@bob</code> in a comment does three things: it adds Bob to the thread's recipients, it may <b>assign</b> the comment to Bob (an action item that shows in his "assigned to me" list), and it must decide what to do if <b>Bob can't see the doc</b>.</p>
${c.steps([
  { title: 'Composer (client)', html: 'Autocomplete from the doc\'s collaborators first, then the org directory. If the picked user lacks access, the client shows "Bob doesn\'t have access — share as <b>commenter</b>?" <b>before</b> posting.' },
  { title: 'Comment service (write)', html: 'Insert comment + <code>comment_mentions</code> + outbox row in one transaction on the doc shard. Store the <b>zookie</b> returned by the authz check of the author (see Permissions) with the event.' },
  { title: 'Fan-out worker', html: 'Recipients = thread participants ∪ mentions ∪ assignee ∪ owner (per prefs) − author. Check each recipient <code>at_least_as_fresh(zookie)</code>. No access → a contentless "Ann mentioned you in a doc — request access" notice, never the comment text.' },
  { title: 'Delivery (send time)', html: 'Re-check access <b>when the email or push is rendered</b> — the digest may flush 15 minutes later and the user may have been removed in between.' },
])}
${c.code(CODE.fanout, { lang: 'go', title: 'fan-out worker' })}
${c.callout('warn', 'Group mentions', '<code>@eng-all</code> (5 000 members) or a comment on a doc shared with the whole domain can produce thousands of notifications from one keystroke. Policy: groups &gt; 500 → in-app only, no email/push; rate-limit mentions per author (e.g. 50 recipients/min) to stop abuse.')}`;
  }

  function htmlPipeline() {
    return `
<h2>6. The notification pipeline: outbox → Kafka → fan-out → delivery</h2>
${c.diagram(`comment POST ─► comment service ──txn──► comments + outbox (doc shard)
                                              │ CDC relay
                                              ▼
                         Kafka comment-events (key doc_id)  ── search indexer, audit
                                              │
                                     fan-out workers  ── authz check (zookie), prefs, group expand
                                              ▼
                     Kafka notifications (key recipient_id, 48–96 partitions/region)
                                              │
            delivery consumers ─► dedupe (Redis SET NX EX) ─► inbox (Bigtable)   ← bell, always
                                              ├─► push  (mentions/assign, not if viewing the doc)
                                              └─► digest buffer ─► email (k items → 1 email)`, 'Every arrow is at-least-once; every box is idempotent.')}
${c.table(['Stage', 'Rate at S5 (avg / peak)', 'Sizing'], [
  ['comment-events', '~1.2 K/s / ~4 K/s', '12–24 partitions; tiny'],
  ['notifications', '~3.5 K/s / ~12 K/s (bursts 50 K/s)', 'consumer ≈ 300–500 msg/s (Redis + inbox write) → ~40 consumers at peak, partitions ≥ consumers'],
  ['push', '~1.2 K/s', 'APNs/FCM, batched HTTP/2'],
  ['email', '~700/s avg (60 M/day)', 'SMTP relay pool; per-domain throttles'],
])}
${c.lab('Notification pipeline simulator — partitions, lag, rebalance, dedupe, digest', 'Notifications flow left → right. Each partition bar fills with <b>lag</b> (unprocessed messages). Fire the <b>@all-eng burst</b> with key = <code>doc_id</code>, then with key = <code>recipient_id</code>. <b>Crash a consumer</b> with dedupe off and count duplicate emails; compare eager vs cooperative rebalancing. Simulated time runs at 1× (real time) or 4×.', `
<div class="cs-ctlgrid">
  <label>events/s <input type="range" id="cs-np-rate" min="50" max="800" step="10" value="200"><span class="control-val" id="cs-np-rate-v">200</span></label>
  <label>consumers <input type="range" id="cs-np-cons" min="1" max="12" step="1" value="4"><span class="control-val" id="cs-np-cons-v">4</span></label>
  <label>consumer msg/s <input type="range" id="cs-np-speed" min="20" max="200" step="5" value="80"><span class="control-val" id="cs-np-speed-v">80</span></label>
  <label>redelivery % <input type="range" id="cs-np-redeliv" min="0" max="10" step="0.5" value="1"><span class="control-val" id="cs-np-redeliv-v">1</span></label>
  <label>digest window (s) <input type="range" id="cs-np-digest" min="0" max="60" step="5" value="15"><span class="control-val" id="cs-np-digest-v">15</span></label>
  <label>partitions <select id="cs-np-parts"><option>6</option><option selected>12</option><option>24</option></select></label>
  <label>partition key <select id="cs-np-key"><option value="recipient">recipient_id</option><option value="doc">doc_id</option></select></label>
  <label>rebalance <select id="cs-np-rebal"><option value="eager">eager (stop-the-world)</option><option value="coop">cooperative-sticky</option></select></label>
  <label>offset commit every <select id="cs-np-commit"><option value="1">1 s</option><option value="5" selected>5 s</option></select></label>
  <label class="ck"><input type="checkbox" id="cs-np-dedupe" checked> dedupe (SET NX EX)</label>
  <label class="ck"><input type="checkbox" id="cs-np-bigpol"> groups &gt; 500 → in-app only</label>
  <label>sim speed <select id="cs-np-x"><option value="1">1×</option><option value="4">4×</option></select></label>
</div>
<div class="controls">
  <button class="btn btn-sm btn-primary" id="cs-np-burst">@all-eng burst (5 000)</button>
  <button class="btn btn-sm btn-danger" id="cs-np-crash">crash a consumer</button>
  <button class="btn btn-sm" id="cs-np-revive">add consumer back</button>
  <button class="btn btn-sm" id="cs-np-pause">pause</button>
  <button class="btn btn-sm btn-ghost" id="cs-np-reset">reset</button>
</div>
<canvas class="cs-pipe" id="cs-np-canvas"></canvas>
${c.stats([
  { id: 'cs-np-s-lag', label: 'total lag (msgs)', value: '0' },
  { id: 'cs-np-s-maxlag', label: 'hottest partition lag', value: '0' },
  { id: 'cs-np-s-p95', label: 'p95 event → push (last 10 s)', value: '—' },
  { id: 'cs-np-s-email', label: 'emails sent', value: '0' },
  { id: 'cs-np-s-ratio', label: 'notifications per email (digest)', value: '—' },
  { id: 'cs-np-s-push', label: 'pushes sent', value: '0' },
  { id: 'cs-np-s-dup', label: 'duplicates delivered', value: '0' },
  { id: 'cs-np-s-sup', label: 'duplicates suppressed', value: '0' },
])}
<canvas class="cs-lag" id="cs-np-lag"></canvas>
<div id="cs-np-log"></div>`)}
${c.callout('tip', 'What to notice in the lab', `
<ul>
<li><b>Key by doc_id</b> + burst: all 5 000 land on <b>one</b> partition; one consumer drains it alone while the rest idle — p95 push latency explodes. Key by <code>recipient_id</code> and the same burst spreads over every partition.</li>
<li><b>Crash</b> with <b>eager</b> rebalancing: every partition pauses; with <b>cooperative-sticky</b> only the dead consumer's partitions move.</li>
<li>Messages processed after the last <b>offset commit</b> are re-delivered to the new owner. With dedupe off they become <b>duplicate emails/pushes</b>; a 5 s commit interval re-delivers ~5× more than 1 s.</li>
<li>A longer <b>digest window</b> cuts emails several-fold at the cost of freshness; pushes stay immediate.</li>
<li>Fewer consumers than needed (e.g. 2 × 80/s for 200/s) → lag grows without bound. More consumers than partitions → the extras sit idle.</li>
</ul>`)}`;
  }

  function htmlDelivery() {
    return `
<h2>7. Delivery: dedupe, digests, channels, preferences</h2>
${c.code(CODE.deliver, { lang: 'python', title: 'delivery consumer' })}
${c.table(['Concern', 'Mechanism', 'Number'], [
  ['Duplicates (at-least-once)', 'Deterministic <code>notif_id = event_id:recipient</code>; <code>SET ntf:{id}:{channel} 1 NX EX 86400</code>', '~12 K/s × 24 h ≈ 1 B keys × ~60 B ≈ 60 GB Redis → shard, or a Bloom-filter tier'],
  ['Email fatigue', 'Per-user digest buffer; first item arms a timer (default 15 min); reply-heavy threads collapse into one email', '~300 M events → ~60 M emails/day (≈ 5:1)'],
  ['Push spam', 'Only mentions/assignments; suppressed if presence says the user is viewing the doc; ≤ 1 push/doc/2 min', '~100 M pushes/day'],
  ['Ordering', 'Key = <code>recipient_id</code> keeps per-user order; cross-user order doesn\'t matter', '—'],
  ['Stale access', 'Re-check authz at render/send time; contentless notice otherwise', 'adds ~1 check per email (cached)'],
  ['Unsubscribe / bounce', 'Prefs read at send time; hard bounces disable email channel', 'RFC 8058 one-click unsubscribe'],
])}
${c.details('Exactly-once? Why not Kafka transactions?', `<p>Kafka transactions give exactly-once <b>within Kafka</b> (consume → produce → commit atomically). The moment you call an SMTP server or APNs, you are outside the transaction: the email can be sent and the consumer crash before the commit. So the effect must be made idempotent at the side-effect boundary: dedupe key checked <b>before</b> sending, set <b>atomically</b> (NX), and for email additionally a <code>Message-ID</code> derived from <code>notif_id</code> so even a double send threads into one conversation. Use Kafka transactions inside the fan-out stage (comment-events → notifications) to avoid duplicate notifications being produced in the first place.</p>`)}
${c.details('Digest timer: where does it live?', `<p>Redis ZSET <code>digest:{user}</code> holds item ids; a second ZSET <code>digest_due</code> scored by flush time holds users. A scheduler polls <code>ZRANGEBYSCORE digest_due -inf now LIMIT 1000</code> per shard, claims users with a Lua script (remove from due set + read items atomically), renders and sends. If a flusher dies after claiming, items are lost — so claim with a lease (move to <code>digest_inflight</code> with a deadline) and re-queue on expiry. Dedupe on <code>digest:{user}:{window_start}</code> prevents double digests.</p>`)}`;
  }

  function htmlScale() {
    return `
<h2>8. Scale lens: S0 → S5</h2>
${c.table(['Stage', 'Comments/s (peak)', 'Anchors', 'Notifications', 'What breaks next'], [
  ['S0', '—', '—', '—', 'No collaboration, no comments'],
  ['S1', '~1', 'offsets + start_rev, re-mapped in the in-memory OT engine', 'send email inline → job table', 'SMTP latency in request path'],
  ['S2', '~25', '<code>{start_rev,start,end}</code> lazy re-map + rebase at snapshot', 'Redis job queue + workers; inbox table', 'Queue loss on Redis failover; email storms'],
  ['S3', '~600', 'same, on doc_id-sharded SQL', 'outbox → Kafka <code>comment-events</code> → fan-out → <code>notifications</code>; dedupe; digest', 'consumer lag on bursts; Redis dedupe memory'],
  ['S4', '~1.5 K', 'anchors in the doc model / snapshots (history compacted after 30 days)', 'per-channel consumer groups, rate limits, presence-aware push', 'cross-region recipients, residency'],
  ['S5', '~4 K', 'Spanner interleaved comments in home region', 'regional pipelines; render in doc\'s region; inbox in recipient\'s region', '—'],
])}
${c.callout('info', 'Back-of-envelope (S5)', '250 M DAU × 0.4 = 100 M comments/day ≈ 1.2 K/s avg (×3 peak ≈ 4 K/s). × ~3 recipients = 300 M notification events/day ≈ 3.5 K/s avg, ~12 K/s peak. ~1/3 are mentions/assignments → ~100 M pushes/day. Digest 5:1 → ~60 M emails/day. Comments ~500 B → ~50 GB/day, ~18 TB/year before replication — small next to ~55 TB/day of op log.')}`;
  }

  function htmlInterview() {
    return `
<h2>9. Interview deep dive: "Add comments and notifications to Docs"</h2>
${c.dialogue([
  { who: 'i', text: 'Users can comment on a selection, reply, @mention, and get notified. Design it.' },
  { who: 'c', text: 'Sizing first. At S5, 250 M DAU × ~0.4 comments ≈ 100 M/day, ~4 K/s peak — tiny next to 15 M op msgs/s. ~3 recipients each → ~300 M notification events/day, ~12 K/s peak with bursts much higher. So the comment store is easy; the hard parts are anchoring under concurrent edits and a bursty, at-least-once fan-out that must not leak content.' },
  { who: 'i', text: 'How do you store where the comment is?' },
  { who: 'bad', text: 'Store the start and end character offsets in the comments table.' },
  { who: 'note', text: 'Offsets drift on the first insert before them. Offsets are only meaningful at a revision.' },
  { who: 'good', text: 'Offsets plus the revision they refer to: {start_rev, start, end}, as in our schema. Any later reader transforms them through ops after start_rev using the same position-mapping as OT, with explicit edge behaviour (inserts at the boundary stay outside). A periodic rebase rewrites them at snapshot revisions so replay is short. From S4, when old ops are compacted to GCS, I move anchors into the document model as annotation ranges so the OT engine maps them for free and snapshots carry them. I also store quoted_text so a fully deleted range becomes an orphaned comment, not a lost one.' },
  { who: 'i', text: 'And suggestions?' },
  { who: 'c', text: 'Suggestions are ordinary ops with attributes: inserts tagged sugg_ins, deletions are retains tagged sugg_del. That gives concurrency, undo, offline and history for free. Accept and reject are ops too, only allowed for editors; commenters may only send suggestion-shaped ops, which the server verifies from op content.' },
  { who: 'i', text: 'Walk me through a comment POST to an email.' },
  { who: 'c', text: 'Insert the comment, mentions and an outbox row in one transaction on the doc shard. A relay publishes to comment-events keyed by doc_id. Fan-out workers compute recipients, check access at least as fresh as the comment\'s zookie, and produce to notifications keyed by recipient_id. Delivery consumers dedupe with SET NX EX on notif_id:channel, append to the inbox, push mentions if the user isn\'t viewing the doc, and add to a 15-minute digest. The digest flusher re-checks access at send time.' },
  { who: 'i', text: 'A consumer crashes. What happens?' },
  { who: 'c', text: 'Its partitions are reassigned; everything processed since the last committed offset is redelivered. That\'s expected under at-least-once — the dedupe key absorbs it. I\'d use cooperative-sticky rebalancing so only the dead consumer\'s partitions pause, and alert on consumer lag in seconds, e.g. p99 push latency SLO < 30 s.' },
  { who: 'i', text: 'Someone mentions @all-eng, 5 000 people.' },
  { who: 'bad', text: 'Fine, Kafka can take 5 000 messages.' },
  { who: 'good', text: 'Kafka can, but users can\'t: 5 000 emails and pushes from one keystroke is spam, and if the key were doc_id they\'d all land on one partition and stall everything behind them. Key by recipient to spread load; for groups above ~500 deliver in-app only; rate-limit mentions per author; and the composer warns "this will notify 5 000 people".' },
], 'Mock interview — comments & notifications')}`;
  }

  function htmlScenarios() {
    return `
<h2>10. Failure scenarios</h2>
${c.scenario({
  title: 'Comments jump to the wrong paragraph after history compaction',
  severity: 'high',
  context: 'S4. Anchors stored as {start_rev, start, end} and re-mapped lazily on open. A compaction job just moved ops older than 30 days to GCS history chunks.',
  symptoms: ['Old threads highlight unrelated text', 'Only on docs with comments older than 30 days', 'Doc open p99 up 400 ms on long-lived docs'],
  rootCause: 'The re-map skipped the compacted range (ops no longer in Bigtable), so anchors were applied at stale offsets — the naive-offset bug in disguise. Fetching chunks to replay fixed correctness but blew up open latency.',
  impact: 'Wrong context on review threads; users resolve the wrong comments; trust in comments drops.',
  solutions: [
    { name: 'Rebase anchors before compaction', how: 'Compaction job is not allowed to drop ops below min(start_rev) of open threads until those anchors are rebased to the compaction rev.', pros: ['Small change', 'Keeps lazy model'], cons: ['Couples compaction with comments'], when: 'Immediate fix' },
    { name: 'Anchors in the doc model', how: 'Annotation ranges live in the snapshot and are mapped by the OT engine on every op.', pros: ['No replay ever', 'Clients and server agree by construction'], cons: ['Snapshot size grows; drop anchors of old resolved threads'], when: 'S4+ target design' },
  ],
  lesson: 'Anything defined "at a revision" constrains how far you may compact history.',
})}
${c.scenario({
  title: 'Notification storm from a group mention',
  severity: 'high',
  context: 'S3. notifications topic keyed by doc_id (it was the outbox key). An exec comments "@everyone please review" on a doc shared with a 40 K-member domain group.',
  symptoms: ['One partition lag 40 K, others ~0', 'p99 push latency 9 min for unrelated users on that partition', 'Spike in unsubscribes and "spam" reports'],
  rootCause: 'Fan-out produced 40 K notifications with the doc key → one partition, one consumer. No policy for large groups.',
  impact: 'Delayed mentions for unrelated users; email domain reputation damage (bulk sender throttling by Gmail/Outlook).',
  solutions: [
    { name: 'Key notifications by recipient_id', how: 'Repartition at the fan-out stage; comment-events keep doc_id.', pros: ['Bursts spread over all partitions'], cons: ['Per-doc ordering lost (not needed)'], when: 'Always' },
    { name: 'Large-group policy + author rate limit', how: 'Groups > 500 → in-app only; composer confirms; ≤ 50 mention recipients/min/author.', pros: ['Stops spam at the source'], cons: ['Product negotiation'], when: 'Always' },
  ],
  lesson: 'Partition by the key you scale on at that stage — doc for edits, recipient for notifications.',
})}
${c.scenario({
  title: 'Duplicate emails after a consumer-group rebalance',
  severity: 'medium',
  context: 'S3. Deploy rolls delivery consumers; eager rebalancing; auto-commit every 5 s; no dedupe ("Kafka is reliable").',
  symptoms: ['Users get the same "Ann replied" email 2–3 times during deploys', 'Duplicates correlate with consumer restarts'],
  rootCause: 'At-least-once: each killed consumer had up to 5 s of processed-but-uncommitted messages, redelivered to the new owner. Eager rebalance paused everything, then caught up in a burst.',
  impact: '~5 s × 300 msg/s × consumers restarted ≈ thousands of duplicates per deploy.',
  solutions: [
    { name: 'Idempotent delivery', how: 'notif_id = event_id:recipient; SET NX EX 86400 per channel before sending; Message-ID from notif_id.', pros: ['Correct regardless of cause'], cons: ['Redis memory (~60 GB/day at S5) → shard/TTL'], when: 'Always' },
    { name: 'Graceful shutdown + cooperative-sticky', how: 'Commit offsets in onPartitionsRevoked; incremental rebalancing.', pros: ['Fewer redeliveries, no stop-the-world'], cons: ['Doesn\'t cover crashes'], when: 'In addition' },
  ],
  lesson: 'At-least-once is a contract: the consumer owns idempotency.',
})}
${c.scenario({
  title: 'Email digest leaks comment text to a removed user',
  severity: 'critical',
  context: 'S4. Fan-out checks access when the event is processed; digest flushes 15 minutes later with comment text inlined.',
  symptoms: ['Removed contractor receives a digest with a comment containing an acquisition target', 'Security ticket from the doc owner'],
  rootCause: 'Access checked at enqueue time, not at send time. The contractor was removed 6 minutes after the comment; the digest rendered 9 minutes later.',
  impact: 'Confidential data exfiltration via email — unrecallable.',
  solutions: [
    { name: 'Re-check at render time', how: 'Digest flusher calls authz (fresh) for each item; drops or redacts items without access.', pros: ['Closes the window'], cons: ['One check per item (cache-friendly)'], when: 'Always' },
    { name: 'Contentless emails for sensitive orgs', how: 'Enterprise policy: notifications contain links only; content requires sign-in.', pros: ['Zero content at rest in mailboxes'], cons: ['Worse UX'], when: 'Regulated customers' },
  ],
  lesson: 'Check access at the last responsible moment — when the bytes leave your system.',
})}`;
  }

  function htmlHard() {
    return `
<h2>11. Hard follow-ups</h2>
${c.details('An offline user resolves a comment and replies to it while another user deletes the anchored text. What happens on reconnect?', `<p>Comment metadata (resolve, reply) are not doc ops — they are rows with their own versioning. Replies append (no conflict). Resolve is a last-writer-wins flag with a <code>version</code> column; a reply to a resolved thread re-opens it (product rule). The anchor is independent: the deletion orphans it; the comment still exists with quoted text. If anchors live in the doc model (S4+), the offline client's queued ops are transformed on reconnect and its local anchor collapses the same way.</p>`)}
${c.details('How does "reply by email" work safely?', `<p>Outgoing emails use a per-recipient, per-thread <code>Reply-To: c+{signed token}@reply.docs.example</code> where the token encodes (comment_id, user_id, expiry) with an HMAC. Inbound mail → MX → parser strips quoted text/signatures → checks DKIM/SPF alignment, the token, and <b>current</b> access (commenter) → posts the reply as that user through the normal comment write path (outbox → notifications). Rate-limit and drop auto-replies (<code>Auto-Submitted</code> header) to avoid out-of-office loops.</p>`)}
${c.details('Comments on a doc with 10 K viewers: how do new comments appear live?', `<p>Comment create/resolve events are published on the doc's broadcast channel (same fan-out tier as ops at S4), but only the <b>thread summary</b> (id, anchor, author, first 140 chars) — viewers lazily fetch bodies. Viewers who can't comment still see comments (Docs shows them to viewers by default) — but the fan-out tier must filter per role if a doc hides comments from viewers.</p>`)}
${c.details('How do you search comment text?', `<p><code>comment-events</code> feeds the same Elasticsearch indexer as docs; comments are indexed as child docs of the doc with the doc's <code>acl_principals[]</code> copied, so the ACL filter is identical. Deleting a comment emits a tombstone event; index lag ~30 s like doc bodies.</p>`)}
${c.details('Suggestions pile up: 3 000 pending suggestions in a legal doc. Performance?', `<p>They are just attributed characters in the model, so rendering cost is linear in characters, not suggestions. The sidebar list is derived by scanning attribute runs — maintain an index <code>sid → [ranges]</code> in the client model, updated incrementally per op. "Accept all" is one big op (per-run deletes and attribute clears), not 3 000 ops — keep it under the op size limit by chunking per paragraph.</p>`)}
${c.details('Inbox at 1 B users: where does the bell count come from?', `<p>Inbox rows in Bigtable keyed <code>{user_id}#{reverse_ts}</code>; unread count in a per-user counter cell incremented by the delivery consumer (idempotent: only when the NX dedupe succeeded) and reset on "mark all read". The bell does not scan the inbox. Counts are pushed to open clients via the user's control channel at the edge gateway.</p>`)}`;
  }

  function htmlQuiz() {
    return `
${c.quiz([
  { q: 'Why does DESIGN.md store a comment anchor as {start_rev, start, end}?', options: ['To support undo', 'Offsets only make sense relative to a revision; later ops must transform them', 'To shard comments by rev', 'Spanner requires it'], answer: 1, explain: 'Without start_rev you can\'t know which ops to transform the offsets through.' },
  { q: 'Bob deletes all the text a comment is anchored to. Best behaviour?', options: ['Delete the comment', 'Keep it as orphaned with its quoted text', 'Move it to the start of the doc', 'Attach it to the next paragraph'], answer: 1, explain: 'Never lose user content; show the original quoted text in the sidebar.' },
  { q: 'How is "replace Friday with Monday" represented in suggestion mode?', options: ['A separate suggestions table with offsets', 'retain(6, {sugg_del}) + insert("Monday", {sugg_ins})', 'delete(6) + insert("Monday")', 'A comment with the new text'], answer: 1, explain: 'Suggestions are attributed ops; the OT engine transforms them like any edit.' },
  { q: 'Which key should the notifications topic be partitioned by?', options: ['doc_id', 'recipient_id', 'random', 'comment_id'], answer: 1, explain: 'Spreads bursts from one doc and preserves per-user order.' },
  { q: 'A delivery consumer crashes after sending an email but before committing its offset. What prevents a duplicate email?', options: ['Kafka exactly-once', 'Idempotency key checked with SET NX before sending', 'A longer session timeout', 'Eager rebalancing'], answer: 1, explain: 'The side effect is outside Kafka, so idempotency must be at the side-effect boundary.' },
  { q: 'When must access be checked for a digest email?', options: ['Only when the comment is created', 'When the event is consumed', 'When the email is rendered/sent', 'Never — the user was mentioned'], answer: 2, explain: 'Users can lose access during the digest window; check at the last responsible moment.' },
  { q: 'Cooperative-sticky rebalancing improves on eager rebalancing by…', options: ['Guaranteeing exactly-once', 'Only pausing the partitions that move', 'Adding partitions automatically', 'Disabling offset commits'], answer: 1, explain: 'Eager revokes everything; cooperative moves only what must move.' },
  { q: 'Roughly how many notification events per day at S5?', options: ['~3 M', '~30 M', '~300 M', '~3 B'], answer: 2, explain: '~100 M comments/day × ~3 recipients.' },
])}

${c.takeaways([
  'Comments are rare writes (~4 K/s at S5) but hard semantics: anchors must <b>follow, shrink and orphan</b> under concurrent edits.',
  'Anchor = <code>{start_rev, start, end}</code> re-mapped through ops (S2–S3) → anchors <b>in the doc model</b> (S4+, survives history compaction). Keep <code>quoted_text</code>.',
  'Suggestions are <b>attributed ops</b> (<code>sugg_ins</code>/<code>sugg_del</code>); accept/reject are ops; commenters are gated by op content.',
  'Notifications: outbox → <code>comment-events</code> (key doc) → fan-out → <code>notifications</code> (key <b>recipient</b>) → dedupe → inbox / push / digest email.',
  'At-least-once everywhere: deterministic <code>notif_id</code> + <code>SET NX EX</code>; cooperative rebalancing; graceful commits.',
  'Digest (~5:1), push only for mentions/assignments, large-group policy, per-author rate limits.',
  'Check access <b>at send time</b>; send contentless notices to users without access.',
])}`;
  }

  // ======================= REGISTER =======================
  CA.register({
    id: 'comments-suggestions-notifications',
    section: 'platform',
    order: 150,
    title: 'Comments, Suggestions & Notifications',
    level: 'Advanced',
    minutes: 40,
    labs: 3,
    tags: ['comments', 'anchors', 'suggestion-mode', 'mentions', 'notifications', 'kafka', 'dedupe', 'digest'],
    summary: 'Comment anchors that follow text under concurrent edits, suggestions as attributed ops with accept/reject, @mentions with access checks, and an at-least-once notification pipeline with dedupe, digests and consumer lag.',
    render(root, ctx) {
      root.innerHTML = htmlStyle() + htmlIntro() + htmlDb() + htmlAnchors() + htmlSuggest() + htmlMentions() +
        htmlPipeline() + htmlDelivery() + htmlScale() + htmlInterview() + htmlScenarios() + htmlHard() + htmlQuiz();
      const $ = (s) => root.querySelector(s);
      const setStat = (id, v, tone) => {
        const el = $('#' + id); if (!el) return;
        el.querySelector('.stat-value').innerHTML = v;
        el.classList.remove('stat-good', 'stat-bad', 'stat-warn');
        if (tone) el.classList.add('stat-' + tone);
      };
      const q = (s) => '“' + c.esc(s) + '”';

      // ---------------- Lab 1: comment anchors ----------------
      let A;
      const anlog = sim.logger($('#cs-an-log'), { max: 60 });
      $('#cs-an-log').style.height = '210px';
      function truth(a) { const r = crdtRange(A, a); return r.start < 0 ? null : r; }
      function anRender() {
        const vis = visible(A);
        ['naive', 'ot', 'crdt'].forEach((strat) => {
          const ranges = A.anchors.map((a) => rangeFor(A, a, strat));
          const inR = (k, i) => ranges[k] && ranges[k].start >= 0 && i >= ranges[k].start && i < ranges[k].end;
          const showTomb = strat === 'crdt' && $('#cs-an-tomb').checked;
          let html = '', vi = 0;
          const src = showTomb ? A.chars : vis;
          src.forEach((x) => {
            if (x.del) { html += `<span class="tomb">${c.esc(x.ch)}</span>`; return; }
            const cls = [inR(0, vi) ? 'h1' : '', inR(1, vi) ? 'h2' : '', x.fresh ? 'fresh' : ''].filter(Boolean).join(' ');
            html += cls ? `<span class="${cls}">${c.esc(x.ch)}</span>` : c.esc(x.ch);
            vi++;
          });
          $('#cs-an-' + strat).innerHTML = html;
          const t = text(A);
          $('#cs-an-' + strat + '-st').innerHTML = A.anchors.map((a, k) => {
            const r = ranges[k]; const cl = classify(A, a, r, strat);
            const cur = cl.cls === 'orphan' ? 'quoted: ' + q(a.quote) : r.end > r.start ? q(t.slice(r.start, r.end)) : '(empty)';
            return `<span><span class="cs-pill ${cl.cls}">${a.who}: ${cl.label}</span> <span class="cs-mini">${cur}</span></span>`;
          }).join('');
        });
        const t = text(A);
        let wrong = 0;
        A.anchors.forEach((a) => {
          const n = rangeFor(A, a, 'naive'), tr = truth(a);
          const nt = t.slice(n.start, n.end), tt = tr ? t.slice(tr.start, tr.end) : '';
          if (nt !== tt) wrong++;
        });
        setStat('cs-an-s-rev', String(A.rev));
        setStat('cs-an-s-len', String(vis.length));
        const tombs = A.chars.length - vis.length;
        setStat('cs-an-s-tomb', String(tombs), tombs ? 'warn' : null);
        setStat('cs-an-s-wrong', wrong + ' / ' + A.anchors.length, wrong ? 'bad' : 'good');
        $('#cs-an-json').textContent = A.anchors.map((a) => {
          const o = a.ot;
          return `${a.key} (${a.who}) created at rev ${a.start_rev}\n` +
            `  anchor (rebased to head): {"start_rev":${A.rev},"start":${o.start},"end":${o.end}}${o.start === o.end ? '  ← collapsed = orphaned' : ''}\n` +
            `  naive (never updated):    {"start":${a.naive.start},"end":${a.naive.end}}\n` +
            `  crdt:                     {"from":"${a.crdt.from}","to":"${a.crdt.to}"}\n` +
            `  quoted_text:              "${a.quote}"`;
        }).join('\n\n');
      }
      function anApply(op, who) {
        const len = visible(A).length;
        op.pos = Math.max(0, Math.min(op.pos, len));
        if (op.type === 'del') op.len = Math.max(0, Math.min(op.len, len - op.pos));
        if (op.type === 'del' && !op.len) { anlog.log('nothing to delete there', 'warn'); return; }
        const before = A.anchors.map((a) => ({ ...a.ot }));
        const t0 = text(A);
        applyOp(A, op);
        const desc = op.type === 'ins' ? `insert(${op.pos}, ${q(op.text)})` : `delete(${op.pos}, ${op.len}) ${q(t0.slice(op.pos, op.pos + op.len))}`;
        const maps = A.anchors.map((a, k) => before[k] ? `${a.key} [${before[k].start},${before[k].end})→[${a.ot.start},${a.ot.end})` : '').filter(Boolean).join(' · ');
        anlog.log(`rev ${A.rev}: ${who || 'Bob'} ${desc} <span class="dim">— OT: ${maps}</span>`, op.type === 'ins' ? 'info' : 'warn');
        anRender();
      }
      function aliceRange() {
        const r = truth(A.anchors[0]);
        if (!r) { anlog.log('Alice\'s anchor is orphaned — reset or re-anchor first', 'warn'); }
        return r;
      }
      function anReset() {
        A = anchorModel(); A.stick = $('#cs-an-stick').value; anlog.clear();
        const a = A.anchors[0];
        anlog.log(`rev 0: Alice comments on ${q(a.quote)} → anchor {start_rev:0, start:${a.ot.start}, end:${a.ot.end}}`, 'ok');
        anRender();
      }
      $('#cs-an-stick').addEventListener('change', (e) => { A.stick = e.target.value; anlog.log('edge behaviour → ' + A.stick + ' (applies to the next ops)', 'info'); });
      $('#cs-an-tomb').addEventListener('change', anRender);
      $('#cs-an-reset').addEventListener('click', anReset);
      $('#cs-an-pre').addEventListener('click', () => anApply({ type: 'ins', pos: 0, text: 'Update: ' }));
      $('#cs-an-edge-s').addEventListener('click', () => { const r = aliceRange(); if (r) anApply({ type: 'ins', pos: r.start, text: 'tentatively ' }); });
      $('#cs-an-in').addEventListener('click', () => {
        const r = aliceRange(); if (!r) return;
        const cur = text(A).slice(r.start, r.end); const sp = cur.indexOf(' ');
        anApply({ type: 'ins', pos: r.start + (sp > 0 ? sp + 1 : Math.max(1, Math.floor(cur.length / 2))), text: '7 or ' });
      });
      $('#cs-an-edge-e').addEventListener('click', () => { const r = aliceRange(); if (r) anApply({ type: 'ins', pos: r.end, text: ', 2026' }); });
      $('#cs-an-delpart').addEventListener('click', () => {
        const r = aliceRange(); if (!r) return;
        const from = Math.max(0, r.start - 4), inside = Math.max(1, Math.min(6, r.end - r.start - 1));
        anApply({ type: 'del', pos: from, len: (r.start - from) + inside });
      });
      $('#cs-an-delall').addEventListener('click', () => {
        const r = aliceRange(); if (!r) return;
        const t = text(A); const extra = t[r.end] === ' ' ? 1 : 0;
        anApply({ type: 'del', pos: r.start, len: r.end - r.start + extra });
      });
      $('#cs-an-apply').addEventListener('click', () => {
        const pos = parseInt($('#cs-an-pos').value, 10) || 0; const arg = $('#cs-an-arg').value;
        if ($('#cs-an-op').value === 'ins') { if (arg) anApply({ type: 'ins', pos, text: arg }, 'You'); }
        else anApply({ type: 'del', pos, len: parseInt(arg, 10) || 1 }, 'You');
      });
      $('#cs-an-stale').addEventListener('click', () => {
        if (A.rev < 2) { anlog.log('Make at least 2 edits first — Carol\'s client is 2 revisions behind the head.', 'warn'); return; }
        const k = A.rev - 2; const byId = new Map(A.chars.map((x) => [x.id, x]));
        const idsK = A.history[k]; const tK = idsK.map((id) => byId.get(id).ch).join('');
        const p = tK.indexOf('all regions');
        if (p < 0) { anlog.log('"all regions" no longer exists at rev ' + k, 'warn'); return; }
        let ot = { start: p, end: p + 11 };
        const steps = [];
        for (let j = k; j < A.rev; j++) { const n = mapOt(ot, A.ops[j], A.stick); steps.push(`[${ot.start},${ot.end})→[${n.start},${n.end})`); ot = n; }
        const a = { key: 'c2', who: 'Carol', quote: 'all regions', start_rev: k, naive: { start: p, end: p + 11 }, ot, crdt: { from: idsK[p], to: idsK[p + 10] } };
        A.anchors[1] = a;
        anlog.log(`Carol (client at rev ${k}) comments on ${q('all regions')} → sends {start_rev:${k}, start:${p}, end:${p + 11}}. Server transforms through revs ${k + 1}..${A.rev}: ${steps.join(' ')}`, 'ok');
        anRender();
      });
      $('#cs-an-reanchor').addEventListener('click', () => {
        const a = A.anchors[0];
        if (a.ot.start !== a.ot.end) { anlog.log('Alice\'s comment is not orphaned — nothing to do.', 'info'); return; }
        const t = text(A); const i = t.indexOf(a.quote);
        if (i < 0) { anlog.log(`quote ${q(a.quote)} not found → stays orphaned; sidebar shows "Original text: ${c.esc(a.quote)}"`, 'warn'); return; }
        const vis = visible(A);
        a.ot = { start: i, end: i + a.quote.length }; a.crdt = { from: vis[i].id, to: vis[i + a.quote.length - 1].id };
        anlog.log(`heuristic re-anchor: found ${q(a.quote)} at ${i} — new chars (new ids), so this is a guess, not a transform`, 'ok');
        anRender();
      });
      anReset();

      // ---------------- Lab 2: suggestion mode ----------------
      let G;
      const sglog = sim.logger($('#cs-sg-log'), { max: 60 });
      $('#cs-sg-log').style.height = '130px';
      function sgReset() {
        let n = 0;
        G = { chars: SUG_TEXT.split('').map((ch) => ({ id: n++, ch, ins: null, del: null, bob: false })), nid: n, sugg: new Map(), nextSid: 1, sel: null, rev: 100 };
        sglog.clear(); $('#cs-sg-ops').textContent = '// no ops yet'; sgRender();
      }
      function OpB() {
        const ops = [];
        const same = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);
        function push(kind, v, attrs) {
          const last = ops[ops.length - 1];
          if (last && last[kind] !== undefined && same(last.attributes, attrs)) { last[kind] = kind === 'insert' ? last.insert + v : last[kind] + v; return; }
          const o = {}; o[kind] = v; if (attrs) o.attributes = attrs; ops.push(o);
        }
        return { retain: (n, a) => n && push('retain', n, a), insert: (t, a) => t && push('insert', t, a), del: (n) => n && push('delete', n), ops };
      }
      const fmtOps = (ops) => '[ ' + ops.map((o) => JSON.stringify(o)).join(',\n  ') + ' ]';
      const mtext = () => G.chars.map((x) => x.ch).join('');
      function suggSummary(sid) {
        const ins = G.chars.filter((x) => x.ins === sid).map((x) => x.ch).join('');
        const del = G.chars.filter((x) => x.del === sid).map((x) => x.ch).join('');
        if (ins && del) return `replace ${q(del)} → ${q(ins)}`;
        if (ins) return `insert ${q(ins)}`;
        if (del) return `delete ${q(del)}`;
        return '';
      }
      function pruneSugg() {
        for (const [sid, s] of G.sugg) {
          if (!G.chars.some((x) => x.ins === sid || x.del === sid)) { G.sugg.delete(sid); sglog.log(`suggestion ${sid} has no characters left → moot, removed from the sidebar`, 'warn'); }
        }
      }
      function sgRender() {
        const sel = G.sel;
        $('#cs-sg-doc').innerHTML = G.chars.map((x, i) => {
          const cls = ['c'];
          let style = '';
          if (x.ins) { cls.push('ins'); const col = G.sugg.get(x.ins)?.color || '#7c3aed'; style = `color:${col};text-decoration-color:${col}`; }
          if (x.del) { cls.push('del'); const col = G.sugg.get(x.del)?.color || '#dc2626'; style = `color:${col};text-decoration-color:${col}`; }
          if (x.bob) cls.push('bob');
          if (sel && i >= sel.a && i < sel.b) cls.push('sel');
          return `<span class="${cls.join(' ')}" data-i="${i}" style="${style}">${c.esc(x.ch)}</span>`;
        }).join('');
        $('#cs-sg-selinfo').innerHTML = sel ? `selection: ${q(mtext().slice(sel.a, sel.b))} [${sel.a},${sel.b})` : 'selection: none — click a word';
        const commenter = $('#cs-sg-role').value === 'commenter';
        $('#cs-sg-list').innerHTML = G.sugg.size ? [...G.sugg.values()].map((s) =>
          `<div class="cs-sugg" style="border-left-color:${s.color}"><div><span class="who" style="color:${s.color}">${s.sid}</span> · ${s.who} · ${suggSummary(s.sid)}</div>
           <div style="white-space:nowrap"><button class="btn btn-xs" data-acc="${s.sid}" ${commenter ? 'disabled title="only editors can accept"' : ''}>✓ accept</button> <button class="btn btn-xs btn-ghost" data-rej="${s.sid}">✕ reject</button></div></div>`).join('')
          : '<div class="cs-mini">no pending suggestions</div>';
        $('#cs-sg-pa').textContent = G.chars.filter((x) => !x.del).map((x) => x.ch).join('');
        $('#cs-sg-pr').textContent = G.chars.filter((x) => !x.ins).map((x) => x.ch).join('');
        $('#cs-sg-mode').disabled = commenter;
        if (commenter) $('#cs-sg-mode').value = 'suggesting';
      }
      function wordAt(i) {
        const t = mtext(); let a = i, b = i;
        if (t[i] === ' ') return { a: i, b: i + 1 };
        while (a > 0 && !/[\s]/.test(t[a - 1])) a--;
        while (b < t.length && !/[\s.]/.test(t[b])) b++;
        return { a, b: Math.max(b, a + 1) };
      }
      $('#cs-sg-doc').addEventListener('click', (e) => {
        const sp = e.target.closest('span[data-i]'); if (!sp) return;
        const w = wordAt(+sp.dataset.i);
        G.sel = e.shiftKey && G.sel ? { a: Math.min(G.sel.a, w.a), b: Math.max(G.sel.b, w.b) } : w;
        sgRender();
      });
      function send(ops, who, header) {
        G.rev++;
        $('#cs-sg-ops').textContent = `// ${header} → rev ${G.rev}\n` + fmtOps(ops);
      }
      // delete range [a,b) then insert text at the end of the range
      function edit(a, b, ins) {
        const suggesting = $('#cs-sg-mode').value === 'suggesting';
        const ob = OpB(); ob.retain(a);
        const out = G.chars.slice(0, a);
        let sid = null;
        if (suggesting) { sid = 's' + G.nextSid++; G.sugg.set(sid, { sid, who: 'Carol', color: SUG_COLORS[(G.nextSid - 2) % SUG_COLORS.length] }); }
        for (let i = a; i < b; i++) {
          const x = G.chars[i];
          if (!suggesting || (x.ins && G.sugg.get(x.ins)?.who === 'Carol')) { ob.del(1); continue; }
          if (x.del) { ob.retain(1); out.push(x); continue; }
          x.del = sid; ob.retain(1, { sugg_del: sid }); out.push(x);
        }
        if (ins) {
          ins.split('').forEach((ch) => out.push({ id: G.nid++, ch, ins: suggesting ? sid : null, del: null, bob: false }));
          ob.insert(ins, suggesting ? { sugg_ins: sid, author: 'carol' } : null);
        }
        ob.retain(G.chars.length - b);
        G.chars = out.concat(G.chars.slice(b));
        G.sel = null;
        if (sid && !G.chars.some((x) => x.ins === sid || x.del === sid)) G.sugg.delete(sid);
        send(ob.ops, 'Carol', suggesting ? 'Carol (suggesting, ' + $('#cs-sg-role').value + ')' : 'Carol (editing)');
        sglog.log(suggesting ? `suggestion ${sid}: ${G.sugg.has(sid) ? suggSummary(sid) : 'retracted own suggested text'} — nothing deleted yet` : `direct edit applied`, suggesting ? 'ok' : 'info');
        pruneSugg(); sgRender();
      }
      const needSel = () => { if (!G.sel) { sglog.log('select a word first (click it)', 'warn'); return false; } return true; };
      $('#cs-sg-replace').addEventListener('click', () => { if (needSel()) edit(G.sel.a, G.sel.b, $('#cs-sg-text').value); });
      $('#cs-sg-delete').addEventListener('click', () => { if (needSel()) edit(G.sel.a, G.sel.b, ''); });
      $('#cs-sg-insert').addEventListener('click', () => { if (needSel()) edit(G.sel.b, G.sel.b, ' ' + $('#cs-sg-text').value.trim()); });
      $('#cs-sg-demo').addEventListener('click', () => {
        const i = mtext().indexOf('Friday');
        if (i < 0) { sglog.log('"Friday" is gone — reset first', 'warn'); return; }
        G.sel = { a: i, b: i + 6 }; $('#cs-sg-text').value = 'Monday'; edit(i, i + 6, 'Monday');
      });
      function bobDelete(word) {
        const i = mtext().indexOf(word);
        if (i < 0) { sglog.log(`Bob can't find ${q(word)} (already changed)`, 'warn'); return; }
        const hit = new Set(); G.chars.slice(i, i + word.length).forEach((x) => { if (x.ins) hit.add(x.ins); if (x.del) hit.add(x.del); });
        G.chars.splice(i, word.length); G.sel = null;
        send([{ retain: i }, { delete: word.length }, { retain: G.chars.length - i }], 'Bob', 'Bob (editor, concurrent)');
        sglog.log(`Bob deletes ${q(word)}` + (hit.size ? ` — overlaps pending ${[...hit].join(', ')}: their marked chars are really gone now` : ''), 'warn');
        pruneSugg();
        hit.forEach((sid) => { if (G.sugg.has(sid)) sglog.log(`${sid} still pending: ${suggSummary(sid)} — semantic conflict, OT kept both intents`, 'info'); });
        sgRender();
      }
      $('#cs-sg-bob1').addEventListener('click', () => {
        const i = mtext().indexOf('beta');
        if (i < 0) { sglog.log('Bob can\'t find "beta"', 'warn'); return; }
        const after = [...G.sugg.keys()].filter((sid) => G.chars.findIndex((x) => x.ins === sid || x.del === sid) >= i);
        'public '.split('').forEach((ch, k) => G.chars.splice(i + k, 0, { id: G.nid++, ch, ins: null, del: null, bob: true }));
        G.sel = null;
        send([{ retain: i }, { insert: 'public ' }, { retain: G.chars.length - i - 7 }], 'Bob', 'Bob (editor, concurrent)');
        sglog.log(`Bob inserts ${q('public ')} at ${i}` + (after.length ? ` — pending ${after.join(', ')} shift right by 7 through normal OT transform` : ''), 'info');
        sgRender();
      });
      $('#cs-sg-bob2').addEventListener('click', () => bobDelete('on Friday'));
      $('#cs-sg-cheat').addEventListener('click', () => {
        const i = mtext().indexOf('beta'); const a = G.sel ? G.sel.a : Math.max(0, i), n = G.sel ? G.sel.b - G.sel.a : 4;
        const ops = [{ retain: a }, { delete: n }, { retain: G.chars.length - a - n }];
        $('#cs-sg-ops').textContent = `// client claims kind:"suggest" but sends\n` + fmtOps(ops);
        if ($('#cs-sg-role').value === 'commenter') {
          sglog.log(`server: REJECTED — role=commenter (pinned at join); op contains a delete without sugg_del. Client "kind" flag ignored.`, 'err');
        } else {
          sglog.log('role is editor → a raw delete is a legitimate edit. Switch role to commenter to see the server gate.', 'warn');
        }
      });
      function resolve(sids, accept) {
        const set = new Set(sids); const ob = OpB(); const out = [];
        G.chars.forEach((x) => {
          if (set.has(x.ins)) { if (accept) { x.ins = null; ob.retain(1, { sugg_ins: null }); out.push(x); } else ob.del(1); }
          else if (set.has(x.del)) { if (accept) ob.del(1); else { x.del = null; ob.retain(1, { sugg_del: null }); out.push(x); } }
          else { ob.retain(1); out.push(x); }
        });
        G.chars = out; sids.forEach((s) => G.sugg.delete(s)); G.sel = null;
        send(ob.ops, 'Editor', (accept ? 'accept ' : 'reject ') + sids.join(', '));
        sglog.log(`${accept ? 'accepted' : 'rejected'} ${sids.join(', ')} — as one ordinary op`, accept ? 'ok' : 'info');
        sgRender();
      }
      $('#cs-sg-list').addEventListener('click', (e) => {
        const acc = e.target.closest('[data-acc]'), rej = e.target.closest('[data-rej]');
        if (acc && !acc.disabled) resolve([acc.dataset.acc], true);
        if (rej) resolve([rej.dataset.rej], false);
      });
      $('#cs-sg-accall').addEventListener('click', () => {
        if (!G.sugg.size) return;
        if ($('#cs-sg-role').value === 'commenter') { sglog.log('only editors/owners can accept suggestions', 'err'); return; }
        resolve([...G.sugg.keys()], true);
      });
      $('#cs-sg-rejall').addEventListener('click', () => { if (G.sugg.size) resolve([...G.sugg.keys()], false); });
      $('#cs-sg-role').addEventListener('change', () => { sglog.log('role → ' + $('#cs-sg-role').value + ($('#cs-sg-role').value === 'commenter' ? ' (forced into Suggesting mode)' : ''), 'info'); sgRender(); });
      $('#cs-sg-reset').addEventListener('click', sgReset);
      sgReset();

      // ---------------- Lab 3: notification pipeline ----------------
      let N;
      const nplog = sim.logger($('#cs-np-log'), { max: 80 });
      $('#cs-np-log').style.height = '120px';
      const DETECT = 3, REBAL = 2;   // session timeout before a crash is noticed; rebalance pause (sim s)
      const val = (id) => +$('#' + id).value;
      ['rate', 'cons', 'speed', 'redeliv', 'digest'].forEach((k) => {
        const el = $('#cs-np-' + k);
        el.addEventListener('input', () => { $('#cs-np-' + k + '-v').textContent = el.value; });
      });
      function npReset() {
        const P = val('cs-np-parts');
        const rand = sim.rng(7);
        N = { t: 0, rand, P, parts: Array.from({ length: P }, () => ({ q: [], pos: 0, committed: 0, pausedUntil: 0, owner: -1 })),
          consumers: [], cid: 0, carry: 0, nid: 0, produced: 0, emails: 0, emailItems: 0, pushes: 0, inbox: 0,
          dupDelivered: 0, dupSup: 0, delivered: new Map(), digest: new Map(), lat: [], lagHist: [], hotHist: [],
          lastCommit: 0, lastHist: 0, lastPrune: 0, pending: [], paused: false, burstUid: 100000,
          zDoc: sim.zipf(500, 1.1, rand), zUser: sim.zipf(2000, 0.9, rand) };
        for (let i = 0; i < val('cs-np-cons'); i++) N.consumers.push({ id: N.cid++, alive: true, budget: 0 });
        rebalance('initial', null);
        nplog.clear(); nplog.log(`group "notif-delivery": ${N.consumers.length} consumers × ${N.P} partitions`, 'info');
        $('#cs-np-pause').textContent = 'pause';
        npDraw();
      }
      const alive = () => N.consumers.filter((c) => c.alive);
      function rebalance(reason, moved) {
        const live = alive();
        const eager = $('#cs-np-rebal').value === 'eager' || reason === 'initial';
        if (!live.length) { N.parts.forEach((p) => (p.owner = -1)); return; }
        if (eager) {
          N.parts.forEach((p, i) => { p.owner = live[i % live.length].id; if (reason !== 'initial') p.pausedUntil = N.t + REBAL; });
          if (reason !== 'initial') nplog.log(`eager rebalance (${reason}): ALL ${N.P} partitions revoked & paused ${REBAL}s`, 'warn');
          return;
        }
        // cooperative-sticky: keep live owners, move only orphans + enough to balance
        const liveIds = new Set(live.map((c) => c.id));
        const load = new Map(live.map((c) => [c.id, 0]));
        const orphans = [];
        N.parts.forEach((p) => { if (liveIds.has(p.owner)) load.set(p.owner, load.get(p.owner) + 1); else orphans.push(p); });
        const target = Math.ceil(N.P / live.length);
        N.parts.forEach((p) => { if (liveIds.has(p.owner) && load.get(p.owner) > target) { load.set(p.owner, load.get(p.owner) - 1); orphans.push(p); } });
        let movedN = 0;
        orphans.forEach((p) => {
          let best = null; load.forEach((n, id) => { if (best === null || n < load.get(best)) best = id; });
          if (p.owner !== best) movedN++;
          p.owner = best; load.set(best, load.get(best) + 1); p.pausedUntil = N.t + REBAL;
        });
        nplog.log(`cooperative rebalance (${reason}): only ${movedN} partition(s) moved & paused ${REBAL}s, the rest keep flowing`, 'info');
      }
      function produceOne(ev) {
        const key = $('#cs-np-key').value === 'doc' ? 'doc:' + ev.doc : 'user:' + ev.rid;
        N.parts[sim.fnv1a(key) % N.P].q.push(ev); N.produced++;
      }
      function sendCh(ev, ch) {
        const k = ev.nid + ':' + ch;
        if (N.delivered.has(k)) {
          if ($('#cs-np-dedupe').checked) { N.dupSup++; return; }
          N.dupDelivered++;
        } else N.delivered.set(k, N.t);
        if (ch === 'push') { N.pushes++; N.lat.push([N.t, N.t - ev.t0]); return; }
        const w = val('cs-np-digest');
        if (!w) { N.emails++; N.emailItems++; return; }
        const d = N.digest.get(ev.rid);
        if (d) d.n++; else N.digest.set(ev.rid, { first: N.t, n: 1 });
      }
      function deliver(ev) {
        if (ev.bulk) { N.inbox += ev.bulk; return; }
        N.inbox++;
        if (ev.kind === 'mention' || ev.kind === 'assign') sendCh(ev, 'push');
        sendCh(ev, 'email');
      }
      function step(dt) {
        N.t += dt;
        N.carry += val('cs-np-rate') * dt;
        while (N.carry >= 1) {
          N.carry--;
          produceOne({ nid: ++N.nid, rid: N.zUser(), doc: 1 + N.zDoc(), kind: pickKind(N.rand), t0: N.t });
        }
        N.pending = N.pending.filter((e) => { if (e.at <= N.t) { e.fn(); return false; } return true; });
        const speed = val('cs-np-speed'), redeliv = val('cs-np-redeliv') / 100;
        alive().forEach((c) => {
          c.budget = Math.min(c.budget + speed * dt, speed);
          const mine = N.parts.filter((p) => p.owner === c.id && N.t >= p.pausedUntil);
          let progress = true;
          while (c.budget >= 1 && progress) {
            progress = false;
            for (const p of mine) {
              if (c.budget < 1) break;
              if (p.pos < p.q.length) {
                const ev = p.q[p.pos++]; c.budget--; progress = true;
                deliver(ev);
                if (N.rand() < redeliv) deliver(ev);   // ack timeout → retried
              }
            }
          }
          if (!progress) c.budget = Math.min(c.budget, 1);
        });
        const w = val('cs-np-digest');
        if (w) N.digest.forEach((d, rid) => { if (N.t - d.first >= w) { N.emails++; N.emailItems += d.n; N.digest.delete(rid); } });
        else if (N.digest.size) N.digest.forEach((d) => { N.emails++; N.emailItems += d.n; }), N.digest.clear();
        if (N.t - N.lastCommit >= val('cs-np-commit')) {
          N.lastCommit = N.t;
          N.parts.forEach((p) => {
            const c = N.consumers.find((x) => x.id === p.owner);
            if (c && c.alive) p.committed = p.pos;
            if (p.committed > 3000) { p.q.splice(0, p.committed); p.pos -= p.committed; p.committed = 0; }
          });
        }
        if (N.t - N.lastPrune >= 5) {
          N.lastPrune = N.t;
          N.delivered.forEach((t, k) => { if (N.t - t > 120) N.delivered.delete(k); });
        }
        while (N.lat.length && N.t - N.lat[0][0] > 10) N.lat.shift();
        if (N.t - N.lastHist >= 0.5) {
          N.lastHist = N.t;
          const lags = N.parts.map((p) => p.q.length - p.pos);
          N.lagHist.push(lags.reduce((a, b) => a + b, 0)); N.hotHist.push(Math.max(...lags));
          if (N.lagHist.length > 240) { N.lagHist.shift(); N.hotHist.shift(); }
        }
      }
      function p95() {
        if (!N.lat.length) return null;
        const a = N.lat.map((x) => x[1]).sort((x, y) => x - y);
        return a[Math.min(a.length - 1, Math.floor(a.length * 0.95))];
      }
      function npDraw() {
        const p = sim.prepCanvas($('#cs-np-canvas'));
        const lags = N.parts.map((x) => x.q.length - x.pos);
        const total = lags.reduce((a, b) => a + b, 0), hot = Math.max(...lags);
        const pv = p95();
        setStat('cs-np-s-lag', sim.fmt(total), total > 2000 ? 'bad' : total > 300 ? 'warn' : 'good');
        setStat('cs-np-s-maxlag', sim.fmt(hot), hot > 1000 ? 'bad' : hot > 150 ? 'warn' : null);
        setStat('cs-np-s-p95', pv == null ? '—' : pv.toFixed(1) + ' s', pv == null ? null : pv > 30 ? 'bad' : pv > 5 ? 'warn' : 'good');
        setStat('cs-np-s-email', sim.fmt(N.emails));
        setStat('cs-np-s-ratio', N.emails ? (N.emailItems / N.emails).toFixed(1) + ' : 1' : '—', N.emails && N.emailItems / N.emails > 2 ? 'good' : null);
        setStat('cs-np-s-push', sim.fmt(N.pushes));
        setStat('cs-np-s-dup', sim.fmt(N.dupDelivered), N.dupDelivered ? 'bad' : 'good');
        setStat('cs-np-s-sup', sim.fmt(N.dupSup));
        sim.lineChart($('#cs-np-lag'), { series: [{ name: 'total lag', color: '#3b82f6', data: N.lagHist }, { name: 'hottest partition', color: '#ef4444', data: N.hotHist }], yLabel: 'msgs', xLabel: 'last 2 min' });
        if (!p) return;
        const { ctx: g, w, h } = p;
        g.font = '11px ui-monospace, monospace'; g.textBaseline = 'middle';
        const box = (x, y, bw, bh, stroke, fill) => { g.fillStyle = fill || '#0f172a'; g.strokeStyle = stroke; g.lineWidth = 1.5; g.beginPath(); g.roundRect ? g.roundRect(x, y, bw, bh, 6) : g.rect(x, y, bw, bh); g.fill(); g.stroke(); };
        const txt = (s, x, y, col, align) => { g.fillStyle = col || '#cbd5e1'; g.textAlign = align || 'left'; g.fillText(s, x, y); };
        // producer
        const top = 26, avail = h - top - 10, rowH = Math.min(24, avail / N.P);
        box(8, h / 2 - 40, 100, 80, '#a78bfa');
        txt('fan-out', 58, h / 2 - 24, '#c4b5fd', 'center'); txt(val('cs-np-rate') + '/s', 58, h / 2 - 6, '#e2e8f0', 'center');
        txt('key=' + ($('#cs-np-key').value === 'doc' ? 'doc_id' : 'recip'), 58, h / 2 + 12, '#94a3b8', 'center');
        txt(`notifications topic · ${N.P} partitions · lag`, 130, 12, '#94a3b8');
        const bx = 150, bw = Math.max(120, w * 0.36);
        const scale = Math.max(200, hot * 1.1);
        const cx = bx + bw + 70, cw = Math.max(70, w * 0.13);
        const live = N.consumers;
        const cH = Math.min(40, (avail - 6 * (live.length - 1)) / Math.max(1, live.length));
        const cY = (i) => top + i * (cH + 6) + (avail - live.length * (cH + 6)) / 2;
        N.parts.forEach((pt, i) => {
          const y = top + i * rowH;
          g.strokeStyle = '#334155'; g.lineWidth = 1; g.beginPath(); g.moveTo(108, h / 2); g.lineTo(bx - 4, y + rowH / 2); g.stroke();
          txt('p' + i, bx - 26, y + rowH / 2, '#64748b');
          g.fillStyle = '#111827'; g.fillRect(bx, y + 2, bw, rowH - 4);
          const lag = lags[i], fw = Math.min(bw, (lag / scale) * bw);
          g.fillStyle = lag > 1000 ? '#ef4444' : lag > 150 ? '#f59e0b' : '#22c55e';
          g.fillRect(bx, y + 2, fw, rowH - 4);
          const ci = live.findIndex((c) => c.id === pt.owner);
          const owner = live[ci];
          const paused = N.t < pt.pausedUntil, stalled = !owner || !owner.alive;
          if (paused || stalled) { g.fillStyle = 'rgba(148,163,184,.25)'; g.fillRect(bx, y + 2, bw, rowH - 4); }
          if (rowH >= 12) txt(sim.fmt(lag) + (stalled ? ' stalled' : paused ? ' paused' : ''), bx + bw + 4, y + rowH / 2, stalled ? '#f87171' : paused ? '#fbbf24' : '#94a3b8');
          if (ci >= 0) {
            g.strokeStyle = owner.alive ? sim.colors.palette[owner.id % 10] : '#ef4444'; g.globalAlpha = 0.55; g.setLineDash(owner.alive ? [] : [3, 3]);
            g.beginPath(); g.moveTo(bx + bw + 48, y + rowH / 2); g.lineTo(cx, cY(ci) + cH / 2); g.stroke();
            g.setLineDash([]); g.globalAlpha = 1;
          }
        });
        live.forEach((cn, i) => {
          const y = cY(i), n = N.parts.filter((x) => x.owner === cn.id).length;
          box(cx, y, cw, cH, cn.alive ? (n ? sim.colors.palette[cn.id % 10] : '#475569') : '#ef4444', cn.alive ? '#0f172a' : '#3f1d1d');
          txt(`c${cn.id} ${cn.alive ? (n ? n + 'p' : 'idle') : 'DEAD'}`, cx + cw / 2, y + cH / 2, cn.alive ? '#e2e8f0' : '#fecaca', 'center');
        });
        // sinks
        const sx = cx + cw + 24, sw = Math.max(90, w - sx - 8);
        const sinks = [
          ['dedupe', $('#cs-np-dedupe').checked ? `on · ${sim.fmt(N.dupSup)} dropped` : `OFF · ${sim.fmt(N.dupDelivered)} dup sent`, $('#cs-np-dedupe').checked ? '#22c55e' : '#ef4444'],
          ['inbox (bell)', sim.fmt(N.inbox) + ' items', '#38bdf8'],
          ['push', sim.fmt(N.pushes) + ' sent', '#a78bfa'],
          ['digest buffer', `${sim.fmt(N.digest.size)} users waiting`, '#eab308'],
          ['email', `${sim.fmt(N.emails)} sent`, '#f97316'],
        ];
        const sh = Math.min(48, (avail - 8 * 4) / 5);
        sinks.forEach(([name, v, col], i) => {
          const y = top + i * (sh + 8);
          box(sx, y, sw, sh, col);
          txt(name, sx + 8, y + sh / 2 - 7, col); txt(v, sx + 8, y + sh / 2 + 8, '#e2e8f0');
          g.strokeStyle = '#334155'; g.beginPath(); g.moveTo(cx + cw, h / 2); g.lineTo(sx, y + sh / 2); g.stroke();
        });
        txt('t = ' + N.t.toFixed(0) + ' s', w - 8, 12, '#64748b', 'right');
      }
      $('#cs-np-burst').addEventListener('click', () => {
        if ($('#cs-np-bigpol').checked) {
          produceOne({ nid: ++N.nid, rid: 0, doc: 0, kind: 'mention', t0: N.t, bulk: 5000 });
          nplog.log('@all-eng (5 000): policy "groups > 500 → in-app only" → ONE bulk inbox message, no email/push', 'ok');
          return;
        }
        for (let i = 0; i < 5000; i++) produceOne({ nid: ++N.nid, rid: N.burstUid++, doc: 0, kind: 'mention', t0: N.t });
        const lags = N.parts.map((p) => p.q.length - p.pos);
        nplog.log(`@all-eng burst: 5 000 mention notifications for doc 0, key=${$('#cs-np-key').value === 'doc' ? 'doc_id → all on ONE partition (p' + lags.indexOf(Math.max(...lags)) + ')' : 'recipient_id → spread over ' + N.P + ' partitions'}`, 'warn');
      });
      $('#cs-np-crash').addEventListener('click', () => {
        const live = alive(); if (!live.length) return;
        const victim = live[live.length - 1]; victim.alive = false;
        let redo = 0;
        N.parts.forEach((p) => { if (p.owner === victim.id) { redo += p.pos - p.committed; p.pos = p.committed; } });
        nplog.log(`c${victim.id} crashed (kill -9). ${redo} msgs processed since its last commit will be RE-DELIVERED. Its partitions stall until the session timeout (${DETECT}s).`, 'err');
        N.pending.push({ at: N.t + DETECT, fn: () => { N.consumers = N.consumers.filter((c) => c !== victim); rebalance('c' + victim.id + ' left', null); } });
      });
      $('#cs-np-revive').addEventListener('click', () => {
        if (N.consumers.length >= 12) return;
        N.parts.forEach((p) => { const c = N.consumers.find((x) => x.id === p.owner); if (c && c.alive) p.committed = p.pos; });
        N.consumers.push({ id: N.cid++, alive: true, budget: 0 });
        rebalance('c' + (N.cid - 1) + ' joined', null);
      });
      $('#cs-np-cons').addEventListener('change', () => {
        const want = val('cs-np-cons');
        N.parts.forEach((p) => { const c = N.consumers.find((x) => x.id === p.owner); if (c && c.alive) p.committed = p.pos; });
        while (alive().length < want) N.consumers.push({ id: N.cid++, alive: true, budget: 0 });
        while (alive().length > want) { const v = alive().pop(); N.consumers = N.consumers.filter((c) => c !== v); }
        rebalance('scaled to ' + want + ', graceful (offsets committed)', null);
      });
      $('#cs-np-parts').addEventListener('change', () => { npReset(); nplog.log('partition count changed → new topic (you can\'t shrink a Kafka topic in place)', 'info'); });
      $('#cs-np-reset').addEventListener('click', npReset);
      $('#cs-np-pause').addEventListener('click', () => { N.paused = !N.paused; $('#cs-np-pause').textContent = N.paused ? 'resume' : 'pause'; });
      npReset();
      ctx.interval(() => {
        if (N.paused) return;
        const x = val('cs-np-x');
        for (let i = 0; i < x; i++) step(0.1);
        npDraw();
      }, 100);
    },
  });
})();
